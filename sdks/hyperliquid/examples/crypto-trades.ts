import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  WebsocketClient as HyperliquidWebsocket,
  type Trade as HyperliquidTrade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import {
  MainClient as BinanceClient,
  WebsocketClient as BinanceWebsocket,
  WS_KEY_MAP as BinanceKeys,
  type RecentTradesParams,
  type RawTrade as BinanceTrade,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  WebsocketClient as BybitWebsocket,
  type GetPublicTradingHistoryParamsV5,
  type PublicTradeV5,
} from 'bybit-api';
import {
  RestClient as OkxClient,
  WebsocketClient as OkxWebsocket,
  type Trade as OkxTrade,
} from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  WebsocketClientV3 as BitgetWebsocket,
  WS_KEY_MAP as BitgetKeys,
  type BitgetInstTypeV3,
  type SpotHistoricTradesRequestV2,
  type WsTopicRequest as BitgetTopicRequest,
  type WsTopicV3 as BitgetTopic,
} from 'bitget-api';
import { SpotClient as KucoinClient, WebsocketClient as KucoinWebsocket } from 'kucoin-api';
import {
  RestClient as GateClient,
  WebsocketClient as GateWebsocket,
  type GetSpotTradesReq,
} from 'gateio-api';
import {
  CBExchangeClient as CoinbaseClient,
  WebsocketClient as CoinbaseWebsocket,
  WS_KEY_MAP as CoinbaseKeys,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  WebsocketClient as KrakenWebsocket,
  WS_KEY_MAP as KrakenKeys,
  type SpotGetRecentTradesParams,
  type SpotTradeData,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, WebsocketClient as HtxWebsocket } from '@siebly/htx-api';

const PAGE_SIZE = {
  hyperliquid: 10,
  binance: 1000,
  bybit: 60,
  okx: 100,
  bitget: 100,
  kucoin: 100,
  gateio: 1000,
  coinbase: 100,
  kraken: 1000,
  htx: 2000,
};
type Exchange = keyof typeof PAGE_SIZE;
const PAGINATED: readonly Exchange[] = ['okx', 'bitget', 'gateio', 'coinbase'];

type Side = 'buy' | 'sell';

interface Trade {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  id: string;
  time: number;
  price: number;
  quantity: number;
  value: number;
  side: Side;
}

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  value: number;
  buyVolume: number;
  sellVolume: number;
  trades: number;
  vwap: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}
function check(ok: boolean, message: unknown): asserts ok {
  if (!ok) throw new Error(typeof message === 'string' ? message : JSON.stringify(message));
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error)) {
    if (isRecord(error.body)) {
      if (typeof error.body.msg === 'string') return error.body.msg;
      if (typeof error.body.message === 'string') return error.body.message;
    }
    if (typeof error.message === 'string') return error.message;
  }
  return String(error);
}
function positive(value: string, name: string, max: number, integer = true): number {
  const n = Number(value);
  if (
    !value.trim() ||
    !Number.isFinite(n) ||
    n <= 0 ||
    n > max ||
    (integer && !Number.isSafeInteger(n))
  ) {
    throw new Error(
      '--' + name + ' must be ' + (integer ? 'an integer' : 'a number') + ' from 1 to ' + max,
    );
  }
  return n;
}

function symbolFor(exchange: Exchange, asset: string): string {
  switch (exchange) {
    case 'hyperliquid':
      return asset;
    case 'okx':
    case 'kucoin':
      return asset + '-USDT';
    case 'gateio':
      return asset + '_USDT';
    case 'coinbase':
      return asset + '-USD';
    case 'kraken':
      return (asset === 'BTC' ? 'XBT' : asset === 'DOGE' ? 'XDG' : asset) + 'USD';
    case 'htx':
      return asset.toLowerCase() + 'usdt';
    case 'binance':
    case 'bybit':
    case 'bitget':
      return asset + 'USDT';
  }
}

function numeric(value: unknown): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  )
    return NaN;
  return Number(value);
}

function tradeSide(value: unknown): Side | null {
  if (typeof value !== 'string') return null;
  switch (value.toLowerCase()) {
    case 'buy':
    case 'b':
      return 'buy';
    case 'sell':
    case 's':
    case 'a':
      return 'sell';
    default:
      return null;
  }
}

