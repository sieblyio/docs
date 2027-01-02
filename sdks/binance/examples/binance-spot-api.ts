import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import {
  MainClient,
  WebsocketClient,
  type ExchangeInfo,
  type KlineInterval,
  type NewSpotOrderParams,
} from 'binance';

type Value = string | number | boolean | null;
type Row = Record<string, Value>;
type SymbolInfo = ExchangeInfo['symbols'][number];
type Order =
  | NewSpotOrderParams<'LIMIT'>
  | NewSpotOrderParams<'LIMIT_MAKER'>
  | NewSpotOrderParams<'MARKET'>;

const usage = [
  'Usage: node binance-spot-api.mts <command> [options]',
  'Commands: markets, snapshot, candles, trades, account, stream, serve, order, status, cancel',
  'Options: --symbol BTCUSDT --quote USDT --search TEXT --limit 20 --interval 1h',
  '         --format json|csv --out FILE --testnet --seconds 60 --port 8788',
  '         --side buy|sell --type limit|post-only|market --price PRICE',
  '         --quantity QTY --quote-amount AMOUNT --client-order-id ID --validate --send',
].join('\n');

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name + '.');
  return value;
}
function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}
function positive(value: string | undefined, name: string): number {
  const text = required(value, name);
  const n = Number(text);
  if (
    !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) ||
    !Number.isFinite(n) ||
    n <= 0
  ) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return n;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}
function rule(info: SymbolInfo, type: string) {
  for (const filter of info.filters) {
    if (filter.filterType === type) return record(filter);
  }
  return undefined;
}
function ruleNumber(
  filter: Record<string, unknown> | undefined,
  key: string,
): number {
  const n = Number(filter?.[key] ?? 0);
  return Number.isFinite(n) ? n : 0;
}
function roundStep(value: number, step: number, up = false): number {
  if (!(step > 0)) return value;
  const units = value / step;
  const rounded =
    (up ? Math.ceil(units - 1e-8) : Math.floor(units + 1e-8)) * step;
  return Number(rounded.toFixed(10));
}
function csv(rows: Row[]): string {
  if (!rows.length) return '';
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: Value | undefined) => {
    if (v === null || v === undefined) return '';
    let text = String(v);
    if (typeof v === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return (
    [
      columns.map(cell).join(','),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(',')),
    ].join('\n') + '\n'
  );
}
function depth(levels: readonly (readonly (string | number)[])[]) {
  let cumulativeQuantity = 0;
  let cumulativeValue = 0;
  return levels.map(([p, q]) => {
    const price = Number(p);
    const quantity = Number(q);
    cumulativeQuantity += quantity;
    cumulativeValue += price * quantity;
    return { price, quantity, cumulativeQuantity, cumulativeValue };
  });
}

export class BinanceSpot {
  readonly client: MainClient;
  private readonly authenticate: () => MainClient;
  constructor(client: MainClient, authenticate: () => MainClient) {
    this.client = client;
    this.authenticate = authenticate;
  }

  async info(symbol: string): Promise<SymbolInfo> {
    const result = await this.client.getExchangeInfo({
      symbol,
      showPermissionSets: false,
    });
    const info = result.symbols.find((s) => s.symbol === symbol);
    if (!info) throw new Error('Unknown Binance Spot symbol: ' + symbol + '.');
    return info;
  }

  async markets(
    quote: string,
    search: string | undefined,
    limit: number,
  ): Promise<Row[]> {
    const info = await this.client.getExchangeInfo({
      symbolStatus: 'TRADING',
      showPermissionSets: false,
    });
    const eligible = info.symbols.filter(
      (s) =>
        s.isSpotTradingAllowed &&
        s.status === 'TRADING' &&
        s.quoteAsset === quote &&
        (!search || s.symbol.toUpperCase().includes(search.toUpperCase())),
    );
    if (!eligible.length) return [];
    const tickers = await this.client.get24hrChangeStatistics({
      symbolStatus: 'TRADING',
    });
    const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
    return eligible
      .map((s): Row => {
        const t = bySymbol.get(s.symbol);
        return {
          symbol: s.symbol,
          baseAsset: s.baseAsset,
          quoteAsset: s.quoteAsset,
          lastPrice: t ? Number(t.lastPrice) : null,
          change24hPercent: t
            ? Number('priceChangePercent' in t ? t.priceChangePercent : 0)
            : null,
          quoteVolume24h: t ? Number(t.quoteVolume) : null,
          tickSize: ruleNumber(rule(s, 'PRICE_FILTER'), 'tickSize'),
          stepSize: ruleNumber(rule(s, 'LOT_SIZE'), 'stepSize'),
          minimumNotional: ruleNumber(
            rule(s, 'NOTIONAL') ?? rule(s, 'MIN_NOTIONAL'),
            'minNotional',
          ),
        };
      })
      .sort(
        (a, b) => Number(b.quoteVolume24h ?? 0) - Number(a.quoteVolume24h ?? 0),
      )
      .slice(0, limit);
  }

