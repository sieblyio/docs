import { createReadStream } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import {
  RestClientV5,
  WebsocketClient,
  WS_KEY_MAP,
  type WSKlineEventV5,
  type WSKlineV5,
  type WSLiquidationEventV5,
  type WSLiquidationV5,
  type WSOrderbookEventV5,
  type WSOrderbookV5,
  type WSTickerEventV5,
  type WSTickerSpotV5,
  type WSTickerV5,
  type WSTradeEventV5,
  type WSTradeV5,
} from 'bybit-api';

const categories = {
  spot: WS_KEY_MAP.v5SpotPublic,
  linear: WS_KEY_MAP.v5LinearPublic,
  inverse: WS_KEY_MAP.v5InversePublic,
};
type Category = keyof typeof categories;
type Ticker = Partial<WSTickerV5 & WSTickerSpotV5>;
type MarketEvent =
  | WSKlineEventV5
  | WSLiquidationEventV5
  | WSOrderbookEventV5
  | WSTickerEventV5
  | WSTradeEventV5;
interface Market {
  id: string;
  category: Category;
  symbol: string;
  ticker: Ticker | null;
  bids: Map<string, string>;
  asks: Map<string, string>;
  bookReady: boolean;
  updateId: number | null;
  candles: Map<number, WSKlineV5>;
  trades: WSTradeV5[];
  tradeIds: Set<string>;
  liquidations: WSLiquidationV5[];
  lastReceivedAt: number | null;
  messageCount: number;
}
type RecordedEntry =
  | { kind: 'add'; market: string }
  | { kind: 'remove'; market: string }
  | { kind: 'update'; event: MarketEvent }
  | { kind: 'disconnect'; wsKey: WSKlineEventV5['wsKey'] };

const environment = process.env.BYBIT_ENV ?? 'mainnet';
if (!['mainnet', 'testnet', 'demo'].includes(environment)) {
  throw new Error('BYBIT_ENV must be mainnet, testnet or demo');
}
const replay = process.env.BYBIT_REPLAY;
const recording = process.env.BYBIT_RECORDING;
if (replay && recording) {
  throw new Error('Use either BYBIT_REPLAY or BYBIT_RECORDING, not both');
}
const port = Number(process.env.PORT ?? '8789');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer from 1 to 65535');
}
const options = {
  testnet: environment === 'testnet',
  demoTrading: environment === 'demo',
};
const markets = new Map<string, Market>();
const listeners = new Set<ServerResponse>();
let stopped = false;
let writes = Promise.resolve();
let pendingWrites = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function isCategory(value: string): value is Category {
  return Object.prototype.hasOwnProperty.call(categories, value);
}
function parseMarket(input: string) {
  const [category = '', ...rest] = input.trim().split(':');
  const symbol = (rest[0] ?? '').toUpperCase();
  if (
    rest.length !== 1 ||
    !isCategory(category) ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(symbol)
  ) {
    throw new Error(
      'Use spot:BTCUSDT, linear:BTCUSDT or inverse:BTCUSD (category:symbol)',
    );
  }
  return { category, symbol, id: category + ':' + symbol };
}
function topicsFor(market: Market): string[] {
  const topics = [
    'tickers.' + market.symbol,
    'orderbook.50.' + market.symbol,
    'publicTrade.' + market.symbol,
    'kline.1.' + market.symbol,
  ];
  if (market.category !== 'spot') {
    topics.push('allLiquidation.' + market.symbol);
  }
  return topics;
}
function createMarket(input: string): Market {
  const { id, category, symbol } = parseMarket(input);
  const market: Market = {
    id,
    category,
    symbol,
    ticker: null,
    bids: new Map(),
    asks: new Map(),
    bookReady: false,
    updateId: null,
    candles: new Map(),
    trades: [],
    tradeIds: new Set(),
    liquidations: [],
    lastReceivedAt: null,
    messageCount: 0,
  };
  markets.set(id, market);
  return market;
}
function resetBook(market: Market) {
  market.bids.clear();
  market.asks.clear();
  market.bookReady = false;
  market.updateId = null;
}
function sortedCandles(market: Market): WSKlineV5[] {
  return [...market.candles.values()].sort((a, b) => a.start - b.start);
}
function trimCandles(market: Market) {
  const candles = sortedCandles(market);
  for (const candle of candles.slice(0, Math.max(0, candles.length - 120))) {
    market.candles.delete(candle.start);
  }
}

