import { createServer, type ServerResponse } from 'node:http';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type GetCandlesRequest,
  type OrderBookResponse,
  type SubmitLimitOrderRequest,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const usage = [
  'Usage: node hyperliquid-spot-api.mts <command> [options]',
  'Commands: markets, snapshot, book, candles, trades, account, stream, serve, order, cancel',
  'Options: --pair HYPE/USDC --quote USDC --search TEXT --limit 20',
  '         --interval 1h --hours 24 --closed-only --format json|csv --out FILE',
  '         --testnet --seconds 60 --port 8787',
  '         --side buy|sell --price PRICE --size SIZE --order-id ID --send',
].join('\n');

const intervals = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '3d': 259_200_000,
  '1w': 604_800_000,
  '1M': 2_678_400_000,
} satisfies Record<GetCandlesRequest['interval'], number>;

function isInterval(value: string): value is keyof typeof intervals {
  return Object.hasOwn(intervals, value);
}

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

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function nullableNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function cleanDecimal(value: string): string {
  return value.includes('.')
    ? value.replace(/0+$/, '').replace(/\.$/, '')
    : value;
}

function csv(rows: Row[]): string {
  if (!rows.length) return '';
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: Value | undefined): string => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text))
      text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.map(cell).join(','),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

interface SpotMarket {
  pair: string;
  coin: string;
  base: string;
  quote: string;
  assetId: number;
  sizeDecimals: number;
}

export class HyperliquidSpot {
  readonly client: RestClient;
  private marketsPromise?: ReturnType<HyperliquidSpot['loadMarkets']>;

  constructor(client: RestClient) {
    this.client = client;
  }

  private async loadMarkets() {
    const [meta, contexts] = await this.client.getSpotAssetContexts();
    const tokens = new Map(meta.tokens.map((token) => [token.index, token]));
    const byCoin = new Map(contexts.map((context) => [context.coin, context]));
    const markets = meta.universe.flatMap((pair) => {
      const base = tokens.get(pair.tokens[0]);
      const quote = tokens.get(pair.tokens[1]);
      if (!base || !quote) return [];
      const market: SpotMarket = {
        pair: base.name + '/' + quote.name,
        coin: pair.name,
        base: base.name,
        quote: quote.name,
        assetId: 10000 + pair.index,
        sizeDecimals: base.szDecimals,
      };
      return [{ market, base, context: byCoin.get(pair.name) }];
    });
    return { markets, tokens };
  }

  private load(refresh = false) {
    if (refresh || !this.marketsPromise) {
      this.marketsPromise = this.loadMarkets().catch((error: unknown) => {
        this.marketsPromise = undefined;
        throw error;
      });
    }
    return this.marketsPromise;
  }

  async resolve(input: string): Promise<SpotMarket> {
    const { markets } = await this.load();
    const exact = markets.filter(
      ({ market }) => market.coin === input || market.pair === input,
    );
    const matches = exact.length
      ? exact
      : markets.filter(
          ({ market }) => market.pair.toUpperCase() === input.toUpperCase(),
        );
    if (matches.length !== 1) {
      throw new Error(
        (matches.length ? 'Ambiguous Spot pair: ' : 'Unknown Spot pair: ') +
          input +
          '. Run markets to list pairs and use a coin identifier if names repeat.',
      );
    }
    return matches[0].market;
  }

  async markets(options: {
    quote?: string;
    search?: string;
    limit: number;
  }): Promise<Row[]> {
    const { markets } = await this.load(true);
    const search = options.search?.toUpperCase();
    const rows = markets
      .filter(
        ({ market }) =>
          !options.quote ||
          market.quote.toUpperCase() === options.quote.toUpperCase(),
      )
      .filter(
        ({ market }) => !search || market.pair.toUpperCase().includes(search),
      )
      .map(({ market, base, context }) => {
        const mark = nullableNumber(context?.markPx);
        const previous = nullableNumber(context?.prevDayPx);
        return {
          pair: market.pair,
          coin: market.coin,
          assetId: market.assetId,
          baseTokenId: base.tokenId,
          sizeDecimals: market.sizeDecimals,
          midPrice: nullableNumber(context?.midPx),
          markPrice: mark,
          previousDayPrice: previous,
          changePercent:
            mark !== null && previous
              ? ((mark - previous) / previous) * 100
              : null,
          dailyBaseVolume: nullableNumber(context?.dayBaseVlm),
          dailyQuoteVolume: nullableNumber(context?.dayNtlVlm),
          circulatingSupply: nullableNumber(context?.circulatingSupply),
        };
      });
    return rows
      .sort((a, b) => (b.dailyQuoteVolume ?? 0) - (a.dailyQuoteVolume ?? 0))
      .slice(0, options.limit);
  }

