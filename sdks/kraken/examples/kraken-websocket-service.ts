import { appendFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { crc32 } from 'node:zlib';
import {
  DerivativesClient,
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type FuturesInstrument,
  type SpotAssetPair,
  type SpotGetOHLCParams,
  type WSDerivativesPublicTopic,
  type WsKey,
  type WSSpotPublicTopic,
  type WSSpotPublicBookParams,
  type WSTopicRequest,
} from '@siebly/kraken-api';

type MarketType = 'spot' | 'futures';
type Depth = NonNullable<WSSpotPublicBookParams['depth']>;

interface Level {
  price: number;
  qty: number;
}
interface Trade extends Level {
  id: string;
  side: string;
  time: number;
}
interface Candle {
  start: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number;
  trades: number;
}
interface Market {
  id: string;
  type: MarketType;
  symbol: string;
  wsKey: WsKey;
  precision: Pick<SpotAssetPair, 'pair_decimals' | 'lot_decimals'> | null;
  contract: Pick<
    FuturesInstrument,
    'type' | 'contractSize' | 'tickSize'
  > | null;
  ticker: Record<string, unknown> | null;
  bids: Map<number, number>;
  asks: Map<number, number>;
  bookReady: boolean;
  sequence: number | null;
  verified: number;
  resyncs: number;
  resync: 'idle' | 'unsubscribing' | 'subscribing';
  resyncStarted: number;
  candles: Map<string, Candle>;
  trades: Trade[];
  tradeIds: Set<string>;
  buyVolume: number;
  sellVolume: number;
  updatedAt: number;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    depth: { type: 'string', default: '10' },
    interval: { type: 'string', default: '1' },
    port: { type: 'string', default: '8788' },
    record: { type: 'string' },
    duration: { type: 'string' },
  },
});

function integer(value: string, name: string, min: number, max: number) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

const depths: Depth[] = [10, 25, 100, 500, 1000];
const intervals: NonNullable<SpotGetOHLCParams['interval']>[] = [
  1, 5, 15, 30, 60, 240, 1440, 10080, 21600,
];
const depth = depths.find((d) => String(d) === values.depth);
const interval = intervals.find((i) => String(i) === values.interval);
if (!depth) throw new Error('--depth must be one of ' + depths.join(', '));
if (!interval) {
  throw new Error('--interval must be one of ' + intervals.join(', '));
}
const port = integer(values.port, 'port', 1, 65535);
const duration = values.duration
  ? integer(values.duration, 'duration', 1, 86400)
  : null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function num(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Expected a finite number in a Kraken message');
  }
  return value;
}
function records(value: unknown): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error('Expected a list in a Kraken message');
  }
  return value;
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const spotRest = new SpotClient();
const futuresRest = new DerivativesClient();
const ws = new WebsocketClient();
const markets = new Map<string, Market>();
const listeners = new Set<ServerResponse>();
let stopped = false;
let systemStatus: string | null = null;
let writes = Promise.resolve();
let pendingWrites = 0;

function topics(market: Market): {
  spot: WSTopicRequest<WSSpotPublicTopic>[];
  futures: WSTopicRequest<WSDerivativesPublicTopic>[];
} {
  const symbol = [market.symbol];
  const product_ids = [market.symbol];
  if (market.type === 'futures') {
    return {
      spot: [],
      futures: [
        { topic: 'ticker', payload: { product_ids } },
        { topic: 'book', payload: { product_ids } },
        { topic: 'trade', payload: { product_ids } },
      ],
    };
  }
  return {
    spot: [
      {
        topic: 'ticker',
        payload: { symbol, event_trigger: 'bbo', snapshot: true },
      },
      bookTopic(market),
      { topic: 'trade', payload: { symbol, snapshot: true } },
      {
        topic: 'ohlc',
        payload: { symbol, interval, snapshot: true },
      },
    ],
    futures: [],
  };
}

function bookTopic(market: Market): WSTopicRequest<'book'> {
  return market.type === 'spot'
    ? {
        topic: 'book',
        payload: { symbol: [market.symbol], depth, snapshot: true },
      }
    : { topic: 'book', payload: { product_ids: [market.symbol] } };
}

function clearBook(market: Market) {
  market.bids.clear();
  market.asks.clear();
  market.bookReady = false;
  market.sequence = null;
}

