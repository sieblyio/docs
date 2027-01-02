// @ts-check
import { createServer } from 'node:http';
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
} from '@siebly/hyperliquid-api';

const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
const port = Number(process.env.PORT ?? 3000);
const rest = new RestClient({ testnet }, { timeout: 10_000 });
const ws = new WebsocketClient({ testnet }, { ...DefaultLogger, info() {} });

/**
 * @typedef {import('@siebly/hyperliquid-api').Trade} Trade
 * @typedef {import('@siebly/hyperliquid-api').OrderBookLevel} OrderBookLevel
 * @typedef {object} LiveMarket
 * @property {string} name
 * @property {string} coin
 * @property {string | null} markPrice
 * @property {string | null} midPrice
 * @property {OrderBookLevel[]} bids
 * @property {OrderBookLevel[]} asks
 * @property {Trade[]} trades
 * @property {string | null} updatedAt
 */

/** @type {Map<string, LiveMarket>} */
const markets = new Map();
/** @type {Set<import('node:http').ServerResponse>} */
const browsers = new Set();
let connection = 'connecting';
let stopped = false;

function snapshot() {
  return {
    network: testnet ? 'Testnet' : 'Mainnet',
    connection,
    markets: [...markets.values()],
  };
}

/**
 * @param {number} code
 * @param {string} message
 * @param {import('node:http').ServerResponse} res
 */
function sendError(code, message, res) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: message }));
}

/** @param {string} coin */
function update(coin) {
  const market = markets.get(coin);
  if (market) market.updatedAt = new Date().toISOString();
  return market;
}

ws.on('open', () => {
  connection = 'connected';
});
ws.on('reconnecting', () => {
  connection = 'reconnecting';
});
ws.on('reconnected', () => {
  connection = 'connected';
  // Do not display depth from before the disconnection.
  for (const market of markets.values()) {
    market.bids = [];
    market.asks = [];
    market.updatedAt = null;
  }
});
ws.on('close', () => {
  connection = stopped ? 'closed' : 'disconnected';
});
ws.on('exception', (event) => {
  console.error('WebSocket error on', event.wsKey, event.channel ?? '');
});

ws.on('message', (event) => {
  if (
    event.channel === 'activeAssetCtx' ||
    event.channel === 'activeSpotAssetCtx'
  ) {
    const market = update(event.data.coin);
    if (market) {
      market.markPrice = event.data.ctx.markPx ?? market.markPrice;
      if (event.data.ctx.midPx !== undefined) {
        market.midPrice = event.data.ctx.midPx;
      }
    }
  } else if (event.channel === 'l2Book') {
    const market = update(event.data.coin);
    if (market) {
      market.bids = event.data.levels[0].slice(0, 10);
      market.asks = event.data.levels[1].slice(0, 10);
    }
  } else if (event.channel === 'trades') {
    for (const trade of event.data) {
      const market = update(trade.coin);
      if (!market) continue;
      if (
        !market.trades.some((t) => t.tid === trade.tid && t.time === trade.time)
      ) {
        market.trades.push(trade);
      }
      market.trades.sort((a, b) => b.time - a.time);
      market.trades = market.trades.slice(0, 20);
    }
  }
});

const browserScript = [
  "const select = document.querySelector('#market');",
  'let current = null;',
  'function row(tbody, values) {',
  "  const tr = document.createElement('tr');",
  '  for (const value of values) {',
  "    const td = document.createElement('td');",
  "    td.textContent = value ?? 'Unavailable';",
  '    tr.append(td);',
  '  }',
  '  tbody.append(tr);',
  '}',
  'function render() {',
  '  if (!current) return;',
  '  if (!select.options.length) {',
  '    for (const market of current.markets) {',
  '      select.add(new Option(market.name, market.coin));',
  '    }',
  '  }',
  '  const market = current.markets.find((m) => m.coin === select.value);',
  "  document.querySelector('#status').textContent =",
  "    current.network + ': ' + current.connection;",
  '  if (!market) return;',
  "  document.querySelector('#price').textContent =",
  "    'Mark price: ' + (market.markPrice ?? 'Unavailable') +",
  "    ' | Mid price: ' + (market.midPrice ?? 'Unavailable');",
  "  const bids = document.querySelector('#bids');",
  "  const asks = document.querySelector('#asks');",
  "  const trades = document.querySelector('#trades');",
  '  bids.replaceChildren(); asks.replaceChildren(); trades.replaceChildren();',
  '  for (const level of market.bids) row(bids, [level.px, level.sz]);',
  '  for (const level of market.asks) row(asks, [level.px, level.sz]);',
  '  for (const trade of market.trades) {',
  '    row(trades, [new Date(trade.time).toLocaleTimeString(),',
  "      trade.side === 'B' ? 'Buy' : 'Sell', trade.px, trade.sz]);",
  '  }',
  '}',
  "select.addEventListener('change', render);",
  "const events = new EventSource('/events');",
  'events.onmessage = (event) => { current = JSON.parse(event.data); render(); };',
  'events.onerror = () => {',
  "  document.querySelector('#status').textContent = 'Waiting for the local server...';",
  '};',
].join('\n');

