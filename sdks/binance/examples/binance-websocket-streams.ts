import { appendFile, open, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { parseArgs } from 'node:util';
import {
  CoinMClient,
  DefaultLogger,
  MainClient,
  USDMClient,
  WebsocketClient,
  type Kline,
  type KlineInterval,
  type numberInString,
  type WsMessageMarkPriceUpdateEventRaw,
  type KlinesParams,
  type OrderBookRow,
  type WsRawMessage,
} from 'binance';

type Market = 'spot' | 'usdm' | 'coinm';
const markets = { spot: 'main', usdm: 'usdm', coinm: 'coinm' } as const;

const intervals = [
  '1m',
  '5m',
  '15m',
  '1h',
  '4h',
  '1d',
] as const satisfies readonly KlineInterval[];
type Interval = (typeof intervals)[number];

interface Candle {
  openTime: number;
  closeTime: number;
  open: numberInString;
  high: numberInString;
  low: numberInString;
  close: numberInString;
  volume: numberInString;
  quoteVolume: numberInString;
  trades: number;
  closed: boolean;
}
interface Level {
  price: numberInString;
  quantity: numberInString;
}
interface SymbolState {
  symbol: string;
  active: boolean;
  lastReceivedAt: string | null;
  messages: number;
  lastPrice: numberInString | null;
  change24hPercent: numberInString | null;
  volume24h: numberInString | null;
  bid: numberInString | null;
  ask: numberInString | null;
  spread: number | null;
  bids: Level[];
  asks: Level[];
  buyVolume: number;
  sellVolume: number;
  lastTradeId: number | null;
  tradeGaps: number;
  markPrice: numberInString | null;
  fundingRate: numberInString | null;
  nextFundingTime: number | null;
  liquidations: number;
  candles: Map<number, Candle>;
}

const usage =
  'Usage: binance-websocket-streams.mts [spot|usdm|coinm] [--symbols BTCUSDT,ETHUSDT] [--interval 1m] [--seconds 20] [--record events.jsonl] [--csv candles.csv] [--serve] [--port 8787] [--demo|--testnet] [--json]';

function parseOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      symbols: { type: 'string' },
      interval: { type: 'string', default: '1m' },
      seconds: { type: 'string' },
      record: { type: 'string' },
      csv: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8787' },
      demo: { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  if (positionals.length > 1) throw new Error(usage);
  let selectedMarket: Market = 'spot';
  const market = positionals[0] ?? 'spot';
  if (market !== 'spot' && market !== 'usdm' && market !== 'coinm')
    throw new Error(usage);
  selectedMarket = market;
  if (values.demo && values.testnet)
    throw new Error('Choose either --demo or --testnet.');
  if (values.testnet && market !== 'spot')
    throw new Error('Use --demo for Binance Futures demo trading.');
  const interval = values.interval;
  if (!isInterval(interval))
    throw new Error('Use an interval from 1m, 5m, 15m, 1h, 4h or 1d.');
  const selectedInterval: Interval = interval;
  const defaults =
    market === 'coinm' ? 'BTCUSD_PERP,ETHUSD_PERP' : 'BTCUSDT,ETHUSDT';
  const symbols = [
    ...new Set(
      (values.symbols ?? defaults)
        .split(',')
        .map((s) => s.trim().toUpperCase()),
    ),
  ];
  if (
    symbols.length > 10 ||
    symbols.some((s) => !/^[A-Z0-9_]{2,30}$/.test(s))
  ) {
    throw new Error('Use one to ten comma-separated Binance symbols.');
  }
  if (values.record && values.csv && values.record === values.csv) {
    throw new Error('Choose different files for --record and --csv.');
  }
  return {
    market: selectedMarket,
    interval: selectedInterval,
    symbols,
    seconds: integer(
      values.seconds ?? (values.serve ? '3600' : '20'),
      1,
      86_400,
      '--seconds',
    ),
    port: integer(values.port, 1, 65_535, '--port'),
    record: values.record,
    csv: values.csv,
    serve: values.serve,
    demo: values.demo,
    testnet: values.testnet,
    json: values.json,
  };
}

function isInterval(value: string): value is Interval {
  return intervals.some((interval) => interval === value);
}
function integer(
  value: string,
  min: number,
  max: number,
  name: string,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}
function levels(rows: OrderBookRow[]): Level[] {
  return rows.map(([price, quantity]) => ({
    price: String(price),
    quantity: String(quantity),
  }));
}
function restCandle(k: Kline, now: number): Candle {
  return {
    openTime: k[0],
    open: k[1],
    high: k[2],
    low: k[3],
    close: k[4],
    volume: k[5],
    closeTime: k[6],
    quoteVolume: k[7],
    trades: k[8],
    closed: k[6] < now,
  };
}
function snapshot(s: SymbolState) {
  return {
    ...s,
    candles: [...s.candles.values()].sort((a, b) => a.openTime - b.openTime),
  };
}

function isMarkPrice(
  message: unknown,
): message is WsMessageMarkPriceUpdateEventRaw {
  if (typeof message !== 'object' || message === null) return false;
  const price: unknown = Reflect.get(message, 'p');
  const rate: unknown = Reflect.get(message, 'r');
  return (
    Reflect.get(message, 'e') === 'markPriceUpdate' &&
    (typeof price === 'string' || typeof price === 'number') &&
    (typeof rate === 'string' || typeof rate === 'number') &&
    typeof Reflect.get(message, 'T') === 'number'
  );
}

const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Binance WebSocket streams</title>
<style>
body{font:16px system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.6rem;text-align:right}th:first-child,td:first-child{text-align:left}
button{font:inherit;cursor:pointer}#status{color:#555}.scroll{overflow-x:auto}
</style>
</head>
<body>
<h1>Binance WebSocket streams</h1>
<p id="status">Connecting</p>
<div class="scroll"><table>
<thead><tr><th>Symbol</th><th>Price</th><th>24h %</th><th>Bid</th><th>Ask</th><th>Mark</th><th>Messages</th><th>Stream</th></tr></thead>
<tbody id="rows"></tbody>
</table></div>
<script>
const rows=document.getElementById('rows');
const status=document.getElementById('status');
function text(value){return value===null||value===undefined?'':String(value);}
const events=new EventSource('/events');
events.addEventListener('snapshot',(event)=>{
 const data=JSON.parse(event.data);
 status.textContent=data.market+' | '+data.environment+' | connections restored: '+data.reconnections;
 rows.replaceChildren();
 for(const s of data.symbols){
  const tr=document.createElement('tr');
  for(const value of [s.symbol,s.lastPrice,s.change24hPercent,s.bid,s.ask,s.markPrice,s.messages]){
   const td=document.createElement('td');td.textContent=text(value);tr.appendChild(td);
  }
  const td=document.createElement('td');const button=document.createElement('button');
  button.textContent=s.active?'Unsubscribe':'Subscribe';
  button.addEventListener('click',async()=>{
   button.disabled=true;
   const response=await fetch('/symbols/'+encodeURIComponent(s.symbol)+'/'+(s.active?'unsubscribe':'subscribe'),{method:'POST'});
   if(!response.ok){status.textContent=await response.text();button.disabled=false;}
  });
  td.appendChild(button);tr.appendChild(td);rows.appendChild(tr);
 }
});
events.onerror=()=>{status.textContent='Local stream disconnected';};
</script>
</body></html>`;

async function main() {
  const opt = parseOptions();
  const wsKey = markets[opt.market];
  const rest =
    opt.market === 'spot'
      ? new MainClient({ demoTrading: opt.demo, testnet: opt.testnet })
      : opt.market === 'usdm'
        ? new USDMClient({ demoTrading: opt.demo })
        : new CoinMClient({ demoTrading: opt.demo });

  if (opt.record) {
    const file = await open(opt.record, 'wx');
    await file.close();
  }
  if (opt.csv) {
    await writeFile(
      opt.csv,
      'market,symbol,interval,open_time_utc,close_time_utc,open,high,low,close,volume,quote_volume,trades\n',
      { flag: 'wx' },
    );
  }

  const state = new Map<string, SymbolState>();
  for (const symbol of opt.symbols) {
    state.set(symbol, {
      symbol,
      active: true,
      lastReceivedAt: null,
      messages: 0,
      lastPrice: null,
      change24hPercent: null,
      volume24h: null,
      bid: null,
      ask: null,
      spread: null,
      bids: [],
      asks: [],
      buyVolume: 0,
      sellVolume: 0,
      lastTradeId: null,
      tradeGaps: 0,
      markPrice: null,
      fundingRate: null,
      nextFundingTime: null,
      liquidations: 0,
      candles: new Map(),
    });
  }

  const ws = new WebsocketClient(
    { demoTrading: opt.demo, testnet: opt.testnet },
    { ...DefaultLogger, info: (...params) => console.error(...params) },
  );
  const clients = new Set<ServerResponse>();
  const exported = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  let writes = Promise.resolve();
  let pendingWrites = 0;
  let reconnections = 0;
  let history = Promise.resolve();
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  function fail(error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  const buffers = new Map<string, string[]>();
  function flushWrites() {
    for (const [file, lines] of buffers) {
      const data = lines.join('');
      buffers.delete(file);
      writes = writes
        .then(() => appendFile(file, data))
        .catch((error: unknown) => {
          fail(error);
          stop();
        })
        .finally(() => {
          pendingWrites -= lines.length;
        });
    }
  }
  function enqueue(file: string, line: string) {
    if (pendingWrites >= 50_000) {
      fail(
        new Error('Recording cannot keep up with incoming messages. Stopping.'),
      );
      stop();
      return;
    }
    pendingWrites++;
    const buffer = buffers.get(file);
    if (buffer) buffer.push(line);
    else buffers.set(file, [line]);
    if (pendingWrites >= 1000 && (buffers.get(file)?.length ?? 0) >= 1000)
      flushWrites();
  }
  const flushTimer = setInterval(flushWrites, 500);
  function topics(symbol: string): string[] {
    const s = symbol.toLowerCase();
    const list = [
      s + '@ticker',
      s + '@bookTicker',
      s + '@aggTrade',
      s + '@kline_' + opt.interval,
      s + '@depth5@100ms',
    ];
    if (opt.market !== 'spot') list.push(s + '@markPrice', s + '@forceOrder');
    return list;
  }
  function saveCandle(s: SymbolState, candle: Candle, fromRest = false) {
    const previous = s.candles.get(candle.openTime);
    if (!previous || !(previous.closed && !candle.closed)) {
      // Keep a newer live candle when an older REST response arrives.
      if (
        !(
          fromRest &&
          previous &&
          ((!previous.closed &&
            !candle.closed &&
            previous.trades >= candle.trades) ||
            (previous.closed && candle.closed))
        )
      ) {
        s.candles.set(candle.openTime, candle);
      }
    }
    const current = s.candles.get(candle.openTime);
    const key = s.symbol + ':' + candle.openTime;
    if (current?.closed && opt.csv && !exported.has(key)) {
      exported.add(key);
      enqueue(
        opt.csv,
        [
          opt.market,
          s.symbol,
          opt.interval,
          new Date(current.openTime).toISOString(),
          new Date(current.closeTime).toISOString(),
          current.open,
          current.high,
          current.low,
          current.close,
          current.volume,
          current.quoteVolume,
          current.trades,
        ].join(',') + '\n',
      );
    }
    if (s.candles.size > 200) {
      const oldest = [...s.candles.keys()]
        .sort((a, b) => a - b)
        .slice(0, s.candles.size - 200);
      for (const time of oldest) {
        s.candles.delete(time);
        exported.delete(s.symbol + ':' + time);
      }
    }
  }
  function handle(message: WsRawMessage) {
    if (stopped || Array.isArray(message)) return;
    if (!('streamName' in message) || typeof message.streamName !== 'string')
      return;
    const [prefix, channel = ''] = message.streamName.split('@');
    const s = state.get((prefix ?? '').toUpperCase());
    if (!s || !s.active) return;
    s.messages++;
    s.lastReceivedAt = new Date().toISOString();

    const raw: unknown = message;
    if (isMarkPrice(raw)) {
      s.markPrice = raw.p;
      s.fundingRate = raw.r;
      s.nextFundingTime = raw.T;
    } else if (channel.startsWith('depth') && 'lastUpdateId' in message) {
      s.bids = levels(message.bids);
      s.asks = levels(message.asks);
    } else if ('e' in message) {
      switch (message.e) {
        case '24hrTicker':
          s.lastPrice = message.c;
          s.change24hPercent = message.P;
          s.volume24h = message.v;
          break;
        case 'bookTicker': {
          s.bid = message.b;
          s.ask = message.a;
          s.spread = Number(message.a) - Number(message.b);
          break;
        }
        case 'aggTrade': {
          const id = message.a;
          if (s.lastTradeId !== null && id <= s.lastTradeId) return;
          if (s.lastTradeId !== null && id > s.lastTradeId + 1)
            s.tradeGaps += id - s.lastTradeId - 1;
          s.lastTradeId = id;
          s.lastPrice = message.p;
          if (message.m) s.sellVolume += Number(message.q);
          else s.buyVolume += Number(message.q);
          break;
        }
        case 'depthUpdate':
          if (channel === 'depth5' && opt.market !== 'spot') {
            s.bids = levels(message.b);
            s.asks = levels(message.a);
          }
          break;
        case 'kline': {
          const k = message.k;
          saveCandle(s, {
            openTime: k.t,
            closeTime: k.T,
            open: k.o,
            high: k.h,
            low: k.l,
            close: k.c,
            volume: k.v,
            quoteVolume: k.q,
            trades: k.n,
            closed: k.x,
          });
          break;
        }
        case 'forceOrder':
          s.liquidations++;
          break;
      }
    }
    if (opt.record) {
      enqueue(
        opt.record,
        JSON.stringify({
          receivedAt: s.lastReceivedAt,
          market: opt.market,
          message,
        }) + '\n',
      );
    }
  }

  function refreshHistory(symbol?: string): Promise<void> {
    history = history.then(async () => {
      for (const s of state.values()) {
        if (stopped) return;
        if (!s.active || (symbol !== undefined && s.symbol !== symbol))
          continue;
        const params: KlinesParams = {
          symbol: s.symbol,
          interval: opt.interval,
          limit: 100,
        };
        try {
          const candles = await rest.getKlines(params);
          if (stopped || !s.active) continue;
          const now = Date.now();
          for (const k of candles) saveCandle(s, restCandle(k, now), true);
        } catch (error) {
          console.error(
            'Could not load Binance candles for ' + s.symbol + ':',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    });
    return history;
  }

  function view() {
    return {
      market: opt.market,
      environment: opt.demo ? 'demo' : opt.testnet ? 'testnet' : 'production',
      interval: opt.interval,
      reconnections,
      symbols: [...state.values()].map(snapshot),
    };
  }

  let changes = Promise.resolve();
  const server = createServer((req, res) => {
    const host = '127.0.0.1:' + opt.port;
    if (req.headers.host !== host) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const path = req.url ?? '/';
    if (req.method === 'GET' && path === '/') {
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(html);
      return;
    }
    if (req.method === 'GET' && path === '/snapshot') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(view()));
      return;
    }
    if (req.method === 'GET' && path === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('event: snapshot\ndata: ' + JSON.stringify(view()) + '\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'GET' && path === '/candles.csv') {
      const lines = ['symbol,open_time_utc,open,high,low,close,volume,closed'];
      for (const s of state.values()) {
        for (const k of snapshot(s).candles) {
          lines.push(
            [
              s.symbol,
              new Date(k.openTime).toISOString(),
              k.open,
              k.high,
              k.low,
              k.close,
              k.volume,
              k.closed,
            ].join(','),
          );
        }
      }
      res
        .writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="binance-candles.csv"',
        })
        .end(lines.join('\n') + '\n');
      return;
    }
    const change = /^\/symbols\/([A-Z0-9_]+)\/(subscribe|unsubscribe)$/.exec(
      path,
    );
    if (req.method === 'POST' && change) {
      if (req.headers.origin !== 'http://' + host) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const s = state.get(change[1] ?? '');
      if (!s) {
        res.writeHead(404).end('Symbol is not in the initial watchlist.');
        return;
      }
      const enable = change[2] === 'subscribe';
      changes = changes.then(async () => {
        if (stopped) throw new Error('The service is stopping.');
        if (s.active === enable) return;
        if (enable) {
          s.bids = [];
          s.asks = [];
          s.bid = null;
          s.ask = null;
          s.spread = null;
          s.lastTradeId = null;
          s.active = true;
          await ws.subscribe(topics(s.symbol), wsKey);
          void refreshHistory(s.symbol);
        } else {
          s.active = false;
          await ws.unsubscribe(topics(s.symbol), wsKey);
        }
      });
      changes.then(
        () => {
          res.writeHead(204).end();
        },
        (error: unknown) => {
          res
            .writeHead(502)
            .end(
              error instanceof Error
                ? error.message
                : 'Subscription change failed.',
            );
        },
      );
      changes = changes.catch(() => {});
      return;
    }
    res.writeHead(404).end('Not found');
  });

  ws.on('message', (message) => {
    try {
      handle(message);
    } catch (error) {
      fail(error);
      stop();
    }
  });
  ws.on('response', (response: unknown) => {
    if (typeof response !== 'object' || response === null) return;
    const r: object = response;
    const code: unknown = Reflect.get(r, 'code');
    const status: unknown = Reflect.get(r, 'status');
    if (code !== undefined || (typeof status === 'number' && status >= 400)) {
      console.error(
        'Binance subscription error:',
        code ?? status,
        Reflect.get(r, 'msg') ?? '',
      );
    }
  });
  ws.on('exception', (event) => {
    if (!stopped) console.error('Binance WebSocket exception on', event.wsKey);
  });
  const disconnected = new Set<string>();
  ws.on('reconnecting', (event) => {
    if (stopped) return;
    disconnected.add(event.wsKey);
    console.error('Binance WebSocket reconnecting:', event.wsKey);
  });
  ws.on('close', (event) => {
    if (!stopped) disconnected.add(event.wsKey);
  });
  ws.on('reconnected', (event) => {
    if (stopped) return;
    disconnected.delete(event.wsKey);
    reconnections++;
    for (const s of state.values()) {
      s.bids = [];
      s.asks = [];
      s.bid = null;
      s.ask = null;
      s.spread = null;
    }
    console.error(
      'Binance WebSocket reconnected. Refreshing candles from REST.',
    );
    void refreshHistory();
  });

  let broadcast: ReturnType<typeof setInterval> | undefined;
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    clearInterval(broadcast);
    clearInterval(flushTimer);
    flushWrites();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    ws.closeAll();
    for (const client of clients) client.end();
    clients.clear();
    if (server.listening) {
      server.close();
      server.closeAllConnections();
    }
    finish();
  }

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    timers.add(setTimeout(stop, opt.seconds * 1000));
    if (opt.serve) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(opt.port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      console.error('Open http://127.0.0.1:' + opt.port + '/');
      if (stopped) {
        server.close();
        server.closeAllConnections();
      }
      broadcast = setInterval(() => {
        const data =
          'event: snapshot\ndata: ' + JSON.stringify(view()) + '\n\n';
        for (const client of clients) {
          if (client.writableLength > 1_000_000) {
            client.destroy();
            clients.delete(client);
          } else client.write(data);
        }
      }, 1000);
    }
    if (!stopped) {
      await ws.subscribe(opt.symbols.flatMap(topics), wsKey);
      void refreshHistory();
      if (!opt.serve && !opt.json) {
        broadcast = setInterval(() => {
          console.table(
            [...state.values()].map((s) => ({
              symbol: s.symbol,
              price: s.lastPrice,
              bid: s.bid,
              ask: s.ask,
              buyVolume: Number(s.buyVolume.toFixed(8)),
              sellVolume: Number(s.sellVolume.toFixed(8)),
              messages: s.messages,
            })),
          );
        }, 5000);
      }
      await finished;
    }
  } finally {
    stop();
    flushWrites();
    await writes;
  }
  const missing = [...state.values()]
    .filter((s) => s.active && s.messages === 0)
    .map((s) => s.symbol);
  if (opt.json) console.log(JSON.stringify(view(), null, 2));
  else
    for (const s of state.values()) {
      console.log(
        s.symbol +
          ': ' +
          s.messages +
          ' messages, ' +
          s.candles.size +
          ' candles, last price ' +
          (s.lastPrice ?? 'unavailable'),
      );
    }
  if (missing.length) {
    console.error(
      'No Binance market data received for: ' +
        missing.join(', ') +
        '. Check the symbols, product and connection.',
    );
    process.exitCode = 1;
  }
  if (disconnected.size)
    console.error('Stopped while a connection was unavailable.');
}

main()
  .then(() => process.exit())
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
