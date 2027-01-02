import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  HyperliquidApiError,
  HyperliquidWebSocketError,
  RestClient,
  WebsocketAPIClient,
  WebsocketClient,
  type ExchangeResponse,
  type OrderResponseData,
  type OrderWireInput,
  type ResolvedAsset,
} from '@siebly/hyperliquid-api';

export type Category =
  | 'input'
  | 'wallet'
  | 'precision'
  | 'minimum-value'
  | 'margin'
  | 'position'
  | 'liquidity'
  | 'trigger'
  | 'order-not-found'
  | 'rate-limit'
  | 'network'
  | 'server'
  | 'websocket'
  | 'unknown';

export interface Diagnosis {
  category: Category;
  message: string;
  advice: string;
  retryRead: boolean;
  httpStatus?: number;
  code?: string;
  exchangeCode?: number;
}

const rules: [RegExp, Category, string][] = [
  [
    /does not exist.*wallet|user or api wallet|must deposit|invalid signature|unable to recover|unauthorized/i,
    'wallet',
    'Check the network, the main account address and the approval and expiry of the API wallet.',
  ],
  [
    /tick size|significant figures|decimal places|invalid decimal|divisible/i,
    'precision',
    'Run check with the same market, price and size. Prices and sizes must match the market precision.',
  ],
  [
    /minimum value|minimum order|below.*minimum/i,
    'minimum-value',
    'Increase the order value to at least 10 in the quote currency, or check the remaining position for a closing order.',
  ],
  [
    /insufficient (margin|balance|funds)|not enough/i,
    'margin',
    'Read the account balances and availableToTrade values, then reduce the size or add collateral.',
  ],
  [
    /reduce.?only/i,
    'position',
    'Read the current position. A reduce-only order must trade against that position and cannot exceed its size.',
  ],
  [
    /post.?only|could not immediately match|too far from oracle|slippage/i,
    'liquidity',
    'Read a fresh order book and compare your limit price with the best bid and ask.',
  ],
  [
    /tp.?sl|trigger price/i,
    'trigger',
    'Check the trigger price against the order side and the current market price.',
  ],
  [
    /unknown oid|order.*not found|order.*already (filled|canceled|cancelled)|never placed/i,
    'order-not-found',
    'Look up the order by its order ID or client order ID to see whether it filled or was cancelled.',
  ],
  [
    /rate.?limit|too many (requests|cumulative requests)|cumulative request/i,
    'rate-limit',
    'Wait before sending more requests and check the account request allowance.',
  ],
  [
    /unknown hyperliquid asset|unknown asset/i,
    'input',
    'Check the market name on the selected network. Call refreshAssetMetadata() after a new listing.',
  ],
];

function safeText(value: string): string {
  const secrets = [
    process.env.HYPERLIQUID_API_WALLET_KEY,
    process.env.HYPERLIQUID_API_WALLET_KEY?.replace(/^0x/i, ''),
  ];
  let text = value;
  for (const secret of secrets) {
    if (secret && secret.length >= 32)
      text = text.split(secret).join('[redacted]');
  }
  return text.slice(0, 600);
}

export function explain(message: string): Diagnosis {
  const text = safeText(message);
  for (const [pattern, category, advice] of rules) {
    if (pattern.test(text)) {
      return {
        category,
        message: text,
        advice,
        retryRead: category === 'rate-limit',
      };
    }
  }
  return {
    category: 'unknown',
    message: text,
    advice: 'Check the request parameters and the selected network.',
    retryRead: false,
  };
}

