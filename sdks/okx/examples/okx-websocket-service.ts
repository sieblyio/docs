import { appendFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type OrderBookRpi,
  type PublicFundingRate,
  type Ticker,
  type Trade,
  type WsChannelSubUnSubRequestArg,
  type WsDataEvent,
} from 'okx-api';

interface BookUpdate extends Omit<OrderBookRpi, 'asks' | 'bids'> {
  asks: string[][];
  bids: string[][];
  prevSeqId: number;
}
interface Level {
  price: string;
  size: string;
  orders: string;
}
interface Market {
  instId: string;
  derivative: boolean;
  topics: WsChannelSubUnSubRequestArg[];
  ticker: Pick<
    Ticker,
    'last' | 'bidPx' | 'askPx' | 'high24h' | 'low24h' | 'vol24h' | 'ts'
  > | null;
  bids: Map<string, Level>;
  asks: Map<string, Level>;
  bookReady: boolean;
  bookSeqId: number | null;
  bookTime: string | null;
  bookResyncs: number;
  resyncing: boolean;
  candles: Map<number, Candle>;
  trades: Trade[];
  tradeIds: Set<string>;
  funding: Pick<PublicFundingRate, 'fundingRate' | 'fundingTime'> | null;
  markPrice: string | null;
  openInterest: { contracts: string; currency: string; usd: string } | null;
  received: Record<string, number>;
}

const options = { demoTrading: process.env.OKX_DEMO === '1' };

const port = Number(process.env.PORT ?? '8788');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer from 1 to 65535');
}
const ws = new WebsocketClient(options);
const rest = new RestClient(options);
const markets = new Map<string, Market>();
const listeners = new Set<ServerResponse>();
const recording = process.env.OKX_RECORDING;
let writes = Promise.resolve();
let pendingWrites = 0;
let stopped = false;
let operations = Promise.resolve();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function record(data: unknown) {
  if (!recording || stopped) return;
  if (pendingWrites >= 1000) {
    console.error('Recording cannot keep up. Stopping.');
    process.exitCode = 1;
    void stop();
    return;
  }
  pendingWrites++;
  const line = JSON.stringify({ receivedAt: Date.now(), event: data }) + '\n';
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

function clearBook(market: Market) {
  market.bids.clear();
  market.asks.clear();
  market.bookReady = false;
  market.bookSeqId = null;
  market.bookTime = null;
}

function view(market: Market) {
  return {
    instId: market.instId,
    ticker: market.ticker,
    orderBook: {
      ready: market.bookReady,
      sequenceId: market.bookSeqId,
      time: market.bookTime,
      resyncs: market.bookResyncs,
      bids: [...market.bids.values()]
        .sort((a, b) => Number(b.price) - Number(a.price))
        .slice(0, 10),
      asks: [...market.asks.values()]
        .sort((a, b) => Number(a.price) - Number(b.price))
        .slice(0, 10),
    },
    candles: [...market.candles.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => ({
        time: new Date(Number(c[0])).toISOString(),
        open: c[1],
        high: c[2],
        low: c[3],
        close: c[4],
        volume: c[5],
        confirmed: c[8] === '1',
      })),
    trades: market.trades,
    derivatives: market.derivative
      ? {
          funding: market.funding,
          markPrice: market.markPrice,
          openInterest: market.openInterest,
        }
      : null,
    lastReceivedAt: market.received,
  };
}

function storeCandle(market: Market, candle: Candle, fromRest = false) {
  const time = Number(candle[0]);
  const previous = market.candles.get(time);
  if (previous?.[8] === '1' && candle[8] !== '1') return;
  if (fromRest && previous && candle[8] !== '1') return;
  market.candles.set(time, candle);
  if (market.candles.size > 60) {
    const oldest = Math.min(...market.candles.keys());
    market.candles.delete(oldest);
  }
}

async function loadCandles(market: Market) {
  try {
    const candles = await rest.getCandles({
      instId: market.instId,
      bar: '1m',
      limit: '60',
    });
    if (stopped || markets.get(market.instId) !== market) return;
    for (const candle of candles) storeCandle(market, candle, true);
  } catch (error) {
    console.error(
      'Candle recovery failed for ' + market.instId + ':',
      messageOf(error),
    );
  }
}

async function resyncBook(market: Market) {
  clearBook(market);
  market.bookResyncs++;
  if (market.resyncing) return;
  market.resyncing = true;
  const topic: WsChannelSubUnSubRequestArg = {
    channel: 'books',
    instId: market.instId,
  };
  try {
    await Promise.all(ws.unsubscribe(topic));
    // Give the exchange time to process the unsubscription before subscribing again.
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!stopped && markets.get(market.instId) === market) {
      clearBook(market);
      market.resyncing = false;
      await Promise.all(ws.subscribe(topic));
    }
  } catch (error) {
    console.error(
      'Order book recovery failed for ' + market.instId + ':',
      messageOf(error),
    );
  } finally {
    market.resyncing = false;
  }
}