  async book(market: SpotMarket, depth: number) {
    const book: OrderBookResponse = await this.client.getOrderBook({
      coin: market.coin,
    });
    return describeBook(market, book, depth);
  }

  async candles(
    market: SpotMarket,
    interval: keyof typeof intervals,
    hours: number,
    closedOnly: boolean,
  ) {
    const endTime = Date.now();
    const startTime = endTime - hours * 3_600_000;
    const data: Candle[] = await this.client.getCandles({
      coin: market.coin,
      interval,
      startTime,
      endTime,
    });
    const unique = new Map(data.map((candle) => [candle.t, candle]));
    const sorted = [...unique.values()].sort((a, b) => a.t - b.t);
    const selected = sorted.filter(
      (candle) => !closedOnly || candle.T < endTime,
    );
    return selected.map(
      (candle): Row => ({
        pair: market.pair,
        time: new Date(candle.t).toISOString(),
        closeTime: new Date(candle.T).toISOString(),
        open: candle.o,
        high: candle.h,
        low: candle.l,
        close: candle.c,
        volume: candle.v,
        trades: candle.n,
        closed: candle.T < endTime,
      }),
    );
  }

  async trades(market: SpotMarket, limit: number): Promise<Row[]> {
    const trades = await this.client.getRecentTrades({ coin: market.coin });
    const unique = new Map(
      trades.map((trade) => [trade.time + ':' + trade.tid, trade]),
    );
    return [...unique.values()]
      .sort((a, b) => b.time - a.time)
      .slice(0, limit)
      .map((trade) => ({
        pair: market.pair,
        time: new Date(trade.time).toISOString(),
        side: trade.side === 'B' ? 'buy' : 'sell',
        price: trade.px,
        size: trade.sz,
        quoteValue: Number(trade.px) * Number(trade.sz),
        tradeId: trade.tid,
        hash: trade.hash,
      }));
  }

  async snapshot(market: SpotMarket) {
    const { markets } = await this.load(true);
    const entry = markets.find((item) => item.market.coin === market.coin);
    const book = await this.book(market, 10);
    const trades = await this.trades(market, 10);
    return {
      market,
      markPrice: nullableNumber(entry?.context?.markPx),
      midPrice: nullableNumber(entry?.context?.midPx),
      dailyQuoteVolume: nullableNumber(entry?.context?.dayNtlVlm),
      book,
      trades,
    };
  }

  async account(user: string) {
    const { markets, tokens } = await this.load(true);
    const balanceResponse = await this.client.getSpotBalances({ user });
    const orders = await this.client.getOpenOrders({ user });
    const fills = await this.client.getUserFills({
      user,
      aggregateByTime: true,
    });
    const byCoin = new Map(markets.map(({ market }) => [market.coin, market]));
    const balances = balanceResponse.balances.map((balance) => {
      const token = tokens.get(balance.token);
      const name = token?.name ?? balance.coin;
      const pricing = markets
        .filter(
          ({ market, context }) =>
            market.base === name && market.quote === 'USDC' && context,
        )
        .sort(
          (a, b) =>
            Number(b.context?.dayNtlVlm ?? 0) -
            Number(a.context?.dayNtlVlm ?? 0),
        )[0];
      const price =
        name === 'USDC' ? 1 : nullableNumber(pricing?.context?.markPx);
      return {
        token: name,
        tokenId: token?.tokenId ?? null,
        total: balance.total,
        hold: balance.hold,
        available: Number(balance.total) - Number(balance.hold),
        usdcPrice: price,
        estimatedUsdcValue:
          price === null ? null : Number(balance.total) * price,
      };
    });
    const spotOrders = orders.flatMap((order) => {
      const market = byCoin.get(order.coin);
      return market
        ? [
            {
              pair: market.pair,
              orderId: order.oid,
              side: order.side === 'B' ? 'buy' : 'sell',
              price: order.limitPx,
              remainingSize: order.sz,
              time: new Date(order.timestamp).toISOString(),
            },
          ]
        : [];
    });
    const spotFills = fills.flatMap((fill) => {
      const market = byCoin.get(fill.coin);
      return market
        ? [
            {
              pair: market.pair,
              time: new Date(fill.time).toISOString(),
              side: fill.side === 'B' ? 'buy' : 'sell',
              price: fill.px,
              size: fill.sz,
              orderId: fill.oid,
              tradeId: fill.tid,
            },
          ]
        : [];
    });
    return {
      user,
      pricedUsdcValue: balances.reduce(
        (sum, balance) => sum + (balance.estimatedUsdcValue ?? 0),
        0,
      ),
      unpricedTokens: balances
        .filter((balance) => balance.usdcPrice === null)
        .map((balance) => balance.token),
      balances,
      openOrders: spotOrders,
      recentFills: spotFills,
    };
  }