function opposite(value: unknown): Side | null {
  const side = tradeSide(value);
  return side === null ? null : side === 'buy' ? 'sell' : 'buy';
}

function assetQuote(exchange: Exchange): Trade['quote'] {
  if (exchange === 'hyperliquid') return 'USDC';
  return exchange === 'coinbase' || exchange === 'kraken' ? 'USD' : 'USDT';
}

function makeTrade(
  exchange: Exchange,
  asset: string,
  id: unknown,
  time: unknown,
  price: unknown,
  quantity: unknown,
  side: Side | null,
): Trade {
  const t = numeric(time);
  const p = numeric(price);
  const q = numeric(quantity);
  if (
    (typeof id !== 'string' && typeof id !== 'number') ||
    id === '' ||
    !Number.isFinite(t) ||
    t <= 0 ||
    !Number.isFinite(p) ||
    p <= 0 ||
    !Number.isFinite(q) ||
    q <= 0 ||
    side === null
  ) {
    throw new Error(exchange + ' returned an invalid trade');
  }
  return {
    exchange,
    symbol: symbolFor(exchange, asset),
    quote: assetQuote(exchange),
    market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
    id: String(id),
    time: Math.round(t),
    price: p,
    quantity: q,
    value: p * q,
    side,
  };
}

function compareIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function newestFirst(a: Trade, b: Trade): number {
  return b.time - a.time || compareIds(b.id, a.id);
}

function oldestCursor(trades: Trade[]): string {
  return trades.reduce((a, b) => (compareIds(a.id, b.id) <= 0 ? a : b)).id;
}

function keyOf(trade: Trade): string {
  // Hyperliquid identifies a trade by its time and tid together.
  return trade.exchange === 'hyperliquid'
    ? trade.exchange + ':' + trade.time + ':' + trade.id
    : trade.exchange + ':' + trade.id;
}

function fromHyperliquid(t: HyperliquidTrade, asset: string): Trade {
  return makeTrade(
    'hyperliquid',
    asset,
    t.tid,
    t.time,
    t.px,
    t.sz,
    t.side === 'B' ? 'buy' : 'sell',
  );
}
function fromBinance(t: BinanceTrade, asset: string): Trade {
  return makeTrade('binance', asset, t.id, t.time, t.price, t.qty, t.isBuyerMaker ? 'sell' : 'buy');
}
function fromBybit(t: PublicTradeV5, asset: string): Trade {
  return makeTrade('bybit', asset, t.execId, t.time, t.price, t.size, tradeSide(t.side));
}
function fromOkx(t: OkxTrade, asset: string): Trade {
  return makeTrade('okx', asset, t.tradeId, t.ts, t.px, t.sz, tradeSide(t.side));
}

const hyperliquid = new HyperliquidClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