function applySide(side: Map<string, Level>, rows: string[][]) {
  for (const [price, size, , orders] of rows) {
    if (Number(size) === 0) side.delete(price);
    else side.set(price, { price, size, orders });
  }
}

function applyBook(
  market: Market,
  action: string | undefined,
  book: BookUpdate,
) {
  if (market.resyncing) return;
  if (action === 'snapshot') {
    clearBook(market);
    applySide(market.bids, book.bids);
    applySide(market.asks, book.asks);
    market.bookReady = true;
  } else if (action === 'update') {
    if (!market.bookReady) return;
    if (book.prevSeqId !== market.bookSeqId) {
      console.error('Order book sequence gap for ' + market.instId);
      void resyncBook(market);
      return;
    }
    applySide(market.bids, book.bids);
    applySide(market.asks, book.asks);
  } else {
    return;
  }
  market.bookSeqId = book.seqId;
  market.bookTime = book.ts;
}

ws.on('update', (message: WsDataEvent<unknown> & { action?: string }) => {
  if (stopped) return;
  const market = message.arg?.instId
    ? markets.get(message.arg.instId)
    : undefined;
  if (!market || !Array.isArray(message.data)) return;
  const channel = message.arg.channel;
  market.received[channel] = Date.now();

  // Each payload corresponds to a channel subscribed by addMarket().
  if (channel === 'books') {
    for (const book of message.data as BookUpdate[]) {
      applyBook(market, message.action, book);
    }
  } else if (channel === 'tickers') {
    const t = message.data[0] as Ticker;
    if (t) {
      market.ticker = {
        last: t.last,
        bidPx: t.bidPx,
        askPx: t.askPx,
        high24h: t.high24h,
        low24h: t.low24h,
        vol24h: t.vol24h,
        ts: t.ts,
      };
    }
  } else if (channel === 'candle1m') {
    for (const candle of message.data as Candle[]) {
      storeCandle(market, candle);
      if (candle[8] === '1') {
        record({ instId: market.instId, channel, candle });
      }
    }
  } else if (channel === 'trades') {
    for (const trade of message.data as Trade[]) {
      if (market.tradeIds.has(trade.tradeId)) continue;
      market.trades.push(trade);
      market.tradeIds.add(trade.tradeId);
      record({ instId: market.instId, channel, trade });
      if (market.trades.length > 50) {
        const removed = market.trades.shift();
        if (removed) market.tradeIds.delete(removed.tradeId);
      }
    }
  } else if (channel === 'funding-rate') {
    const f = message.data[0] as PublicFundingRate;
    if (f) {
      market.funding = {
        fundingRate: f.fundingRate,
        fundingTime: f.fundingTime,
      };
    }
  } else if (channel === 'mark-price') {
    const m = message.data[0] as { markPx: string };
    if (m) market.markPrice = m.markPx;
  } else if (channel === 'open-interest') {
    const o = message.data[0] as { oi: string; oiCcy: string; oiUsd: string };
    if (o) {
      market.openInterest = {
        contracts: o.oi,
        currency: o.oiCcy,
        usd: o.oiUsd,
      };
    }
  }
});

ws.on('response', (response) => {
  if (response.event === 'error') {
    console.error('OKX subscription error:', response.code, response.msg);
  }
});
ws.on('exception', (error) =>
  console.error('OKX WebSocket exception:', messageOf(error)),
);

async function addMarket(input: string) {
  const instId = input.trim().toUpperCase();
  if (!/^[A-Z0-9]+-[A-Z0-9]+(-SWAP)?$/.test(instId)) {
    throw new Error(
      'Use a Spot instrument such as BTC-USDT or a perpetual such as BTC-USDT-SWAP',
    );
  }
  if (markets.has(instId)) return;
  if (markets.size >= 10)
    throw new Error('This service supports up to 10 instruments');
  const derivative = instId.endsWith('-SWAP');
  const topics: WsChannelSubUnSubRequestArg[] = [
    { channel: 'tickers', instId },
    { channel: 'books', instId },
    { channel: 'trades', instId },
    { channel: 'candle1m', instId },
  ];
  if (derivative) {
    topics.push(
      { channel: 'funding-rate', instId },
      { channel: 'mark-price', instId },
      { channel: 'open-interest', instId },
    );
  }
  const market: Market = {
    instId,
    derivative,
    topics,
    ticker: null,
    bids: new Map(),
    asks: new Map(),
    bookReady: false,
    bookSeqId: null,
    bookTime: null,
    bookResyncs: 0,
    resyncing: false,
    candles: new Map(),
    trades: [],
    tradeIds: new Set(),
    funding: null,
    markPrice: null,
    openInterest: null,
    received: {},
  };
  markets.set(instId, market);
  await Promise.all(ws.subscribe(topics));
  void loadCandles(market);
  console.log('Subscription requests sent for ' + instId);
}

