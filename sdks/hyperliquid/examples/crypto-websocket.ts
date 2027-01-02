import { createServer, type ServerResponse } from 'node:http';
import {
  WebsocketClient as HyperliquidWebsocket,
  type Trade,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import {
  WebsocketClient as BinanceWebsocket,
  type WsMessage24hrMiniTickerFormatted,
} from 'binance';
import {
  WebsocketClient as BybitWebsocket,
  type WSTickerSpotV5,
} from 'bybit-api';
import {
  WebsocketClient as OkxWebsocket,
  isWsDataEvent,
  type Ticker as OkxTicker,
  type WsChannelSubUnSubRequestArg,
} from 'okx-api';
import {
  WebsocketClientV3 as BitgetWebsocket,
  WS_KEY_MAP as BitgetKeys,
  type BitgetInstTypeV3,
  type TickerV3 as BitgetTicker,
  type WsTopicRequest as BitgetTopicRequest,
  type WsTopicV3 as BitgetTopic,
} from 'bitget-api';
import {
  WebsocketClient as KucoinWebsocket,
  type Ticker as KucoinTicker,
} from 'kucoin-api';
import {
  WebsocketClient as GateWebsocket,
  type SpotTicker as GateTicker,
} from 'gateio-api';
import {
  WebsocketClient as CoinbaseWebsocket,
  WS_KEY_MAP as CoinbaseKeys,
  type WsTopicRequest as CoinbaseTopicRequest,
} from 'coinbase-api';
import {
  WebsocketClient as KrakenWebsocket,
  WS_KEY_MAP as KrakenKeys,
  type WSTopicRequest as KrakenTopicRequest,
} from '@siebly/kraken-api';
import {
  WebsocketClient as HtxWebsocket,
  type SpotTicker as HtxTicker,
} from '@siebly/htx-api';

const assets = ['BTC', 'ETH', 'SOL'] as const;

const args = process.argv.slice(2);
const serve = args.includes('--serve');
const requested = args.filter((arg) => arg !== '--serve');
const assetInput = (requested[0] ?? 'BTC').toUpperCase();
const asset = assets.find((value) => value === assetInput);
if (!asset || requested.length > 1) {
  throw new Error('Usage: node crypto-websocket.mts [BTC|ETH|SOL] [--serve]');
}

type Exchange =
  | 'Hyperliquid'
  | 'Binance'
  | 'Bybit'
  | 'OKX'
  | 'Bitget'
  | 'KuCoin'
  | 'Gate.io'
  | 'Coinbase'
  | 'Kraken'
  | 'HTX';

interface Market {
  symbol: string;
  quote: 'USDC' | 'USDT' | 'USD';
}

const markets: Record<Exchange, Market> = {
  Hyperliquid: { symbol: asset, quote: 'USDC' },
  Binance: { symbol: asset + 'USDT', quote: 'USDT' },
  Bybit: { symbol: asset + 'USDT', quote: 'USDT' },
  OKX: { symbol: asset + '-USDT', quote: 'USDT' },
  Bitget: { symbol: asset + 'USDT', quote: 'USDT' },
  KuCoin: { symbol: asset + '-USDT', quote: 'USDT' },
  'Gate.io': { symbol: asset + '_USDT', quote: 'USDT' },
  Coinbase: { symbol: asset + '-USD', quote: 'USD' },
  Kraken: { symbol: asset + '/USD', quote: 'USD' },
  HTX: { symbol: asset.toLowerCase() + 'usdt', quote: 'USDT' },
};

interface Feed {
  price: number | null;
  receivedAt: number | null;
  updates: number;
  reconnects: number;
  interrupted: boolean;
}

const exchanges = Object.keys(markets).filter(isExchange);
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(markets, value);
}

const initialFeed = (): Feed => ({
  price: null,
  receivedAt: null,
  updates: 0,
  reconnects: 0,
  interrupted: false,
});
const feeds = new Map<Exchange, Feed>(
  exchanges.map((exchange) => [exchange, initialFeed()]),
);

let stopped = false;
const staleAfterMs = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function save(exchange: Exchange, value: unknown) {
  if (stopped) return;
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return;
  }
  const price = Number(value);
  const feed = feeds.get(exchange);
  if (!feed || !Number.isFinite(price) || price <= 0) return;
  feed.price = price;
  feed.receivedAt = Date.now();
  feed.updates += 1;
  feed.interrupted = false;
}

function interrupt(exchange: Exchange, reconnecting = false) {
  const feed = feeds.get(exchange);
  if (stopped || !feed) return;
  feed.interrupted = true;
  if (reconnecting) feed.reconnects += 1;
}

const lastReported = new Map<Exchange, number>();

