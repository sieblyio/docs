import { randomUUID } from 'node:crypto';
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClientV5,
  WebsocketClient,
  type AccountOrderV5,
  type DefaultLogger,
  type ExecutionV5,
  type LinearInverseInstrumentInfoV5,
  type OrderParamsV5,
  type OrderStatusV5,
  type RestClientOptions,
  type SpotInstrumentInfoV5,
  type WalletBalanceV5Coin,
  type WSAccountOrderV5,
  type WSExecutionV5,
  type WSTickerV5,
} from 'bybit-api';

export type TestEnvironment = 'testnet' | 'demo';
export type TestCategory = 'spot' | 'linear';
type Environment = TestEnvironment | 'mainnet';

function environmentFlags(environment: Environment) {
  return {
    testnet: environment === 'testnet',
    demoTrading: environment === 'demo',
  };
}

export function parseEnvironment(value: string): TestEnvironment {
  if (value === 'testnet' || value === 'demo') return value;
  throw new Error(
    'Use --env testnet or --env demo. This program does not trade on Mainnet.',
  );
}

export function parseCategory(value: string): TestCategory {
  if (value === 'spot' || value === 'linear') return value;
  throw new Error('Use --category spot or --category linear.');
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function describeError(error: unknown): string {
  if (!record(error)) return String(error);
  const body = record(error.body) ? error.body : undefined;
  const code = error.retCode ?? body?.retCode;
  const message =
    typeof error.message === 'string'
      ? error.message
      : typeof body?.retMsg === 'string'
        ? body.retMsg
        : 'Bybit request failed.';
  return code === undefined
    ? message
    : message + ' (Bybit code ' + String(code) + ')';
}

function ok<T extends { retCode: number; retMsg: string; result: unknown }>(
  response: T,
): T['result'] {
  if (response.retCode !== 0) {
    throw Object.assign(new Error(response.retMsg), {
      retCode: response.retCode,
    });
  }
  return response.result;
}

const SCALE = 1_000_000_000_000n;

export function decimal(value: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match)
    throw new Error('Expected a non-negative decimal number: ' + value);
  const fraction = match[2] ?? '';
  if (fraction.length > 12)
    throw new Error('Too many decimal places: ' + value);
  return BigInt(match[1]!) * SCALE + BigInt(fraction.padEnd(12, '0'));
}

function format(value: bigint): string {
  const fraction = (value % SCALE)
    .toString()
    .padStart(12, '0')
    .replace(/0+$/, '');
  return String(value / SCALE) + (fraction ? '.' + fraction : '');
}

export function roundStep(
  value: string,
  step: string,
  direction: 'up' | 'down',
): string {
  const amount = decimal(value);
  const increment = decimal(step);
  if (increment === 0n) throw new Error('The instrument increment is zero.');
  let units = amount / increment;
  if (direction === 'up' && amount % increment !== 0n) units += 1n;
  return format(units * increment);
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(n) || n <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return n;
}

export function publicClient(environment: Environment): RestClientV5 {
  return new RestClientV5(
    { ...environmentFlags(environment), throwExceptions: true },
    { timeout: 10_000 },
  );
}

export function privateOptions(
  environment: TestEnvironment,
  env: NodeJS.ProcessEnv = process.env,
): RestClientOptions {
  if (env.BYBITTRACE) {
    throw new Error('Unset BYBITTRACE to keep signed requests out of logs.');
  }
  const prefix = environment === 'testnet' ? 'BYBIT_TESTNET' : 'BYBIT_DEMO';
  const key = env[prefix + '_API_KEY'];
  const secret = env[prefix + '_API_SECRET'];
  if (!key || !secret) {
    throw new Error(
      'Set ' + prefix + '_API_KEY and ' + prefix + '_API_SECRET.',
    );
  }
  const others =
    environment === 'testnet'
      ? ['BYBIT_API_KEY', 'BYBIT_DEMO_API_KEY']
      : ['BYBIT_API_KEY', 'BYBIT_TESTNET_API_KEY'];
  for (const name of others) {
    if (env[name] && env[name] === key) {
      throw new Error(
        prefix +
          '_API_KEY is the same as ' +
          name +
          '. Use a separate key for each environment.',
      );
    }
  }
  return {
    ...environmentFlags(environment),
    key,
    secret,
    throwExceptions: true,
  };
}

export function privateClient(environment: TestEnvironment): RestClientV5 {
  return new RestClientV5(privateOptions(environment), { timeout: 10_000 });
}