  async candles(
    symbol: string,
    interval: KlineInterval,
    limit: number,
  ): Promise<Row[]> {
    await this.info(symbol);
    const data = await this.client.getKlines({ symbol, interval, limit });
    const now = Date.now();
    return data.map((k) => ({
      symbol,
      time: new Date(k[0]).toISOString(),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      closeTime: new Date(k[6]).toISOString(),
      quoteVolume: Number(k[7]),
      trades: Number(k[8]),
      closed: k[6] < now,
    }));
  }

  async trades(symbol: string, limit: number): Promise<Row[]> {
    await this.info(symbol);
    const data = await this.client.getRecentTrades({
      symbol,
      limit: Math.min(limit, 1000),
    });
    return data
      .map(
        (t): Row => ({
          time: new Date(t.time).toISOString(),
          tradeId: t.id,
          price: Number(t.price),
          quantity: Number(t.qty),
          takerSide: t.isBuyerMaker ? 'sell' : 'buy',
        }),
      )
      .reverse();
  }

  async snapshot(symbol: string) {
    const [info, ticker, book, trades] = await Promise.all([
      this.info(symbol),
      this.client.get24hrChangeStatistics({ symbol }),
      this.client.getOrderBook({ symbol, limit: 20 }),
      this.client.getRecentTrades({ symbol, limit: 10 }),
    ]);
    const bid = book.bids[0] ? Number(book.bids[0][0]) : null;
    const ask = book.asks[0] ? Number(book.asks[0][0]) : null;
    return {
      symbol,
      status: info.status,
      baseAsset: info.baseAsset,
      quoteAsset: info.quoteAsset,
      spotTradingAllowed: info.isSpotTradingAllowed,
      lastPrice: Number(ticker.lastPrice),
      change24hPercent: Number(
        'priceChangePercent' in ticker ? ticker.priceChangePercent : 0,
      ),
      high24h: Number(ticker.highPrice),
      low24h: Number(ticker.lowPrice),
      quoteVolume24h: Number(ticker.quoteVolume),
      weightedAverage24h: Number(
        'weightedAvgPrice' in ticker ? ticker.weightedAvgPrice : 0,
      ),
      spread: bid !== null && ask !== null ? ask - bid : null,
      orderTypes: info.orderTypes,
      filters: info.filters.filter((f) =>
        [
          'PRICE_FILTER',
          'LOT_SIZE',
          'MARKET_LOT_SIZE',
          'NOTIONAL',
          'MIN_NOTIONAL',
        ].includes(f.filterType),
      ),
      bids: depth(book.bids),
      asks: depth(book.asks),
      trades,
    };
  }

  async account(symbol: string, limit: number) {
    const client = this.authenticate();
    const [account, prices, orders, trades] = await Promise.all([
      client.getAccountInformation({ omitZeroBalances: true }),
      this.client.getSymbolPriceTicker(),
      client.getOpenOrders({ symbol }),
      client.getAccountTradeList({ symbol, limit: Math.min(limit, 1000) }),
    ]);
    const priceMap = new Map(
      (Array.isArray(prices) ? prices : [prices]).map((p) => [
        p.symbol,
        Number(p.price),
      ]),
    );
    const balances = account.balances
      .filter((b) => Number(b.free) !== 0 || Number(b.locked) !== 0)
      .map((b) => {
        const total = Number(b.free) + Number(b.locked);
        const price =
          b.asset === 'USDT' ? 1 : priceMap.get(b.asset + 'USDT') ?? null;
        return {
          asset: b.asset,
          free: Number(b.free),
          locked: Number(b.locked),
          total,
          estimatedUsdt: price === null ? null : total * price,
        };
      });
    return {
      canTrade: account.canTrade,
      estimatedPricedUsdt: balances.reduce(
        (sum, b) => sum + (b.estimatedUsdt ?? 0),
        0,
      ),
      unpricedAssets: balances
        .filter((b) => b.estimatedUsdt === null)
        .map((b) => b.asset),
      balances,
      symbol,
      openOrders: orders,
      accountTrades: trades,
    };
  }

