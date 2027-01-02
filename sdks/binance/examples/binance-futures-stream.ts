import { appendFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import {
  CoinMClient,
  isWsFormattedMarkPriceUpdateEvent,
  USDMClient,
  WebsocketClient,
  type numberInString,
} from 'binance';

type Product = 'usdm' | 'coinm';
interface Candle {
  openTime: number;
  open: numberInString;
  high: numberInString;
  low: numberInString;
  close: numberInString;
  volume: numberInString;
  closed: boolean;
}
interface Liquidation {
  time: number;
  side: string;
  averagePrice: numberInString;
  filledQuantity: numberInString;
}
interface Market {
  product: Product;
  symbol: string;
  mark: {
    markPrice: numberInString;
    indexPrice: numberInString | null;
    fundingRate: numberInString | null;
    nextFundingTime: number;
    time: number;
  } | null;
  book: {
    bid: numberInString;
    bidQuantity: numberInString;
    ask: numberInString;
    askQuantity: numberInString;
    time: number;
    updateId: number;
  } | null;
  candles: Candle[];
  liquidations: Liquidation[];
  receivedAt: Record<string, number>;
}

const demoTrading = process.env.BINANCE_DEMO === '1';
const port = Number(process.env.PORT ?? '8787');
const recording = process.env.BINANCE_FUTURES_RECORDING;

function symbols(value: string): string[] {
  const list = [
    ...new Set(value.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (list.length > 10 || list.some((s) => !/^[A-Z0-9_]+$/.test(s))) {
    throw new Error(
      'Provide 1 to 10 comma-separated futures symbols per product',
    );
  }
  return list;
}

const markets = new Map<string, Market>();
function addMarkets(product: Product, list: string[]) {
  for (const symbol of list) {
    markets.set(product + '/' + symbol, {
      product,
      symbol,
      mark: null,
      book: null,
      candles: [],
      liquidations: [],
      receivedAt: {},
    });
  }
}
addMarkets(
  'usdm',
  symbols(process.env.BINANCE_USDM_SYMBOLS ?? 'BTCUSDT,ETHUSDT'),
);
addMarkets(
  'coinm',
  symbols(process.env.BINANCE_COINM_SYMBOLS ?? 'BTCUSD_PERP'),
);

const clients: Record<Product, WebsocketClient> = {
  usdm: new WebsocketClient({ demoTrading, testnet: false, beautify: true }),
  coinm: new WebsocketClient({ demoTrading, testnet: false, beautify: true }),
};
const rest: Record<Product, USDMClient | CoinMClient> = {
  usdm: new USDMClient({ demoTrading, testnet: false }, { timeout: 10_000 }),
  coinm: new CoinMClient({ demoTrading, testnet: false }, { timeout: 10_000 }),
};
const recovering: Record<Product, boolean> = { usdm: false, coinm: false };
const listeners = new Set<ServerResponse>();
let stopped = false;
let writes = Promise.resolve();
let pendingWrites = 0;
const lastRecorded = new Map<string, number>();

function mergeCandle(market: Market, candle: Candle, fromRest = false) {
  const index = market.candles.findIndex((c) => c.openTime === candle.openTime);
  if (index >= 0) {
    const previous = market.candles[index];
    // A REST response covers everything up to the request; prefer a closed candle.
    if (previous.closed && !candle.closed) return;
    if (!fromRest && previous.closed) return;
    market.candles[index] = candle;
  } else {
    market.candles.push(candle);
  }
  market.candles.sort((a, b) => a.openTime - b.openTime);
  if (market.candles.length > 60)
    market.candles.splice(0, market.candles.length - 60);
}

function view(market: Market) {
  const now = Date.now();
  const fresh = (name: string) =>
    !recovering[market.product] &&
    market.receivedAt[name] !== undefined &&
    now - market.receivedAt[name] < 15_000;
  return {
    ...market,
    recovering: recovering[market.product],
    stale: {
      mark: !fresh('markPriceUpdate'),
      book: !fresh('bookTicker'),
      candles: !fresh('kline'),
    },
  };
}

function publish(product: Product, symbol: string, type: string) {
  const market = markets.get(product + '/' + symbol);
  if (!market || stopped) return;
  market.receivedAt[type] = Date.now();
  if (recording) {
    const last = market.candles[market.candles.length - 1];
    const data =
      type === 'markPriceUpdate'
        ? market.mark
        : type === 'bookTicker'
          ? market.book
          : type === 'forceOrder'
            ? market.liquidations[market.liquidations.length - 1]
            : last;
    // Skip frequent quote updates and unfinished candles to keep recordings small.
    if (
      type !== 'bookTicker' &&
      (type !== 'kline' ||
        (last !== undefined &&
          last.closed &&
          lastRecorded.get(product + '/' + symbol) !== last.openTime))
    ) {
      if (type === 'kline' && last)
        lastRecorded.set(product + '/' + symbol, last.openTime);
      record({ receivedAt: Date.now(), product, symbol, type, data });
    }
  }
  if (!listeners.size) return;
  const frame =
    'event: update\ndata: ' +
    JSON.stringify({
      product,
      symbol,
      type,
      data:
        type === 'markPriceUpdate'
          ? market.mark
          : type === 'bookTicker'
            ? market.book
            : type === 'forceOrder'
              ? market.liquidations[market.liquidations.length - 1]
              : market.candles[market.candles.length - 1],
    }) +
    '\n\n';
  for (const response of listeners) {
    // Disconnect consumers that cannot keep up; they can reconnect for a snapshot.
    if (response.writableLength > 1_000_000) {
      listeners.delete(response);
      response.destroy();
    } else {
      response.write(frame);
    }
  }
}

function record(data: unknown) {
  if (!recording) return;
  if (pendingWrites >= 1000) {
    console.error('Recording cannot keep up. Stopping the service.');
    process.exitCode = 1;
    void stop();
    return;
  }
  pendingWrites++;
  const line = JSON.stringify(data) + '\n';
  writes = writes
    .then(() => appendFile(recording, line, { mode: 0o600 }))
    .catch((error: unknown) => {
      console.error(
        'Could not write recording:',
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
      void stop();
    })
    .finally(() => {
      pendingWrites--;
    });
}

async function loadCandles(product: Product) {
  recovering[product] = true;
  try {
    for (const market of markets.values()) {
      if (market.product !== product) continue;
      const rows = await rest[product].getKlines({
        symbol: market.symbol,
        interval: '1m',
        limit: 60,
      });
      if (stopped) return;
      const now = Date.now();
      for (const row of rows) {
        const current = market.candles.find((c) => c.openTime === row[0]);
        const closed = row[6] < now;
        // Keep a streamed update for the candle that is still open.
        if (current && !closed) continue;
        mergeCandle(
          market,
          {
            openTime: row[0],
            open: row[1],
            high: row[2],
            low: row[3],
            close: row[4],
            volume: row[5],
            closed,
          },
          true,
        );
      }
    }
    recovering[product] = false;
    record({ receivedAt: Date.now(), product, type: 'candlesRecovered' });
  } catch (error) {
    console.error(
      product + ' candle recovery failed:',
      error instanceof Error ? error.message : error,
    );
  }
}

const repeatRecovery: Record<Product, boolean> = { usdm: false, coinm: false };
const recoveryTasks: Partial<Record<Product, Promise<void>>> = {};
function recover(product: Product): Promise<void> {
  const active = recoveryTasks[product];
  if (active) {
    repeatRecovery[product] = true;
    return active;
  }
  const task = (async () => {
    do {
      repeatRecovery[product] = false;
      await loadCandles(product);
    } while (repeatRecovery[product] && !stopped);
  })().finally(() => {
    delete recoveryTasks[product];
  });
  recoveryTasks[product] = task;
  return task;
}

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
      'event: snapshot\ndata: ' +
        JSON.stringify([...markets.values()].map(view)) +
        '\n\n',
    );
    listeners.add(response);
    request.on('close', () => listeners.delete(response));
    return;
  }
  let body: unknown;
  if (url.pathname === '/markets') {
    body = [...markets.values()].map(view);
  } else {
    const match = /^\/markets\/(usdm|coinm)\/([A-Z0-9_]+)$/.exec(url.pathname);
    const market = match ? markets.get(match[1] + '/' + match[2]) : undefined;
    if (market) body = view(market);
  }
  if (body === undefined) {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'Not found' }));
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
});