interface Rules {
  status: SpotInstrumentInfoV5['status'];
  baseCoin: string;
  quoteCoin: string;
  tickSize: string;
  quantityStep: string;
  minimumQuantity: string;
  maximumQuantity: string;
  minimumValue: string;
  buyPriceLimit: string;
}

async function rules(
  client: RestClientV5,
  category: TestCategory,
  symbol: string,
): Promise<Rules> {
  if (category === 'spot') {
    const { list } = ok(await client.getInstrumentsInfo({ category, symbol }));
    const item = list.find(
      (entry: SpotInstrumentInfoV5) => entry.symbol === symbol,
    );
    if (!item) throw new Error('Spot instrument not found: ' + symbol);
    const info: SpotInstrumentInfoV5 = item;
    return {
      status: info.status,
      baseCoin: info.baseCoin,
      quoteCoin: info.quoteCoin,
      tickSize: info.priceFilter.tickSize,
      quantityStep: info.lotSizeFilter.basePrecision,
      minimumQuantity: info.lotSizeFilter.basePrecision,
      maximumQuantity: info.lotSizeFilter.maxLimitOrderQty,
      minimumValue: info.lotSizeFilter.minOrderAmt,
      buyPriceLimit: info.riskParameters?.priceLimitRatioY ?? '',
    };
  }
  const { list } = ok(await client.getInstrumentsInfo({ category, symbol }));
  const info: LinearInverseInstrumentInfoV5 | undefined = list.find(
    (entry: LinearInverseInstrumentInfoV5) => entry.symbol === symbol,
  );
  if (!info) throw new Error('Linear instrument not found: ' + symbol);
  return {
    status: info.status,
    baseCoin: info.baseCoin,
    quoteCoin: info.quoteCoin,
    tickSize: info.priceFilter.tickSize,
    quantityStep: info.lotSizeFilter.qtyStep,
    minimumQuantity: info.lotSizeFilter.minOrderQty,
    maximumQuantity: info.lotSizeFilter.maxOrderQty,
    minimumValue: info.lotSizeFilter.minNotionalValue || '0',
    buyPriceLimit: info.riskParameters?.priceLimitRatioY ?? '',
  };
}

export async function market(
  environment: Environment,
  category: TestCategory,
  symbol: string,
) {
  const client = publicClient(environment);
  const [tickerResult, book, info, candles] = await Promise.all([
    category === 'spot'
      ? client.getTickers({ category, symbol })
      : client.getTickers({ category, symbol }),
    client.getOrderbook({ category, symbol, limit: 5 }),
    rules(client, category, symbol),
    client.getKline({ category, symbol, interval: '60', limit: 3 }),
  ]);
  const ticker = ok(tickerResult).list.find((entry) => entry.symbol === symbol);
  if (!ticker) throw new Error('Ticker not found: ' + symbol);
  return {
    environment,
    category,
    symbol,
    ticker,
    book: ok(book),
    rules: info,
    candles: [...ok(candles).list].reverse(),
  };
}

export async function compare(symbol: string) {
  const rows: Record<string, string>[] = [];
  for (const category of ['spot', 'linear'] as const) {
    const environments: Environment[] = ['testnet', 'demo', 'mainnet'];
    const results = await Promise.allSettled(
      environments.map((environment) => market(environment, category, symbol)),
    );
    for (const [index, result] of results.entries()) {
      const environment = environments[index]!;
      if (result.status === 'rejected') {
        rows.push({
          environment,
          category,
          symbol,
          error: describeError(result.reason),
        });
        continue;
      }
      const { ticker, book, rules: info } = result.value;
      rows.push({
        environment,
        category,
        symbol,
        status: info.status,
        lastPrice: ticker.lastPrice,
        bid: book.b[0]?.[0] ?? '',
        ask: book.a[0]?.[0] ?? '',
        tickSize: info.tickSize,
        quantityStep: info.quantityStep,
        minimumValue: info.minimumValue,
      });
    }
  }
  return rows;
}

export interface PreviewInput {
  environment: TestEnvironment;
  category: TestCategory;
  symbol: string;
  value: number;
  offsetPercent: number;
}

export interface SavedOrder {
  version: 1;
  environment: TestEnvironment;
  order: OrderParamsV5 & {
    category: TestCategory;
    price: string;
    orderLinkId: string;
  };
  amendedPrice: string;
  createdAt: string;
  orderId?: string;
}