  async prepareOrder(input: {
    symbol: string;
    side: string;
    type: string;
    price?: string;
    quantity?: string;
    quoteAmount?: string;
  }) {
    const { symbol, side, type } = input;
    if (side !== 'buy' && side !== 'sell')
      throw new Error('--side must be buy or sell.');
    if (!['limit', 'post-only', 'market'].includes(type)) {
      throw new Error('--type must be limit, post-only or market.');
    }
    if (Boolean(input.quantity) === Boolean(input.quoteAmount)) {
      throw new Error('Specify exactly one of --quantity or --quote-amount.');
    }
    if (input.quoteAmount && !(type === 'market' && side === 'buy')) {
      throw new Error('--quote-amount applies only to market buy orders.');
    }
    if (type === 'market' && input.price)
      throw new Error('--price does not apply to market orders.');
    const info = await this.info(symbol);
    if (info.status !== 'TRADING' || !info.isSpotTradingAllowed) {
      throw new Error(symbol + ' is not available for Spot trading.');
    }
    const orderType =
      type === 'market'
        ? 'MARKET'
        : type === 'post-only'
          ? 'LIMIT_MAKER'
          : 'LIMIT';
    if (!info.orderTypes.includes(orderType))
      throw new Error(orderType + ' is not supported for ' + symbol + '.');
    const priceRule = rule(info, 'PRICE_FILTER');
    const lot = rule(info, 'LOT_SIZE');
    const marketLot = rule(info, 'MARKET_LOT_SIZE');
    const notional = rule(info, 'NOTIONAL') ?? rule(info, 'MIN_NOTIONAL');

    // Estimate the execution price only when an unsigned local preview needs it.
    let executionPrice: number;
    let price: number | undefined;
    if (type !== 'market') {
      price = roundStep(
        positive(input.price, '--price'),
        ruleNumber(priceRule, 'tickSize'),
        side === 'sell',
      );
      const min = ruleNumber(priceRule, 'minPrice');
      const max = ruleNumber(priceRule, 'maxPrice');
      if (!(price > 0) || price < min || (max > 0 && price > max)) {
        throw new Error('Rounded price is outside the PRICE_FILTER range.');
      }
      executionPrice = price;
    } else {
      const book = await this.client.getOrderBook({ symbol, limit: 5 });
      const level = side === 'buy' ? book.asks[0] : book.bids[0];
      if (!level)
        throw new Error('The order book has no available price on this side.');
      executionPrice = Number(level[0]);
    }

    const check = (
      value: number,
      minimum: number,
      maximum: number,
      step: number,
      name: string,
      stepMustMatch: boolean,
    ) => {
      if (!(value > 0) || value < minimum || (maximum > 0 && value > maximum)) {
        throw new Error('Quantity is outside the ' + name + ' range.');
      }
      if (stepMustMatch && step > 0) {
        const units = value / step;
        if (Math.abs(units - Math.round(units)) > 1e-6) {
          throw new Error(
            'Quantity does not match the ' + name + ' step size.',
          );
        }
      }
    };
    const clientOrderId = 'spot-' + randomUUID().replace(/-/g, '');
    const common = {
      symbol,
      side: side === 'buy' ? ('BUY' as const) : ('SELL' as const),
      newClientOrderId: clientOrderId,
    };
    let estimatedValue: number;
    let order: Order;
    if (input.quoteAmount) {
      if (!info.quoteOrderQtyMarketAllowed)
        throw new Error(
          symbol + ' does not support market orders by quote amount.',
        );
      const amount = positive(input.quoteAmount, '--quote-amount');
      estimatedValue = amount;
      order = {
        ...common,
        type: 'MARKET',
        quoteOrderQty: amount,
        newOrderRespType: 'FULL',
      };
    } else {
      const quantity = roundStep(
        positive(input.quantity, '--quantity'),
        ruleNumber(lot, 'stepSize'),
      );
      if (type === 'market') {
        // Market orders use MARKET_LOT_SIZE when present; zero fields disable that check.
        if (marketLot) {
          check(
            quantity,
            ruleNumber(marketLot, 'minQty'),
            ruleNumber(marketLot, 'maxQty'),
            ruleNumber(marketLot, 'stepSize'),
            'MARKET_LOT_SIZE',
            true,
          );
        } else {
          check(
            quantity,
            ruleNumber(lot, 'minQty'),
            ruleNumber(lot, 'maxQty'),
            ruleNumber(lot, 'stepSize'),
            'LOT_SIZE',
            true,
          );
        }
        order = {
          ...common,
          type: 'MARKET',
          quantity,
          newOrderRespType: 'FULL',
        };
      } else {
        check(
          quantity,
          ruleNumber(lot, 'minQty'),
          ruleNumber(lot, 'maxQty'),
          ruleNumber(lot, 'stepSize'),
          'LOT_SIZE',
          true,
        );
        if (price === undefined) throw new Error('Missing rounded price.');
        order =
          type === 'post-only'
            ? {
                ...common,
                type: 'LIMIT_MAKER',
                quantity,
                price,
                newOrderRespType: 'FULL',
              }
            : {
                ...common,
                type: 'LIMIT',
                timeInForce: 'GTC',
                quantity,
                price,
                newOrderRespType: 'FULL',
              };
      }
      estimatedValue = quantity * executionPrice;
    }

    const min = ruleNumber(notional, 'minNotional');
    const max = ruleNumber(notional, 'maxNotional');
    const applyMin =
      type !== 'market' ||
      notional?.applyMinToMarket === true ||
      notional?.applyToMarket === true;
    const applyMax = type !== 'market' || notional?.applyMaxToMarket === true;
    if (
      (applyMin && min > 0 && estimatedValue < min) ||
      (applyMax && max > 0 && estimatedValue > max)
    ) {
      throw new Error(
        'Estimated order value ' +
          estimatedValue +
          ' ' +
          info.quoteAsset +
          ' is outside the allowed range (minimum ' +
          min +
          ', maximum ' +
          (max || 'none') +
          ').',
      );
    }
    return { order, estimatedValue, quoteAsset: info.quoteAsset };
  }