function setLevel(
  side: Map<number, number>,
  priceValue: unknown,
  qtyValue: unknown,
) {
  const price = num(priceValue);
  const qty = num(qtyValue);
  if (qty === 0) side.delete(price);
  else side.set(price, qty);
}

function levels(
  market: Market,
  side: 'bids' | 'asks',
  count = Infinity,
): Level[] {
  return [...market[side]]
    .map(([price, qty]) => ({ price, qty }))
    .sort((a, b) => (side === 'bids' ? b.price - a.price : a.price - b.price))
    .slice(0, count);
}

// Kraken v2 checksums use the pair's fixed decimal precision, with the decimal
// point and leading zeroes removed. Asks come before bids.
function bookChecksum(market: Market): number {
  if (!market.precision) throw new Error('Missing precision for ' + market.id);
  const { pair_decimals, lot_decimals } = market.precision;
  const format = (value: number, decimals: number) =>
    value.toFixed(decimals).replace('.', '').replace(/^0+/, '');
  const text = [...levels(market, 'asks', 10), ...levels(market, 'bids', 10)]
    .map(
      (level) =>
        format(level.price, pair_decimals) + format(level.qty, lot_decimals),
    )
    .join('');
  return crc32(text) >>> 0;
}

function resynchronise(market: Market, reason: string) {
  clearBook(market);
  if (market.resync !== 'idle' || stopped) return;
  market.resync = 'unsubscribing';
  market.resyncStarted = Date.now();
  market.resyncs++;
  console.error(market.id + ': ' + reason + '. Requesting a new order book.');
  ws.unsubscribe(bookTopic(market), market.wsKey);
}

function applySpotBook(
  market: Market,
  row: Record<string, unknown>,
  type: unknown,
) {
  if (market.resync === 'unsubscribing') return;
  if (type === 'snapshot') {
    clearBook(market);
    market.bookReady = true;
  } else if (type !== 'update' || !market.bookReady) {
    return;
  }
  for (const side of ['asks', 'bids'] as const) {
    for (const level of records(row[side])) {
      setLevel(market[side], level.price, level.qty);
    }
    market[side] = new Map(
      levels(market, side, depth).map((level) => [level.price, level.qty]),
    );
  }
  if (bookChecksum(market) !== row.checksum) {
    // A failed snapshot also needs recovery.
    market.resync = 'idle';
    resynchronise(market, 'order book checksum mismatch');
    return;
  }
  market.resync = 'idle';
  market.verified++;
}

function applyFuturesBook(market: Market, message: Record<string, unknown>) {
  if (market.resync === 'unsubscribing') return;
  if (message.feed === 'book_snapshot') {
    clearBook(market);
    for (const side of ['asks', 'bids'] as const) {
      for (const level of records(message[side])) {
        setLevel(market[side], level.price, level.qty);
      }
    }
    market.sequence = num(message.seq);
    market.bookReady = true;
    market.resync = 'idle';
    return;
  }
  if (!market.bookReady) return;
  const sequence = num(message.seq);
  if (market.sequence !== null && sequence !== market.sequence + 1) {
    resynchronise(market, 'Futures order book sequence gap');
    return;
  }
  if (message.side !== 'buy' && message.side !== 'sell') {
    throw new Error('Unknown Futures order book side');
  }
  setLevel(
    message.side === 'buy' ? market.bids : market.asks,
    message.price,
    message.qty,
  );
  market.sequence = sequence;
}

function addTrades(market: Market, incoming: Trade[], snapshot: boolean) {
  incoming.sort((a, b) => a.time - b.time);
  for (const trade of incoming) {
    if (market.tradeIds.has(trade.id)) continue;
    market.tradeIds.add(trade.id);
    market.trades.push(trade);
    if (!snapshot) {
      if (trade.side === 'buy') market.buyVolume += trade.qty;
      if (trade.side === 'sell') market.sellVolume += trade.qty;
    }
  }
  while (market.trades.length > 100) {
    const removed = market.trades.shift();
    if (removed) market.tradeIds.delete(removed.id);
  }
}

function toTrade(row: Record<string, unknown>, type: MarketType): Trade {
  return {
    id: String(type === 'spot' ? row.trade_id : row.uid),
    price: num(row.price),
    qty: num(row.qty),
    side: String(row.side),
    time: type === 'spot' ? Date.parse(String(row.timestamp)) : num(row.time),
  };
}