export async function preview(input: PreviewInput) {
  const data = await market(input.environment, input.category, input.symbol);
  const info = data.rules;
  if (info.status !== 'Trading') {
    throw new Error(input.symbol + ' is not trading: ' + info.status);
  }
  const bestBid = data.book.b[0]?.[0];
  if (!bestBid || !data.book.a[0]) {
    throw new Error('The order book has an empty side.');
  }
  if (!Number.isFinite(input.value) || input.value <= 0) {
    throw new Error('--value must be a positive number.');
  }
  if (
    !Number.isFinite(input.offsetPercent) ||
    input.offsetPercent <= 0 ||
    input.offsetPercent > 10
  ) {
    throw new Error('--offset must be greater than 0 and no more than 10.');
  }

  const bid = Number(bestBid);
  const price = roundStep(
    (bid * (1 - input.offsetPercent / 100)).toFixed(12),
    info.tickSize,
    'down',
  );
  let amended = decimal(
    roundStep(
      (bid * (1 - (input.offsetPercent * 2) / 100)).toFixed(12),
      info.tickSize,
      'down',
    ),
  );
  if (amended >= decimal(price))
    amended = decimal(price) - decimal(info.tickSize);
  if (amended <= 0n)
    throw new Error('The calculated order price is too small.');
  const amendedPrice = format(amended);

  const targetValue = Math.max(input.value, Number(info.minimumValue));
  // Size the order for the lower amended price so both prices meet the minimum.
  let quantity = roundStep(
    (targetValue / Number(amendedPrice)).toFixed(12),
    info.quantityStep,
    'up',
  );
  if (decimal(quantity) < decimal(info.minimumQuantity)) {
    quantity = roundStep(info.minimumQuantity, info.quantityStep, 'up');
  }
  while (Number(quantity) * Number(amendedPrice) < Number(info.minimumValue)) {
    quantity = format(decimal(quantity) + decimal(info.quantityStep));
  }
  if (decimal(quantity) > decimal(info.maximumQuantity)) {
    throw new Error(
      'The calculated quantity exceeds the maximum order quantity.',
    );
  }

  const order: SavedOrder['order'] = {
    category: input.category,
    symbol: input.symbol,
    side: 'Buy',
    orderType: 'Limit',
    timeInForce: 'PostOnly',
    price,
    qty: quantity,
    orderLinkId: 'siebly' + randomUUID().split('-').join('').slice(0, 30),
    ...(input.category === 'linear'
      ? { positionIdx: 0 as const }
      : { isLeverage: 0 as const }),
  };
  const warnings: string[] = [];
  const limit = Number(info.buyPriceLimit);
  if (limit > 0 && (bid - Number(amendedPrice)) / bid > limit) {
    warnings.push(
      'The amended price may be outside the instrument price limit. Reduce --offset.',
    );
  }
  return {
    environment: input.environment,
    bestBid,
    bestAsk: data.book.a[0][0],
    order,
    amendedPrice,
    orderValue: (Number(price) * Number(quantity)).toFixed(8),
    quoteCoin: info.quoteCoin,
    warnings,
  };
}

async function saveNew(file: string, saved: SavedOrder): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  let handle;
  try {
    handle = await open(file, 'wx', 0o600);
  } catch (error) {
    if (record(error) && error.code === 'EEXIST') {
      throw new Error(
        file +
          ' already exists. Check that order with status or use a new --file.',
      );
    }
    throw error;
  }
  try {
    await handle.writeFile(JSON.stringify(saved, null, 2) + '\n');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function saveUpdate(file: string, saved: SavedOrder): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(saved, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function loadOrder(
  file: string,
  environment: TestEnvironment,
): Promise<SavedOrder> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    !record(value) ||
    value.version !== 1 ||
    value.environment !== environment ||
    !record(value.order)
  ) {
    throw new Error(file + ' is not a saved order for ' + environment + '.');
  }
  const order = value.order;
  if (
    (order.category !== 'spot' && order.category !== 'linear') ||
    typeof order.symbol !== 'string' ||
    typeof order.orderLinkId !== 'string' ||
    !order.orderLinkId ||
    typeof order.price !== 'string' ||
    typeof order.qty !== 'string' ||
    typeof value.amendedPrice !== 'string'
  ) {
    throw new Error(file + ' contains an invalid order record.');
  }
  return value as unknown as SavedOrder;
}

const terminal: ReadonlySet<OrderStatusV5> = new Set<OrderStatusV5>([
  'Rejected',
  'PartiallyFilledCanceled',
  'Filled',
  'Cancelled',
  'Deactivated',
]);