function report(exchange: Exchange, problem: string) {
  if (stopped) return;
  interrupt(exchange);
  const now = Date.now();
  if (now - (lastReported.get(exchange) ?? 0) < 10_000) return;
  lastReported.set(exchange, now);
  console.error(exchange + ': ' + problem);
}

const noop = () => {};
// The exception handlers below report connection errors with the exchange name.
const logger = { trace: noop, info: noop, error: noop };

const hyperliquid = new HyperliquidWebsocket({}, logger);
const binance = new BinanceWebsocket({}, logger);
const bybit = new BybitWebsocket({}, logger);
const okx = new OkxWebsocket({}, logger);
const bitget = new BitgetWebsocket({}, logger);
const kucoin = new KucoinWebsocket({}, logger);
const gate = new GateWebsocket({}, logger);
const coinbase = new CoinbaseWebsocket({}, logger);
const kraken = new KrakenWebsocket({}, logger);
const htx = new HtxWebsocket({}, logger);

const clients = [
  hyperliquid,
  binance,
  bybit,
  okx,
  bitget,
  kucoin,
  gate,
  coinbase,
  kraken,
  htx,
];

hyperliquid.on('message', (event) => {
  if (event.channel !== 'trades') return;
  const trades: Trade[] = event.data.filter(
    (trade) => trade.coin === markets.Hyperliquid.symbol,
  );
  const latest = trades.reduce<Trade | undefined>(
    (last, trade) => (!last || trade.time >= last.time ? trade : last),
    undefined,
  );
  if (latest) save('Hyperliquid', latest.px);
});

binance.on('formattedMessage', (message) => {
  if (Array.isArray(message)) return;
  if (
    message.eventType === '24hrMiniTicker' &&
    message.symbol === markets.Binance.symbol
  ) {
    const ticker: WsMessage24hrMiniTickerFormatted = message;
    save('Binance', ticker.close);
  }
});

bybit.on('update', (message: unknown) => {
  if (!isRecord(message) || message.topic !== 'tickers.' + markets.Bybit.symbol)
    return;
  const data = message.data;
  if (
    isRecord(data) &&
    data.symbol === markets.Bybit.symbol &&
    typeof data.lastPrice === 'string'
  ) {
    const lastPrice: WSTickerSpotV5['lastPrice'] = data.lastPrice;
    save('Bybit', lastPrice);
  }
});

okx.on('update', (message: unknown) => {
  if (!isWsDataEvent(message)) return;
  if (message.arg?.channel !== 'tickers' || !Array.isArray(message.data))
    return;
  for (const ticker of message.data) {
    if (
      isRecord(ticker) &&
      ticker.instId === markets.OKX.symbol &&
      typeof ticker.instId === 'string' &&
      typeof ticker.last === 'string'
    ) {
      const last: OkxTicker['last'] = ticker.last;
      save('OKX', last);
    }
  }
});

bitget.on('update', (message: unknown) => {
  if (!isRecord(message) || !isRecord(message.arg)) return;
  const { topic, instType, symbol } = message.arg;
  if (
    topic !== 'ticker' ||
    instType !== 'spot' ||
    symbol !== markets.Bitget.symbol ||
    !Array.isArray(message.data)
  )
    return;
  for (const ticker of message.data) {
    if (isRecord(ticker) && typeof ticker.lastPrice === 'string') {
      const lastPrice: BitgetTicker['lastPrice'] = ticker.lastPrice;
      save('Bitget', lastPrice);
    }
  }
});

const kucoinTopic = '/market/ticker:' + markets.KuCoin.symbol;
kucoin.on('update', (message: unknown) => {
  if (!isRecord(message) || message.topic !== kucoinTopic) return;
  if (isRecord(message.data) && typeof message.data.price === 'string') {
    const price: KucoinTicker['price'] = message.data.price;
    save('KuCoin', price);
  }
});

gate.on('update', (message: unknown) => {
  if (!isRecord(message) || message.channel !== 'spot.tickers') return;
  const ticker = message.result;
  if (
    isRecord(ticker) &&
    ticker.currency_pair === markets['Gate.io'].symbol &&
    typeof ticker.last === 'string'
  ) {
    const last: GateTicker['last'] = ticker.last;
    save('Gate.io', last);
  }
});

coinbase.on('update', (message: unknown) => {
  if (!isRecord(message) || message.channel !== 'ticker') return;
  if (!Array.isArray(message.events)) return;
  for (const event of message.events) {
    if (!isRecord(event) || !Array.isArray(event.tickers)) continue;
    for (const ticker of event.tickers) {
      if (isRecord(ticker) && ticker.product_id === markets.Coinbase.symbol) {
        save('Coinbase', ticker.price);
      }
    }
  }
});