function handleSpot(message: Record<string, unknown>) {
  const snapshot = message.type === 'snapshot';
  for (const row of records(message.data)) {
    const market = markets.get('spot:' + String(row.symbol));
    if (!market) continue;
    market.updatedAt = Date.now();
    switch (message.channel) {
      case 'ticker':
        market.ticker = {
          ...(snapshot ? {} : market.ticker),
          ...Object.fromEntries(
            Object.entries(row).filter(([key]) =>
              [
                'last',
                'bid',
                'ask',
                'bid_qty',
                'ask_qty',
                'volume',
                'vwap',
                'high',
                'low',
                'change_pct',
                'timestamp',
              ].includes(key),
            ),
          ),
        };
        break;
      case 'book':
        applySpotBook(market, row, message.type);
        break;
      case 'ohlc': {
        if (row.interval !== interval) break;
        const candle: Candle = {
          start: String(row.interval_begin),
          open: num(row.open),
          high: num(row.high),
          low: num(row.low),
          close: num(row.close),
          volume: num(row.volume),
          vwap: num(row.vwap),
          trades: num(row.trades),
        };
        market.candles.set(candle.start, candle);
        if (market.candles.size > 200) {
          const sorted = [...market.candles.keys()].sort();
          for (const key of sorted.slice(0, sorted.length - 200)) {
            market.candles.delete(key);
          }
        }
        break;
      }
    }
  }
  if (message.channel === 'trade') {
    const batches = new Map<Market, Trade[]>();
    for (const row of records(message.data)) {
      const market = markets.get('spot:' + String(row.symbol));
      if (!market) continue;
      const batch = batches.get(market) ?? [];
      batch.push(toTrade(row, 'spot'));
      batches.set(market, batch);
    }
    for (const [market, batch] of batches) addTrades(market, batch, snapshot);
  }
}

function handleFutures(message: Record<string, unknown>) {
  const market = markets.get('futures:' + String(message.product_id));
  if (!market) return;
  market.updatedAt = Date.now();
  switch (message.feed) {
    case 'ticker': {
      const fields = [
        'last',
        'bid',
        'ask',
        'markPrice',
        'index',
        'openInterest',
        'funding_rate',
        'relative_funding_rate',
        'next_funding_rate_time',
        'volume',
        'suspended',
        'time',
      ];
      market.ticker = Object.fromEntries(
        fields
          .filter((field) => message[field] !== undefined)
          .map((field) => [field, message[field]]),
      );
      break;
    }
    case 'book_snapshot':
    case 'book':
      applyFuturesBook(market, message);
      break;
    case 'trade_snapshot':
      addTrades(
        market,
        records(message.trades).map((row) => toTrade(row, 'futures')),
        true,
      );
      break;
    case 'trade':
      addTrades(market, [toTrade(message, 'futures')], false);
      break;
  }
}

function view(market: Market) {
  const ready = market.bookReady && market.resync === 'idle';
  const bids = ready ? levels(market, 'bids', 10) : [];
  const asks = ready ? levels(market, 'asks', 10) : [];
  const bid = bids[0]?.price ?? null;
  const ask = asks[0]?.price ?? null;
  const bidQty = bids.reduce((sum, level) => sum + level.qty, 0);
  const askQty = asks.reduce((sum, level) => sum + level.qty, 0);
  return {
    market: market.id,
    contract: market.contract,
    connected: ws.isConnected(market.wsKey),
    lastMessageAgeMs: market.updatedAt ? Date.now() - market.updatedAt : null,
    ticker: market.ticker,
    orderBook: {
      ready,
      bids,
      asks,
      spread: bid !== null && ask !== null ? ask - bid : null,
      imbalance:
        bidQty + askQty > 0 ? (bidQty - askQty) / (bidQty + askQty) : null,
      verifiedChecksums: market.verified,
      resynchronisations: market.resyncs,
    },
    candles: [...market.candles.values()].sort((a, b) =>
      a.start.localeCompare(b.start),
    ),
    recentTrades: market.trades.slice(-20),
    liveTradeVolume: { buy: market.buyVolume, sell: market.sellVolume },
  };
}

function snapshot() {
  return JSON.stringify({
    time: new Date().toISOString(),
    systemStatus,
    markets: [...markets.values()].map(view),
  });
}