async function withTimeout<T>(request: Promise<T>, exchange: Exchange): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(exchange + ' request timed out')), 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function requestPage(
  exchange: Exchange,
  asset: string,
  count: number,
  cursor?: string,
): Promise<Trade[]> {
  const symbol = symbolFor(exchange, asset);
  const limit = Math.min(count, PAGE_SIZE[exchange]);
  switch (exchange) {
    case 'hyperliquid': {
      const trades: HyperliquidTrade[] = await hyperliquid.getRecentTrades({
        coin: symbol,
      });
      return trades.map((t) => fromHyperliquid(t, asset));
    }
    case 'binance': {
      const params: RecentTradesParams = { symbol, limit };
      const trades = await binance.getRecentTrades(params);
      return trades.map((t) => fromBinance(t, asset));
    }
    case 'bybit': {
      const params: GetPublicTradingHistoryParamsV5 = {
        category: 'spot',
        symbol,
        limit,
      };
      const res = await bybit.getPublicTradingHistory(params);
      check(res.retCode === 0, res.retMsg);
      return res.result.list.map((t) => fromBybit(t, asset));
    }
    case 'okx': {
      const trades = await okx.getHistoricTrades({
        instId: symbol,
        limit: String(limit),
        type: '1',
        ...(cursor ? { after: cursor } : {}),
      });
      return trades.map((t) => fromOkx(t, asset));
    }
    case 'bitget': {
      const params: SpotHistoricTradesRequestV2 = {
        symbol,
        limit: String(limit),
        ...(cursor ? { idLessThan: cursor } : {}),
      };
      const res = await bitget.getSpotHistoricTrades(params);
      check(res.code === '00000', res.msg);
      return res.data.map((t) =>
        makeTrade('bitget', asset, t.tradeId, t.ts, t.price, t.size, tradeSide(t.side)),
      );
    }
    case 'kucoin': {
      const res = await kucoin.getTradeHistories({ symbol });
      check(res.code === '200000', res.code);
      return res.data.map((t) =>
        makeTrade(
          'kucoin',
          asset,
          t.sequence,
          t.time / 1_000_000,
          t.price,
          t.size,
          tradeSide(t.side),
        ),
      );
    }
    case 'gateio': {
      const params: GetSpotTradesReq = {
        currency_pair: symbol,
        limit,
        ...(cursor ? { last_id: cursor, reverse: true } : {}),
      };
      const trades = await gateio.getSpotTrades(params);
      return trades.map((t) =>
        makeTrade('gateio', asset, t.id, t.create_time_ms, t.price, t.amount, tradeSide(t.side)),
      );
    }
    case 'coinbase': {
      const res: unknown = await coinbase.getProductTrades({
        product_id: symbol,
        limit,
        ...(cursor ? { after: cursor } : {}),
      });
      check(Array.isArray(res), 'Coinbase returned an unexpected trades response');
      return res.map((t: unknown) => {
        check(isRecord(t) && typeof t.time === 'string', 'Coinbase returned an unexpected trade');
        // Coinbase reports the maker's side.
        return makeTrade(
          'coinbase',
          asset,
          t.trade_id,
          Date.parse(t.time),
          t.price,
          t.size,
          opposite(t.side),
        );
      });
    }
    case 'kraken': {
      const params: SpotGetRecentTradesParams = { pair: symbol, count: limit };
      const res = await kraken.getRecentTrades(params);
      check(!res.error?.length, res.error);
      const trades: Trade[] = [];
      for (const [key, rows] of Object.entries(res.result)) {
        if (key === 'last' || !Array.isArray(rows)) continue;
        for (const row of rows) {
          const t: SpotTradeData = row;
          trades.push(makeTrade('kraken', asset, t[6], t[2] * 1000, t[0], t[1], tradeSide(t[3])));
        }
      }
      return trades;
    }
    case 'htx': {
      const res = await htx.getHistoryTrades({ symbol, size: limit });
      check(res.status === 'ok', res.status);
      return res.data.flatMap((group) =>
        group.data.map((t) =>
          makeTrade('htx', asset, t['trade-id'], t.ts, t.price, t.amount, tradeSide(t.direction)),
        ),
      );
    }
  }
}

async function fetchTrades(
  exchange: Exchange,
  asset: string,
  count: number,
): Promise<{ trades: Trade[]; error?: string }> {
  const collected = new Map<string, Trade>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 50 && collected.size < count; page++) {
      const trades = await withTimeout(
        requestPage(exchange, asset, count - collected.size, cursor),
        exchange,
      );
      let added = 0;
      for (const t of trades) {
        const key = keyOf(t);
        if (!collected.has(key)) {
          collected.set(key, t);
          added++;
        }
      }
      if (!PAGINATED.includes(exchange) || added === 0 || trades.length === 0) break;
      cursor = oldestCursor(trades);
      if (collected.size < count) await sleep(150);
    }
  } catch (error) {
    return {
      trades: [...collected.values()].sort(newestFirst).slice(0, count),
      error: errorMessage(error),
    };
  }
  return { trades: [...collected.values()].sort(newestFirst).slice(0, count) };
}

function chronological(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => a.time - b.time || compareIds(a.id, b.id));
}

