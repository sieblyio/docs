import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import {
  SpotClient,
  type APISuccessResponse,
  type HFMarginTransactionRecord,
  type MarginAccountDetail,
  type MarginBorrowV3Request,
  type MarginHistoryV3Request,
  type MarginRepayV3Request,
  type SubmitHFMarginOrderRequest,
  type SymbolInfo,
} from 'kucoin-api';

type Options = ReturnType<typeof argumentsFor>;

function argumentsFor(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      symbol: { type: 'string', default: 'BTC-USDT' },
      currency: { type: 'string' },
      currencies: { type: 'string', default: 'BTC,ETH,USDT' },
      mode: { type: 'string', default: 'cross' },
      side: { type: 'string' },
      type: { type: 'string', default: 'limit' },
      price: { type: 'string' },
      size: { type: 'string' },
      amount: { type: 'string' },
      funds: { type: 'string' },
      leverage: { type: 'string' },
      'client-id': { type: 'string' },
      'auto-borrow': { type: 'boolean', default: false },
      'auto-repay': { type: 'boolean', default: false },
      'post-only': { type: 'boolean', default: false },
      'max-value': { type: 'string', default: '100' },
      validate: { type: 'boolean', default: false },
      execute: { type: 'boolean', default: false },
      days: { type: 'string', default: '7' },
      pages: { type: 'string', default: '5' },
      kind: { type: 'string', default: 'borrow' },
      csv: { type: 'string' },
      port: { type: 'string', default: '8788' },
      seconds: { type: 'string' },
      interval: { type: 'string', default: '30' },
      all: { type: 'boolean', default: false },
    },
  });
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name + '.');
  return value;
}

function positive(value: string | undefined, name: string): number {
  const text = required(value, name);
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return n;
}

function integer(value: string, name: string, max: number): number {
  const n = positive(value, '--' + name);
  if (!Number.isInteger(n) || n > max) {
    throw new Error('--' + name + ' must be an integer from 1 to ' + max + '.');
  }
  return n;
}

function data<T>(response: APISuccessResponse<T>): T {
  if (response.code !== '200000') {
    throw new Error('KuCoin returned code ' + String(response.code) + '.');
  }
  return response.data;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createClients(): {
  publicClient: SpotClient;
  privateClient?: SpotClient;
} {
  const region = process.env.KUCOIN_API_REGION || 'global';
  if (region !== 'global' && region !== 'EU' && region !== 'AU') {
    throw new Error('KUCOIN_API_REGION must be global, EU or AU.');
  }
  const apiKey = process.env.KUCOIN_API_KEY;
  const apiSecret = process.env.KUCOIN_API_SECRET;
  const apiPassphrase = process.env.KUCOIN_API_PASSPHRASE;
  const publicClient = new SpotClient(
    { apiRegion: region },
    { timeout: 10000 },
  );
  const count = [apiKey, apiSecret, apiPassphrase].filter(Boolean).length;
  if (count === 0) return { publicClient };
  if (!apiKey || !apiSecret || !apiPassphrase) {
    throw new Error(
      'Set KUCOIN_API_KEY, KUCOIN_API_SECRET and KUCOIN_API_PASSPHRASE together.',
    );
  }
  return {
    publicClient,
    privateClient: new SpotClient(
      { apiKey, apiSecret, apiPassphrase, apiRegion: region },
      { timeout: 10000 },
    ),
  };
}

function decimalParts(value: string): { n: bigint; scale: number } {
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error('Unsupported decimal value: ' + value);
  }
  const [whole = '0', fraction = ''] = value.split('.');
  return { n: BigInt(whole + fraction), scale: fraction.length };
}

function aligned(value: string, increment: string): boolean {
  const a = decimalParts(value);
  const b = decimalParts(increment);
  const scale = Math.max(a.scale, b.scale);
  const av = a.n * 10n ** BigInt(scale - a.scale);
  const bv = b.n * 10n ** BigInt(scale - b.scale);
  if (bv === 0n) throw new Error('KuCoin returned a zero increment.');
  return av % bv === 0n;
}