ws.on('message', (message: unknown) => {
  if (stopped || !isRecord(message)) return;
  try {
    if (message.wsKey === WS_KEY_MAP.spotPublicV2) {
      if (message.channel === 'status') {
        const status = records(message.data)[0];
        if (status) systemStatus = String(status.system);
        return;
      }
      handleSpot(message);
    } else if (message.wsKey === WS_KEY_MAP.derivativesPublicV1) {
      handleFutures(message);
    }
  } catch (error) {
    console.error('Could not process Kraken message:', errorText(error));
    process.exitCode = 1;
    void stop();
  }
});

ws.on('response', (response: unknown) => {
  if (stopped || !isRecord(response)) return;
  const result = isRecord(response.result) ? response.result : {};
  if (
    response.success === false ||
    response.event === 'error' ||
    response.event === 'alert'
  ) {
    console.error(
      'Kraken subscription error:',
      response.wsKey,
      response.error ?? response.message,
    );
  }
  for (const market of markets.values()) {
    if (market.wsKey !== response.wsKey || market.resync !== 'unsubscribing') {
      continue;
    }
    const spotDone =
      response.method === 'unsubscribe' &&
      response.success === true &&
      result.channel === 'book' &&
      result.symbol === market.symbol;
    const futuresDone =
      response.event === 'unsubscribed' &&
      response.feed === 'book' &&
      Array.isArray(response.product_ids) &&
      response.product_ids.includes(market.symbol);
    if (spotDone || futuresDone) {
      market.resync = 'subscribing';
      ws.subscribe(bookTopic(market), market.wsKey);
    }
  }
});

ws.on('exception', (error: unknown) => {
  if (stopped) return;
  console.error(
    'Kraken WebSocket exception:',
    isRecord(error) ? JSON.stringify(error) : errorText(error),
  );
});

const disconnected = new Set<WsKey>();
function invalidate({ wsKey }: { wsKey: WsKey }) {
  if (stopped || disconnected.has(wsKey)) return;
  disconnected.add(wsKey);
  for (const market of markets.values()) {
    if (market.wsKey !== wsKey) continue;
    clearBook(market);
    market.ticker = null;
    if (market.resync === 'unsubscribing') {
      // The SDK has already removed this subscription from its cache.
      market.resync = 'subscribing';
    }
  }
  console.error(wsKey + ' disconnected. Waiting for fresh data.');
}
ws.on('reconnecting', invalidate);
ws.on('close', invalidate);
ws.on('reconnected', ({ wsKey }) => {
  if (stopped) return;
  disconnected.delete(wsKey);
  for (const market of markets.values()) {
    if (market.wsKey === wsKey && market.resync === 'subscribing') {
      market.resyncStarted = Date.now();
      ws.subscribe(bookTopic(market), wsKey);
    }
  }
});

let pairCache: SpotAssetPair[] | null = null;
let futuresCache: FuturesInstrument[] | null = null;