export function classify(error: unknown): Diagnosis {
  if (error instanceof HyperliquidApiError) {
    let result = explain(error.message);
    const status = error.status;
    if (status === 429) {
      result = {
        ...result,
        category: 'rate-limit',
        advice:
          'Wait before sending more requests and check the account request allowance.',
        retryRead: true,
      };
    } else if (status === 401 || status === 403) {
      result = {
        ...result,
        category: 'wallet',
        advice:
          'Check the account credentials and permissions on the selected network.',
        retryRead: false,
      };
    } else if (
      status === 408 ||
      (status !== undefined && status >= 500) ||
      (status === undefined &&
        error.code !== undefined &&
        /TIMEOUT|ECONN|ENOTFOUND|EAI_AGAIN|ERR_NETWORK|EPIPE/.test(error.code))
    ) {
      const network = status === undefined || status === 408;
      result = {
        ...result,
        category: network ? 'network' : 'server',
        advice:
          'Retry read requests after a delay. For a signed action, look up the saved client order IDs before sending anything else.',
        retryRead: true,
      };
    } else if (status === 400 || status === 422) {
      result = {
        ...result,
        category: result.category === 'unknown' ? 'input' : result.category,
        advice:
          result.category === 'unknown'
            ? 'Correct the request fields before sending the request again.'
            : result.advice,
        retryRead: false,
      };
    }
    return {
      ...result,
      ...(status !== undefined ? { httpStatus: status } : {}),
      ...(error.code !== undefined ? { code: error.code } : {}),
      ...(error.exchangeCode !== undefined
        ? { exchangeCode: error.exchangeCode }
        : {}),
    };
  }
  if (error instanceof HyperliquidWebSocketError) {
    const result = explain(error.message);
    return {
      ...result,
      category: result.category === 'unknown' ? 'websocket' : result.category,
      advice:
        result.category === 'unknown'
          ? 'Wait for the WebSocket connection to recover and check subscription acknowledgements.'
          : result.advice,
      retryRead: false,
    };
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    const result = explain(error.message);
    return {
      ...result,
      category: result.category === 'unknown' ? 'input' : result.category,
      retryRead: false,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
      ? error.code
      : '';
  const result = explain(message);
  if (
    (error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError')) ||
    /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_.*)$/.test(
      code,
    ) ||
    (error instanceof Error &&
      error.name === 'Error' &&
      message === 'fetch failed')
  ) {
    return {
      ...result,
      category: 'network',
      advice:
        'Retry read requests after a delay. For a signed action, look up the saved client order IDs.',
      retryRead: true,
      ...(code ? { code } : {}),
    };
  }
  return result;
}

export async function readWithRetry<T>(
  operation: () => Promise<T>,
  attempts = 3,
  baseDelayMs = 500,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || !classify(error).retryRead) throw error;
      const wait =
        baseDelayMs * 2 ** (attempt - 1) +
        Math.floor(Math.random() * baseDelayMs);
      await delay(wait);
    }
  }
}

function requireText(value: string | undefined, name: string): string {
  if (!value) throw new TypeError('Missing ' + name);
  return value;
}

function address(value: string | undefined): string {
  const text = requireText(value, '--account');
  if (!/^0x[0-9a-fA-F]{40}$/.test(text))
    throw new TypeError('--account must be a public 0x address.');
  return text;
}

const SCALE = 18;

interface Decimal {
  integer: string;
  fraction: string;
  scaled: bigint;
}