  async prepareOrder(
    market: SpotMarket,
    side: string,
    priceText: string,
    sizeText: string,
  ): Promise<SubmitLimitOrderRequest> {
    if (side !== 'buy' && side !== 'sell')
      throw new Error('--side must be buy or sell.');
    const decimal = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
    if (!decimal.test(priceText) || !decimal.test(sizeText)) {
      throw new Error('--price and --size must be positive decimal numbers.');
    }
    const price = Number(priceText);
    const size = Number(sizeText);
    const sizeScale = 10 ** market.sizeDecimals;
    const roundedSize = Number(
      (Math.floor(size * sizeScale + 1e-8) / sizeScale).toFixed(
        market.sizeDecimals,
      ),
    );
    if (
      !(price > 0) ||
      !Number.isFinite(price) ||
      !(roundedSize > 0) ||
      !Number.isFinite(roundedSize)
    ) {
      throw new Error(
        'Price and rounded size must be positive finite numbers.',
      );
    }

    // Spot prices allow five significant figures and up to 8 - szDecimals decimals.
    // Integer prices are permitted regardless of their significant figures.
    const maxDecimals = Math.max(0, 8 - market.sizeDecimals);
    const magnitude = Math.floor(Math.log10(price));
    const decimals = Math.max(0, Math.min(maxDecimals, 4 - magnitude));
    const scale = 10 ** decimals;
    const raw = price * scale;
    const rounded =
      side === 'buy' ? Math.floor(raw + 1e-8) : Math.ceil(raw - 1e-8);
    let roundedPrice = Number((rounded / scale).toFixed(decimals));
    if (Number.isInteger(price)) roundedPrice = price;
    if (!(roundedPrice > 0))
      throw new Error('Price is too small for this Spot pair.');

    const asset = await this.client.resolveAsset(market.coin);
    if (asset.kind !== 'spot')
      throw new Error(market.pair + ' is not a Spot market.');
    return {
      symbol: asset.canonicalName,
      side,
      price: cleanDecimal(roundedPrice.toFixed(Math.max(decimals, 0))),
      size: cleanDecimal(roundedSize.toFixed(market.sizeDecimals)),
      postOnly: true,
      clientOrderId: '0x' + randomUUID().replaceAll('-', ''),
    };
  }
}

function describeBook(
  market: SpotMarket,
  book: Pick<OrderBookResponse, 'levels' | 'time'>,
  depth: number,
) {
  const [bids, asks] = book.levels;
  const bid = bids[0] ? Number(bids[0].px) : null;
  const ask = asks[0] ? Number(asks[0].px) : null;
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const levels = (entries: OrderBookResponse['levels'][number]) => {
    let cumulativeSize = 0;
    let cumulativeValue = 0;
    return entries.slice(0, depth).map((level) => {
      cumulativeSize += Number(level.sz);
      cumulativeValue += Number(level.sz) * Number(level.px);
      return {
        price: Number(level.px),
        size: Number(level.sz),
        orders: level.n,
        cumulativeSize,
        cumulativeValue,
      };
    });
  };
  return {
    pair: market.pair,
    time: new Date(book.time).toISOString(),
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadPercent:
      bid !== null && ask !== null && mid ? ((ask - bid) / mid) * 100 : null,
    bids: levels(bids),
    asks: levels(asks),
  };
}

function accountAddress(): string | undefined {
  const value = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!value) return undefined;
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(
      'HYPERLIQUID_ACCOUNT_ADDRESS must be a 0x account address.',
    );
  }
  return value;
}