const html = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>Hyperliquid live market data</title>',
  '<style>body{font-family:system-ui;margin:2rem}main{display:flex;gap:2rem;flex-wrap:wrap}',
  'td,th{padding:.3rem .6rem;text-align:right;border-bottom:1px solid #ddd}</style>',
  '</head><body><h1>Hyperliquid live market data</h1>',
  '<p id="status">Connecting</p><label>Market <select id="market"></select></label>',
  '<p id="price"></p><main>',
  '<section><h2>Bids</h2><table><thead><tr><th>Price</th><th>Size</th></tr></thead><tbody id="bids"></tbody></table></section>',
  '<section><h2>Asks</h2><table><thead><tr><th>Price</th><th>Size</th></tr></thead><tbody id="asks"></tbody></table></section>',
  '<section><h2>Recent trades</h2><table><thead><tr><th>Time</th><th>Side</th><th>Price</th><th>Size</th></tr></thead><tbody id="trades"></tbody></table></section>',
  '</main><script src="/app.js"></script></body></html>',
].join('');

const server = createServer((req, res) => {
  if (req.method !== 'GET') {
    sendError(405, 'Use GET.', res);
    return;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } else if (url.pathname === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    res.end(browserScript);
  } else if (url.pathname === '/api/markets') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(snapshot()));
  } else if (url.pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
    });
    res.write('data: ' + JSON.stringify(snapshot()) + '\n\n');
    browsers.add(res);
    req.on('close', () => browsers.delete(res));
  } else {
    sendError(404, 'Not found.', res);
  }
});

// Send at most two updates per second, regardless of the WebSocket message rate.
const broadcast = setInterval(() => {
  if (!browsers.size) return;
  const message = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
  for (const browser of browsers) {
    if (!browser.writableNeedDrain) browser.write(message);
  }
}, 500);

function shutdown() {
  if (stopped) return;
  stopped = true;
  clearInterval(broadcast);
  ws.closeAll();
  for (const browser of browsers) browser.end();
  browsers.clear();
  server.close();
  server.closeIdleConnections();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const names = process.argv.slice(2);
  if (!names.length) names.push('BTC', 'HYPE/USDC');
  if (names.length > 10) throw new Error('Pass at most 10 markets.');

  /** @type {import('@siebly/hyperliquid-api').WebsocketSubscription[]} */
  const subscriptions = [];
  for (const name of names) {
    const coin = await rest.nameToCoin(name);
    if (markets.has(coin)) continue;
    /** @type {LiveMarket} */
    const market = {
      name,
      coin,
      markPrice: null,
      midPrice: null,
      bids: [],
      asks: [],
      trades: [],
      updatedAt: null,
    };
    const book = await rest.getOrderBook({ coin });
    if (book) {
      market.bids = book.levels[0].slice(0, 10);
      market.asks = book.levels[1].slice(0, 10);
    }
    market.trades = (await rest.getRecentTrades({ coin }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 20);
    markets.set(coin, market);
    subscriptions.push(
      { type: 'activeAssetCtx', coin },
      { type: 'l2Book', coin },
      { type: 'trades', coin },
    );
  }
  if (stopped) return;
  await ws.subscribe(subscriptions);
  if (stopped) {
    ws.closeAll();
    return;
  }
  server.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
    shutdown();
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Open http://127.0.0.1:' + port + '/');
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
  shutdown();
});