function decimal(value: string): Decimal | undefined {
  if (!/^(0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) return undefined;
  const [integer = '0', raw = ''] = value.split('.');
  const fraction = raw.replace(/0+$/, '');
  return {
    integer,
    fraction,
    scaled: BigInt(integer) * 10n ** 18n + BigInt(raw.padEnd(SCALE, '0')),
  };
}

function fromScaled(value: bigint, places: number): string {
  const factor = 10n ** BigInt(places);
  const integer = (value / factor).toString();
  const fraction = (value % factor)
    .toString()
    .padStart(places, '0')
    .replace(/0+$/, '');
  return fraction ? integer + '.' + fraction : integer;
}

function maxPriceDecimals(asset: ResolvedAsset): number {
  return Math.max(0, (asset.kind === 'spot' ? 8 : 6) - (asset.szDecimals ?? 0));
}

function priceProblems(price: string, asset: ResolvedAsset): string[] {
  const p = decimal(price);
  if (!p || p.scaled <= 0n)
    return ['Price must be a positive plain decimal string.'];
  // Whole-number prices are accepted even when they have more than five digits.
  if (!p.fraction) return [];
  const problems: string[] = [];
  const max = maxPriceDecimals(asset);
  if (p.fraction.length > max)
    problems.push('Price exceeds the permitted number of decimal places (' + max + ').');
  const significant = (p.integer + p.fraction).replace(/^0+/, '').length;
  if (significant > 5)
    problems.push('Price has more than five significant figures.');
  return problems;
}

function suggestedPrice(
  price: string,
  side: 'buy' | 'sell',
  asset: ResolvedAsset,
): string | undefined {
  const p = decimal(price);
  if (!p || p.scaled <= 0n) return undefined;
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const exponent = Math.floor(Math.log10(value));
  let places = Math.min(maxPriceDecimals(asset), Math.max(0, 4 - exponent));
  // Increase the step if rounding across a boundary produces an invalid price.
  while (places >= 0) {
    const unit = 10n ** BigInt(SCALE - places);
    const q = side === 'buy' ? p.scaled / unit : (p.scaled + unit - 1n) / unit;
    const candidate = fromScaled(q, places);
    if (priceProblems(candidate, asset).length === 0) return candidate;
    places--;
  }
  return undefined;
}

export interface ProposedOrder {
  coin: string;
  side: 'buy' | 'sell';
  price: string;
  size: string;
  mode?: 'gtc' | 'ioc' | 'post-only';
  reduceOnly?: boolean;
}

export interface CheckReport {
  asset?: ResolvedAsset;
  errors: string[];
  warnings: string[];
  suggestedPrice?: string;
  suggestedSize?: string;
  bestBid?: string | null;
  bestAsk?: string | null;
}

export type ReadClient = Pick<
  RestClient,
  | 'resolveAsset'
  | 'getOrderBook'
  | 'getPerpAccountSummary'
  | 'getActiveAssetData'
  | 'getSpotBalances'
>;

export async function checkOrder(
  client: ReadClient,
  order: ProposedOrder,
  account?: string,
): Promise<CheckReport> {
  const report: CheckReport = { errors: [], warnings: [] };
  if (order.side !== 'buy' && order.side !== 'sell')
    throw new TypeError('Order side must be buy or sell.');
  if (
    order.mode !== undefined &&
    !['gtc', 'ioc', 'post-only'].includes(order.mode)
  )
    throw new TypeError('Order mode must be gtc, ioc or post-only.');
  let asset: ResolvedAsset;
  try {
    asset = await readWithRetry(() => client.resolveAsset(order.coin));
  } catch (error) {
    report.errors.push(classify(error).message);
    return report;
  }
  report.asset = asset;
  if (asset.kind === 'outcome' || asset.szDecimals === undefined) {
    report.errors.push(
      'This checker supports perpetual, HIP-3 and Spot orders.',
    );
    return report;
  }
  const pp = priceProblems(order.price, asset);
  report.errors.push(...pp);
  if (pp.length) {
    const suggestion = suggestedPrice(order.price, order.side, asset);
    if (suggestion !== undefined) report.suggestedPrice = suggestion;
  }
  const p = decimal(order.price);
  const s = decimal(order.size);
  if (!s || s.scaled <= 0n) {
    report.errors.push('Size must be a positive plain decimal string.');
  } else if (s.fraction.length > asset.szDecimals) {
    report.errors.push(
      'Size has more than ' + asset.szDecimals + ' decimal places.',
    );
    const factor = 10n ** BigInt(SCALE);
    report.suggestedSize = fromScaled(
      (s.scaled * 10n ** BigInt(asset.szDecimals)) / factor,
      asset.szDecimals,
    );
  }
  if (
    p &&
    s &&
    p.scaled > 0n &&
    s.scaled > 0n &&
    !order.reduceOnly &&
    p.scaled * s.scaled < 10n * 10n ** 36n
  ) {
    report.errors.push('Order value is below 10 (price multiplied by size).');
  }
  const book = await readWithRetry(() =>
    client.getOrderBook({ coin: asset.canonicalName }),
  );
  const bid = book.levels[0][0]?.px;
  const ask = book.levels[1][0]?.px;
  report.bestBid = bid ?? null;
  report.bestAsk = ask ?? null;
  if (Date.now() - book.time > 30000)
    report.warnings.push(
      'The order book snapshot is more than 30 seconds old.',
    );
  if (p && p.scaled > 0n) {
    const price = Number(order.price);
    const crosses =
      (order.side === 'buy' && ask !== undefined && price >= Number(ask)) ||
      (order.side === 'sell' && bid !== undefined && price <= Number(bid));
    if (order.mode === 'post-only' && crosses)
      report.errors.push(
        'A post-only order at this price would match immediately.',
      );
    if (order.mode === 'ioc' && !crosses) {
      report.warnings.push(
        'The IOC price does not cross the current best bid or ask, so the order may not fill.',
      );
    }
  }
  if (account) {
    if (asset.kind === 'spot') {
      const balances = await readWithRetry(() =>
        client.getSpotBalances({ user: account }),
      );
      if (!balances.balances.length)
        report.warnings.push(
          'The account has no Spot balances on this network.',
        );
      if (order.reduceOnly)
        report.errors.push(
          'Reduce-only orders are supported for perpetual markets.',
        );
    } else {
      const dex = asset.canonicalName.includes(':')
        ? asset.canonicalName.split(':', 1)[0]!
        : '';
      const [summary, active] = await Promise.all([
        readWithRetry(() =>
          client.getPerpAccountSummary({
            user: account,
            ...(dex ? { dex } : {}),
          }),
        ),
        readWithRetry(() =>
          client.getActiveAssetData({
            user: account,
            coin: asset.canonicalName,
          }),
        ),
      ]);
      const position = Number(
        summary.assetPositions.find(
          (row) => row.position.coin === asset.canonicalName,
        )?.position.szi ?? '0',
      );
      const size = Number(order.size);
      if (order.reduceOnly) {
        if (
          position === 0 ||
          (position > 0 && order.side !== 'sell') ||
          (position < 0 && order.side !== 'buy')
        ) {
          report.errors.push(
            'The reduce-only order does not reduce the current position (' +
              position +
              ').',
          );
        } else if (size > Math.abs(position)) {
          report.errors.push(
            'The reduce-only size exceeds the current position (' +
              position +
              ').',
          );
        }
      } else {
        // Hyperliquid returns the long side first and the short side second.
        const maximum = Number(
          active.maxTradeSzs[order.side === 'buy' ? 0 : 1],
        );
        if (Number.isFinite(size) && size > maximum) {
          report.warnings.push(
            'The size exceeds the current maximum trade size for this side (' +
              maximum +
              '). It may reduce an existing position.',
          );
        }
      }
    }
  }
  return report;
}

export async function inspectAccount(client: RestClient, input: string) {
  const user = address(input);
  const role = await readWithRetry(() => client.getUserRole({ user }));
  const master = role.role === 'agent' ? role.data.user : user;
  const notes: string[] = [];
  if (role.role === 'agent')
    notes.push(
      'This address is an API wallet. Use ' + master + ' as accountAddress.',
    );
  if (role.role === 'subAccount')
    notes.push(
      'This is a subaccount. Its master account is ' + role.data.master + '.',
    );
  if (role.role === 'missing')
    notes.push(
      'Hyperliquid does not list this address on the selected network. Check the address and network.',
    );
  const agents = await readWithRetry(() =>
    client.getExtraAgents({ user: master }),
  );
  const limits = await readWithRetry(() =>
    client.getUserRateLimit({ user: master }),
  );
  const now = Date.now();
  return {
    address: user,
    role,
    accountAddress: master,
    notes,
    apiWallets: agents.map((agent) => ({
      address: agent.address,
      name: agent.name,
      validUntil:
        agent.validUntil === null
          ? null
          : new Date(agent.validUntil).toISOString(),
      expired: agent.validUntil !== null && agent.validUntil <= now,
    })),
    requestAllowance: limits,
  };
}

export type Outcome =
  | 'prepared'
  | 'resting'
  | 'filled'
  | 'rejected'
  | 'unknown';

export interface JournalOrder extends ProposedOrder {
  clientOrderId: string;
  assetId: number;
  outcome: Outcome;
  orderId?: number;
  filledSize?: string;
  averagePrice?: string;
  diagnosis?: Diagnosis;
}

export interface Journal {
  version: 1;
  network: 'mainnet' | 'testnet';
  account: string;
  createdAt: string;
  failure?: Diagnosis;
  orders: JournalOrder[];
}

function saveJournal(file: string, journal: Journal, create = false): void {
  const text = JSON.stringify(journal, null, 2) + '\n';
  if (create) {
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return;
  }
  const temporary = file + '.' + randomBytes(6).toString('hex') + '.tmp';
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
  renameSync(temporary, file);
}

export function interpretBatch(
  orders: JournalOrder[],
  result: ExchangeResponse<OrderResponseData>,
): void {
  if (result.status === 'err') {
    const diagnosis = explain(result.response);
    for (const order of orders) {
      order.outcome = 'rejected';
      order.diagnosis = diagnosis;
    }
    return;
  }
  const statuses = result.response.data?.statuses;
  if (!statuses) {
    for (const order of orders) order.outcome = 'unknown';
    return;
  }
  if (statuses.length !== orders.length) {
    const single = statuses.length === 1 ? statuses[0] : undefined;
    for (const order of orders) {
      if (single && 'error' in single) {
        order.outcome = 'rejected';
        order.diagnosis = explain(single.error);
      } else {
        order.outcome = 'unknown';
      }
    }
    return;
  }
  orders.forEach((order, index) => {
    const status = statuses[index];
    if (!status) {
      order.outcome = 'unknown';
    } else if ('error' in status) {
      order.outcome = 'rejected';
      order.diagnosis = explain(status.error);
    } else if ('resting' in status) {
      order.outcome = 'resting';
      order.orderId = status.resting.oid;
    } else {
      order.outcome = 'filled';
      order.orderId = status.filled.oid;
      order.filledSize = status.filled.totalSz;
      order.averagePrice = status.filled.avgPx;
    }
  });
}

export async function lookupJournal(
  client: Pick<RestClient, 'getOrderStatus'>,
  journal: Journal,
) {
  const results = [];
  for (const order of journal.orders) {
    try {
      const status = await readWithRetry(() =>
        client.getOrderStatus({
          user: journal.account,
          oid: order.clientOrderId,
        }),
      );
      results.push(
        status.status === 'order'
          ? {
              clientOrderId: order.clientOrderId,
              submittedOutcome: order.outcome,
              exchangeStatus: status.order.status,
              orderId: status.order.order.oid,
              remainingSize: status.order.order.sz,
            }
          : {
              clientOrderId: order.clientOrderId,
              submittedOutcome: order.outcome,
              exchangeStatus: 'unknownOid',
              note: 'No matching order was returned. This alone does not prove that a timed-out request will never arrive.',
            },
      );
    } catch (error) {
      results.push({
        clientOrderId: order.clientOrderId,
        submittedOutcome: order.outcome,
        lookupError: classify(error),
      });
    }
  }
  return results;
}

export async function sendBatch(
  client: Pick<
    RestClient,
    | 'resolveAsset'
    | 'getOrderBook'
    | 'getPerpAccountSummary'
    | 'getActiveAssetData'
    | 'getSpotBalances'
    | 'submitOrder'
    | 'getOrderStatus'
  >,
  options: {
    orders: ProposedOrder[];
    account: string;
    testnet: boolean;
    execute: boolean;
    journal?: string;
  },
) {
  const { orders, account, testnet } = options;
  address(account);
  if (!orders.length || orders.length > 20)
    throw new TypeError('Provide between 1 and 20 orders.');
  const prepared: JournalOrder[] = [];
  const checks: CheckReport[] = [];
  const wire: OrderWireInput[] = [];
  for (const order of orders) {
    const check = await checkOrder(client, order, account);
    checks.push(check);
    if (check.errors.length || !check.asset) continue;
    const clientOrderId = '0x' + randomBytes(16).toString('hex');
    prepared.push({
      ...order,
      coin: check.asset.canonicalName,
      clientOrderId,
      assetId: check.asset.assetId,
      outcome: 'prepared',
    });
    wire.push({
      a: check.asset.assetId,
      b: order.side === 'buy',
      p: order.price,
      s: order.size,
      r: order.reduceOnly ?? false,
      c: clientOrderId,
      t: {
        limit: {
          tif:
            order.mode === 'post-only'
              ? 'Alo'
              : order.mode === 'ioc'
                ? 'Ioc'
                : 'Gtc',
        },
      },
    });
  }
  if (prepared.length !== orders.length) {
    return {
      sent: false,
      checks,
      message: 'Correct the reported errors. No order was sent.',
    };
  }
  if (!options.execute) {
    return {
      sent: false,
      checks,
      message: 'Preview only. Add --execute to submit these orders.',
    };
  }
  const file = requireText(options.journal, '--journal');
  const journal: Journal = {
    version: 1,
    network: testnet ? 'testnet' : 'mainnet',
    account,
    createdAt: new Date().toISOString(),
    orders: prepared,
  };
  // Create the journal before sending. An existing file prevents another submission.
  for (const order of journal.orders) order.outcome = 'unknown';
  saveJournal(file, journal, true);
  try {
    const result = await client.submitOrder({ orders: wire, grouping: 'na' });
    interpretBatch(journal.orders, result);
  } catch (error) {
    journal.failure = classify(error);
    if (
      error instanceof HyperliquidApiError &&
      typeof error.response === 'object' &&
      error.response !== null &&
      'status' in error.response &&
      error.response.status === 'err'
    ) {
      for (const order of journal.orders) {
        order.outcome = 'rejected';
        order.diagnosis = journal.failure;
      }
    }
  }
  saveJournal(file, journal);
  const lookup = journal.orders.some((order) => order.outcome === 'unknown')
    ? await lookupJournal(client, journal)
    : undefined;
  return { sent: true, checks, journal, ...(lookup ? { lookup } : {}) };
}

function loadJournal(file: string): Journal {
  if (!existsSync(file)) throw new TypeError('Journal does not exist: ' + file);
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (
    typeof value !== 'object' ||
    value === null ||
    !('version' in value) ||
    value.version !== 1 ||
    !('orders' in value) ||
    !Array.isArray(value.orders) ||
    !('account' in value) ||
    typeof value.account !== 'string' ||
    !('network' in value) ||
    (value.network !== 'mainnet' && value.network !== 'testnet')
  )
    throw new TypeError('Invalid journal file.');
  for (const order of value.orders) {
    if (
      typeof order !== 'object' ||
      order === null ||
      !('clientOrderId' in order) ||
      typeof order.clientOrderId !== 'string' ||
      !/^0x[0-9a-f]{32}$/.test(order.clientOrderId) ||
      !('assetId' in order) ||
      typeof order.assetId !== 'number'
    )
      throw new TypeError('Invalid order in journal file.');
  }
  return value as Journal;
}

function loadOrders(file: string): ProposedOrder[] {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(value))
    throw new TypeError('The orders file must contain a JSON array.');
  return value.map((item: unknown, index) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('coin' in item) ||
      typeof item.coin !== 'string' ||
      !('side' in item) ||
      (item.side !== 'buy' && item.side !== 'sell') ||
      !('price' in item) ||
      typeof item.price !== 'string' ||
      !('size' in item) ||
      typeof item.size !== 'string'
    )
      throw new TypeError(
        'Order ' +
          index +
          ' needs coin, side, and decimal strings for price and size.',
      );
    const order: ProposedOrder = {
      coin: item.coin,
      side: item.side,
      price: item.price,
      size: item.size,
    };
    if ('mode' in item) {
      if (
        item.mode !== 'gtc' &&
        item.mode !== 'ioc' &&
        item.mode !== 'post-only'
      )
        throw new TypeError('Invalid mode for order ' + index + '.');
      order.mode = item.mode;
    }
    if ('reduceOnly' in item) {
      if (typeof item.reduceOnly !== 'boolean')
        throw new TypeError('reduceOnly must be a boolean.');
      order.reduceOnly = item.reduceOnly;
    }
    return order;
  });
}