async function addMarket(input: string) {
  const match = input.match(/^(spot|futures):([A-Za-z0-9_./-]+)$/);
  if (!match) throw new Error('Use spot:BTC/USD or futures:PF_XBTUSD');
  const type: MarketType = match[1] === 'spot' ? 'spot' : 'futures';
  const requested = match[2].toUpperCase();
  let symbol: string;
  let precision: Market['precision'] = null;
  let contract: Market['contract'] = null;

  if (type === 'spot') {
    pairCache ??= Object.values((await spotRest.getAssetPairs()).result);
    const normalised = requested
      .replace(/^XBT\//, 'BTC/')
      .replace(/\/XBT$/, '/BTC');
    const pair = pairCache.find((p) => {
      const name = p.wsname
        ?.replace(/^XBT\//, 'BTC/')
        .replace(/\/XBT$/, '/BTC');
      return name === normalised || requested === p.altname.toUpperCase();
    });
    if (!pair?.wsname) {
      pairCache = null;
      throw new Error('Unknown Kraken Spot pair: ' + requested);
    }
    if (pair.status && pair.status !== 'online') {
      throw new Error(requested + ' is ' + pair.status);
    }
    symbol = pair.wsname.replace(/^XBT\//, 'BTC/').replace(/\/XBT$/, '/BTC');
    precision = {
      pair_decimals: pair.pair_decimals,
      lot_decimals: pair.lot_decimals,
    };
  } else {
    futuresCache ??= (await futuresRest.getInstruments()).instruments;
    const instrument = futuresCache.find(
      (item) => item.symbol.toUpperCase() === requested,
    );
    if (!instrument) {
      futuresCache = null;
      throw new Error('Unknown Kraken Futures product: ' + requested);
    }
    symbol = instrument.symbol.toUpperCase();
    contract = {
      type: instrument.type,
      contractSize: instrument.contractSize,
      tickSize: instrument.tickSize,
    };
  }

  if (stopped) return;
  const id = type + ':' + symbol;
  if (markets.has(id)) return;
  if (markets.size >= 10)
    throw new Error('This service supports up to 10 markets');
  const market: Market = {
    id,
    type,
    symbol,
    wsKey:
      type === 'spot'
        ? WS_KEY_MAP.spotPublicV2
        : WS_KEY_MAP.derivativesPublicV1,
    precision,
    contract,
    ticker: null,
    bids: new Map(),
    asks: new Map(),
    bookReady: false,
    sequence: null,
    verified: 0,
    resyncs: 0,
    resync: 'idle',
    resyncStarted: 0,
    candles: new Map(),
    trades: [],
    tradeIds: new Set(),
    buyVolume: 0,
    sellVolume: 0,
    updatedAt: 0,
  };
  markets.set(id, market);
  const requests = topics(market);
  try {
    if (type === 'spot') ws.subscribe(requests.spot, market.wsKey);
    else ws.subscribe(requests.futures, market.wsKey);
  } catch (error) {
    removeMarket(id);
    throw error;
  }
  console.error('Subscription requests sent for ' + id);
}

function removeMarket(input: string) {
  const id = input.toLowerCase().startsWith('spot:')
    ? 'spot:' + input.slice(5).toUpperCase()
    : input.toLowerCase().startsWith('futures:')
      ? 'futures:' + input.slice(8).toUpperCase()
      : input;
  const market = markets.get(id);
  if (!market) return;
  markets.delete(id);
  const requests = topics(market);
  const bookPending = market.resync === 'unsubscribing';
  if (market.type === 'spot') {
    ws.unsubscribe(
      requests.spot.filter((r) => !(bookPending && r.topic === 'book')),
      market.wsKey,
    );
  } else {
    ws.unsubscribe(
      requests.futures.filter((r) => !(bookPending && r.topic === 'book')),
      market.wsKey,
    );
  }
  console.error('Unsubscribed from ' + id);
}

const page = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kraken live market data</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;background:#f7f7f5;color:#222}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}
section{background:white;padding:1rem;border:1px solid #ddd;border-radius:8px}
table{width:100%;text-align:right;font-variant-numeric:tabular-nums}
.bid{color:#087443}.ask{color:#b42318}
</style>
</head>
<body>
<h1>Kraken live market data</h1>
<p id="status">Connecting</p>
<main id="markets"></main>
<script>
const show = value => value === null || value === undefined ? 'n/a' : String(value);
const source = new EventSource('/events');
source.onerror = () => { document.getElementById('status').textContent = 'Dashboard disconnected'; };
source.addEventListener('markets', event => {
  const data = JSON.parse(event.data);
  document.getElementById('status').textContent =
    'Updated ' + data.time + '. Spot status: ' + show(data.systemStatus);
  const root = document.getElementById('markets');
  root.replaceChildren();
  for (const market of data.markets) {
    const section = document.createElement('section');
    const heading = document.createElement('h2');
    heading.textContent = market.market;
    const summary = document.createElement('p');
    summary.textContent = 'Last: ' + show(market.ticker?.last) +
      ' | Spread: ' + show(market.orderBook.spread) +
      ' | ' + (market.connected && market.orderBook.ready ? 'Live' : 'Waiting for data');
    const table = document.createElement('table');
    const addRows = (rows, side) => {
      for (const level of rows) {
        const tr = document.createElement('tr');
        tr.className = side;
        for (const value of [side === 'bid' ? 'Bid' : 'Ask', level.price, level.qty]) {
          const td = document.createElement('td');
          td.textContent = show(value);
          tr.append(td);
        }
        table.append(tr);
      }
    };
    addRows(market.orderBook.bids.slice(0, 5), 'bid');
    addRows(market.orderBook.asks.slice(0, 5), 'ask');
    section.append(heading, summary, table);
    root.append(section);
  }
});
</script>
</body>
</html>`;

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
  if (request.method !== 'GET') {
    response.writeHead(405).end();
  } else if (url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(page);
  } else if (url.pathname === '/api/markets') {
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    response.end(snapshot());
  } else if (url.pathname === '/api/candles') {
    const market = markets.get(url.searchParams.get('market') ?? '');
    if (!market || market.type !== 'spot') {
      response.writeHead(404).end('Choose a subscribed Spot market');
      return;
    }
    const rows = ['interval_begin,open,high,low,close,volume,vwap,trades'];
    for (const candle of view(market).candles) {
      rows.push(
        [
          candle.start,
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume,
          candle.vwap,
          candle.trades,
        ].join(','),
      );
    }
    response.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(rows.join('\n') + '\n');
  } else if (url.pathname === '/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    response.write('event: markets\ndata: ' + snapshot() + '\n\n');
    listeners.add(response);
    request.on('close', () => listeners.delete(response));
  } else {
    response.writeHead(404).end();
  }
});

const input = createInterface({ input: process.stdin });
let timer: NodeJS.Timeout | undefined;
let durationTimer: NodeJS.Timeout | undefined;

function saveSnapshot() {
  if (!values.record || stopped) return;
  if (pendingWrites >= 20) {
    console.error('Recording cannot keep up. Stopping.');
    process.exitCode = 1;
    void stop();
    return;
  }
  pendingWrites++;
  const file = values.record;
  const line = snapshot() + '\n';
  writes = writes
    .then(() => appendFile(file, line, { mode: 0o600 }))
    .catch((error: unknown) => {
      console.error('Recording failed:', errorText(error));
      process.exitCode = 1;
      void stop();
    })
    .finally(() => {
      pendingWrites--;
    });
}

async function stop() {
  if (stopped) return;
  saveSnapshot();
  stopped = true;
  clearInterval(timer);
  clearTimeout(durationTimer);
  input.close();
  process.stdin.pause();
  ws.closeAll();
  for (const response of listeners) response.end();
  listeners.clear();
  server.close();
  server.closeAllConnections();
  await writes;
  process.exit(process.exitCode ?? 0);
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
server.on('error', (error) => {
  console.error('HTTP server error:', errorText(error));
  process.exitCode = 1;
  void stop();
});

let operations = Promise.resolve();
input.on('line', (line) => {
  const [command, value] = line.trim().split(/\s+/);
  operations = operations
    .then(async () => {
      if (stopped) return;
      if (command === 'add' && value) await addMarket(value);
      else if (command === 'remove' && value) removeMarket(value);
      else if (command === 'quit') await stop();
      else if (line.trim()) {
        console.error('Use: add <market>, remove <market> or quit');
      }
    })
    .catch((error: unknown) => console.error(errorText(error)));
});

async function main() {
  try {
    const initial = positionals.length
      ? positionals
      : ['spot:BTC/USD', 'spot:ETH/USD', 'futures:PF_XBTUSD'];
    for (const market of initial) await addMarket(market);
    let seconds = 0;
    timer = setInterval(() => {
      if (stopped) return;
      seconds++;
      for (const market of markets.values()) {
        if (
          market.resync !== 'idle' &&
          Date.now() - market.resyncStarted > 15000 &&
          !disconnected.has(market.wsKey)
        ) {
          console.error(market.id + ': order book recovery timed out');
          process.exitCode = 1;
          void stop();
          return;
        }
      }
      if (listeners.size) {
        const frame = 'event: markets\ndata: ' + snapshot() + '\n\n';
        for (const response of listeners) {
          if (response.writableLength > 1_000_000) {
            listeners.delete(response);
            response.destroy();
          } else response.write(frame);
        }
      }
      if (seconds % 5 === 0) saveSnapshot();
    }, 1000);
    server.listen(port, '127.0.0.1', () => {
      console.error('Kraken WebSocket service: http://127.0.0.1:' + port);
    });
    if (duration)
      durationTimer = setTimeout(() => void stop(), duration * 1000);
  } catch (error) {
    console.error(errorText(error));
    process.exitCode = 1;
    await stop();
  }
}

void main();