// #region markets
export async function readMarkets(
  client: SpotClient,
  symbols: string[],
  all = false,
): Promise<Record<string, unknown>> {
  const [symbolResponse, markResponse, tickerResponse, configResponse] =
    await Promise.all([
      client.getSymbols(),
      client.getMarginMarkPrices(),
      client.getTickers(),
      client.getMarginConfigInfo(),
    ]);
  const marks = new Map(data(markResponse).map((m) => [m.symbol, m]));
  const tickers = new Map(
    data(tickerResponse).ticker.map((t) => [t.symbol, t]),
  );
  const config = data(configResponse);
  const rows = data(symbolResponse)
    .filter((s) => s.isMarginEnabled && s.enableTrading)
    .filter((s) => all || symbols.includes(s.symbol))
    .map((s) => {
      const mark = marks.get(s.symbol);
      return {
        symbol: s.symbol,
        baseCurrency: s.baseCurrency,
        quoteCurrency: s.quoteCurrency,
        lastPrice: tickers.get(s.symbol)?.last || null,
        markPrice: mark?.value ?? null,
        markTime: mark ? new Date(mark.timePoint).toISOString() : null,
        baseIncrement: s.baseIncrement,
        priceIncrement: s.priceIncrement,
        baseMinSize: s.baseMinSize,
        minFunds: s.minFunds,
      };
    });
  return {
    crossMargin: {
      maxLeverage: config.maxLeverage,
      warningDebtRatio: config.warningDebtRatio,
      liquidationDebtRatio: config.liqDebtRatio,
      currencies: config.currencyList,
    },
    pairs: rows,
  };
}

async function readLending(
  client: SpotClient,
  currencies: string[],
): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const currency of currencies) {
    const [collateral, inventory] = await Promise.all([
      client.getMarginCollateralRatio({ currencyList: currency }),
      client.getMarketAvailableInventory({ currency }),
    ]);
    rows.push({
      currency,
      exchangeBorrowableAmount:
        data(inventory).find((item) => item.currency === currency)
          ?.borrowableAmount ?? null,
      collateralTiers: data(collateral)
        .filter((group) => group.currencyList.includes(currency))
        .flatMap((group) => group.items),
    });
  }
  return rows;
}
// #endregion markets

// #region accounts
interface DebtAccount {
  mode: 'cross' | 'isolated';
  symbol: string | null;
  debtRatio: number;
  status: string;
  warningDebtRatio: number | null;
  liquidationDebtRatio: number | null;
  warning: boolean;
  assets: Pick<
    MarginAccountDetail,
    | 'currency'
    | 'total'
    | 'available'
    | 'hold'
    | 'liability'
    | 'liabilityPrincipal'
    | 'liabilityInterest'
    | 'maxBorrowSize'
    | 'borrowEnabled'
  >[];
}

function assetRows(
  assets: MarginAccountDetail[],
  all: boolean,
): DebtAccount['assets'] {
  return assets
    .filter((a) => all || Number(a.total) !== 0 || Number(a.liability) !== 0)
    .map((a) => ({
      currency: a.currency,
      total: a.total,
      available: a.available,
      hold: a.hold,
      liability: a.liability,
      liabilityPrincipal: a.liabilityPrincipal,
      liabilityInterest: a.liabilityInterest,
      maxBorrowSize: a.maxBorrowSize,
      borrowEnabled: a.borrowEnabled,
    }));
}

function finite(value: string, name: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('KuCoin returned an invalid ' + name + '.');
  }
  return n;
}

