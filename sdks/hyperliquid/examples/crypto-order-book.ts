import { appendFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type SpotOrderBookParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotOrderBookReq } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  receivedAt: string;
  exchangeTime: string | null;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, 'exchange' | 'receivedAt' | 'exchangeTime'> & {
  time?: string | number;
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === '' ||
    size === '' ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error('The exchange returned an invalid order book level');
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error('No order book returned by ' + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: 'USDT', market: 'spot' } as const;
  switch (exchange) {
    case 'hyperliquid': {
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await new HyperliquidClient().getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: 'USDC',
        market:
          book.coin.startsWith('@') || book.coin.includes('/')
            ? 'spot'
            : 'perpetual',
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case 'binance': {
      const symbol = asset + 'USDT';
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await new BinanceClient().getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'bybit': {
      const symbol = asset + 'USDT';
      const params: GetOrderbookParamsV5 = {
        category: 'spot',
        symbol,
        limit: depth,
      };
      const res = await new BybitClient().getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case 'okx': {
      const symbol = asset + '-USDT';
      const [book] = await new OkxClient().getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case 'bitget': {
      const symbol = asset + 'USDT';
      const res = await new BitgetClient().getSpotOrderBookDepth({
        symbol,
        type: 'step0',
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'kucoin': {
      const symbol = asset + '-USDT';
      const res = await new KucoinClient().getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'gateio': {
      const symbol = asset + '_USDT';
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await new GateClient().getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'coinbase': {
      const symbol = asset + '-USD';
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case 'kraken': {
      const pair = (asset === 'BTC' ? 'XBT' : asset) + 'USD';
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await new KrakenClient().getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'htx': {
      const symbol = asset.toLowerCase() + 'usdt';
      const params: SpotGetDepthReq = {
        symbol,
        type: 'step0',
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      };
      const res = await new HtxClient().getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

async function fetchBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<Book> {
  const { time, ...raw } = await requestBook(exchange, asset, depth);
  const positive = (l: Level) => l.size > 0;
  const bids = raw.bids
    .filter(positive)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter(positive)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error('The order book has an empty side');
  let exchangeTime: string | null = null;
  if (time !== undefined && time !== '') {
    const date = new Date(
      typeof time === 'string' && /^\d+$/.test(time) ? Number(time) : time,
    );
    if (Number.isFinite(date.getTime())) exchangeTime = date.toISOString();
  }
  return {
    ...raw,
    exchange,
    receivedAt: new Date().toISOString(),
    exchangeTime,
    bids,
    asks,
  };
}

function estimate(
  levels: Level[],
  quantity: number,
  mid: number,
  side: 'buy' | 'sell',
) {
  let remaining = quantity;
  let filled = 0;
  let cost = 0;
  for (const l of levels) {
    const taken = Math.min(remaining, l.size);
    filled += taken;
    cost += taken * l.price;
    remaining -= taken;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const averagePrice = filled > 0 ? cost / filled : null;
  const direction = side === 'buy' ? 1 : -1;
  return {
    quantity,
    filled,
    unfilled: remaining,
    averagePrice,
    costFromMidBps:
      averagePrice === null
        ? null
        : (direction * (averagePrice - mid) * 10_000) / mid,
  };
}

function summarise(book: Book, bandBps: number, quantity: number) {
  const bestBid = book.bids[0].price;
  const bestAsk = book.asks[0].price;
  const mid = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const lower = mid * (1 - bandBps / 10_000);
  const upper = mid * (1 + bandBps / 10_000);
  const value = (levels: Level[]) =>
    levels.reduce((sum, l) => sum + l.price * l.size, 0);
  const bidDepth = value(book.bids.filter((l) => l.price >= lower));
  const askDepth = value(book.asks.filter((l) => l.price <= upper));
  const total = bidDepth + askDepth;
  const lastBid = book.bids[book.bids.length - 1];
  const lastAsk = book.asks[book.asks.length - 1];
  return {
    exchange: book.exchange,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    bestBid,
    bestAsk,
    mid,
    spread,
    spreadBps: (spread * 10_000) / mid,
    bidDepth,
    askDepth,
    imbalance: total > 0 ? (bidDepth - askDepth) / total : null,
    // False means the retained levels end before the edge of the requested band.
    bandCovered: lastBid.price <= lower && lastAsk.price >= upper,
    buy: estimate(book.asks, quantity, mid, 'buy'),
    sell: estimate(book.bids, quantity, mid, 'sell'),
  };
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positiveNumber(value: string, name: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive number');
  }
  return n;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + ms / 1000 + ' s')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function round(value: number | null, digits = 2): number | null {
  if (value === null) return null;
  if (value !== 0 && Math.abs(value) < 0.01)
    return Number(value.toPrecision(4));
  return Number(value.toFixed(digits));
}

async function main() {
  const { values } = parseArgs({
    options: {
      asset: { type: 'string', default: 'BTC' },
      depth: { type: 'string', default: '100' },
      band: { type: 'string', default: '2' },
      quantity: { type: 'string', default: '0.1' },
      exchanges: { type: 'string', default: EXCHANGES.join(',') },
      json: { type: 'string' },
      csv: { type: 'string' },
      record: { type: 'string' },
      count: { type: 'string', default: '10' },
      interval: { type: 'string', default: '10' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8080' },
    },
  });

  const input = values.asset.trim();
  const hip3 = /^([A-Za-z0-9]+):([A-Za-z0-9]+)$/.exec(input);
  let asset: string;
  if (hip3) asset = hip3[1].toLowerCase() + ':' + hip3[2].toUpperCase();
  else if (/^@\d+$/.test(input) || /^k[A-Z0-9]+$/.test(input)) asset = input;
  else if (/^[A-Za-z0-9]{1,20}$/.test(input)) asset = input.toUpperCase();
  else
    throw new Error(
      '--asset must be a ticker such as BTC, or a Hyperliquid identifier',
    );

  const hyperliquidOnly = Boolean(hip3) || asset.startsWith('@');
  const hasSelection = process.argv
    .slice(2)
    .some((arg) => arg === '--exchanges' || arg.startsWith('--exchanges='));
  const selected =
    hyperliquidOnly && !hasSelection ? 'hyperliquid' : values.exchanges;
  const exchanges = [
    ...new Set(selected.split(',').map((v) => v.trim().toLowerCase())),
  ].map((v) => {
    if (!isExchange(v))
      throw new Error(
        'Unknown exchange "' + v + '". Use: ' + EXCHANGES.join(', '),
      );
    return v;
  });
  if (
    hyperliquidOnly &&
    (exchanges.length !== 1 || exchanges[0] !== 'hyperliquid')
  ) {
    throw new Error(
      'Hyperliquid market identifiers require --exchanges hyperliquid',
    );
  }

  const depth = Number(values.depth);
  if (![5, 10, 20, 50, 100].includes(depth)) {
    throw new Error('--depth must be 5, 10, 20, 50 or 100');
  }
  const band = positiveNumber(values.band, 'band');
  if (band >= 10_000)
    throw new Error('--band must be less than 10000 basis points');
  const quantity = positiveNumber(values.quantity, 'quantity');

  async function snapshot() {
    const settled = await Promise.allSettled(
      exchanges.map((exchange) =>
        withTimeout(fetchBook(exchange, asset, depth), 15_000),
      ),
    );
    const books: Array<Book & { summary: ReturnType<typeof summarise> }> = [];
    const errors: Array<{ exchange: Exchange; error: string }> = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        books.push({
          ...result.value,
          summary: summarise(result.value, band, quantity),
        });
      } else {
        errors.push({
          exchange: exchanges[index],
          error: errorMessage(result.reason),
        });
      }
    });
    return {
      asset,
      capturedAt: new Date().toISOString(),
      depth,
      bandBps: band,
      quantity,
      books,
      errors,
    };
  }

  if (values.serve) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('--port must be an integer from 1 to 65535');
    }
    let cached:
      | { at: number; data: Awaited<ReturnType<typeof snapshot>> }
      | undefined;
    let pending: ReturnType<typeof snapshot> | undefined;
    async function sharedSnapshot() {
      if (cached && Date.now() - cached.at < 2_000) return cached.data;
      if (!pending) {
        pending = snapshot()
          .then((data) => {
            cached = { at: Date.now(), data };
            return data;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return pending;
    }
    const server = createServer(async (req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method !== 'GET') {
        res
          .writeHead(405, { Allow: 'GET' })
          .end(JSON.stringify({ error: 'Use GET' }));
        return;
      }
      if (path !== '/orderbook' && path !== '/summary') {
        res
          .writeHead(404)
          .end(JSON.stringify({ error: 'Use /orderbook or /summary' }));
        return;
      }
      try {
        const data = await sharedSnapshot();
        const body =
          path === '/summary'
            ? {
                ...data,
                books: undefined,
                summaries: data.books.map((b) => b.summary),
              }
            : data;
        res.writeHead(data.books.length ? 200 : 502).end(JSON.stringify(body));
      } catch (error) {
        res.writeHead(502).end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(
        'Order book API listening on http://127.0.0.1:' + port + '/orderbook',
      );
    });
    return;
  }

  const files = [values.json, values.csv, values.record].filter(
    (f): f is string => f !== undefined,
  );
  if (new Set(files).size !== files.length)
    throw new Error('Use a different file for each output');

  const count = values.record ? Number(values.count) : 1;
  if (!Number.isInteger(count) || count < 1 || count > 10_000) {
    throw new Error('--count must be an integer from 1 to 10000');
  }
  const interval = positiveNumber(values.interval, 'interval');
  if (interval < 2) throw new Error('--interval must be at least 2 seconds');

  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());

  for (let i = 0; i < count && !controller.signal.aborted; i++) {
    const data = await snapshot();
    console.log(asset + ': order books captured at ' + data.capturedAt);
    console.table(
      data.books.map(({ summary: s }) => ({
        exchange: s.exchange,
        quote: s.quote,
        bid: s.bestBid,
        ask: s.bestAsk,
        spreadBps: round(s.spreadBps),
        bidDepth: round(s.bidDepth),
        askDepth: round(s.askDepth),
        imbalance: round(s.imbalance, 3),
        bandCovered: s.bandCovered,
      })),
    );
    console.table(
      data.books.map(({ summary: s }) => ({
        exchange: s.exchange,
        buyAverage: round(s.buy.averagePrice),
        buyFromMidBps: round(s.buy.costFromMidBps),
        buyUnfilled: round(s.buy.unfilled, 8),
        sellAverage: round(s.sell.averagePrice),
        sellFromMidBps: round(s.sell.costFromMidBps),
        sellUnfilled: round(s.sell.unfilled, 8),
      })),
    );
    for (const e of data.errors) console.error(e.exchange + ': ' + e.error);

    if (values.json)
      await writeFile(values.json, JSON.stringify(data, null, 2) + '\n');
    if (values.csv) {
      const lines = [
        'exchange,symbol,quote,market,received_at,side,level,price,size',
      ];
      for (const b of data.books) {
        for (const side of ['bid', 'ask'] as const) {
          const levels = side === 'bid' ? b.bids : b.asks;
          levels.forEach((l, index) => {
            lines.push(
              [
                b.exchange,
                b.symbol,
                b.quote,
                b.market,
                b.receivedAt,
                side,
                index + 1,
                l.price,
                l.size,
              ].join(','),
            );
          });
        }
      }
      await writeFile(values.csv, lines.join('\n') + '\n');
    }
    if (values.record)
      await appendFile(values.record, JSON.stringify(data) + '\n');
    if (data.errors.length) process.exitCode = data.books.length ? 2 : 1;
    if (i + 1 < count) {
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  }
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