function isTerminal(status: OrderStatusV5): boolean {
  return terminal.has(status);
}

function identity(saved: SavedOrder) {
  return {
    category: saved.order.category,
    symbol: saved.order.symbol,
    orderLinkId: saved.order.orderLinkId,
  };
}

export async function findOrder(
  client: RestClientV5,
  saved: SavedOrder,
): Promise<AccountOrderV5 | undefined> {
  const query = identity(saved);
  const current = ok(await client.getActiveOrders(query)).list.find(
    (order) => order.orderLinkId === query.orderLinkId,
  );
  if (current) return current;
  return ok(await client.getHistoricOrders(query)).list.find(
    (order) => order.orderLinkId === query.orderLinkId,
  );
}

function summarise(order: AccountOrderV5) {
  return {
    orderId: order.orderId,
    orderLinkId: order.orderLinkId,
    symbol: order.symbol,
    status: order.orderStatus,
    side: order.side,
    price: order.price,
    quantity: order.qty,
    filled: order.cumExecQty,
    remaining: order.leavesQty,
    averagePrice: order.avgPrice,
    rejectReason: order.rejectReason,
  };
}

function executionSummary(execution: ExecutionV5) {
  return {
    executionId: execution.execId,
    orderLinkId: execution.orderLinkId,
    symbol: execution.symbol,
    side: execution.side,
    price: execution.execPrice,
    quantity: execution.execQty,
    time: new Date(Number(execution.execTime)).toISOString(),
  };
}

export async function account(environment: TestEnvironment, symbol: string) {
  const client = privateClient(environment);
  const [wallet, spot, linear, positions] = await Promise.all([
    client.getWalletBalance({ accountType: 'UNIFIED' }),
    client.getActiveOrders({ category: 'spot', symbol, limit: 50 }),
    client.getActiveOrders({ category: 'linear', symbol, limit: 50 }),
    client.getPositionInfo({ category: 'linear', symbol }),
  ]);
  const coins: WalletBalanceV5Coin[] = ok(wallet).list.flatMap(
    (entry) => entry.coin,
  );
  return {
    environment,
    balances: coins
      .filter((coin) => Number(coin.walletBalance) !== 0)
      .map((coin) => ({
        coin: coin.coin,
        walletBalance: coin.walletBalance,
        equity: coin.equity,
      })),
    spotOrders: ok(spot)
      .list.filter((order) => !isTerminal(order.orderStatus))
      .map(summarise),
    linearOrders: ok(linear)
      .list.filter((order) => !isTerminal(order.orderStatus))
      .map(summarise),
    positions: ok(positions)
      .list.filter((position) => Number(position.size) !== 0)
      .map((position) => ({
        symbol: position.symbol,
        side: position.side,
        size: position.size,
        averagePrice: position.avgPrice,
        markPrice: position.markPrice,
      })),
  };
}

export async function requestDemoFunds(
  environment: TestEnvironment,
  amount: string,
) {
  if (environment !== 'demo') {
    throw new Error(
      'demo-funds works only with --env demo. Request Testnet funds on the Bybit Testnet website.',
    );
  }
  const value = positive(amount, '--amount');
  if (value > 100_000)
    throw new Error('Request no more than 100000 USDT at a time.');
  ok(
    await privateClient(environment).requestDemoTradingFunds({
      adjustType: 0,
      utaDemoApplyMoney: [{ coin: 'USDT', amountStr: amount }],
    }),
  );
  return { environment, requestedUSDT: amount };
}

function isOrderUpdate(value: unknown): value is WSAccountOrderV5 {
  return (
    record(value) &&
    typeof value.orderId === 'string' &&
    typeof value.orderLinkId === 'string' &&
    typeof value.orderStatus === 'string' &&
    typeof value.price === 'string'
  );
}

function isExecutionUpdate(value: unknown): value is WSExecutionV5 {
  return (
    record(value) &&
    typeof value.execId === 'string' &&
    typeof value.orderLinkId === 'string' &&
    typeof value.execPrice === 'string' &&
    typeof value.execQty === 'string'
  );
}

const quietLogger: DefaultLogger = {
  trace: () => {},
  info: () => {},
  error: () => {
    console.error('Bybit WebSocket connection error.');
  },
};