kraken.on('message', (message: unknown) => {
  if (!isRecord(message) || message.channel !== 'ticker') return;
  if (!Array.isArray(message.data)) return;
  for (const ticker of message.data) {
    if (isRecord(ticker) && ticker.symbol === markets.Kraken.symbol) {
      save('Kraken', ticker.last);
    }
  }
});

const htxTopic = 'market.' + markets.HTX.symbol + '.detail';
htx.on('message', (message: unknown) => {
  if (!isRecord(message) || message.ch !== htxTopic) return;
  if (isRecord(message.tick) && typeof message.tick.close === 'number') {
    const close: HtxTicker['close'] = message.tick.close;
    save('HTX', close);
  }
});

hyperliquid.on('reconnecting', () => interrupt('Hyperliquid', true));
binance.on('reconnecting', () => interrupt('Binance', true));
bybit.on('reconnect', () => interrupt('Bybit', true));
okx.on('reconnect', () => interrupt('OKX', true));
bitget.on('reconnect', () => interrupt('Bitget', true));
kucoin.on('reconnect', () => interrupt('KuCoin', true));
gate.on('reconnect', () => interrupt('Gate.io', true));
coinbase.on('reconnect', () => interrupt('Coinbase', true));
kraken.on('reconnecting', () => interrupt('Kraken', true));
htx.on('reconnecting', () => interrupt('HTX', true));

hyperliquid.on('exception', () => report('Hyperliquid', 'WebSocket error'));
binance.on('exception', () => report('Binance', 'WebSocket error'));
bybit.on('exception', () => report('Bybit', 'WebSocket error'));
okx.on('exception', () => report('OKX', 'WebSocket error'));
bitget.on('exception', () => report('Bitget', 'WebSocket error'));
kucoin.on('exception', () => report('KuCoin', 'WebSocket error'));
gate.on('exception', () => report('Gate.io', 'WebSocket error'));
coinbase.on('exception', () => report('Coinbase', 'WebSocket error'));
kraken.on('exception', () => report('Kraken', 'WebSocket error'));
htx.on('exception', () => report('HTX', 'WebSocket error'));

kraken.on('response', (response: unknown) => {
  if (isRecord(response) && response.success === false) {
    report('Kraken', 'subscription rejected');
  }
});
bybit.on('response', (response) => {
  if (response.op === 'subscribe' && !response.success) {
    report('Bybit', 'subscription rejected');
  }
});
gate.on('response', (response: unknown) => {
  if (isRecord(response) && response.error) {
    report('Gate.io', 'subscription rejected');
  }
});
kucoin.on('response', (response: unknown) => {
  if (isRecord(response) && response.type === 'error') {
    report('KuCoin', 'subscription rejected');
  }
});
okx.on('response', (response: unknown) => {
  if (isRecord(response) && response.event === 'error') {
    report('OKX', 'subscription rejected');
  }
});
bitget.on('response', (response: unknown) => {
  if (isRecord(response) && response.event === 'error') {
    report('Bitget', 'subscription rejected');
  }
});
coinbase.on('response', (response: unknown) => {
  if (isRecord(response) && response.type === 'error') {
    report('Coinbase', 'subscription rejected');
  }
});
htx.on('response', (response: unknown) => {
  if (isRecord(response) && response.status === 'error') {
    report('HTX', 'subscription rejected');
  }
});
function snapshot() {
  const now = Date.now();
  return exchanges.flatMap((exchange) => {
    const feed = feeds.get(exchange);
    if (!feed) return [];
    const ageMs = feed.receivedAt === null ? null : now - feed.receivedAt;
    let status: 'waiting' | 'live' | 'stale' | 'interrupted' = 'live';
    if (ageMs === null) status = feed.interrupted ? 'interrupted' : 'waiting';
    else if (feed.interrupted) status = 'interrupted';
    else if (ageMs > staleAfterMs) status = 'stale';
    return [
      {
        exchange,
        market: markets[exchange].symbol,
        quote: markets[exchange].quote,
        price: feed.price,
        receivedAt:
          feed.receivedAt === null
            ? null
            : new Date(feed.receivedAt).toISOString(),
        status,
        updates: feed.updates,
        reconnects: feed.reconnects,
      },
    ];
  });
}

const hyperliquidSubscription: WebsocketSubscription = {
  type: 'trades',
  coin: markets.Hyperliquid.symbol,
};
const okxSubscription: WsChannelSubUnSubRequestArg[] = [
  { channel: 'tickers', instId: markets.OKX.symbol },
];
const bitgetSubscription: BitgetTopicRequest<
  BitgetTopic,
  { instType: BitgetInstTypeV3; symbol: string }