function summarise(trades: Trade[]) {
  const sorted = chronological(trades);
  let volume = 0;
  let value = 0;
  let buyVolume = 0;
  let sellVolume = 0;
  let buyValue = 0;
  let sellValue = 0;
  for (const t of sorted) {
    volume += t.quantity;
    value += t.value;
    if (t.side === 'buy') {
      buyVolume += t.quantity;
      buyValue += t.value;
    } else {
      sellVolume += t.quantity;
      sellValue += t.value;
    }
  }
  return {
    trades: sorted.length,
    from: sorted.length ? new Date(sorted[0].time).toISOString() : null,
    to: sorted.length ? new Date(sorted[sorted.length - 1].time).toISOString() : null,
    open: sorted.length ? sorted[0].price : null,
    high: sorted.length ? sorted.reduce((h, t) => Math.max(h, t.price), -Infinity) : null,
    low: sorted.length ? sorted.reduce((l, t) => Math.min(l, t.price), Infinity) : null,
    close: sorted.length ? sorted[sorted.length - 1].price : null,
    volume,
    value,
    vwap: volume > 0 ? value / volume : null,
    buyVolume,
    sellVolume,
    buyValue,
    sellValue,
    delta: buyVolume - sellVolume,
  };
}

function buildCandles(trades: Trade[], seconds: number): Candle[] {
  const candles = new Map<number, Candle>();
  const step = seconds * 1000;
  for (const t of chronological(trades)) {
    const time = Math.floor(t.time / step) * step;
    let c = candles.get(time);
    if (!c) {
      c = {
        time,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: 0,
        value: 0,
        buyVolume: 0,
        sellVolume: 0,
        trades: 0,
        vwap: 0,
      };
      candles.set(time, c);
    }
    c.high = Math.max(c.high, t.price);
    c.low = Math.min(c.low, t.price);
    c.close = t.price;
    c.volume += t.quantity;
    c.value += t.value;
    if (t.side === 'buy') c.buyVolume += t.quantity;
    else c.sellVolume += t.quantity;
    c.trades++;
    c.vwap = c.value / c.volume;
  }
  return [...candles.values()];
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function toCsv(trades: Trade[]): string {
  const columns = [
    'exchange',
    'symbol',
    'market',
    'quote',
    'id',
    'time',
    'price',
    'quantity',
    'value',
    'side',
  ];
  const rows = trades.map((t) =>
    [
      t.exchange,
      t.symbol,
      t.market,
      t.quote,
      t.id,
      new Date(t.time).toISOString(),
      t.price,
      t.quantity,
      t.value,
      t.side,
    ]
      .map(csvCell)
      .join(','),
  );
  return [columns.join(','), ...rows].join('\n') + '\n';
}

async function main() {
  const allExchanges = Object.keys(PAGE_SIZE).filter(isExchange);
  const { values } = parseArgs({
    options: {
      asset: { type: 'string', default: 'BTC' },
      count: { type: 'string', default: '100' },
      exchanges: { type: 'string', default: allExchanges.join(',') },
      candle: { type: 'string', default: '10' },
      'min-value': { type: 'string', default: '0' },
      csv: { type: 'string' },
      json: { type: 'string' },
      jsonl: { type: 'string' },
      live: { type: 'boolean', default: false },
      serve: { type: 'boolean', default: false },
      seconds: { type: 'string', default: '15' },
      port: { type: 'string', default: '8080' },
    },
  });
  const asset = values.asset.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error('--asset must be a ticker such as BTC');
  const count = positive(values.count, 'count', 5000);
  const candleSeconds = positive(values.candle, 'candle', 86_400);
  const seconds = positive(values.seconds, 'seconds', 86_400);
  const port = positive(values.port, 'port', 65535);
  const minValue = Number(values['min-value']);
  if (!values['min-value'].trim() || !Number.isFinite(minValue) || minValue < 0) {
    throw new Error('--min-value must be zero or a positive number');
  }
  const exchanges = [...new Set(values.exchanges.split(',').map((item) => item.trim()))].map(
    (name) => {
      if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
      return name;
    },
  );
  const streaming = values.live || values.serve;

  const data = new Map<Exchange, Map<string, Trade>>(
    exchanges.map((exchange) => [exchange, new Map<string, Trade>()]),
  );
  const errors = new Map<Exchange, string>();
  const received = new Map<Exchange, number>(exchanges.map((exchange) => [exchange, 0]));
  const reconnects = new Map<Exchange, number>(exchanges.map((exchange) => [exchange, 0]));
  let duplicates = 0;
  let dropped = 0;
  const maxPerExchange = 20_000;

  function tradesFor(exchange: Exchange): Trade[] {
    return [...(data.get(exchange)?.values() ?? [])].sort(newestFirst);
  }
  function selectedTrades(): Trade[] {
    return exchanges
      .flatMap((exchange) => tradesFor(exchange))
      .filter((t) => t.value >= minValue)
      .sort(newestFirst);
  }
  function details(exchange: Exchange) {
    const trades = tradesFor(exchange);
    return {
      exchange,
      symbol: symbolFor(exchange, asset),
      quote: assetQuote(exchange),
      summary: summarise(trades),
      candles: buildCandles(trades, candleSeconds),
      error: errors.get(exchange) ?? null,
      ...(streaming
        ? {
            streamTrades: received.get(exchange) ?? 0,
            reconnects: reconnects.get(exchange) ?? 0,
          }
        : {}),
    };
  }

  if (!streaming) {
    if (values.jsonl) throw new Error('--jsonl requires --live or --serve');
    await Promise.all(
      exchanges.map(async (exchange) => {
        const result = await fetchTrades(exchange, asset, count);
        const rows = data.get(exchange);
        for (const t of result.trades) rows?.set(keyOf(t), t);
        if (result.error) {
          errors.set(exchange, result.error);
          console.error(exchange + ': ' + result.error);
        }
      }),
    );
  } else {
    await stream();
  }

  async function stream() {
    const closers: (() => void)[] = [];
    const subscriptions: [Exchange, () => unknown][] = [];
    const noop = () => {};
    const logger = { trace: noop, info: noop, error: noop };
    let stopped = false;
    let pending: Trade[] = [];
    let writes = Promise.resolve();
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    if (values.jsonl) {
      await mkdir(dirname(values.jsonl), { recursive: true });
      await writeFile(values.jsonl, '', { flag: 'wx' });
    }
    function flush() {
      if (!values.jsonl || pending.length === 0) return;
      const file = values.jsonl;
      const content = pending.map((t) => JSON.stringify(serialise(t)) + '\n').join('');
      pending = [];
      writes = writes
        .then(() => appendFile(file, content))
        .catch((error: unknown) => {
          console.error('Could not write JSONL: ' + errorMessage(error));
          process.exitCode = 1;
          finish();
        });
    }
    function report(exchange: Exchange, problem: string) {
      if (stopped) return;
      if (errors.get(exchange) !== problem) console.error(exchange + ': ' + problem);
      errors.set(exchange, problem);
    }
    function reconnected(exchange: Exchange) {
      if (stopped) return;
      reconnects.set(exchange, (reconnects.get(exchange) ?? 0) + 1);
      console.error(exchange + ': WebSocket connection interrupted; some trades may be missing');
    }
    function receive(exchange: Exchange, create: () => Trade) {
      if (stopped) return;
      let t: Trade;
      try {
        t = create();
      } catch (error) {
        report(exchange, errorMessage(error));
        return;
      }
      const rows = data.get(exchange);
      if (!rows) return;
      const key = keyOf(t);
      if (rows.has(key)) {
        duplicates++;
        return;
      }
      rows.set(key, t);
      received.set(exchange, (received.get(exchange) ?? 0) + 1);
      errors.delete(exchange);
      if (rows.size > maxPerExchange) {
        const first = rows.keys().next();
        if (!first.done) rows.delete(first.value);
        dropped++;
      }
      if (values.jsonl && t.value >= minValue) pending.push(t);
    }

    for (const exchange of exchanges) {
      const symbol = symbolFor(exchange, asset);
      switch (exchange) {
        case 'hyperliquid': {
          const ws = new HyperliquidWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnecting', () => reconnected(exchange));
          ws.on('message', (event) => {
            if (event.channel !== 'trades') return;
            for (const t of event.data) {
              if (t.coin === symbol) receive(exchange, () => fromHyperliquid(t, asset));
            }
          });
          const subscription: WebsocketSubscription = {
            type: 'trades',
            coin: symbol,
          };
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => ws.subscribe(subscription)]);
          break;
        }
        case 'binance': {
          const ws = new BinanceWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnecting', () => reconnected(exchange));
          ws.on('message', (message: unknown) => {
            if (!isRecord(message) || message.e !== 'trade' || message.s !== symbol) return;
            if (typeof message.m !== 'boolean') {
              report(exchange, 'Binance returned an invalid trade');
              return;
            }
            const side: Side = message.m ? 'sell' : 'buy';
            receive(exchange, () =>
              makeTrade(exchange, asset, message.t, message.T, message.p, message.q, side),
            );
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => ws.subscribeSpotTrades(symbol, BinanceKeys.main3)]);
          break;
        }
        case 'bybit': {
          const ws = new BybitWebsocket({}, logger);
          const topic = 'publicTrade.' + symbol;
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || message.topic !== topic) return;
            for (const t of records(message.data)) {
              if (t.s === symbol) {
                receive(exchange, () =>
                  makeTrade(exchange, asset, t.i, t.T, t.p, t.v, tradeSide(t.S)),
                );
              }
            }
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => Promise.all(ws.subscribeV5([topic], 'spot'))]);
          break;
        }
        case 'okx': {
          const ws = new OkxWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || !isRecord(message.arg)) return;
            if (message.arg.channel !== 'trades' || message.arg.instId !== symbol) return;
            for (const t of records(message.data)) {
              receive(exchange, () =>
                makeTrade(exchange, asset, t.tradeId, t.ts, t.px, t.sz, tradeSide(t.side)),
              );
            }
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([
            exchange,
            () => Promise.all(ws.subscribe([{ channel: 'trades', instId: symbol }])),
          ]);
          break;
        }
        case 'bitget': {
          const ws = new BitgetWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || !isRecord(message.arg)) return;
            const arg = message.arg;
            if (arg.topic !== 'publicTrade' || arg.symbol !== symbol) return;
            for (const t of records(message.data)) {
              receive(exchange, () =>
                makeTrade(exchange, asset, t.i, t.T, t.p, t.v, tradeSide(t.S)),
              );
            }
          });
          const subscription: BitgetTopicRequest<
            BitgetTopic,
            { instType: BitgetInstTypeV3; symbol: string }
          >[] = [{ topic: 'publicTrade', payload: { instType: 'spot', symbol } }];
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => ws.subscribe(subscription, BitgetKeys.v3Public)]);
          break;
        }
        case 'kucoin': {
          const ws = new KucoinWebsocket({}, logger);
          const topic = '/market/match:' + symbol;
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || message.topic !== topic || !isRecord(message.data)) return;
            const t = message.data;
            receive(exchange, () =>
              makeTrade(
                exchange,
                asset,
                t.sequence,
                numeric(t.time) / 1_000_000,
                t.price,
                t.size,
                tradeSide(t.side),
              ),
            );
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => ws.subscribe([topic], 'spotPublicV1')]);
          break;
        }
        case 'gateio': {
          const ws = new GateWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || message.channel !== 'spot.trades') return;
            if (message.event !== 'update' || !isRecord(message.result)) return;
            const t = message.result;
            if (t.currency_pair !== symbol) return;
            receive(exchange, () =>
              makeTrade(
                exchange,
                asset,
                t.id,
                t.create_time_ms,
                t.price,
                t.amount,
                tradeSide(t.side),
              ),
            );
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([
            exchange,
            () => ws.subscribe({ topic: 'spot.trades', payload: [symbol] }, 'spotV4'),
          ]);
          break;
        }
        case 'coinbase': {
          const ws = new CoinbaseWebsocket({}, logger);
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnect', () => reconnected(exchange));
          ws.on('update', (message: unknown) => {
            if (!isRecord(message) || message.channel !== 'market_trades') return;
            for (const event of records(message.events)) {
              for (const t of records(event.trades)) {
                if (t.product_id !== symbol) continue;
                receive(exchange, () =>
                  makeTrade(
                    exchange,
                    asset,
                    t.trade_id,
                    typeof t.time === 'string' ? Date.parse(t.time) : NaN,
                    t.price,
                    t.size,
                    opposite(t.side),
                  ),
                );
              }
            }
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([
            exchange,
            () =>
              ws.subscribe(
                [
                  {
                    topic: 'market_trades',
                    payload: { product_ids: [symbol] },
                  },
                  { topic: 'heartbeats' },
                ],
                CoinbaseKeys.advTradeMarketData,
              ),
          ]);
          break;
        }
        case 'kraken': {
          const ws = new KrakenWebsocket({}, logger);
          const pair = asset + '/USD';
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnecting', () => reconnected(exchange));
          ws.on('message', (message: unknown) => {
            if (!isRecord(message) || message.channel !== 'trade') return;
            for (const t of records(message.data)) {
              if (t.symbol !== pair) continue;
              receive(exchange, () =>
                makeTrade(
                  exchange,
                  asset,
                  t.trade_id,
                  typeof t.timestamp === 'string' ? Date.parse(t.timestamp) : NaN,
                  t.price,
                  t.qty,
                  tradeSide(t.side),
                ),
              );
            }
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([
            exchange,
            () =>
              ws.subscribe(
                { topic: 'trade', payload: { symbol: [pair], snapshot: true } },
                KrakenKeys.spotPublicV2,
              ),
          ]);
          break;
        }
        case 'htx': {
          const ws = new HtxWebsocket({}, logger);
          const topic = 'market.' + symbol + '.trade.detail';
          ws.on('exception', () => report(exchange, 'WebSocket error'));
          ws.on('reconnecting', () => reconnected(exchange));
          ws.on('message', (message: unknown) => {
            if (!isRecord(message) || message.ch !== topic || !isRecord(message.tick)) return;
            for (const t of records(message.tick.data)) {
              receive(exchange, () =>
                makeTrade(
                  exchange,
                  asset,
                  t.tradeId,
                  t.ts,
                  t.price,
                  t.amount,
                  tradeSide(t.direction),
                ),
              );
            }
          });
          closers.push(() => ws.closeAll());
          subscriptions.push([exchange, () => ws.subscribe(topic, 'spotPublic')]);
          break;
        }
      }
    }

    const browsers = new Set<ServerResponse>();
    const json = (response: ServerResponse, body: unknown) => {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(body));
    };
    const server = createServer((request, response) => {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end();
        return;
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const exchange = url.searchParams.get('exchange');
      let chosen = exchanges;
      if (exchange !== null) {
        if (!isExchange(exchange) || !data.has(exchange)) {
          response.writeHead(400).end('Unknown or unselected exchange');
          return;
        }
        chosen = [exchange];
      }
      if (url.pathname === '/trades') {
        const threshold = Number(url.searchParams.get('minValue') ?? minValue);
        if (!Number.isFinite(threshold) || threshold < 0) {
          response.writeHead(400).end('minValue must be zero or a positive number');
          return;
        }
        json(
          response,
          chosen
            .flatMap((name) => tradesFor(name))
            .filter((t) => t.value >= threshold)
            .sort(newestFirst)
            .slice(0, 500)
            .map(serialise),
        );
      } else if (url.pathname === '/summary') {
        json(response, chosen.map(details));
      } else if (url.pathname === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(browserPage(asset));
      } else if (url.pathname === '/events') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
        response.write('data: ' + JSON.stringify(selectedTrades().slice(0, 100)) + '\n\n');
        browsers.add(response);
        request.on('close', () => browsers.delete(response));
      } else {
        response.writeHead(404).end();
      }
    });

    const timer = values.serve ? undefined : setTimeout(() => finish(), seconds * 1000);
    const flushTimer = setInterval(flush, 1000);
    let ticks = 0;
    const interval = setInterval(() => {
      ticks++;
      if (values.serve) {
        if (browsers.size) {
          const message = 'data: ' + JSON.stringify(selectedTrades().slice(0, 100)) + '\n\n';
          for (const browser of browsers) {
            if (!browser.writableNeedDrain) browser.write(message);
          }
        }
      } else if (ticks % 5 === 0) {
        console.error(exchanges.map((e) => e + ': ' + (received.get(e) ?? 0)).join(', '));
      }
    }, 1000);

    const stop = () => finish();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      if (values.serve) {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolve();
          });
        });
        server.on('error', (error) => {
          console.error('HTTP server error:', error.message);
          process.exitCode = 1;
          finish();
        });
        console.error('Open http://127.0.0.1:' + port);
      }
      for (const [exchange, subscribe] of subscriptions) {
        Promise.resolve()
          .then(subscribe)
          .catch((error: unknown) =>
            report(exchange, 'Could not subscribe: ' + errorMessage(error)),
          );
      }
      await finished;
    } finally {
      stopped = true;
      clearTimeout(timer);
      clearInterval(interval);
      clearInterval(flushTimer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      for (const close of closers) close();
      for (const browser of browsers) browser.end();
      browsers.clear();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      flush();
      await writes;
    }
    if (duplicates) console.error('Duplicate stream trades ignored: ' + duplicates);
    if (dropped) {
      console.error(
        'Older trades removed from memory: ' + dropped + '. Summaries cover retained trades only.',
      );
    }
  }

  const selected = selectedTrades();
  if (selected.length) {
    console.log('Latest trades');
    console.table(
      selected.slice(0, 10).map((t) => ({
        exchange: t.exchange,
        time: new Date(t.time).toISOString(),
        side: t.side,
        price: t.price,
        quantity: t.quantity,
        quote: t.quote,
        value: Number(t.value.toFixed(2)),
      })),
    );
  }
  console.table(
    exchanges.map((exchange) => {
      const s = summarise(tradesFor(exchange));
      return {
        exchange,
        trades: s.trades,
        volume: Number(s.volume.toFixed(6)),
        vwap: s.vwap === null ? null : Number(s.vwap.toFixed(4)),
        buy: Number(s.buyVolume.toFixed(6)),
        sell: Number(s.sellVolume.toFixed(6)),
        delta: Number(s.delta.toFixed(6)),
      };
    }),
  );

  async function save(file: string, content: string) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    console.error('Saved ' + file);
  }
  if (values.csv) await save(values.csv, toCsv(selected));
  if (values.json) {
    await save(
      values.json,
      JSON.stringify(
        {
          asset,
          mode: streaming ? 'websocket' : 'rest',
          generatedAt: new Date().toISOString(),
          candleSeconds,
          minValue,
          exchanges: exchanges.map(details),
          trades: selected.map(serialise),
        },
        null,
        2,
      ) + '\n',
    );
  }
  if (errors.size || exchanges.every((exchange) => data.get(exchange)?.size === 0)) {
    process.exitCode = 1;
  }
}