async function openPrivateStream(
  environment: TestEnvironment,
  category: TestCategory,
  log: (event: unknown) => void,
) {
  const ws = new WebsocketClient(privateOptions(environment), quietLogger);
  const topics = ['order.' + category, 'execution.' + category];
  const orders: WSAccountOrderV5[] = [];
  const executions: WSExecutionV5[] = [];
  let closed = false;
  let reconnected = false;
  let failure: Error | undefined;
  let acknowledge = 0;
  let readyResolve: () => void = () => undefined;
  let readyReject: (error: Error) => void = () => undefined;
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  // Attach a handler immediately in case an event fails before awaiting ready.
  void ready.catch(() => undefined);
  const fail = (error: unknown) => {
    if (closed) return;
    failure = new Error(describeError(error));
    readyReject(failure);
    log({ event: 'private-stream-error', message: failure.message });
  };
  ws.on('update', (message) => {
    if (closed || !('topic' in message) || !Array.isArray(message.data)) return;
    if (message.topic === topics[0]) {
      for (const entry of message.data) {
        if (isOrderUpdate(entry)) {
          const order = entry;
          orders.push(order);
          log({
            event: 'order',
            environment,
            orderLinkId: order.orderLinkId,
            status: order.orderStatus,
            price: order.price,
            filled: order.cumExecQty,
          });
        }
      }
    } else if (message.topic === topics[1]) {
      for (const entry of message.data) {
        if (isExecutionUpdate(entry)) {
          const execution = entry;
          executions.push(execution);
          log({
            event: 'execution',
            environment,
            orderLinkId: execution.orderLinkId,
            price: execution.execPrice,
            quantity: execution.execQty,
          });
        }
      }
    }
  });
  ws.on('response', (response) => {
    if (closed) return;
    if (response.op === 'subscribe') {
      if (response.success) {
        acknowledge += 1;
        if (acknowledge >= expectedCount) readyResolve();
      } else {
        fail(new Error('Bybit rejected the private subscription.'));
      }
    } else if (response.op === 'auth' && response.success === false) {
      fail(new Error('Bybit rejected private WebSocket authentication.'));
    }
  });
  ws.on('exception', fail);
  ws.on('reconnected', () => {
    reconnected = true;
    log({ event: 'reconnected', environment });
  });

  const timer = setTimeout(
    () =>
      fail(
        new Error('Timed out waiting for the private WebSocket subscription.'),
      ),
    10_000,
  );
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    ws.closeAll(true);
  };
  let expectedCount = 1;
  try {
    const promises = ws.subscribeV5(topics, category);
    // All private V5 topics for one category are sent together.
    expectedCount = Math.max(1, promises.length);
    void Promise.all(promises).catch(fail);
    await ready;
    clearTimeout(timer);
  } catch (error) {
    close();
    throw error;
  }
  return {
    orders,
    executions,
    close,
    get needsRecovery() {
      return reconnected || failure !== undefined;
    },
  };
}

type PrivateStream = Awaited<ReturnType<typeof openPrivateStream>>;

async function waitForOrder(
  stream: PrivateStream,
  saved: SavedOrder,
  predicate: (order: WSAccountOrderV5) => boolean,
  timeoutMs = 3000,
): Promise<WSAccountOrderV5 | undefined> {
  const deadline = Date.now() + timeoutMs;
  do {
    const found = [...stream.orders]
      .reverse()
      .find(
        (order) =>
          order.orderLinkId === saved.order.orderLinkId &&
          (predicate(order) || isTerminal(order.orderStatus)),
      );
    if (found) return found;
    if (stream.needsRecovery) return undefined;
    await sleep(100);
  } while (Date.now() < deadline);
  return undefined;
}

export async function submit(
  client: RestClientV5,
  file: string,
  input: PreviewInput,
  report: (event: unknown) => void = console.log,
): Promise<SavedOrder> {
  const prepared = await preview(input);
  const saved: SavedOrder = {
    version: 1,
    environment: input.environment,
    order: prepared.order,
    amendedPrice: prepared.amendedPrice,
    createdAt: new Date().toISOString(),
  };
  await saveNew(file, saved);
  report({
    event: 'saved-before-submit',
    environment: input.environment,
    file,
    orderLinkId: saved.order.orderLinkId,
  });
  try {
    const result = ok(await client.submitOrder(saved.order));
    saved.orderId = result.orderId;
    await saveUpdate(file, saved);
    report({
      event: 'order-acknowledged',
      environment: input.environment,
      orderId: result.orderId,
      orderLinkId: saved.order.orderLinkId,
    });
  } catch (error) {
    throw new Error(
      describeError(error) +
        '. The order may have reached Bybit. Run status or cancel with the same --env and --file; do not resubmit.',
    );
  }
  return saved;
}