async function checkWebsocket(
  rest: RestClient,
  coin: string,
  testnet: boolean,
  seconds: number,
) {
  const ws = new WebsocketClient({ testnet, autoReconnect: false });
  const events: { event: string; detail: unknown }[] = [];
  let acknowledged = false;
  let received = 0;
  let failed = false;
  try {
    const canonical = await readWithRetry(() => rest.nameToCoin(coin));
    await new Promise<void>((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        process.removeListener('SIGINT', finish);
        resolve();
      };
      const timer = setTimeout(finish, seconds * 1000);
      process.once('SIGINT', finish);
      ws.on('response', (event) => {
        if (event.channel === 'subscriptionResponse') {
          acknowledged = true;
          events.push({
            event: 'acknowledged',
            detail: event.data.subscription,
          });
        }
      });
      ws.on('message', (event) => {
        if (event.channel === 'trades' && event.data.length)
          received += event.data.length;
      });
      ws.on('exception', (event) => {
        failed = true;
        const detail =
          event.event instanceof Error
            ? classify(event.event)
            : typeof event.data === 'string'
              ? explain(event.data)
              : { channel: event.channel, data: event.data ?? null };
        events.push({ event: 'exception', detail });
      });
      ws.on('close', () => {
        if (!finished) {
          failed = true;
          events.push({
            event: 'closed',
            detail:
              'The server or network closed the connection. Check the canonical market name and subscription count.',
          });
          finish();
        }
      });
      ws.subscribe({ type: 'trades', coin: canonical }).catch(
        (error: unknown) => {
          failed = true;
          events.push({
            event: 'subscription failed',
            detail: classify(error),
          });
          finish();
        },
      );
    });
    const restMid = await readWithRetry(async () => {
      const dex = canonical.includes(':') ? canonical.split(':', 1)[0]! : '';
      const mids = await rest.getAllMids(dex ? { dex } : {});
      return mids[canonical] ?? null;
    });
    return {
      coin: canonical,
      acknowledged,
      tradesReceived: received,
      failed,
      events,
      restMid,
    };
  } finally {
    ws.closeAll();
  }
}