function applyBook(market: Market, event: WSOrderbookEventV5) {
  const data: WSOrderbookV5 = event.data;
  if (event.type === 'snapshot' || data.u === 1) {
    resetBook(market);
    if (event.type !== 'snapshot') return;
    market.bookReady = true;
  } else {
    if (!market.bookReady) return;
    if (market.updateId !== null && data.u <= market.updateId) return;
  }
  applyLevels(market.bids, data.b);
  applyLevels(market.asks, data.a);
  market.updateId = data.u;
}
function applyLevels(side: Map<string, string>, levels: WSOrderbookV5['b']) {
  for (const [price, size] of levels) {
    if (Number(size) === 0) side.delete(price);
    else side.set(price, size);
  }
}
function applyUpdate(event: MarketEvent, receivedAt = Date.now()) {
  for (const market of markets.values()) {
    if (
      categories[market.category] !== event.wsKey ||
      !topicsFor(market).includes(event.topic)
    ) {
      continue;
    }
    if (event.topic.startsWith('tickers.')) {
      const tickerEvent = event as WSTickerEventV5;
      if (tickerEvent.type === 'snapshot') {
        market.ticker = { ...tickerEvent.data };
      } else if (market.ticker) {
        market.ticker = { ...market.ticker, ...tickerEvent.data };
      } else {
        return;
      }
    } else if (event.topic.startsWith('orderbook.')) {
      applyBook(market, event as WSOrderbookEventV5);
    } else if (event.topic.startsWith('publicTrade.')) {
      for (const trade of (event as WSTradeEventV5).data) {
        if (market.tradeIds.has(trade.i)) continue;
        market.tradeIds.add(trade.i);
        market.trades.push(trade);
        if (market.trades.length > 100) {
          const removed = market.trades.shift();
          if (removed) market.tradeIds.delete(removed.i);
        }
      }
    } else if (event.topic.startsWith('kline.')) {
      for (const candle of (event as WSKlineEventV5).data) {
        const previous = market.candles.get(candle.start);
        if (previous?.confirm && !candle.confirm) continue;
        market.candles.set(candle.start, candle);
      }
      trimCandles(market);
    } else if (event.topic.startsWith('allLiquidation.')) {
      market.liquidations.push(...(event as WSLiquidationEventV5).data);
      market.liquidations = market.liquidations.slice(-50);
    }
    market.lastReceivedAt = receivedAt;
    market.messageCount++;
    return;
  }
}
function disconnect(wsKey: WSKlineEventV5['wsKey']) {
  for (const market of markets.values()) {
    if (categories[market.category] === wsKey) {
      resetBook(market);
      market.ticker = null;
    }
  }
}
function levels(side: Map<string, string>, direction: 1 | -1) {
  return [...side.entries()]
    .sort((a, b) => direction * (Number(a[0]) - Number(b[0])))
    .slice(0, 10);
}
function view(market: Market) {
  const bids = levels(market.bids, -1);
  const asks = levels(market.asks, 1);
  const bid = bids[0];
  const ask = asks[0];
  let buyVolume = 0;
  let sellVolume = 0;
  for (const trade of market.trades) {
    if (trade.S === 'Buy') buyVolume += Number(trade.v);
    else if (trade.S === 'Sell') sellVolume += Number(trade.v);
  }
  const age =
    market.lastReceivedAt === null
      ? null
      : Math.max(0, Date.now() - market.lastReceivedAt);
  return {
    market: market.id,
    category: market.category,
    symbol: market.symbol,
    status:
      age === null
        ? 'waiting'
        : !market.bookReady
          ? 'synchronising'
          : age > 30_000
            ? 'stale'
            : 'live',
    lastReceivedAt: market.lastReceivedAt,
    messageCount: market.messageCount,
    ticker: market.ticker,
    orderBook: {
      ready: market.bookReady,
      updateId: market.updateId,
      bids,
      asks,
      spread: bid && ask ? Number(ask[0]) - Number(bid[0]) : null,
    },
    candles: sortedCandles(market),
    recentTrades: market.trades.slice(-20),
    recentTradeVolume: { trades: market.trades.length, buyVolume, sellVolume },
    liquidations: market.liquidations,
  };
}