async function removeMarket(input: string) {
  const instId = input.trim().toUpperCase();
  const market = markets.get(instId);
  if (!market) return;
  markets.delete(instId);
  await Promise.all(ws.unsubscribe(market.topics));
  console.log('Unsubscribed from ' + instId);
}

ws.on('reconnect', (...args: unknown[]) => {
  const detail = args[0];
  const key =
    typeof detail === 'string'
      ? detail
      : detail && typeof detail === 'object' && 'wsKey' in detail
        ? String(detail.wsKey)
        : '';
  record({ channel: 'reconnect', connection: key });
  if (!key.toLowerCase().includes('business')) {
    for (const market of markets.values()) clearBook(market);
  }
});
ws.on('reconnected', () => {
  for (const market of markets.values()) void loadCandles(market);
});

const page = [
  '<!doctype html><html lang="en"><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>OKX live market data</title>',
  '<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.6rem;text-align:left}</style>',
  '<h1>OKX live market data</h1><p id="status">Connecting</p>',
  '<table><thead><tr><th>Instrument</th><th>Last price</th><th>Best bid</th><th>Best ask</th><th>Mark price</th><th>Funding rate</th><th>Order book</th></tr></thead>',
  '<tbody id="rows"></tbody></table>',
  '<script>',
  "const rows=document.getElementById('rows');",
  "const status=document.getElementById('status');",
  "const events=new EventSource('/events');",
  "events.addEventListener('markets',event=>{",
  "status.textContent='Live';rows.replaceChildren();",
  'for(const m of JSON.parse(event.data)){',
  "const row=document.createElement('tr');",
  "const values=[m.instId,m.ticker?.last,m.orderBook.bids[0]?.price,m.orderBook.asks[0]?.price,m.derivatives?.markPrice,m.derivatives?.funding?.fundingRate,m.orderBook.ready?'Synchronised':'Waiting for snapshot'];",
  "for(const value of values){const cell=document.createElement('td');cell.textContent=value??'';row.appendChild(cell);}",
  'rows.appendChild(row);}});',
  "events.onerror=()=>{status.textContent='Connection lost. Reconnecting';};",
  '</script></html>',
].join('\n');

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end();
    return;
  }
  if (url.pathname === '/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    response.write(
      'event: markets\ndata: ' +
        JSON.stringify([...markets.values()].map(view)) +
        '\n\n',
    );
    listeners.add(response);
    request.on('close', () => listeners.delete(response));
    return;
  }
  if (url.pathname === '/') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(page);
    return;
  }
  const id = url.pathname.startsWith('/markets/')
    ? url.pathname.slice('/markets/'.length)
    : '';
  const market = markets.get(id);
  if (url.pathname !== '/markets' && !market) {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'Not found' }));
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  response.end(
    JSON.stringify(market ? view(market) : [...markets.values()].map(view)),
  );
});

const input = createInterface({ input: process.stdin });
let broadcast: ReturnType<typeof setInterval> | undefined;

async function stop() {
  if (stopped) return;
  stopped = true;
  clearInterval(broadcast);
  input.close();
  ws.closeAll();
  for (const response of listeners) response.end();
  listeners.clear();
  server.close();
  await writes;
  server.closeAllConnections();
  process.exit(process.exitCode ?? 0);
}

async function main() {
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  const initial = process.argv.slice(2);
  for (const instId of initial.length
    ? initial
    : ['BTC-USDT', 'BTC-USDT-SWAP']) {
    await addMarket(instId);
  }
  if (stopped) return;
  input.on('line', (line) => {
    const [command, instId] = line.trim().split(/\s+/);
    operations = operations
      .then(async () => {
        if (command === 'add' && instId) await addMarket(instId);
        else if (command === 'remove' && instId) await removeMarket(instId);
        else if (command === 'quit') await stop();
        else if (line.trim())
          console.log('Use: add <instId>, remove <instId> or quit');
      })
      .catch((error: unknown) => console.error(messageOf(error)));
  });
  broadcast = setInterval(() => {
    if (!listeners.size) return;
    const frame =
      'event: markets\ndata: ' +
      JSON.stringify([...markets.values()].map(view)) +
      '\n\n';
    for (const response of listeners) {
      if (response.writableLength > 1_000_000) {
        listeners.delete(response);
        response.destroy();
      } else response.write(frame);
    }
  }, 1000);
  server.listen(port, '127.0.0.1', () => {
    console.log('OKX WebSocket service listening on port ' + port);
    console.log('Commands: add <instId>, remove <instId>, quit');
  });
}

main().catch(async (error: unknown) => {
  console.error(messageOf(error));
  process.exitCode = 1;
  await stop();
});