export async function readAccounts(
  privateClient: SpotClient,
  publicClient: SpotClient,
  mode: 'cross' | 'isolated',
  symbol: string,
  all = false,
): Promise<DebtAccount[]> {
  if (mode === 'cross') {
    const [accountResponse, configResponse] = await Promise.all([
      privateClient.getMarginBalance({
        quoteCurrency: 'USDT',
        queryType: 'MARGIN',
      }),
      publicClient.getMarginConfigInfo(),
    ]);
    const account = data(accountResponse);
    const config = data(configResponse);
    const debtRatio = finite(account.debtRatio, 'debt ratio');
    const warningDebtRatio = finite(
      config.warningDebtRatio,
      'warning debt ratio',
    );
    return [
      {
        mode,
        symbol: null,
        debtRatio,
        status: account.status,
        warningDebtRatio,
        liquidationDebtRatio: finite(
          config.liqDebtRatio,
          'liquidation debt ratio',
        ),
        warning:
          debtRatio >= warningDebtRatio ||
          account.status === 'LIQUIDATION' ||
          account.status === 'BANKRUPTCY',
        assets: assetRows(account.accounts, all),
      },
    ];
  }
  const response = data(
    await privateClient.getIsolatedMarginBalance({
      symbol,
      quoteCurrency: 'USDT',
      queryType: 'ISOLATED',
    }),
  );
  return response.flatMap((account) =>
    account.assets.map((pair) => ({
      mode,
      symbol: pair.symbol,
      debtRatio: finite(pair.debtRatio, 'debt ratio'),
      status: pair.status,
      warningDebtRatio: null,
      liquidationDebtRatio: null,
      warning: pair.status === 'LIQUIDATION' || pair.status === 'BANKRUPTCY',
      assets: assetRows([pair.baseAsset, pair.quoteAsset], all),
    })),
  );
}
// #endregion accounts

// #region orders
export function buildOrder(
  v: Options['values'],
  market: SymbolInfo,
  referencePrice: number,
): SubmitHFMarginOrderRequest {
  if (!market.isMarginEnabled || !market.enableTrading) {
    throw new Error(market.symbol + ' is not enabled for margin trading.');
  }
  const side = v.side;
  if (side !== 'buy' && side !== 'sell')
    throw new Error('--side must be buy or sell.');
  if (v.type !== 'limit' && v.type !== 'market') {
    throw new Error('--type must be limit or market.');
  }
  if (v['auto-borrow'] && v['auto-repay']) {
    throw new Error('Choose either --auto-borrow or --auto-repay.');
  }
  const clientOid = v['client-id'] ?? randomUUID().replaceAll('-', '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(clientOid)) {
    throw new Error(
      '--client-id must contain 1 to 40 letters, digits, underscores or hyphens.',
    );
  }
  const order: SubmitHFMarginOrderRequest = {
    clientOid,
    symbol: market.symbol,
    side,
    type: v.type,
    isIsolated: v.mode === 'isolated',
    autoBorrow: v['auto-borrow'],
    autoRepay: v['auto-repay'],
  };
  let value: number;
  if (v.type === 'market' && side === 'buy') {
    if (v.size || v.price)
      throw new Error(
        'For a market buy, use --funds instead of --size or --price.',
      );
    value = positive(v.funds, '--funds');
    if (value < Number(market.minFunds)) {
      throw new Error(
        'The order is below the minimum funds of ' + market.minFunds + '.',
      );
    }
    if (!aligned(required(v.funds, '--funds'), market.quoteIncrement)) {
      throw new Error(
        '--funds must be a multiple of ' + market.quoteIncrement + '.',
      );
    }
    order.funds = required(v.funds, '--funds');
  } else {
    if (v.funds) throw new Error('--funds is only supported for market buys.');
    const size = positive(v.size, '--size');
    order.size = required(v.size, '--size');
    if (
      size < Number(market.baseMinSize) ||
      size > Number(market.baseMaxSize)
    ) {
      throw new Error(
        '--size must be between ' +
          market.baseMinSize +
          ' and ' +
          market.baseMaxSize +
          '.',
      );
    }
    if (!aligned(order.size, market.baseIncrement)) {
      throw new Error(
        '--size must be a multiple of ' + market.baseIncrement + '.',
      );
    }
    let price = referencePrice;
    if (v.type === 'limit') {
      price = positive(v.price, '--price');
      order.price = required(v.price, '--price');
      if (!aligned(order.price, market.priceIncrement)) {
        throw new Error(
          '--price must be a multiple of ' + market.priceIncrement + '.',
        );
      }
      order.timeInForce = 'GTC';
      if (v['post-only']) order.postOnly = true;
    } else if (v.price) {
      throw new Error('Do not use --price with a market order.');
    }
    // Use the higher reference value for a market sell because its fill can differ.
    value = size * (v.type === 'market' ? referencePrice : price);
    if (value < Number(market.minFunds)) {
      throw new Error(
        'The order is below the minimum funds of ' + market.minFunds + '.',
      );
    }
  }
  if (v.type === 'market' && v['post-only']) {
    throw new Error('--post-only requires a limit order.');
  }
  const maxValue = positive(v['max-value'], '--max-value');
  if (!Number.isFinite(value) || value <= 0 || value > maxValue) {
    throw new Error(
      'Order value exceeds --max-value ' +
        maxValue +
        ' ' +
        market.quoteCurrency +
        '.',
    );
  }
  return order;
}
// #endregion orders