async function runReplay(file: string) {
  const input = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let number = 0;
  for await (const line of lines) {
    number++;
    if (!line.trim()) continue;
    try {
      const { recordedAt, entry } = JSON.parse(line) as {
        recordedAt: number;
        entry: RecordedEntry;
      };
      if (entry.kind === 'add') createMarket(entry.market);
      else if (entry.kind === 'remove') markets.delete(entry.market);
      else if (entry.kind === 'update') applyUpdate(entry.event, recordedAt);
      else if (entry.kind === 'disconnect') disconnect(entry.wsKey);
      else throw new Error('Unknown recording entry');
    } catch (error) {
      throw new Error(
        'Invalid recording line ' + number + ': ' + messageOf(error),
      );
    }
  }
  console.log(JSON.stringify([...markets.values()].map(view), null, 2));
}

function record(entry: RecordedEntry) {
  if (!recording || stopped) return;
  if (pendingWrites >= 1000) {
    console.error('Recording cannot keep up. Stopping.');
    process.exitCode = 1;
    void stop();
    return;
  }
  pendingWrites++;
  const line = JSON.stringify({ recordedAt: Date.now(), entry }) + '\n';
  writes = writes
    .then(() => appendFile(recording, line, { mode: 0o600 }))
    .catch((error: unknown) => {
      console.error('Recording failed:', messageOf(error));
      process.exitCode = 1;
      void stop();
    })
    .finally(() => {
      pendingWrites--;
    });
}

let ws: WebsocketClient | undefined;
let rest: RestClientV5 | undefined;
let stopService: (() => Promise<void>) | undefined;
async function stop() {
  if (stopService) await stopService();
}