export async function amendSaved(
  environment: TestEnvironment,
  file: string,
  client: RestClientV5 = privateClient(environment),
) {
  const saved = await loadOrder(file, environment);
  const current = await findOrder(client, saved);
  if (!current)
    throw new Error('Order not found. Check again before amending.');
  if (isTerminal(current.orderStatus)) {
    return {
      environment,
      message: 'Order is already closed.',
      order: summarise(current),
    };
  }
  const result = ok(
    await client.amendOrder({
      ...identity(saved),
      price: saved.amendedPrice,
    }),
  );
  return { environment, message: 'Amendment acknowledged.', ...result };
}

export async function cancelSaved(
  environment: TestEnvironment,
  file: string,
  client: RestClientV5 = privateClient(environment),
) {
  const saved = await loadOrder(file, environment);
  const current = await findOrder(client, saved);
  if (current && isTerminal(current.orderStatus)) {
    return {
      environment,
      message: 'Order is already closed.',
      order: summarise(current),
    };
  }
  if (!current) {
    // The original submission may still be in flight. Ask Bybit to cancel by
    // the saved client identifier rather than silently assuming it is absent.
    console.error(
      'Order not found yet; requesting cancellation by its saved client identifier.',
    );
  }
  try {
    const result = ok(await client.cancelOrder(identity(saved)));
    return { environment, message: 'Cancellation acknowledged.', ...result };
  } catch (error) {
    const latest = await findOrder(client, saved).catch(() => undefined);
    if (latest && isTerminal(latest.orderStatus)) {
      return {
        environment,
        message: 'Order is closed.',
        order: summarise(latest),
      };
    }
    throw new Error(
      describeError(error) +
        '. Cancellation is unconfirmed. Keep ' +
        file +
        ' and check the order on Bybit.',
    );
  }
}

export async function status(environment: TestEnvironment, file: string) {
  const client = privateClient(environment);
  const saved = await loadOrder(file, environment);
  const found = await findOrder(client, saved);
  const executions = ok(
    await client.getExecutionList({ ...identity(saved), limit: 100 }),
  ).list.filter(
    (execution) => execution.orderLinkId === saved.order.orderLinkId,
  );
  return {
    environment,
    orderLinkId: saved.order.orderLinkId,
    order: found ? summarise(found) : null,
    executions: executions.map(executionSummary),
    ...(found
      ? {}
      : {
          message:
            'No matching order found yet. Check Bybit before starting another test; retain this file.',
        }),
  };
}

export async function cycle(file: string, input: PreviewInput) {
  const client = privateClient(input.environment);
  const log = (event: unknown) => console.error(JSON.stringify(event));
  const stream = await openPrivateStream(
    input.environment,
    input.category,
    log,
  );
  if (existsSync(file)) {
    stream.close();
    throw new Error(
      file +
        ' already exists. Check that order with status or use a new --file.',
    );
  }
  let saved: SavedOrder | undefined;
  let created = false;
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let result: unknown;
  let testError: unknown;
  let cleanupError: unknown;
  try {
    saved = await submit(client, file, input, (event) => {
      if (record(event) && event.event === 'saved-before-submit') {
        created = true;
      }
      log(event);
    });
    const opened = await waitForOrder(
      stream,
      saved,
      (order) =>
        order.orderStatus === 'New' || order.orderStatus === 'PartiallyFilled',
    );
    if (!interrupted && (!opened || !isTerminal(opened.orderStatus))) {
      ok(
        await client.amendOrder({
          ...identity(saved),
          price: saved.amendedPrice,
        }),
      );
      const amendedPrice = saved.amendedPrice;
      await waitForOrder(
        stream,
        saved,
        (order) => decimal(order.price) === decimal(amendedPrice),
      );
    }
  } catch (error) {
    testError = error;
  } finally {
    // A submission can time out after Bybit accepts the order.
    if (!saved && created) {
      try {
        saved = await loadOrder(file, input.environment);
      } catch (error) {
        cleanupError = error;
      }
    }
    if (saved) {
      try {
        // Always cancel this cycle's order by its own client identifier.
        try {
          ok(await client.cancelOrder(identity(saved)));
        } catch (error) {
          const latest = await findOrder(client, saved);
          if (!latest || !isTerminal(latest.orderStatus)) throw error;
        }
        await waitForOrder(stream, saved, (order) =>
          isTerminal(order.orderStatus),
        );
        result = await status(input.environment, file);
        const final = result as Awaited<ReturnType<typeof status>>;
        if (!final.order || !isTerminal(final.order.status)) {
          throw new Error(
            'Final cancellation is unconfirmed. Check the saved order.',
          );
        }
      } catch (error) {
        cleanupError = error;
      }
    }
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    stream.close();
  }
  const errors = [testError, cleanupError].filter(
    (error) => error !== undefined,
  );
  if (errors.length) {
    throw new Error(
      errors.map(describeError).join(' ') +
        ' Saved file: ' +
        file +
        '. Use status and cancel with the same environment.',
    );
  }
  return { interrupted, result };
}