async function checkWebsocketRequests(
  testnet: boolean,
  coin: string,
  rest: RestClient,
) {
  const client = new WebsocketAPIClient({ testnet, autoReconnect: false });
  try {
    const canonical = await rest.nameToCoin(coin);
    const book = await client.getOrderBook({ coin: canonical });
    return {
      ok: true,
      coin: book.coin,
      time: book.time,
      bestBid: book.levels[0][0]?.px ?? null,
      bestAsk: book.levels[1][0]?.px ?? null,
    };
  } catch (error) {
    return { ok: false, diagnosis: classify(error) };
  } finally {
    client.close();
  }
}

function print(value: unknown): void {
  console.log(safeTextFull(JSON.stringify(value, null, 2)));
}

function safeTextFull(text: string): string {
  const secret = process.env.HYPERLIQUID_API_WALLET_KEY;
  if (!secret || secret.length < 32) return text;
  return text
    .split(secret)
    .join('[redacted]')
    .split(secret.replace(/^0x/i, ''))
    .join('[redacted]');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coin: { type: 'string' },
      side: { type: 'string' },
      price: { type: 'string' },
      size: { type: 'string' },
      mode: { type: 'string' },
      account: { type: 'string' },
      file: { type: 'string' },
      journal: { type: 'string' },
      seconds: { type: 'string' },
      'reduce-only': { type: 'boolean' },
      testnet: { type: 'boolean' },
      mainnet: { type: 'boolean' },
      execute: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(
      [
        'Usage: node hyperliquid-error-diagnostics.mts <command> [options]',
        'check --coin BTC --side buy --price 50000 --size 0.001 [--mode post-only] [--account 0x...]',
        'account --account 0x...',
        'explain "Insufficient margin to place order."',
        'websocket --coin BTC [--seconds 5]',
        'submit --file orders.json --account 0x... [--execute --journal journal.json]',
        'lookup --journal journal.json',
        'cancel --journal journal.json [--execute]',
        'Add --testnet to read Testnet data.',
      ].join('\n'),
    );
    return;
  }
  if (values.testnet && values.mainnet)
    throw new TypeError('Choose either --testnet or --mainnet.');
  let testnet =
    command === 'submit' ? !values.mainnet : values.testnet === true;
  if (command === 'lookup' || command === 'cancel') {
    const saved = loadJournal(requireText(values.journal, '--journal'));
    if (!values.testnet && !values.mainnet)
      testnet = saved.network === 'testnet';
  }
  const rest = new RestClient({ testnet });
  const account = values.account ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;

  function signedClient(user: string): RestClient {
    const privateKey = requireText(
      process.env.HYPERLIQUID_API_WALLET_KEY,
      'HYPERLIQUID_API_WALLET_KEY',
    );
    return new RestClient({ testnet, privateKey, accountAddress: user });
  }

  switch (command) {
    case 'explain': {
      print(
        explain(requireText(positionals.slice(1).join(' '), 'error message')),
      );
      return;
    }
    case 'check': {
      const side = values.side ?? 'buy';
      if (side !== 'buy' && side !== 'sell')
        throw new TypeError('--side must be buy or sell.');
      const mode = values.mode ?? 'gtc';
      if (mode !== 'gtc' && mode !== 'ioc' && mode !== 'post-only')
        throw new TypeError('--mode must be gtc, ioc or post-only.');
      const report = await checkOrder(
        rest,
        {
          coin: values.coin ?? 'BTC',
          side,
          price: requireText(values.price, '--price'),
          size: requireText(values.size, '--size'),
          mode,
          reduceOnly: values['reduce-only'] === true,
        },
        account === undefined ? undefined : address(account),
      );
      print(report);
      if (report.errors.length) process.exitCode = 1;
      return;
    }
    case 'account':
      print(await inspectAccount(rest, address(account)));
      return;
    case 'websocket': {
      const seconds = Number(values.seconds ?? '5');
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 120)
        throw new TypeError('--seconds must be between 1 and 120.');
      const coin = values.coin ?? 'BTC';
      const request = await checkWebsocketRequests(testnet, coin, rest);
      const subscription = await checkWebsocket(rest, coin, testnet, seconds);
      print({ request, subscription });
      if (!request.ok || subscription.failed || !subscription.acknowledged)
        process.exitCode = 1;
      return;
    }
    case 'submit': {
      const user = address(account);
      const orders = loadOrders(requireText(values.file, '--file'));
      const execute = values.execute === true;
      const result = await sendBatch(execute ? signedClient(user) : rest, {
        orders,
        account: user,
        testnet,
        execute,
        ...(values.journal ? { journal: values.journal } : {}),
      });
      print(result);
      if (
        result.checks.some((check) => check.errors.length > 0) ||
        ('journal' in result ? result.journal : undefined)?.orders?.some(
          (order) =>
            order.outcome === 'rejected' || order.outcome === 'unknown',
        )
      )
        process.exitCode = 1;
      return;
    }
    case 'lookup':
    case 'cancel': {
      const journal = loadJournal(requireText(values.journal, '--journal'));
      if (journal.network !== (testnet ? 'testnet' : 'mainnet'))
        throw new TypeError(
          'The journal belongs to ' +
            journal.network +
            '. Select the same network.',
        );
      const current = await lookupJournal(rest, journal);
      print(current);
      if (command === 'lookup') return;
      const cancels = journal.orders
        .filter((order) =>
          current.some(
            (row) =>
              row.clientOrderId === order.clientOrderId &&
              row.exchangeStatus === 'open',
          ),
        )
        .map((order) => ({
          asset: order.assetId,
          cloid: order.clientOrderId,
        }));
      if (!cancels.length) {
        console.log('No open orders from this journal were found.');
        return;
      }
      if (!values.execute) {
        print({ cancelPreview: cancels });
        return;
      }
      const result = await signedClient(
        journal.account,
      ).cancelOrdersByClientOrderId({ cancels });
      if (result.status === 'err') {
        print(explain(result.response));
        process.exitCode = 1;
        return;
      }
      print(
        result.response.data.statuses.map((status, index) => ({
          clientOrderId: cancels[index]?.cloid,
          ...(status === 'success'
            ? { status }
            : { status: 'error', diagnosis: explain(status.error) }),
        })),
      );
      if (result.response.data.statuses.some((status) => status !== 'success'))
        process.exitCode = 1;
      return;
    }
    default:
      throw new TypeError('Unknown command: ' + command);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().then(
    () => {
      process.exit(process.exitCode ?? 0);
    },
    (error: unknown) => {
      console.error(JSON.stringify(classify(error), null, 2));
      process.exit(1);
    },
  );
}