  async send(order: Order, validate: boolean) {
    const client = this.authenticate();
    if (validate) {
      await client.testNewOrder(order);
      return { validated: true, placed: false, order };
    }
    console.error('Client order ID:', order.newClientOrderId);
    if (order.type === 'LIMIT')
      return client.submitNewOrder({ ...order, type: 'LIMIT' });
    if (order.type === 'LIMIT_MAKER')
      return client.submitNewOrder({ ...order, type: 'LIMIT_MAKER' });
    return client.submitNewOrder({ ...order, type: 'MARKET' });
  }
}

const intervals = [
  '1s',
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1d',
  '3d',
  '1w',
  '1M',
] as const satisfies readonly KlineInterval[];
function isInterval(value: string): value is (typeof intervals)[number] {
  return intervals.some((i) => i === value);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      symbol: { type: 'string', default: 'BTCUSDT' },
      quote: { type: 'string', default: 'USDT' },
      search: { type: 'string' },
      limit: { type: 'string', default: '20' },
      interval: { type: 'string', default: '1h' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      seconds: { type: 'string', default: '60' },
      port: { type: 'string', default: '8788' },
      side: { type: 'string' },
      type: { type: 'string', default: 'limit' },
      price: { type: 'string' },
      quantity: { type: 'string' },
      'quote-amount': { type: 'string' },
      'client-order-id': { type: 'string' },
      validate: { type: 'boolean', default: false },
      send: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(usage);
    return;
  }
  const commands = [
    'markets',
    'snapshot',
    'candles',
    'trades',
    'account',
    'stream',
    'serve',
    'order',
    'status',
    'cancel',
  ];
  if (positionals.length !== 1 || !commands.includes(command))
    throw new Error(usage);
  const tabular = ['markets', 'candles', 'trades'];
  if (values.format !== 'json' && values.format !== 'csv')
    throw new Error('--format must be json or csv.');
  if (values.format === 'csv' && !tabular.includes(command))
    throw new Error('CSV is available for markets, candles and trades.');
  if (values.send && command !== 'order' && command !== 'cancel')
    throw new Error('--send applies only to order and cancel.');
  if (values.validate && (command !== 'order' || values.send))
    throw new Error('Use --validate only for an order, without --send.');
  const symbol = values.symbol.toUpperCase();
  const interval = values.interval;
  if (!isInterval(interval)) throw new Error('Unsupported candle interval.');
  const limit = integer(
    values.limit,
    '--limit',
    1,
    command === 'markets' ? 5000 : 1000,
  );
  const seconds = integer(values.seconds, '--seconds', 1, 86400);
  const port = integer(values.port, '--port', 1, 65535);
  const testnet = values.testnet;
  const client = new MainClient({ testnet }, { timeout: 15_000 });
  let privateClient: MainClient | undefined;
  const authenticate = () => {
    privateClient ??= new MainClient(
      {
        api_key: required(process.env.BINANCE_API_KEY, 'BINANCE_API_KEY'),
        api_secret: required(
          process.env.BINANCE_API_SECRET,
          'BINANCE_API_SECRET',
        ),
        testnet,
      },
      { timeout: 15_000 },
    );
    return privateClient;
  };
  const spot = new BinanceSpot(client, authenticate);
  async function save(value: unknown) {
    return write(JSON.stringify(value, null, 2) + '\n');
  }
  async function write(text: string) {
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text, { mode: 0o600 });
      console.error('Saved ' + values.out);
    } else process.stdout.write(text);
  }
  async function saveRows(rows: Row[]) {
    await write(
      values.format === 'csv'
        ? csv(rows)
        : JSON.stringify(rows, null, 2) + '\n',
    );
  }

  switch (command) {
    case 'markets':
      return saveRows(
        await spot.markets(values.quote.toUpperCase(), values.search, limit),
      );
    case 'snapshot':
      return save(await spot.snapshot(symbol));
    case 'candles':
      return saveRows(await spot.candles(symbol, interval, limit));
    case 'trades':
      return saveRows(await spot.trades(symbol, limit));
    case 'account':
      return save(await spot.account(symbol, limit));
    case 'order': {
      const prepared = await spot.prepareOrder({
        symbol,
        side: required(values.side, '--side'),
        type: values.type,
        price: values.price,
        quantity: values.quantity,
        quoteAmount: values['quote-amount'],
      });
      if (values.send) {
        const account = await authenticate().getAccountInformation({
          omitZeroBalances: true,
        });
        if (!account.canTrade) throw new Error('This account cannot trade.');
        const info = await spot.info(symbol);
        const buying = prepared.order.side === 'BUY';
        const asset = buying ? info.quoteAsset : info.baseAsset;
        const needed = buying
          ? prepared.order.quoteOrderQty !== undefined
            ? Number(prepared.order.quoteOrderQty)
            : prepared.estimatedValue
          : Number(prepared.order.quantity);
        const free = Number(
          account.balances.find((b) => b.asset === asset)?.free ?? 0,
        );
        if (free < needed)
          throw new Error(
            'Insufficient free ' +
              asset +
              ': need ' +
              needed +
              ', available ' +
              free +
              '.',
          );
        return save(await spot.send(prepared.order, false));
      }
      if (values.validate) return save(await spot.send(prepared.order, true));
      return save({
        dryRun: true,
        network: testnet ? 'Spot Testnet' : 'Mainnet',
        ...prepared,
      });
    }
    case 'status':
    case 'cancel': {
      const request = {
        symbol,
        origClientOrderId: required(
          values['client-order-id'],
          '--client-order-id',
        ),
      };
      if (command === 'status')
        return save(await authenticate().getOrder(request));
      if (!values.send) return save({ dryRun: true, cancel: request });
      return save(await authenticate().cancelOrder(request));
    }
  }

  if (values.out)
    throw new Error('--out is available for export commands only.');
  const initial = await spot.snapshot(symbol);
  const latest = new Map<string, unknown>([
    ['initial', initial],
    ['book', { bids: initial.bids, asks: initial.asks }],
  ]);
  const listeners = new Set<ServerResponse>();
  const ws = new WebsocketClient({ testnet });
  let stopped = false;
  function emit(channel: string, data: unknown) {
    if (stopped) return;
    latest.set(channel, data);
    if (command === 'stream') {
      console.log(
        JSON.stringify({ receivedAt: new Date().toISOString(), channel, data }),
      );
      return;
    }
    const line =
      'event: ' + channel + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const listener of listeners) {
      if (listener.writableLength > 1_000_000) {
        listener.destroy();
        listeners.delete(listener);
      } else listener.write(line);
    }
  }
  const levelPairs = (v: unknown): [string | number, string | number][] => {
    if (!Array.isArray(v)) return [];
    const result: [string | number, string | number][] = [];
    for (const row of v) {
      if (
        Array.isArray(row) &&
        (typeof row[0] === 'string' || typeof row[0] === 'number') &&
        (typeof row[1] === 'string' || typeof row[1] === 'number')
      )
        result.push([row[0], row[1]]);
    }
    return result;
  };
  ws.on('message', (raw: unknown) => {
    const outer = record(raw);
    const message = record(outer?.data) ?? outer;
    if (!message) return;
    if (message.e === 'kline' && message.s === symbol) {
      emit('candle', message.k);
    } else if (message.e === '24hrTicker' && message.s === symbol) {
      emit('ticker', {
        symbol,
        lastPrice: Number(message.c),
        change24hPercent: Number(message.P),
        quoteVolume24h: Number(message.q),
      });
    } else if (
      message.e === undefined &&
      message.lastUpdateId !== undefined &&
      (Array.isArray(message.bids) || Array.isArray(message.asks))
    ) {
      // This WebSocket connection subscribes to one symbol's partial depth.
      emit('book', {
        bids: depth(levelPairs(message.bids)),
        asks: depth(levelPairs(message.asks)),
      });
    }
  });
  ws.on('reconnecting', () => emit('connection', { status: 'reconnecting' }));
  ws.on('reconnected', () => emit('connection', { status: 'reconnected' }));
  ws.on('exception', (error) => console.error('WebSocket exception:', error));

  const server =
    command === 'serve'
      ? createServer((req, res) => {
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
          const path = new URL(req.url ?? '/', 'http://127.0.0.1:' + port)
            .pathname;
          if (path === '/')
            res
              .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
              .end(dashboard);
          else if (path === '/api/snapshot') {
            res
              .writeHead(200, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
              })
              .end(JSON.stringify(Object.fromEntries(latest)));
          } else if (path === '/events') {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-store',
            });
            for (const [channel, data] of latest) {
              res.write(
                'event: ' +
                  channel +
                  '\ndata: ' +
                  JSON.stringify(data) +
                  '\n\n',
              );
            }
            listeners.add(res);
            req.on('close', () => listeners.delete(res));
          } else res.writeHead(404).end('Not found');
        })
      : undefined;

  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      ws.closeAll();
      for (const l of listeners) l.end();
      listeners.clear();
      server?.closeAllConnections();
      if (server?.listening) server.close();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const start = async () => {
      if (server) {
        await new Promise<void>((ok, fail) => {
          server.once('error', fail);
          server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', fail);
            ok();
          });
        });
        console.error('Binance Spot dashboard: http://127.0.0.1:' + port);
      } else timer = setTimeout(stop, seconds * 1000);
      await ws.subscribeSpotPartialBookDepth(symbol.toLowerCase(), 20, 1000);
      await ws.subscribeSpotSymbol24hrTicker(symbol.toLowerCase());
      await ws.subscribeSpotKline(symbol.toLowerCase(), interval);
    };
    start().catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
      stop();
    });
  });
}