export async function history(
  environment: TestEnvironment,
  category: TestCategory,
  symbol: string,
) {
  const client = privateClient(environment);
  const [orders, executions] = await Promise.all([
    client.getHistoricOrders({ category, symbol, limit: 20 }),
    client.getExecutionList({ category, symbol, limit: 20 }),
  ]);
  return {
    environment,
    category,
    symbol,
    orders: ok(orders).list.map(summarise),
    executions: ok(executions).list.map(executionSummary),
  };
}

export async function stream(
  environment: TestEnvironment,
  category: TestCategory,
  symbol: string,
  seconds: number,
  includePrivate: boolean,
) {
  const ws = new WebsocketClient(environmentFlags(environment), quietLogger);
  let privateStream: PrivateStream | undefined;
  let count = 0;
  let ticker: Partial<
    Pick<WSTickerV5, 'lastPrice' | 'bid1Price' | 'ask1Price'>
  > = {};
  let finished = false;
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolveDone) => {
    finish = resolveDone;
  });
  let failure: unknown;
  let publicReconnected = false;
  const fail = (error: unknown) => {
    failure = error;
    finish();
  };
  const timer = setTimeout(() => finish(), seconds * 1000);
  process.once('SIGINT', finish);
  process.once('SIGTERM', finish);
  ws.on('update', (message) => {
    if (
      finished ||
      !('topic' in message) ||
      message.topic !== 'tickers.' + symbol
    ) {
      return;
    }
    const values: unknown[] = Array.isArray(message.data)
      ? message.data
      : [message.data];
    for (const value of values) {
      if (!record(value)) continue;
      const previous = JSON.stringify(ticker);
      for (const field of ['lastPrice', 'bid1Price', 'ask1Price'] as const) {
        const next = value[field];
        if (typeof next === 'string') ticker[field] = next;
      }
      if (JSON.stringify(ticker) === previous) continue;
      count += 1;
      console.log(
        JSON.stringify({
          event: 'ticker',
          environment,
          category,
          symbol,
          ...ticker,
        }),
      );
    }
  });
  ws.on('exception', fail);
  ws.on('response', (response) => {
    if (response.op === 'subscribe' && !response.success) {
      fail(new Error('Bybit rejected the public subscription.'));
    }
  });
  ws.on('reconnected', () => {
    publicReconnected = true;
    console.error(
      JSON.stringify({ event: 'public-stream-reconnected', environment }),
    );
  });
  try {
    if (includePrivate) {
      privateStream = await openPrivateStream(
        environment,
        category,
        (event) => {
          console.log(JSON.stringify(event));
        },
      );
      console.log(
        JSON.stringify({
          event: 'account',
          ...(await account(environment, symbol)),
        }),
      );
    }
    if (!finished) {
      void Promise.all(ws.subscribeV5('tickers.' + symbol, category)).catch(
        fail,
      );
      await done;
    }
    if (publicReconnected) {
      const data = await market(environment, category, symbol);
      console.log(
        JSON.stringify({
          event: 'rest-snapshot',
          environment,
          lastPrice: data.ticker.lastPrice,
        }),
      );
    }
    if (privateStream?.needsRecovery) {
      console.log(
        JSON.stringify({
          event: 'recovered-account',
          ...(await account(environment, symbol)),
        }),
      );
    }
  } finally {
    finished = true;
    clearTimeout(timer);
    process.removeListener('SIGINT', finish);
    process.removeListener('SIGTERM', finish);
    ws.closeAll(true);
    privateStream?.close();
  }
  if (failure !== undefined) throw failure;
  if (count === 0) throw new Error('No public ticker updates arrived.');
  console.error(
    JSON.stringify({
      event: 'stream-closed',
      environment,
      tickerUpdates: count,
    }),
  );
}