function spotSubscriptions(
  market: SpotMarket,
  user?: string,
): WebsocketSubscription[] {
  const subscriptions: WebsocketSubscription[] = [
    { type: 'l2Book', coin: market.coin },
    { type: 'trades', coin: market.coin },
    { type: 'candle', coin: market.coin, interval: '1m' },
    { type: 'activeAssetCtx', coin: market.coin },
  ];
  if (user) subscriptions.push({ type: 'spotState', user });
  return subscriptions;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      pair: { type: 'string', default: 'HYPE/USDC' },
      quote: { type: 'string' },
      search: { type: 'string' },
      limit: { type: 'string', default: '20' },
      interval: { type: 'string', default: '1h' },
      hours: { type: 'string' },
      'closed-only': { type: 'boolean', default: false },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      seconds: { type: 'string', default: '60' },
      port: { type: 'string', default: '8787' },
      side: { type: 'string' },
      price: { type: 'string' },
      size: { type: 'string' },
      'order-id': { type: 'string' },
      send: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);
  const testnet = values.testnet;
  const limit = integer(values.limit, '--limit', 1, 5000);
  if (values.format !== 'json' && values.format !== 'csv')
    throw new Error('--format must be json or csv.');
  if (!isInterval(values.interval))
    throw new Error('Unsupported candle interval: ' + values.interval);
  const interval = values.interval;
  const user = accountAddress();
  const client = new RestClient(
    { testnet, accountAddress: user },
    { timeout: 15_000 },
  );
  const spot = new HyperliquidSpot(client);

  async function output(data: unknown) {
    if (values.format === 'csv') {
      throw new Error(
        'CSV output is available for markets, candles, trades and order book levels.',
      );
    }
    await save(JSON.stringify(data, null, 2) + '\n');
  }

  async function outputRows(rows: Row[]) {
    await save(
      values.format === 'csv'
        ? csv(rows)
        : JSON.stringify(rows, null, 2) + '\n',
    );
  }

  async function save(text: string) {
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text, { mode: 0o600 });
      console.error('Saved ' + values.out);
    } else {
      process.stdout.write(text);
    }
  }

  if (command === 'markets') {
    await outputRows(
      await spot.markets({ quote: values.quote, search: values.search, limit }),
    );
    return;
  }
  if (command === 'account') {
    const account = await spot.account(
      required(user, 'HYPERLIQUID_ACCOUNT_ADDRESS'),
    );
    if (values.format === 'csv') await outputRows(account.balances);
    else await output(account);
    return;
  }

  const market = await spot.resolve(values.pair);
  switch (command) {
    case 'snapshot':
      await output(await spot.snapshot(market));
      return;
    case 'book': {
      const book = await spot.book(market, limit);
      if (values.format === 'csv') {
        await outputRows([
          ...book.bids.map((level) => ({
            pair: market.pair,
            side: 'bid',
            ...level,
          })),
          ...book.asks.map((level) => ({
            pair: market.pair,
            side: 'ask',
            ...level,
          })),
        ]);
      } else {
        await output(book);
      }
      return;
    }
    case 'candles': {
      const hours = values.hours
        ? integer(values.hours, '--hours', 1, 24 * 365)
        : Math.min(
            24 * 365,
            Math.max(1, Math.ceil((intervals[interval] * limit) / 3_600_000)),
          );
      await outputRows(
        await spot.candles(market, interval, hours, values['closed-only']),
      );
      return;
    }
    case 'trades':
      await outputRows(await spot.trades(market, limit));
      return;
    case 'order': {
      const order = await spot.prepareOrder(
        market,
        required(values.side, '--side'),
        required(values.price, '--price'),
        required(values.size, '--size'),
      );
      if (!values.send) {
        console.log(
          JSON.stringify(
            {
              dryRun: true,
              network: testnet ? 'Testnet' : 'Mainnet',
              pair: market.pair,
              order,
            },
            null,
            2,
          ),
        );
        return;
      }
      const signer = new RestClient(
        {
          testnet,
          accountAddress: required(user, 'HYPERLIQUID_ACCOUNT_ADDRESS'),
          privateKey: required(
            process.env.HYPERLIQUID_API_WALLET_KEY,
            'HYPERLIQUID_API_WALLET_KEY',
          ),
        },
        { timeout: 15_000 },
      );
      console.error('Client order ID:', order.clientOrderId);
      const result = await signer.submitLimitOrder(order);
      if (result.status !== 'ok')
        throw new Error('Order request failed: ' + JSON.stringify(result));
      const status = result.response.data.statuses[0];
      if (!status || 'error' in status)
        throw new Error('Order rejected: ' + JSON.stringify(result));
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    case 'cancel': {
      const orderId = integer(
        required(values['order-id'], '--order-id'),
        '--order-id',
        1,
        Number.MAX_SAFE_INTEGER,
      );
      const address = required(user, 'HYPERLIQUID_ACCOUNT_ADDRESS');
      const orders = await client.getOpenOrders({ user: address });
      if (
        !orders.some(
          (order) => order.oid === orderId && order.coin === market.coin,
        )
      ) {
        throw new Error('No open order with this ID on ' + market.pair + '.');
      }
      if (!values.send) {
        console.log(
          JSON.stringify(
            { dryRun: true, action: 'cancel', pair: market.pair, orderId },
            null,
            2,
          ),
        );
        return;
      }
      const signer = new RestClient({
        testnet,
        accountAddress: address,
        privateKey: required(
          process.env.HYPERLIQUID_API_WALLET_KEY,
          'HYPERLIQUID_API_WALLET_KEY',
        ),
      });
      const result = await signer.cancelOrders({
        cancels: [{ a: market.coin, o: orderId }],
      });
      if (
        result.status !== 'ok' ||
        result.response.data.statuses[0] !== 'success'
      ) {
        throw new Error(
          'Cancellation was not confirmed: ' + JSON.stringify(result),
        );
      }
      console.log('Cancellation accepted:', orderId);
      return;
    }
    case 'stream':
    case 'serve':
      break;
    default:
      throw new Error('Unknown command: ' + command + '\n' + usage);
  }

  const seconds = integer(values.seconds, '--seconds', 1, 86_400);
  const port = integer(values.port, '--port', 1, 65535);
  const latest = new Map<string, unknown>();
  const listeners = new Set<ServerResponse>();
  const seenTrades = new Set<string>();
  const ws = new WebsocketClient({ testnet });
  let recording =
    values.out && command === 'stream'
      ? await (async () => {
          await mkdir(dirname(values.out!), { recursive: true });
          return open(values.out!, 'a', 0o600);
        })()
      : undefined;
  let writes = Promise.resolve();
  let connection = 'connecting';

  function emit(channel: string, data: unknown) {
    const event = {
      channel,
      receivedAt: new Date().toISOString(),
      pair: market.pair,
      data,
    };
    latest.set(channel, event);
    const line = JSON.stringify(event);
    if (command === 'stream') console.log(line);
    for (const listener of listeners) {
      if (listener.writableLength > 1_000_000) {
        listener.destroy();
        listeners.delete(listener);
      } else {
        listener.write('data: ' + line + '\n\n');
      }
    }
    const file = recording;
    if (file) {
      writes = writes
        .then(() => file.appendFile(line + '\n'))
        .catch((error: unknown) => {
          console.error('Recording failed:', error);
          process.exitCode = 1;
        });
    }
  }

  const subscriptions = spotSubscriptions(market, user);
  ws.on('message', (event) => {
    switch (event.channel) {
      case 'l2Book':
        if (event.data.coin === market.coin)
          emit('orderBook', describeBook(market, event.data, limit));
        break;
      case 'trades': {
        const fresh = event.data.filter((trade) => {
          if (trade.coin !== market.coin) return false;
          const key = trade.time + ':' + trade.tid;
          if (seenTrades.has(key)) return false;
          seenTrades.add(key);
          if (seenTrades.size > 10_000) {
            const first = seenTrades.values().next().value;
            if (first !== undefined) seenTrades.delete(first);
          }
          return true;
        });
        if (fresh.length) emit('trades', fresh);
        break;
      }
      case 'candle':
        if (event.data.s === market.coin) emit('candle', event.data);
        break;
      case 'activeSpotAssetCtx':
        if (event.data.coin === market.coin) emit('market', event.data.ctx);
        break;
      case 'spotState':
        if (user && event.data.user.toLowerCase() === user.toLowerCase()) {
          emit('balances', event.data.spotState.balances);
        }
        break;
    }
  });
  ws.on('reconnecting', () => {
    connection = 'reconnecting';
    emit('connection', { status: connection });
  });
  ws.on('reconnected', () => {
    connection = 'connected';
    latest.delete('orderBook');
    latest.delete('candle');
    latest.delete('market');
    latest.delete('balances');
    emit('connection', { status: connection });
    void spot
      .book(market, limit)
      .then((book) => {
        if (!latest.has('orderBook')) emit('orderBook', book);
      })
      .catch((error: unknown) =>
        console.error('Order book recovery failed:', error),
      );
  });
  ws.on('exception', (error) => console.error('WebSocket exception:', error));

  const server =
    command === 'serve'
      ? createServer(async (request, response) => {
          const host = request.headers.host;
          if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
            response.writeHead(403).end('Forbidden');
            return;
          }
          if (request.method !== 'GET') {
            response.writeHead(405).end('Method not allowed');
            return;
          }
          const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
          const json = (status: number, data: unknown) => {
            response.writeHead(status, {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            });
            response.end(JSON.stringify(data));
          };
          try {
            if (url.pathname === '/') {
              response.writeHead(200, {
                'content-type': 'text/html; charset=utf-8',
              });
              response.end(dashboard);
            } else if (url.pathname === '/api/stream') {
              json(200, {
                pair: market.pair,
                connection,
                latest: Object.fromEntries(latest),
              });
            } else if (url.pathname === '/events') {
              response.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
                connection: 'keep-alive',
              });
              for (const event of latest.values())
                response.write('data: ' + JSON.stringify(event) + '\n\n');
              listeners.add(response);
              request.on('close', () => listeners.delete(response));
            } else if (url.pathname === '/api/markets') {
              const format = url.searchParams.get('format');
              const rows = await spot.markets({
                quote: url.searchParams.get('quote') ?? undefined,
                search: url.searchParams.get('search') ?? undefined,
                limit: integer(
                  url.searchParams.get('limit') ?? '20',
                  'limit',
                  1,
                  5000,
                ),
              });
              if (format === 'csv') {
                response.writeHead(200, {
                  'content-type': 'text/csv; charset=utf-8',
                });
                response.end(csv(rows));
              } else json(200, rows);
            } else if (
              ['/api/snapshot', '/api/candles', '/api/trades'].includes(
                url.pathname,
              )
            ) {
              const selected = await spot.resolve(
                url.searchParams.get('pair') ?? market.pair,
              );
              if (url.pathname === '/api/snapshot')
                json(200, await spot.snapshot(selected));
              else if (url.pathname === '/api/trades')
                json(200, await spot.trades(selected, 50));
              else {
                const chosen = url.searchParams.get('interval') ?? interval;
                if (!isInterval(chosen))
                  throw new Error('Unsupported candle interval.');
                json(200, await spot.candles(selected, chosen, 24, false));
              }
            } else {
              json(404, { error: 'Not found' });
            }
          } catch (error) {
            json(400, {
              error: error instanceof Error ? error.message : 'Request failed',
            });
          }
        })
      : undefined;

  let finished = false;
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      ws.closeAll();
      for (const listener of listeners) listener.end();
      listeners.clear();
      server?.closeAllConnections();
      if (server?.listening) server.close();
      void writes
        .then(async () => {
          await recording?.close();
          recording = undefined;
        })
        .then(resolve, reject);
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
        console.error('Hyperliquid Spot dashboard: http://127.0.0.1:' + port);
      } else {
        timer = setTimeout(stop, seconds * 1000);
      }
      await ws.subscribe(subscriptions);
      if (connection === 'connecting') connection = 'subscribed';
    };
    start().catch((error: unknown) => {
      process.exitCode = 1;
      console.error(error instanceof Error ? error.message : error);
      stop();
    });
  });
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hyperliquid Spot dashboard</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;max-width:1100px;background:#10141c;color:#edf1f7}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}
section{background:#1b2230;padding:1rem;border-radius:8px;min-width:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:28rem;overflow:auto}
</style>
</head>
<body>
<h1>Live Hyperliquid Spot market</h1>
<p id="status">Connecting</p>
<main id="panels"></main>
<script>
const panels = new Map();
const events = new EventSource('/events');
events.onopen = () => document.getElementById('status').textContent = 'Connected';
events.onerror = () => document.getElementById('status').textContent = 'Reconnecting';
events.onmessage = (message) => {
  const event = JSON.parse(message.data);
  let output = panels.get(event.channel);
  if (!output) {
    const section = document.createElement('section');
    const heading = document.createElement('h2');
    heading.textContent = event.channel + ' (' + event.pair + ')';
    output = document.createElement('pre');
    section.append(heading, output);
    document.getElementById('panels').append(section);
    panels.set(event.channel, output);
  }
  output.textContent = JSON.stringify(event.data, null, 2);
};
</script>
</body>
</html>`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