async function loadCandles(market: Market) {
  if (!rest || stopped) return;
  try {
    const response = await rest.getKline({
      category: market.category,
      symbol: market.symbol,
      interval: '1',
      limit: 119,
    });
    if (stopped || markets.get(market.id) !== market) return;
    const fetchedAt = response.time;
    for (const row of response.result.list) {
      const [time, open, high, low, close, volume, turnover] = row;
      const start = Number(time);
      const end = start + 59_999;
      const previous = market.candles.get(start);
      const confirmed = end < fetchedAt;
      if (previous) {
        // Keep streamed values for an open candle or an already closed candle.
        if (previous.confirm || !confirmed) continue;
      }
      market.candles.set(start, {
        start,
        end,
        interval: '1',
        open,
        high,
        low,
        close,
        volume,
        turnover,
        confirm: confirmed,
        timestamp: fetchedAt,
      });
    }
    trimCandles(market);
  } catch (error) {
    console.error(
      'Could not load candles for ' + market.id + ':',
      messageOf(error),
    );
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Bybit live market data</title>',
  '<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.6rem;text-align:left}</style>',
  '<h1>Bybit live market data</h1><p id="status">Connecting</p>',
  '<p><a href="/candles.csv">Download one-minute candles as CSV</a></p>',
  '<table><thead><tr><th>Market</th><th>Status</th><th>Last price</th><th>Best bid</th><th>Best ask</th><th>Mark price</th><th>Funding rate</th><th>Open interest</th></tr></thead>',
  '<tbody id="rows"></tbody></table><script>',
  "const rows=document.getElementById('rows');",
  "const status=document.getElementById('status');",
  "const events=new EventSource('/events');",
  "events.addEventListener('markets',event=>{",
  "status.textContent='Connected';rows.replaceChildren();",
  'for(const m of JSON.parse(event.data)){',
  "const row=document.createElement('tr');",
  'const t=m.ticker||{};',
  'const values=[m.market,m.status,t.lastPrice,m.orderBook.bids[0]?.[0],m.orderBook.asks[0]?.[0],t.markPrice,t.fundingRate,t.openInterest];',
  "for(const value of values){const cell=document.createElement('td');cell.textContent=value??'';row.appendChild(cell);}",
  'rows.appendChild(row);}});',
  "events.onerror=()=>{status.textContent='Connection lost. Reconnecting';};",
  '</script></html>',
].join('\n');

async function runLive() {
  const client = new WebsocketClient(options);
  ws = client;
  rest = new RestClientV5({ ...options, throwExceptions: true });
  const input = createInterface({ input: process.stdin });
  let timer: ReturnType<typeof setInterval> | undefined;
  let operations = Promise.resolve();

  function snapshot() {
    return JSON.stringify([...markets.values()].map(view));
  }
  function json(response: ServerResponse, status: number, body: string) {
    response.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    response.end(body);
  }
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/') {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(page);
      } else if (url.pathname === '/events') {
        if (listeners.size >= 20) {
          json(response, 503, JSON.stringify({ error: 'Too many listeners' }));
          return;
        }
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        response.write('event: markets\ndata: ' + snapshot() + '\n\n');
        listeners.add(response);
        response.on('close', () => listeners.delete(response));
      } else if (url.pathname === '/markets') {
        json(response, 200, snapshot());
      } else if (
        url.pathname === '/market' ||
        url.pathname === '/candles.csv'
      ) {
        const requested = url.searchParams.get('market');
        const market = requested ? markets.get(requested) : undefined;
        if (requested && !market) {
          json(response, 404, JSON.stringify({ error: 'Market not found' }));
          return;
        }
        if (url.pathname === '/market') {
          if (market) json(response, 200, JSON.stringify(view(market)));
          else
            json(
              response,
              400,
              JSON.stringify({ error: 'Set the market query parameter' }),
            );
          return;
        }
        const rows = [
          'category,symbol,start_time,open,high,low,close,volume,turnover,confirmed',
        ];
        for (const item of market ? [market] : markets.values()) {
          for (const c of sortedCandles(item)) {
            rows.push(
              [
                item.category,
                item.symbol,
                new Date(c.start).toISOString(),
                c.open,
                c.high,
                c.low,
                c.close,
                c.volume,
                c.turnover,
                c.confirm,
              ].join(','),
            );
          }
        }
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="bybit-candles.csv"',
        });
        response.end(rows.join('\n') + '\n');
      } else if (url.pathname === '/health') {
        const all = [...markets.values()].map(view);
        const healthy =
          all.length > 0 && all.every((market) => market.status === 'live');
        json(
          response,
          healthy ? 200 : 503,
          JSON.stringify({
            healthy,
            markets: all.map((m) => ({ market: m.market, status: m.status })),
          }),
        );
      } else {
        json(response, 404, JSON.stringify({ error: 'Not found' }));
      }
    } catch (error) {
      console.error(messageOf(error));
      if (!response.headersSent)
        json(response, 500, JSON.stringify({ error: 'Request failed' }));
      else response.destroy();
    }
  });

  stopService = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    input.close();
    client.closeAll();
    for (const response of listeners) response.end();
    listeners.clear();
    server.close();
    await writes;
    server.closeAllConnections();
    process.exit(process.exitCode ?? 0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());

  client.on('update', (event: MarketEvent) => {
    if (stopped || !event || typeof event.topic !== 'string') return;
    for (const market of markets.values()) {
      if (
        categories[market.category] === event.wsKey &&
        topicsFor(market).includes(event.topic)
      ) {
        record({ kind: 'update', event });
        applyUpdate(event);
        break;
      }
    }
  });
  client.on('response', (response) => {
    if (response.success === false) {
      console.error(
        'Bybit rejected a subscription request:',
        response.wsKey,
        response.op,
        response.ret_msg ?? response.retMsg,
      );
    }
  });
  client.on('exception', (error) => {
    console.error(
      'Bybit WebSocket exception:',
      error instanceof Error ? messageOf(error) : error?.wsKey ?? 'unknown',
    );
  });
  const onDisconnect = ({ wsKey }: { wsKey: MarketEvent['wsKey'] }) => {
    if (stopped) return;
    record({ kind: 'disconnect', wsKey });
    disconnect(wsKey);
  };
  client.on('reconnect', onDisconnect);
  client.on('close', onDisconnect);
  client.on('reconnected', ({ wsKey }) => {
    for (const market of markets.values()) {
      if (categories[market.category] === wsKey) void loadCandles(market);
    }
  });

  async function addMarket(value: string) {
    const { id } = parseMarket(value);
    if (markets.has(id) || stopped) return;
    if (markets.size >= 10)
      throw new Error('This service supports up to 10 markets');
    const market = createMarket(id);
    record({ kind: 'add', market: id });
    try {
      await Promise.all(client.subscribeV5(topicsFor(market), market.category));
    } catch (error) {
      await removeMarket(id);
      throw error;
    }
    void loadCandles(market);
    console.log('Subscription requests sent for ' + id);
  }
  async function removeMarket(value: string) {
    const { id } = parseMarket(value);
    const market = markets.get(id);
    if (!market) return;
    markets.delete(id);
    record({ kind: 'remove', market: id });
    await Promise.all(client.unsubscribeV5(topicsFor(market), market.category));
    console.log('Unsubscribed from ' + id);
  }

  server.on('error', (error) => {
    console.error('HTTP server error:', messageOf(error));
    process.exitCode = 1;
    void stop();
  });
  const initial = process.argv.slice(2);
  for (const value of initial.length
    ? initial
    : ['spot:BTCUSDT', 'linear:BTCUSDT', 'inverse:BTCUSD']) {
    await addMarket(value);
  }
  if (stopped) return;
  input.on('line', (line) => {
    const [command, value] = line.trim().split(/\s+/);
    operations = operations
      .then(async () => {
        if (stopped) return;
        if (command === 'add' && value) await addMarket(value);
        else if (command === 'remove' && value) await removeMarket(value);
        else if (command === 'quit') await stop();
        else if (line.trim())
          console.log(
            'Use: add <category:symbol>, remove <category:symbol> or quit',
          );
      })
      .catch((error: unknown) => console.error(messageOf(error)));
  });
  timer = setInterval(() => {
    if (!listeners.size) return;
    const frame = 'event: markets\ndata: ' + snapshot() + '\n\n';
    for (const response of listeners) {
      if (response.writableLength > 1_000_000) {
        listeners.delete(response);
        response.destroy();
      } else response.write(frame);
    }
  }, 1000);
  server.listen(port, '127.0.0.1', () => {
    console.log('Bybit WebSocket service: http://127.0.0.1:' + port);
    console.log(
      'Commands: add <category:symbol>, remove <category:symbol>, quit',
    );
  });
}

if (replay) {
  runReplay(replay).catch((error: unknown) => {
    console.error(messageOf(error));
    process.exitCode = 1;
  });
} else {
  runLive().catch(async (error: unknown) => {
    console.error(messageOf(error));
    process.exitCode = 1;
    if (ws) await stop();
  });
}