function serialise(t: Trade) {
  return { ...t, time: new Date(t.time).toISOString() };
}

function browserPage(asset: string): string {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${asset} live trades</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; }
table { border-collapse: collapse; width: 100%; max-width: 60rem; }
th, td { padding: .5rem; border-bottom: 1px solid #ddd; text-align: left; }
</style>
</head>
<body>
<h1>${asset} live trades</h1>
<p id="connection">Connecting...</p>
<table>
<thead><tr><th>Time (UTC)</th><th>Exchange</th><th>Taker side</th><th>Price</th><th>Quantity</th><th>Value</th></tr></thead>
<tbody id="trades"></tbody>
</table>
<script>
const connection = document.getElementById('connection');
const body = document.getElementById('trades');
const events = new EventSource('/events');
events.onmessage = (event) => {
  connection.textContent = 'Connected';
  const rows = JSON.parse(event.data).map((trade) => {
    const row = document.createElement('tr');
    for (const value of [new Date(trade.time).toISOString().slice(11, 23), trade.exchange, trade.side, trade.price + ' ' + trade.quote, trade.quantity, trade.value.toFixed(2) + ' ' + trade.quote]) {
      const cell = document.createElement('td');
      cell.textContent = value === null ? 'n/a' : String(value);
      row.appendChild(cell);
    }
    return row;
  });
  body.replaceChildren(...rows);
};
events.onerror = () => {
  connection.textContent = 'Disconnected. Waiting to reconnect...';
};
</script>
</body>
</html>`;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