const dashboard = `<!doctype html><html lang='en-GB'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Binance Spot market</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#17202a}section{display:flex;flex-wrap:wrap;gap:32px}table{border-collapse:collapse;min-width:260px}td,th{text-align:right;padding:4px 10px;border-bottom:1px solid #ddd}</style></head>
<body><h1 id='title'>Binance Spot market</h1><p id='price'></p><p id='connection'>Connecting</p>
<section><div><h2>Bids</h2><table id='bids'></table></div><div><h2>Asks</h2><table id='asks'></table></div></section><script>
const events=new EventSource('/events');
function price(d){document.getElementById('price').textContent='Last price: '+d.lastPrice+' | 24h change: '+d.change24hPercent+'% | 24h quote volume: '+d.quoteVolume24h;}
function table(id,rows){const t=document.getElementById(id);t.replaceChildren();for(const [i,row] of [['Price','Quantity','Cumulative quantity'],...rows.map(r=>[r.price,r.quantity,r.cumulativeQuantity])].entries()){const tr=document.createElement('tr');for(const v of row){const c=document.createElement(i===0?'th':'td');c.textContent=String(Number(Number(v).toPrecision(10)));if(i===0)c.textContent=String(v);tr.append(c);}t.append(tr);}}
events.addEventListener('initial',e=>{const d=JSON.parse(e.data);document.getElementById('title').textContent='Binance Spot: '+d.symbol;price(d);});
events.addEventListener('ticker',e=>price(JSON.parse(e.data)));
events.addEventListener('book',e=>{const d=JSON.parse(e.data);table('bids',d.bids);table('asks',d.asks);});
events.addEventListener('connection',e=>{document.getElementById('connection').textContent=JSON.parse(e.data).status;});
events.onopen=()=>{document.getElementById('connection').textContent='Connected to local server';};
events.onerror=()=>{document.getElementById('connection').textContent='Reconnecting to local server';};
</script></body></html>`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