async function clock(environment: TestEnvironment) {
  const start = Date.now();
  const time = ok(await publicClient(environment).getServerTime());
  const end = Date.now();
  const server = Number(time.timeNano) / 1_000_000;
  return {
    environment,
    serverTime: new Date(server).toISOString(),
    roundTripMs: end - start,
    differenceMs: Math.round(server - (start + end) / 2),
  };
}

const usage = `Usage: node bybit-testnet.mts <command> [--env testnet|demo] [--category spot|linear] [--symbol BTCUSDT]

Public commands:
  compare                 Compare Testnet, Demo Trading and Mainnet
  snapshot                Read a ticker, order book, trading rules and candles
  preview                 Calculate a test order without sending it (default)
  stream [--private]      Stream prices, and optionally account updates
  clock                   Compare the local and exchange clocks

Commands requiring credentials for the selected environment:
  account                 Read balances, open orders and linear positions
  demo-funds              Request simulated USDT (demo only)
  place --send            Place a post-only limit order and leave it open
  cycle --send            Place, amend and cancel one post-only limit order
  amend --send            Amend the saved order
  cancel --send           Cancel the saved order
  status                  Look up the saved order and its executions
  history                 Read recent orders and executions

Options:
  --file <path>           Saved order file (default: bybit-<env>-<category>-order.json)
  --value <amount>        Approximate order value in the quote coin (default: 60)
  --offset <percent>      Distance below the best bid (default: 0.2)
  --seconds <seconds>     Stream duration (default: 15)
  --amount <USDT>         Demo funds to request (default: 1000)`;

export function defaultFile(
  environment: TestEnvironment,
  category: TestCategory,
): string {
  return 'bybit-' + environment + '-' + category + '-order.json';
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      env: { type: 'string', default: 'testnet' },
      category: { type: 'string', default: 'spot' },
      symbol: { type: 'string', default: 'BTCUSDT' },
      file: { type: 'string' },
      value: { type: 'string', default: '60' },
      offset: { type: 'string', default: '0.2' },
      seconds: { type: 'string', default: '15' },
      amount: { type: 'string', default: '1000' },
      send: { type: 'boolean', default: false },
      private: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const command = positionals[0] ?? 'preview';
  const environment = parseEnvironment(values.env);
  const category = parseCategory(values.category);
  const symbol = values.symbol.toUpperCase();
  if (!/^[A-Z0-9]+$/.test(symbol)) throw new Error('Invalid symbol.');
  const file = values.file ?? defaultFile(environment, category);
  const input: PreviewInput = {
    environment,
    category,
    symbol,
    value: positive(values.value, '--value'),
    offsetPercent: positive(values.offset, '--offset'),
  };

  switch (command) {
    case 'compare': {
      const rows = await compare(symbol);
      console.table(rows);
      if (rows.some((row) => 'error' in row)) process.exitCode = 1;
      return;
    }
    case 'snapshot':
      print(await market(environment, category, symbol));
      return;
    case 'clock':
      print(await clock(environment));
      return;
    case 'preview':
      print(await preview(input));
      return;
    case 'stream': {
      const seconds = positive(values.seconds, '--seconds');
      if (seconds > 3600) throw new Error('--seconds must be at most 3600.');
      await stream(environment, category, symbol, seconds, values.private);
      return;
    }
    case 'account':
      print(await account(environment, symbol));
      return;
    case 'history':
      print(await history(environment, category, symbol));
      return;
    case 'status':
      print(await status(environment, file));
      return;
    case 'place':
      if (!values.send) print(await preview(input));
      else print(await submit(privateClient(environment), file, input));
      return;
    case 'cycle':
      if (!values.send) print(await preview(input));
      else print(await cycle(file, input));
      return;
    case 'amend':
    case 'cancel':
      if (!values.send) {
        print({
          message: 'Preview only. Add --send to ' + command + ' this order.',
          ...(await loadOrder(file, environment)),
        });
      } else if (command === 'amend') {
        print(await amendSaved(environment, file));
      } else {
        print(await cancelSaved(environment, file));
      }
      return;
    case 'demo-funds':
      if (environment !== 'demo')
        throw new Error('demo-funds requires --env demo.');
      if (!values.send) {
        print({
          message: 'Preview only. Add --send to request demo funds.',
          environment,
          requestedUSDT: String(positive(values.amount, '--amount')),
        });
      } else {
        print(await requestDemoFunds(environment, values.amount));
      }
      return;
    default:
      throw new Error(usage);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(describeError(error));
    process.exitCode = 1;
  });
}