>[] = [
  {
    topic: 'ticker',
    payload: { instType: 'spot', symbol: markets.Bitget.symbol },
  },
];
const coinbaseSubscription: CoinbaseTopicRequest[] = [
  { topic: 'ticker', payload: { product_ids: [markets.Coinbase.symbol] } },
  { topic: 'heartbeats' },
];
const krakenSubscription: KrakenTopicRequest<'ticker'> = {
  topic: 'ticker',
  payload: { symbol: [markets.Kraken.symbol] },
};

const subscriptions: [Exchange, () => unknown][] = [
  ['Hyperliquid', () => hyperliquid.subscribe(hyperliquidSubscription)],
  [
    'Binance',
    () => binance.subscribeSpotSymbolMini24hrTicker(markets.Binance.symbol),
  ],
  [
    'Bybit',
    () =>
      Promise.all(
        bybit.subscribeV5(['tickers.' + markets.Bybit.symbol], 'spot'),
      ),
  ],
  ['OKX', () => Promise.all(okx.subscribe(okxSubscription))],
  ['Bitget', () => bitget.subscribe(bitgetSubscription, BitgetKeys.v3Public)],
  ['KuCoin', () => kucoin.subscribe([kucoinTopic], 'spotPublicV1')],
  [
    'Gate.io',
    () =>
      gate.subscribe(
        { topic: 'spot.tickers', payload: [markets['Gate.io'].symbol] },
        'spotV4',
      ),
  ],
  [
    'Coinbase',
    () =>
      coinbase.subscribe(coinbaseSubscription, CoinbaseKeys.advTradeMarketData),
  ],
  [
    'Kraken',
    () => kraken.subscribe(krakenSubscription, KrakenKeys.spotPublicV2),
  ],
  ['HTX', () => htx.subscribe(htxTopic, 'spotPublic')],
];

const browsers = new Set<ServerResponse>();

const page = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${asset} live prices</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; }
table { border-collapse: collapse; width: 100%; max-width: 60rem; }
th, td { padding: .5rem; border-bottom: 1px solid #ddd; text-align: left; }
</style>
</head>
<body>
<h1>${asset} live prices</h1>
<p id="connection">Connecting...</p>
<table>
<thead><tr><th>Exchange</th><th>Market</th><th>Price</th><th>Quote</th><th>Status</th></tr></thead>
<tbody id="prices"></tbody>
</table>
<script>
const connection = document.getElementById('connection');
const body = document.getElementById('prices');
const events = new EventSource('/events');
events.onmessage = (event) => {
  connection.textContent = 'Connected';
  const rows = JSON.parse(event.data).map((quote) => {
    const row = document.createElement('tr');
    for (const value of [quote.exchange, quote.market, quote.price, quote.quote, quote.status]) {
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
  body.replaceChildren();
};
</script>
</body>
</html>`;

const server = createServer((request, response) => {
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end();
    return;
  }
  if (request.url === '/') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(page);
  } else if (request.url === '/prices') {
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    response.end(JSON.stringify(snapshot()));
  } else if (request.url === '/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    response.write('data: ' + JSON.stringify(snapshot()) + '\n\n');
    browsers.add(response);
    request.on('close', () => browsers.delete(response));
  } else {
    response.writeHead(404).end();
  }
});

function printPrices() {
  console.table(
    snapshot().map(
      ({ exchange, market, quote, price, status, updates, reconnects }) => ({
        exchange,
        market,
        quote,
        price,
        status,
        updates,
        reconnects,
      }),
    ),
  );
}

const interval = setInterval(
  () => {
    if (!serve) {
      printPrices();
      return;
    }
    const data = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
    for (const browser of browsers) {
      // Skip a snapshot rather than queueing data for a slow browser.
      if (!browser.writableNeedDrain) browser.write(data);
    }
  },
  serve ? 1000 : 5000,
);

function stop() {
  if (stopped) return;
  if (!serve) {
    printPrices();
    if (snapshot().every((row) => row.updates === 0)) process.exitCode = 1;
  }
  stopped = true;
  clearInterval(interval);
  clearTimeout(timer);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  for (const client of clients) client.closeAll();
  for (const browser of browsers) browser.end();
  browsers.clear();
  if (server.listening) {
    server.close();
    server.closeAllConnections();
  }
}

const timer = serve ? undefined : setTimeout(stop, 15_000);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

if (serve) {
  server.on('error', (error) => {
    console.error('HTTP server error:', error.message);
    process.exitCode = 1;
    stop();
  });
  server.listen(8080, '127.0.0.1', () => {
    console.log('Open http://127.0.0.1:8080');
  });
}

for (const [exchange, subscribe] of subscriptions) {
  Promise.resolve()
    .then(subscribe)
    .catch(() => report(exchange, 'could not subscribe'));
}