let heartbeat: ReturnType<typeof setInterval> | undefined;

async function stop() {
  if (stopped) return;
  stopped = true;
  clearInterval(heartbeat);
  for (const client of Object.values(clients)) client.closeAll(true);
  for (const response of listeners) response.end();
  listeners.clear();
  server.close();
  await writes;
  server.closeAllConnections();
  process.exit(process.exitCode ?? 0);
}

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535');
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());

  for (const product of ['usdm', 'coinm'] as const) {
    const ws = clients[product];
    ws.on('message', (message) => {
      if (stopped || Array.isArray(message)) return;
      if (message.e === 'forceOrder') {
        const market = markets.get(product + '/' + message.o.s);
        if (!market) return;
        market.liquidations.push({
          time: message.o.T,
          side: message.o.S,
          averagePrice: message.o.ap,
          filledQuantity: message.o.z,
        });
        if (market.liquidations.length > 20) market.liquidations.shift();
        publish(product, market.symbol, 'forceOrder');
        return;
      }
      if (message.e !== 'bookTicker' && message.e !== 'kline') return;
      const market = markets.get(product + '/' + message.s);
      if (!market) return;

      if (message.e === 'bookTicker') {
        if (market.book && message.u < market.book.updateId) return;
        market.book = {
          bid: message.b,
          bidQuantity: message.B,
          ask: message.a,
          askQuantity: message.A,
          time: message.E,
          updateId: message.u,
        };
      } else {
        const k = message.k;
        if (k.i !== '1m') return;
        const current = market.candles.find((c) => c.openTime === k.t);
        if (!(current && current.closed)) {
          const candle: Candle = {
            openTime: k.t,
            open: k.o,
            high: k.h,
            low: k.l,
            close: k.c,
            volume: k.v,
            closed: k.x,
          };
          if (current) market.candles[market.candles.indexOf(current)] = candle;
          else mergeCandle(market, candle);
        }
      }
      publish(product, market.symbol, message.e);
    });
    // The SDK provides a type guard for formatted mark price events.
    ws.on('formattedMessage', (message) => {
      if (stopped || Array.isArray(message)) return;
      if (!isWsFormattedMarkPriceUpdateEvent(message)) return;
      const market = markets.get(product + '/' + message.symbol);
      if (!market) return;
      if (market.mark && message.eventTime < market.mark.time) return;
      market.mark = {
        markPrice: message.markPrice,
        indexPrice: message.indexPrice ?? null,
        fundingRate: message.fundingRate === '' ? null : message.fundingRate,
        nextFundingTime: message.nextFundingTime,
        time: message.eventTime,
      };
      publish(product, market.symbol, 'markPriceUpdate');
    });
    ws.on('exception', (error) =>
      console.error(
        product + ' WebSocket exception:',
        error instanceof Error ? error.message : error?.toString(),
      ),
    );
    ws.on('reconnecting', () => {
      recovering[product] = true;
      for (const market of markets.values()) {
        if (market.product === product) market.receivedAt = {};
      }
      record({ receivedAt: Date.now(), product, type: 'gap' });
      console.log(product + ' reconnecting');
    });
    ws.on('reconnected', () => {
      if (!stopped) void recover(product);
    });

    const topics: string[] = [];
    for (const market of markets.values()) {
      if (market.product !== product) continue;
      const s = market.symbol.toLowerCase();
      topics.push(
        s + '@markPrice@1s',
        s + '@bookTicker',
        s + '@kline_1m',
        s + '@forceOrder',
      );
    }
    await ws.subscribe(topics, product);
    if (stopped) {
      ws.closeAll(true);
      return;
    }
    void recover(product);
  }

  heartbeat = setInterval(() => {
    for (const response of listeners) response.write(': keep-alive\n\n');
    for (const product of ['usdm', 'coinm'] as const) {
      if (recovering[product] && !recoveryTasks[product]) void recover(product);
    }
  }, 15_000);
  server.listen(port, '127.0.0.1', () => {
    console.log('Binance Futures service listening on port ' + port);
  });
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
  await stop();
});