type CsvValue = string | number | boolean | null;
function toCsv(rows: Record<string, CsvValue>[]): string {
  const first = rows[0];
  if (!first) return '';
  const keys = Object.keys(first);
  const cell = (v: CsvValue | undefined): string => {
    let text = v === null || v === undefined ? '' : String(v);
    if (/^[=+@-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text))
      text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      keys.join(','),
      ...rows.map((row) => keys.map((key) => cell(row[key])).join(',')),
    ].join('\n') + '\n'
  );
}

function showTable(rows: Record<string, CsvValue>[], output?: string): void {
  print(rows);
  if (output) {
    writeFileSync(output, toCsv(rows), { flag: 'wx', mode: 0o600 });
    console.log('Saved ' + rows.length + ' rows to ' + output);
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function main(
  args = process.argv.slice(2),
  clients = createClients(),
): Promise<void> {
  const parsed = argumentsFor(args);
  const v = parsed.values;
  const command = parsed.positionals[0] ?? 'markets';
  if (parsed.positionals.length > 1) throw new Error('Specify one command.');
  const commands = [
    'markets',
    'lending',
    'account',
    'rates',
    'isolated-markets',
    'order',
    'orders',
    'lookup',
    'cancel',
    'fills',
    'borrow',
    'repay',
    'history',
    'leverage',
    'monitor',
  ];
  if (!commands.includes(command))
    throw new Error('Unknown command. Use: ' + commands.join(', ') + '.');
  if (v.mode !== 'cross' && v.mode !== 'isolated') {
    throw new Error('--mode must be cross or isolated.');
  }
  const mode = v.mode;
  const isolated = mode === 'isolated';
  const symbol = v.symbol.toUpperCase();
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(symbol))
    throw new Error('--symbol must look like BTC-USDT.');
  const tradeType = isolated ? 'MARGIN_ISOLATED_TRADE' : 'MARGIN_TRADE';
  const scope = { isIsolated: isolated, ...(isolated ? { symbol } : {}) };
  const changing = ['order', 'cancel', 'borrow', 'repay', 'leverage'].includes(
    command,
  );
  if (v.execute && !changing)
    throw new Error(
      '--execute is only used with commands that change the account.',
    );
  if (v.validate && command !== 'order')
    throw new Error('--validate is only used with order.');
  if (v.validate && v.execute)
    throw new Error('Choose either --validate or --execute.');

  const pub = clients.publicClient;
  const priv = (): SpotClient => {
    if (!clients.privateClient) {
      throw new Error(
        'This command needs KUCOIN_API_KEY, KUCOIN_API_SECRET and KUCOIN_API_PASSPHRASE.',
      );
    }
    return clients.privateClient;
  };

  if (command === 'markets') {
    print(
      await readMarkets(
        pub,
        symbol === 'BTC-USDT' && !args.includes('--symbol')
          ? ['BTC-USDT', 'ETH-USDT']
          : [symbol],
        v.all,
      ),
    );
    return;
  }
  if (command === 'lending') {
    const currencies = [
      ...new Set(
        v.currencies
          .toUpperCase()
          .split(',')
          .map((c) => c.trim()),
      ),
    ];
    if (
      currencies.length > 20 ||
      currencies.some((c) => !/^[A-Z0-9]+$/.test(c))
    ) {
      throw new Error('Use 1 to 20 comma-separated currency codes.');
    }
    print(await readLending(pub, currencies));
    return;
  }
  if (command === 'account') {
    print(await readAccounts(priv(), pub, mode, symbol, v.all));
    return;
  }
  if (command === 'isolated-markets') {
    print(
      data(await priv().getIsolatedMarginSymbolsConfig()).filter(
        (m) => v.all || m.symbol === symbol,
      ),
    );
    return;
  }
  // #region borrowing-rates
  if (command === 'rates') {
    const currency = required(v.currency, '--currency').toUpperCase();
    const rates = data(await priv().getBorrowInterestRate({ currency }));
    const rate = rates.items.find((item) => item.currency === currency);
    if (!rate)
      throw new Error(
        'KuCoin returned no borrowing rate for ' + currency + '.',
      );
    const amount =
      v.amount === undefined ? null : positive(v.amount, '--amount');
    const days = integer(v.days, 'days', 365);
    print({
      ...rate,
      vipLevel: rates.vipLevel,
      estimatedInterest:
        amount === null
          ? null
          : amount *
            finite(rate.hourlyBorrowRate, 'hourly borrowing rate') *
            24 *
            days,
      amount,
      days,
    });
    return;
  }
  // #endregion borrowing-rates

  if (command === 'orders') {
    print(
      data(await priv().getHFActiveMarginOrders({ symbol, tradeType })).map(
        (o) => ({
          id: o.id,
          clientOid: o.clientOid,
          symbol: o.symbol,
          side: o.side,
          type: o.type,
          price: o.price,
          size: o.size,
          dealSize: o.dealSize,
          remainSize: o.remainSize,
          tradeType: o.tradeType,
        }),
      ),
    );
    return;
  }
  if (command === 'lookup' || command === 'cancel') {
    const clientOid = required(v['client-id'], '--client-id');
    const client = priv();
    const found = data(
      await client.getHFMarginOrderByClientOid({ clientOid, symbol }),
    );
    if (found.tradeType !== tradeType) {
      throw new Error(
        'The order belongs to ' +
          found.tradeType +
          ', not the selected margin mode.',
      );
    }
    const summary = {
      id: found.id,
      clientOid: found.clientOid,
      symbol: found.symbol,
      side: found.side,
      price: found.price,
      size: found.size,
      dealSize: found.dealSize,
      active: found.active,
      tradeType: found.tradeType,
    };
    if (command === 'lookup') {
      print(summary);
    } else if (!found.active) {
      print({ result: 'Order is no longer active.', order: summary });
    } else if (!v.execute) {
      print({
        result: 'Preview only. Add --execute to cancel.',
        order: summary,
      });
    } else {
      print(
        data(
          await client.cancelHFMarginOrderByClientOid({ clientOid, symbol }),
        ),
      );
    }
    return;
  }

  // #region history
  if (command === 'fills' || command === 'history') {
    const client = priv();
    const days = integer(v.days, 'days', 7);
    const pages = integer(v.pages, 'pages', 100);
    const endTime = Date.now();
    const startTime = endTime - days * 86_400_000;
    const rows: Record<string, CsvValue>[] = [];
    let complete = false;
    if (command === 'fills') {
      let lastId: number | undefined;
      const seen = new Set<number>();
      for (let page = 1; page <= pages; page += 1) {
        const result = data(
          await client.getHFMarginFills({
            symbol,
            tradeType,
            startAt: startTime,
            endAt: endTime,
            limit: 100,
            ...(lastId === undefined ? {} : { lastId }),
          }),
        );
        for (const fill of result.items) {
          if (seen.has(fill.id)) continue;
          seen.add(fill.id);
          const row: Record<string, CsvValue> = fillRow(fill);
          rows.push(row);
        }
        if (result.items.length < 100) {
          complete = true;
          break;
        }
        if (
          !Number.isFinite(result.lastId) ||
          result.lastId <= 0 ||
          result.lastId === lastId
        ) {
          throw new Error('KuCoin did not return a new fill cursor.');
        }
        lastId = result.lastId;
      }
    } else {
      const currency = required(v.currency, '--currency').toUpperCase();
      if (!['borrow', 'repay', 'interest'].includes(v.kind)) {
        throw new Error('--kind must be borrow, repay or interest.');
      }
      for (let page = 1; page <= pages; page += 1) {
        const query: MarginHistoryV3Request = {
          currency,
          ...scope,
          startTime,
          endTime,
          currentPage: page,
          pageSize: 50,
        };
        let totalPage: number;
        if (v.kind === 'borrow') {
          const result = data(await client.getMarginBorrowHistoryV3(query));
          const p = result[0];
          if (!p) {
            complete = true;
            break;
          }
          for (const r of p.items)
            rows.push({
              time: new Date(r.createdTime).toISOString(),
              kind: 'borrow',
              orderNo: r.orderNo,
              currency: r.currency,
              size: r.size,
              actualSize: r.actualSize,
              status: r.status,
            });
          totalPage = p.totalPage;
        } else if (v.kind === 'repay') {
          const result = data(await client.getMarginRepayHistoryV3(query));
          const p = result[0];
          if (!p) {
            complete = true;
            break;
          }
          for (const r of p.items)
            rows.push({
              time: new Date(r.createdTime).toISOString(),
              kind: 'repay',
              orderNo: r.orderNo,
              currency: r.currency,
              size: r.size,
              principal: r.principal,
              interest: r.interest,
              status: r.status,
            });
          totalPage = p.totalPage;
        } else {
          const p = data(
            await client.getMarginInterestRecordsV3({
              currency,
              ...scope,
              startTime,
              endTime,
              currentPage: page,
              pageSize: 50,
            }),
          );
          for (const r of p.items)
            rows.push({
              time: new Date(r.createdTime).toISOString(),
              kind: 'interest',
              currency: r.currency,
              interest: r.interestAmount,
              dailyRate: r.dayRatio,
            });
          totalPage = p.totalPage;
        }
        if (page >= totalPage) {
          complete = true;
          break;
        }
      }
    }
    showTable(rows, v.csv);
    if (!complete)
      console.error(
        'Reached the page limit. Increase --pages or reduce --days to retrieve the remaining records.',
      );
    return;
  }
  // #endregion history

  if (command === 'order') {
    const markets = data(await pub.getSymbols());
    const market = markets.find((m) => m.symbol === symbol);
    if (!market) throw new Error('Unknown KuCoin symbol: ' + symbol);
    const isolatedMarket =
      isolated && clients.privateClient
        ? data(
            await clients.privateClient.getIsolatedMarginSymbolsConfig(),
          ).find((m) => m.symbol === symbol)
        : undefined;
    if (isolated && clients.privateClient && !isolatedMarket?.tradeEnable) {
      throw new Error(symbol + ' is not enabled for isolated margin trading.');
    }
    if (isolated && !clients.privateClient && v.execute) priv();
    let referencePrice = 0;
    if (v.type === 'market' && v.side === 'sell') {
      referencePrice = positive(
        data(await pub.getTicker({ symbol })).price,
        'ticker price',
      );
    }
    // Isolated-only pairs may not have cross margin enabled; retain the trading flag.
    const rules: SymbolInfo = isolatedMarket
      ? { ...market, isMarginEnabled: isolatedMarket.tradeEnable }
      : market;
    const order = buildOrder(v, rules, referencePrice);
    if (v.validate) {
      const result = await priv().submitHFMarginOrderTest(order);
      print({
        result: 'Validation request completed. No order was placed.',
        order,
        response: validationId(result),
      });
      return;
    }
    if (!v.execute) {
      print({
        result: 'Preview only. Add --execute to send this order.',
        order,
      });
      return;
    }
    const client = priv();
    console.log('Sending order with client ID ' + order.clientOid);
    try {
      const result = data(await client.submitHFMarginOrder(order));
      print({
        orderId: result.orderId,
        clientOid: result.clientOid,
        borrowSize: result.borrowSize,
        loanApplyId: result.loanApplyId,
      });
    } catch (error) {
      throw new Error(
        'Order request failed: ' +
          errorText(error) +
          '. Check it with lookup --client-id ' +
          order.clientOid +
          ' --symbol ' +
          symbol +
          ' --mode ' +
          mode +
          ' before sending another order.',
      );
    }
    return;
  }

  // #region borrow-repay
  if (command === 'borrow' || command === 'repay') {
    const currency = required(v.currency, '--currency').toUpperCase();
    const size = positive(v.amount, '--amount');
    if (isolated && !symbol.split('-').includes(currency)) {
      throw new Error(
        currency + ' is not part of the isolated pair ' + symbol + '.',
      );
    }
    if (command === 'borrow') {
      const request: MarginBorrowV3Request = {
        currency,
        size,
        ...scope,
        timeInForce: 'FOK',
        isHf: true,
      };
      if (!v.execute) {
        print({ result: 'Preview only. Add --execute to borrow.', request });
        return;
      }
      const client = priv();
      const accounts = await readAccounts(client, pub, mode, symbol, true);
      const asset = accounts
        .flatMap((a) => a.assets)
        .find((a) => a.currency === currency);
      if (!asset)
        throw new Error(
          'No margin account entry was returned for ' + currency + '.',
        );
      if (!asset.borrowEnabled)
        throw new Error(
          'Borrowing ' + currency + ' is not enabled for this account.',
        );
      if (size > finite(asset.maxBorrowSize, 'maximum borrowing amount')) {
        throw new Error(
          'Requested amount exceeds the account borrowing limit of ' +
            asset.maxBorrowSize +
            ' ' +
            currency +
            '.',
        );
      }
      if (accounts.some((a) => a.warning))
        throw new Error('The margin account has a debt warning.');
      print(data(await client.marginBorrowV3(request)));
      return;
    }
    const request: MarginRepayV3Request = {
      currency,
      size,
      ...scope,
      isHf: true,
    };
    if (!v.execute) {
      print({ result: 'Preview only. Add --execute to repay.', request });
      return;
    }
    const client = priv();
    const accounts = await readAccounts(client, pub, mode, symbol, true);
    const asset = accounts
      .flatMap((a) => a.assets)
      .find((a) => a.currency === currency);
    if (!asset)
      throw new Error(
        'No margin account entry was returned for ' + currency + '.',
      );
    if (size > finite(asset.available, 'available balance')) {
      throw new Error(
        'The available ' +
          currency +
          ' balance is insufficient for this repayment.',
      );
    }
    if (finite(asset.liability, 'liability') <= 0) {
      throw new Error('There is no outstanding ' + currency + ' liability.');
    }
    print(data(await client.marginRepayV3(request)));
    return;
  }
  // #endregion borrow-repay

  if (command === 'leverage') {
    const leverage = positive(v.leverage, '--leverage');
    if (leverage < 1) throw new Error('--leverage must be at least 1.');
    let maximum: number;
    if (isolated) {
      const pair = data(await priv().getIsolatedMarginSymbolsConfig()).find(
        (m) => m.symbol === symbol,
      );
      if (!pair) throw new Error('Unknown isolated margin pair: ' + symbol);
      maximum = pair.maxLeverage;
    } else {
      maximum = data(await pub.getMarginConfigInfo()).maxLeverage;
    }
    if (leverage > maximum)
      throw new Error('Maximum leverage is ' + maximum + '.');
    const request = { leverage: required(v.leverage, '--leverage'), ...scope };
    if (!v.execute) {
      print({
        result: 'Preview only. Add --execute to change leverage.',
        request,
      });
      return;
    }
    print(await priv().updateMarginLeverageV3(request));
    return;
  }

  if (command === 'monitor') {
    const client = priv();
    const port = integer(v.port, 'port', 65535);
    const interval = integer(v.interval, 'interval', 3600) * 1000;
    const seconds =
      v.seconds === undefined
        ? undefined
        : integer(v.seconds, 'seconds', 86400);
    let view: { time: string; accounts: DebtAccount[]; error: string | null } =
      {
        time: '',
        accounts: [],
        error: null,
      };
    const refresh = async (): Promise<void> => {
      try {
        view = {
          time: new Date().toISOString(),
          accounts: await readAccounts(client, pub, mode, symbol),
          error: null,
        };
      } catch (error) {
        view = { ...view, error: errorText(error) };
      }
    };
    await refresh();
    const server = createServer((req, res) => {
      if (
        req.headers.host !== '127.0.0.1:' + port &&
        req.headers.host !== 'localhost:' + port
      ) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405).end('Method not allowed');
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.url === '/api/account') {
        res.writeHead(view.error ? 503 : 200, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(view));
        return;
      }
      if (req.url !== '/') {
        res.writeHead(404).end('Not found');
        return;
      }
      let body =
        '<p>Last successful update: ' +
        escapeHtml(view.time || 'none') +
        '</p>';
      if (view.error)
        body +=
          '<p>Update failed: ' +
          escapeHtml(view.error) +
          '. Displayed data may be out of date.</p>';
      for (const account of view.accounts) {
        body +=
          '<h2>' +
          escapeHtml(
            account.mode + (account.symbol ? ' ' + account.symbol : ''),
          ) +
          '</h2><p>Debt ratio: ' +
          escapeHtml((account.debtRatio * 100).toFixed(2)) +
          '%; status: ' +
          escapeHtml(account.status) +
          (account.warning ? '; debt warning' : '') +
          '</p>';
        body +=
          '<table><thead><tr><th>Currency</th><th>Total</th><th>Available</th><th>Liability</th><th>Principal</th><th>Interest</th></tr></thead><tbody>';
        for (const a of account.assets) {
          body +=
            '<tr>' +
            [
              a.currency,
              a.total,
              a.available,
              a.liability,
              a.liabilityPrincipal,
              a.liabilityInterest,
            ]
              .map((x) => '<td>' + escapeHtml(x) + '</td>')
              .join('') +
            '</tr>';
        }
        body += '</tbody></table>';
      }
      res.writeHead(view.error ? 503 : 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'",
      });
      res.end(
        '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta http-equiv="refresh" content="10"><title>KuCoin margin account</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem;text-align:right}</style><h1>KuCoin margin account</h1>' +
          body +
          '</html>',
      );
    });
    await new Promise<void>((ok, fail) => {
      let timer: NodeJS.Timeout | undefined;
      let stopTimer: NodeJS.Timeout | undefined;
      let active = Promise.resolve();
      let closed = false;
      const stop = (): void => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        if (stopTimer) clearTimeout(stopTimer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        server.closeAllConnections();
        server.close(() => {
          void active.then(ok);
        });
      };
      server.once('error', (error) => {
        closed = true;
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        fail(error);
      });
      server.listen(port, '127.0.0.1', () => {
        console.log('Dashboard: http://127.0.0.1:' + port);
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        let busy = false;
        timer = setInterval(() => {
          if (busy || closed) return;
          busy = true;
          active = refresh().finally(() => {
            busy = false;
          });
        }, interval);
        if (seconds !== undefined) stopTimer = setTimeout(stop, seconds * 1000);
      });
    });
  }
}

function fillRow(fill: HFMarginTransactionRecord): Record<string, CsvValue> {
  return {
    time: new Date(fill.createdAt).toISOString(),
    id: fill.id,
    orderId: fill.orderId,
    symbol: fill.symbol,
    side: fill.side,
    price: fill.price,
    size: fill.size,
    funds: fill.funds,
    liquidity: fill.liquidity,
  };
}

function validationId(result: { orderId: string; clientOid: string }): {
  orderId: string;
  clientOid: string;
} {
  return { orderId: result.orderId, clientOid: result.clientOid };
}

if (
  /^kucoin-margin-api\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ''))
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
