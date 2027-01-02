---
title: "Crypto exchange API: REST and WebSocket for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "A crypto exchange API lets your application read prices and order books, stream live data, check balances and place orders. Use Siebly SDKs to connect to 10 crypto exchanges in TypeScript or JavaScript."
faq:
  - q: "How do I download historical data from crypto exchange APIs?"
    a: "Request candles from each exchange REST API and paginate through the required time range. The candle synchronisation module stores closed candles from all 10 exchanges in SQLite, downloads only missing candles on later runs and exports the stored data to CSV. These public requests do not need an API key."
  - q: "What is a crypto exchange API?"
    a: "A crypto exchange API is the interface an exchange offers to programs. REST endpoints return market data, balances and order results on request, and WebSocket streams push live prices, order books and account updates. Most exchanges offer public market data without credentials and require signed requests for account and trading calls."
  - q: "How do I use a crypto exchange API in TypeScript?"
    a: "Install the Siebly SDK for the exchange, create its REST client, and call a typed method such as a ticker request. The SDK sends the HTTP request, signs private calls with your API key, and returns typed responses. The same packages also provide WebSocket clients for live streams."
  - q: "Is there a TypeScript SDK for crypto exchange APIs?"
    a: "Yes. Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs: @siebly/hyperliquid-api, binance, bybit-api, okx-api, bitget-api, kucoin-api, gateio-api, coinbase-api, @siebly/kraken-api and @siebly/htx-api. Each package ships its own type definitions and runs in Node.js."
  - q: "Can one TypeScript program call several crypto exchange APIs?"
    a: "Yes. Install the SDK for each exchange and call each client separately. Each SDK keeps the exchange's own market names and response shapes, so map the fields you need, such as the last price, into your own type. Promise.allSettled lets the program continue when one exchange request fails."
  - q: "Do I need an API key to read crypto exchange prices?"
    a: "No. Public tickers, order books and candles need no credentials on these exchanges. Account data and orders need an API key, or an approved API wallet on Hyperliquid. Use a dedicated key, restrict it with a strict IP whitelist, grant only the minimum required permissions, and keep withdrawals disabled."
  - q: "Can I use crypto exchange APIs with plain JavaScript?"
    a: "Yes. All 10 Siebly SDK packages work with ES modules and CommonJS, so Node.js can load them with `import` or `require()`. Install only the exchanges your application uses. Each package also includes TypeScript definitions, which editors can use to check JavaScript files without a compilation step."
  - q: "Can I test crypto exchange API orders without real funds?"
    a: "Binance, Bybit, OKX, Bitget, Gate.io and Hyperliquid offer test or demo environments supported by their SDKs. Coinbase sandbox behaviour depends on the product. KuCoin and Kraken Spot support order validation, while the HTX SDK uses production services. See crypto exchange test environments for the settings each SDK uses."
  - q: "How do I connect TradingView to a crypto exchange API?"
    a: "TradingView can send alert webhooks to a public HTTPS endpoint that your application hosts. The receiver authenticates each alert, validates its contents and uses the selected exchange SDK to place an order. The TradingView webhook guide provides a complete receiver."
  - q: "What should I do if an order request times out?"
    a: "Check the order status and open orders before sending another order. The exchange may have accepted the original request even though your application did not receive the response. See Binance production guidance for recovering orders after a timeout."
  - q: "What is the difference between a crypto exchange REST API and WebSocket API?"
    a: "A REST API returns data when your application sends a request. A WebSocket API keeps a connection open and sends updates as prices, order books or account activity change. Use REST for initial data and WebSocket for continuous updates."
  - q: "How can an application handle a crypto exchange API outage?"
    a: "Set a timeout for each request and collect results separately for each exchange. For public market data, read another exchange that quotes the same currency, or display recently cached data marked as stale. Check the status of any order before retrying a timed-out trading request."
---

# Crypto exchange API: REST and WebSocket SDKs for 10 exchanges {#crypto-exchange-api-in-typescript-rest-and-websocket-sdks-for-10-exchanges}

A crypto exchange API lets a program read market data, check balances and place orders. Exchanges expose it as REST endpoints for requests and WebSocket connections for live updates. To use a crypto exchange API in TypeScript, install the Siebly SDK for that exchange and call its typed client methods. Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs, and each SDK handles request signing, WebSocket reconnects and response types for its exchange.

This page shows which SDK covers each exchange, how to read public prices from all 10 in one Node.js program, and where to go for WebSocket streams, authentication and orders.

## Siebly SDKs for crypto exchange APIs

| Exchange | npm package | REST client | WebSocket client | BTC market name | Documentation |
| --- | --- | --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `RestClient` | `WebsocketClient` | `BTC` | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | `MainClient` | `WebsocketClient` | `BTCUSDT` | [Binance docs](https://docs.siebly.com/binance/) |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `RestClientV5` | `WebsocketClient` | `BTCUSDT` | [Bybit docs](https://docs.siebly.com/bybit/) |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | `RestClient` | `WebsocketClient` | `BTC-USDT` | [OKX docs](https://docs.siebly.com/okx/) |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `RestClientV3` | `WebsocketClientV3` | `BTCUSDT` | [Bitget docs](https://docs.siebly.com/bitget/) |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `SpotClient` | `WebsocketClient` | `BTC-USDT` | [KuCoin docs](https://docs.siebly.com/kucoin/) |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `RestClient` | `WebsocketClient` | `BTC_USDT` | [Gate.io docs](https://docs.siebly.com/gateio/) |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `CBAdvancedTradeClient` | `WebsocketClient` | `BTC-USD` | [Coinbase docs](https://docs.siebly.com/coinbase/) |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `SpotClient` | `WebsocketClient` | `XBTUSD` | [Kraken docs](https://docs.siebly.com/kraken/) |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `SpotClient` | `WebsocketClient` | `btcusdt` | [HTX docs](https://docs.siebly.com/htx/) |

Each SDK follows its exchange's API, so method names map to the exchange's own endpoints and the official exchange API documentation still applies. The SDKs add TypeScript types, signing, retries for connections and consistent error handling on top.

## Read BTC prices from 10 crypto exchange APIs

Public market data needs no API key. The example below requests the current BTC price from each exchange at the same time and prints one row per exchange.

Use Node.js 24, which runs TypeScript files directly.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the example as `crypto-exchange-prices.mts` and run it:

```sh
node crypto-exchange-prices.mts
```

```typescript
import { RestClient as HyperliquidClient } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV3 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinSpotClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenSpotClient } from '@siebly/kraken-api';
import { SpotClient as HtxSpotClient } from '@siebly/htx-api';

interface Quote {
  exchange: string;
  market: string;
  price: number;
}

async function hyperliquid(): Promise<Quote> {
  const mids = await new HyperliquidClient().getAllMids();
  const mid = mids.BTC;
  if (mid === undefined) throw new Error('BTC mid price missing');
  return { exchange: 'Hyperliquid', market: 'BTC', price: Number(mid) };
}

async function binance(): Promise<Quote> {
  const ticker = await new BinanceClient().getSymbolPriceTicker({ symbol: 'BTCUSDT' });
  if (Array.isArray(ticker)) throw new Error('Expected a single-symbol ticker');
  return { exchange: 'Binance', market: 'BTCUSDT', price: Number(ticker.price) };
}

async function bybit(): Promise<Quote> {
  const response = await new BybitClient({ throwExceptions: true }).getTickers({
    category: 'spot',
    symbol: 'BTCUSDT',
  });
  const ticker = response.result.list[0];
  if (!ticker) throw new Error('BTCUSDT ticker missing');
  return { exchange: 'Bybit', market: 'BTCUSDT', price: Number(ticker.lastPrice) };
}

async function okx(): Promise<Quote> {
  const tickers = await new OkxClient().getTicker({ instId: 'BTC-USDT' });
  const ticker = tickers[0];
  if (!ticker) throw new Error('BTC-USDT ticker missing');
  return { exchange: 'OKX', market: 'BTC-USDT', price: Number(ticker.last) };
}

async function bitget(): Promise<Quote> {
  const response = await new BitgetClient().getTickers({ category: 'SPOT', symbol: 'BTCUSDT' });
  const ticker = response.data[0];
  if (!ticker) throw new Error('BTCUSDT ticker missing');
  return { exchange: 'Bitget', market: 'BTCUSDT', price: Number(ticker.lastPrice) };
}

async function kucoin(): Promise<Quote> {
  const response = await new KucoinSpotClient().getTicker({ symbol: 'BTC-USDT' });
  return { exchange: 'KuCoin', market: 'BTC-USDT', price: Number(response.data.price) };
}

async function gateio(): Promise<Quote> {
  const tickers = await new GateClient().getSpotTicker({ currency_pair: 'BTC_USDT' });
  const ticker = tickers[0];
  if (!ticker?.last) throw new Error('BTC_USDT ticker missing');
  return { exchange: 'Gate.io', market: 'BTC_USDT', price: Number(ticker.last) };
}

async function coinbase(): Promise<Quote> {
  const product = await new CBAdvancedTradeClient().getPublicProduct({ product_id: 'BTC-USD' });
  return { exchange: 'Coinbase', market: 'BTC-USD', price: Number(product.price) };
}

async function kraken(): Promise<Quote> {
  const response = await new KrakenSpotClient().getTicker({ pair: 'XBTUSD' });
  const ticker = Object.values(response.result)[0];
  if (!ticker) throw new Error('XBTUSD ticker missing');
  return { exchange: 'Kraken', market: 'XBTUSD', price: Number(ticker.c[0]) };
}

async function htx(): Promise<Quote> {
  const response = await new HtxSpotClient().getTicker({ symbol: 'btcusdt' });
  return { exchange: 'HTX', market: 'btcusdt', price: Number(response.tick.close) };
}

const readers = [hyperliquid, binance, bybit, okx, bitget, kucoin, gateio, coinbase, kraken, htx];

async function main() {
  const results = await Promise.allSettled(readers.map((read) => read()));
  const quotes: Quote[] = [];
  for (const result of results) {
    if (result.status === 'fulfilled') quotes.push(result.value);
    else console.error('Request failed:', result.reason instanceof Error ? result.reason.message : result.reason);
  }
  console.table(quotes);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

A run on 27 December 2026 printed:

```text
┌─────────┬───────────────┬────────────┬──────────┐
│ (index) │ exchange      │ market     │ price    │
├─────────┼───────────────┼────────────┼──────────┤
│ 0       │ 'Hyperliquid' │ 'BTC'      │ 49859.5  │
│ 1       │ 'Binance'     │ 'BTCUSDT'  │ 49868.36 │
│ 2       │ 'Bybit'       │ 'BTCUSDT'  │ 49868.2  │
│ 3       │ 'OKX'         │ 'BTC-USDT' │ 49872.5  │
│ 4       │ 'Bitget'      │ 'BTCUSDT'  │ 49874.93 │
│ 5       │ 'KuCoin'      │ 'BTC-USDT' │ 49878.4  │
│ 6       │ 'Gate.io'     │ 'BTC_USDT' │ 49870.4  │
│ 7       │ 'Coinbase'    │ 'BTC-USD'  │ 49836.41 │
│ 8       │ 'Kraken'      │ 'XBTUSD'   │ 49834.5  │
│ 9       │ 'HTX'         │ 'btcusdt'  │ 49835.03 │
└─────────┴───────────────┴────────────┴──────────┘
```

Coinbase and Kraken quote BTC in US dollars, while the other markets on this page quote in USDT, so small differences between rows are expected.

### How the example works

- **One function per exchange.** Each function creates the exchange's REST client, calls its ticker or mid price method, checks that a price came back, and returns a `Quote` with the exchange, market name and price as a number.
- **Typed responses.** Every response type comes from the SDK package, so editor completion shows the fields each exchange returns. No type casts are needed.
- **Independent failures.** `Promise.allSettled` waits for every request. A failed exchange is logged and the other rows still print.
- **Exchange differences.** Binance returns an array when no symbol is given, so the example checks for a single ticker. Kraken keys its result by its own pair name, so the example reads the first value. Hyperliquid returns mid prices keyed by coin.

## Choose between REST, WebSocket and signed requests {#crypto-api-interfaces}

| Request type | Use it for | Credentials |
| --- | --- | --- |
| Public REST | Loading current prices, an order book snapshot or historical candles | None |
| Public WebSocket | Keeping a chart, ticker or order book up to date | None |
| Private REST or signed actions | Reading balances and placing, checking or cancelling orders | API key, or an approved API wallet on Hyperliquid |
| Private WebSocket | Receiving order updates, fills and balance changes | Account credentials; Hyperliquid account updates use the public account address |

Load an initial snapshot over REST, then subscribe to live updates. After a WebSocket interruption, read a fresh REST snapshot if your application needs to recover missed data. The SDK restores subscriptions after reconnecting, but it cannot recreate messages sent while the connection was unavailable.

Centralised exchanges such as Binance, Coinbase and Kraken issue API keys for private requests. Hyperliquid signs trading actions with a wallet, and its account state is public. Both kinds of exchange can be queried from the same application through their Siebly SDKs.

## Estimate orders across 10 crypto exchange APIs {#estimate-orders}

The last traded price does not tell you what a larger order will cost. Save the [order book module](#crypto-orderbook-program) as `crypto-exchange-orderbooks.mts` after installing all 10 SDKs, then run:

```sh
node crypto-exchange-orderbooks.mts BTC buy 0.01
node crypto-exchange-orderbooks.mts ETH sell 1 binance,okx,kraken
node crypto-exchange-orderbooks.mts BTC sell 0.1 --csv > estimates.csv
```

The size is a quantity of the base asset. A buy uses ask levels from the lowest price upwards, and a sell uses bid levels from the highest price downwards. The program uses up to ten levels per side from each exchange and queries no more than five exchanges at a time. It waits up to eight seconds for each exchange.

Results are grouped by quote currency and market type. Within each group, complete estimates appear first, followed by partial ones. Complete buys are sorted by lowest average price and complete sells by highest average price. `slippagePercent` compares the average execution price with the best price on the same side of the book. The estimates exclude trading charges and do not place orders.

### Fall back to another exchange {#exchange-fallback}

```sh
node crypto-exchange-orderbooks.mts BTC buy 0.01 coinbase,binance,kraken,hyperliquid --fallback
```

The fallback mode tries exchanges in the order you give and returns the first order book that can fill the entire size. It moves to the next exchange if a request fails, times out or returns insufficient liquidity. Use fallback only for reading data. For an order request that times out, check the original order before submitting another.

In your application, restrict fallback to one quote currency when the rest of your code expects that currency:

```typescript
import { findFirstAvailableBook } from './crypto-exchange-orderbooks.mts';

const result = await findFirstAvailableBook(
  'BTC',
  'buy',
  0.01,
  ['kraken', 'binance', 'okx', 'coinbase'],
  { quote: 'USDT' },
);
if (result.estimate) console.log(result.estimate.exchange, result.estimate.averagePrice);
else console.error(result.skipped);
```

### Crypto exchange API order book program {#crypto-orderbook-program}

::: details Show crypto-exchange-orderbooks.mts

<<< @/../examples/crypto-exchange-orderbooks.ts

:::

## Store historical candles from 10 crypto exchange APIs {#historical-candles}

Historical price data lets your application load a chart or compare markets without downloading the same candles on every request. Save the [candle synchronisation module](#historical-candles-program) as \`crypto-exchange-candles.mts\` after installing all 10 SDKs listed above. Node.js 24 runs the TypeScript file directly and includes the built-in \`node:sqlite\` module.

```sh
node crypto-exchange-candles.mts sync --asset BTC --interval 1h --count 48 --csv btc-hourly.csv
node crypto-exchange-candles.mts sync --asset ETH --interval 1d --from 2026-12-01 --to 2027-01-01 --db eth.db
node crypto-exchange-candles.mts sync --asset BTC --interval 15m --count 96 --exchanges hyperliquid,binance,bybit,okx
node crypto-exchange-candles.mts export --asset ETH --interval 1d --from 2026-12-01 --to 2027-01-01 --db eth.db --csv eth-daily.csv
```

Public candle requests need no API key. The default database is \`crypto-candles.db\` in the current directory. With \`--count\`, the module reads the latest closed candles. With \`--from\` and \`--to\`, it reads from midnight UTC on the first date up to, but excluding, midnight UTC on the second date. The \`export\` command reads only the local database.

### Candle markets and response limits {#historical-candles-markets}

| Exchange | SDK candle method | Market for BTC | Candles requested per page |
| --- | --- | --- | --- |
| Hyperliquid | \`RestClient.getCandles()\` | BTC perpetual | 1,000 |
| Binance | \`MainClient.getKlines()\` | BTCUSDT Spot | 1,000 |
| Bybit | \`RestClientV5.getKline()\` | BTCUSDT Spot | 1,000 |
| OKX | \`RestClient.getHistoricCandles()\` | BTC-USDT Spot | 300 |
| Bitget | \`RestClientV2.getSpotCandles()\`, \`RestClientV2.getSpotHistoricCandles()\` | BTCUSDT Spot | 200 |
| KuCoin | \`SpotClient.getKlines()\` | BTC-USDT Spot | 1,000 |
| Gate.io | \`RestClient.getSpotCandles()\` | BTC_USDT Spot | 1,000 |
| Coinbase | \`CBAdvancedTradeClient.getPublicProductCandles()\` | BTC-USD Spot | 300 |
| Kraken | \`SpotClient.getCandles()\` | BTCUSD Spot | Latest available series in one request |
| HTX | \`FuturesClient.getLinearSwapKlines()\` | BTC-USDT perpetual | 500 |

Supported intervals are \`1m\`, \`5m\`, \`15m\`, \`1h\`, \`4h\` and \`1d\`. Daily candles start at midnight UTC, including OKX and Bitget, where the module requests the UTC daily series. For four-hour candles, exclude Coinbase with \`--exchanges\` or use one-hour candles, because this module stores only native exchange intervals. Maximum historic coverage depends on the exchange. Kraken returns approximately its most recent 720 OHLC candles. Hyperliquid retains the most recent 5,000 candles for each coin and interval.

Compare prices within the same quote currency: Coinbase and Kraken return USD prices, the other centralised exchanges use USDT, and Hyperliquid perpetuals use USDC margin. The stored volume is in the base asset. Keep Spot and perpetual volumes separate when combining data.

### Download only missing candles {#historical-candles-sync}

The database uses the exchange, asset, interval and candle opening time as its primary key. When you run \`sync\` again, the module finds timestamps that are absent and groups consecutive gaps into requests. It saves each successful response in a separate transaction. If an exchange fails after two attempts, its earlier pages remain saved and the other exchanges continue. Each request times out after 20 seconds, and up to five exchanges are queried at once.

The command prints the number of requests, written candles, stored candles and missing candles for each exchange. It exits with code 2 if any candle is missing or any request fails. A gap can mean that the exchange did not publish a candle, that the market was not yet listed, or that the requested period is outside the exchange's available history. The next synchronisation tries to fill those gaps again. Each run accepts up to 5,000 candles per exchange; split longer periods into several date ranges.

### Read stored candles in your application {#historical-candles-import}

```typescript
import { openCandleDatabase } from './crypto-exchange-candles.mts';

const store = openCandleDatabase('crypto-candles.db');
try {
  const hour = 60 * 60 * 1000;
  const endTime = Math.floor(Date.now() / hour) * hour;
  const startTime = endTime - 24 * hour;
  const results = await store.sync({
    asset: 'BTC',
    interval: '1h',
    startTime,
    endTime,
    exchanges: ['hyperliquid', 'binance'],
  });
  for (const result of results) {
    if (result.error || result.missing.length) {
      console.error(result.exchange, result.error ?? 'Missing candles', result.missing.length);
    }
  }
  const candles = store.read(
    { exchange: 'hyperliquid', asset: 'BTC', interval: '1h' },
    startTime,
    endTime,
  );
  console.log(candles.at(-1));
} finally {
  store.close();
}
```

Scheduling the \`sync\` command with cron or another job scheduler keeps the database current. If you run it hourly with \`--count 48\`, the overlap covers a previous run that failed or did not start. For live updates to the candle that is still open, see the [crypto OHLCV chart guide](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html).

### Crypto exchange candle synchronisation module {#historical-candles-program}

::: details Show crypto-exchange-candles.mts

<<< @/../examples/crypto-exchange-candles.ts

:::

## Market names differ by exchange

The same BTC market has a different name on each exchange, as the table above shows. Keep the exchange's own name in requests, and translate to your own naming only in your application code. Some exchanges also use different names for derivatives. For example, OKX perpetual swaps use names such as `BTC-USDT-SWAP`, and Bybit selects the product with a `category` parameter such as `spot` or `linear`.

The [crypto trading pairs API guide](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html) maps symbols between exchanges and lists the supported markets.

[Build a reusable market data service for 10 crypto exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) to serve prices and order books to your own web or mobile application, with caching, concurrency limits and exchange health checks.

## Live data over WebSocket

REST requests suit one-off reads. For continuous prices, order books and trades, open a WebSocket stream with the exchange's WebSocket client. The SDK reconnects and resubscribes when a connection drops. Each exchange documents its streams separately:

- [Hyperliquid WebSocket streams](https://docs.siebly.com/hyperliquid/guides/websockets.html)
- [Binance WebSocket streams](/guides/websockets)
- [Bybit WebSocket streams](https://docs.siebly.com/bybit/guides/websockets.html)
- [OKX WebSocket streams](https://docs.siebly.com/okx/guides/websockets.html)
- [Bitget WebSocket streams](https://docs.siebly.com/bitget/guides/websockets.html)
- [KuCoin WebSocket streams](https://docs.siebly.com/kucoin/guides/websockets.html)
- [Gate.io WebSocket streams](https://docs.siebly.com/gateio/guides/websockets.html)
- [Coinbase WebSocket streams](https://docs.siebly.com/coinbase/guides/websockets.html)
- [Kraken WebSocket streams](https://docs.siebly.com/kraken/guides/websockets.html)
- [HTX WebSocket streams](https://docs.siebly.com/htx/guides/websockets.html)

The [crypto WebSocket API guide](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) streams all 10 exchanges in one program and displays the prices in a browser.

## Authentication, orders and test environments

Account data and trading calls are signed. Pass your API key and secret to the client, and the SDK signs each private request. On Hyperliquid, orders are signed by an approved API wallet instead of an API key.

- Store keys in environment variables or a secrets manager, never in browser code or a public repository.
- Use a dedicated key for each application, restrict it with a strict IP whitelist, grant only the minimum required permissions, and keep withdrawals disabled.
- Test order logic on the exchange's test environment first, such as [Binance Testnet or demo trading](/guides/testing-environments) or [Hyperliquid Testnet](https://docs.siebly.com/hyperliquid/guides/testing-environments.html).
- Read the order result, not only whether the request succeeded. See [Binance Spot orders](/guides/orders) for an example of placing, checking and cancelling orders.

For AI agents, the [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) shows how to expose read-only order books from the same 10 SDKs as MCP tools.

To collect account balances, export them to CSV and read Hyperliquid trade history, see the [crypto portfolio API guide](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html).

## Test environments for each crypto exchange API {#test-environments}

Configure the test environment on every REST and WebSocket client you create. A REST client's settings do not carry over to a separate WebSocket client.

| Exchange | Testing option |
| --- | --- |
| Hyperliquid | Separate Testnet with `testnet: true` and a Testnet API wallet. [Hyperliquid Testnet](https://docs.siebly.com/hyperliquid/guides/testing-environments.html) |
| Binance | Testnet with `testnet: true` or Demo Trading with `demoTrading: true`. [Binance testing](/guides/testing-environments) |
| Bybit | Separate Testnet or Demo Trading, each with its own credentials. [Bybit testing](https://docs.siebly.com/bybit/guides/testing-environments.html) |
| OKX | Demo trading with `demoTrading: true` and a demo API key, secret and passphrase. [OKX demo trading](https://docs.siebly.com/okx/guides/testing-environments.html) |
| Bitget | Demo trading with `demoTrading: true` for Unified Trading Account or Classic clients. [Bitget demo trading](https://docs.siebly.com/bitget/guides/testing-environments.html) |
| KuCoin | Validate Spot orders with `SpotClient.submitHFOrderTest()`. Live credentials are required. [KuCoin testing](https://docs.siebly.com/kucoin/guides/testing-environments.html) |
| Gate.io | TestNet with `useTestnet: true` for supported Spot and USDT perpetual futures. [Gate.io TestNet](https://docs.siebly.com/gateio/guides/testing-environments.html) |
| Coinbase | Advanced Trade has a static REST sandbox; Coinbase Exchange has its own sandbox. [Coinbase sandboxes](https://docs.siebly.com/coinbase/guides/testing-environments.html) |
| Kraken | No Spot testnet. Check a Spot order with `validate: true` without sending it to the market. [Kraken testing](https://docs.siebly.com/kraken/guides/testing-environments.html) |
| HTX | Start with public data and read-only account access, then test order handling with local fixtures. [HTX testing](https://docs.siebly.com/htx/guides/testing-environments.html) |

## Cross-exchange guides by task {#cross-exchange-guides}

### Market data and streams

| Guide | What the examples cover |
| --- | --- |
| [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html) | Find listed markets, read tick sizes and detect listings and delistings |
| [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html) | Current prices, 24-hour changes and trading volume |
| [Build a crypto market data API](https://docs.siebly.com/hyperliquid/guides/crypto-market-data-api.html) | Self-hosted REST and OpenAPI server for prices, candles and order books |
| [Backtest crypto trading rules](https://docs.siebly.com/hyperliquid/guides/crypto-backtesting-api.html) | Simulated trading rules, replayable datasets and a local backtesting API |
| [Compare crypto Spot markets](https://docs.siebly.com/hyperliquid/guides/crypto-spot-api.html) | Spot prices, order books and execution estimates from 10 exchanges |
| [Calculate crypto PnL](https://docs.siebly.com/hyperliquid/guides/crypto-pnl-api.html) | Realised and unrealised profit and loss across 10 exchanges |
| [Aggregate crypto open interest](https://docs.siebly.com/hyperliquid/guides/crypto-open-interest-api.html) | Aggregate and monitor perpetual futures open interest across 10 exchanges |
| [Detect crypto candlestick patterns](https://docs.siebly.com/hyperliquid/guides/crypto-candlestick-patterns-api.html) | Scan closed candles for patterns, support, resistance and breakouts across 10 exchanges |
| [Calculate crypto portfolio risk](https://docs.siebly.com/hyperliquid/guides/crypto-risk-api.html) | Calculate value at risk, expected shortfall and portfolio stress scenarios across 10 exchanges |
| [Build a Claude Code crypto trading bot](https://docs.siebly.com/hyperliquid/guides/claude-code-crypto-trading-bot.html) | Build a paper trading bot with Claude Code across 10 exchanges |
| [Build a crypto DCA bot](https://docs.siebly.com/hyperliquid/guides/crypto-dca-bot.html) | Schedule and simulate recurring crypto purchases across 10 exchanges |
| [Connect crypto exchanges to n8n](https://docs.siebly.com/hyperliquid/guides/crypto-n8n.html) | Automate crypto market reports and price alerts across 10 exchanges |
| [Crypto grid trading bot](https://docs.siebly.com/hyperliquid/guides/crypto-grid-bot.html) | Backtest and paper trade crypto grids across 10 exchanges |
| [Crypto TWAP API](https://docs.siebly.com/hyperliquid/guides/crypto-twap-api.html) | Plan, simulate and paper trade TWAP, VWAP and percentage-of-volume orders across 10 exchanges |
| [Crypto Chart API](https://docs.siebly.com/hyperliquid/guides/crypto-chart-api.html) | Create candlestick, line, Heikin Ashi and comparison charts across 10 exchanges |
| [Crypto Whale Tracker API](https://docs.siebly.com/hyperliquid/guides/crypto-whale-tracker-api.html) | Detect large trades and order book walls across 10 exchanges and identify Hyperliquid taker wallets |
| [Crypto Database API](https://docs.siebly.com/hyperliquid/guides/crypto-database-api.html) | Store prices and volume from 10 exchanges in SQLite, query saved snapshots and serve a crypto database API |
| [Crypto Watchlist API](https://docs.siebly.com/hyperliquid/guides/crypto-watchlist-api.html) | Save multiple crypto watchlists, track changes across 10 exchanges and monitor price targets |
| [Crypto Ticker API](https://docs.siebly.com/hyperliquid/guides/crypto-ticker-api.html) | Get normalised prices, bid and ask spreads and 24-hour volume across 10 exchanges through REST and live streams |
| [Crypto Basis API](https://docs.siebly.com/hyperliquid/guides/crypto-basis-api.html) | Compare Spot and perpetual futures prices across 10 exchanges and get historical Hyperliquid basis and funding |
| [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html) | Bid-ask spreads, liquidity and estimated execution prices |
| [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html) | Recent and live public trades, VWAP and buy and sell volume |
| [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html) | OHLCV candles, resampling and chart data |
| [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html) | Candles for a date range, exported to CSV, JSON or SQLite |
| [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html) | Perpetual contract specifications, mark prices and index prices |
| [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html) | Current and historical perpetual funding rates |
| [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) | Price updates from every exchange in one program |

### Accounts and trading

| Guide | What the examples cover |
| --- | --- |
| [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html) | Account balances and portfolio value |
| [Migrate older crypto exchange npm packages](/guides/crypto-exchange-npm-migration) | Package replacements, credentials, market names and WebSocket subscriptions |
| [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html) | Limit, post-only and market orders with exchange-specific rounding |

### Trading bots and AI agents

| Guide | What the examples cover |
| --- | --- |
| [Build a Hyperliquid trading bot](https://docs.siebly.com/hyperliquid/guides/trading-bot.html) | A TypeScript bot for Hyperliquid market data and orders |
| [Build a crypto trading bot for 10 exchanges](/guides/crypto-trading-bot-typescript) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with a Hyperliquid MCP server](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html) | Set up Claude, Cursor or Codex, or build a custom Hyperliquid MCP server |

## Frequently asked questions

### What is a crypto exchange API?

A crypto exchange API is the interface an exchange offers to programs. REST endpoints return market data, balances and order results on request, and WebSocket streams push live prices, order books and account updates. Most exchanges offer public market data without credentials and require signed requests for account and trading calls.

### How do I use a crypto exchange API in TypeScript?

Install the Siebly SDK for the exchange, create its REST client, and call a typed method such as a ticker request. The SDK sends the HTTP request, signs private calls with your API key, and returns typed responses. The same packages also provide WebSocket clients for live streams.

### Is there a TypeScript SDK for crypto exchange APIs?

Yes. Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs: `@siebly/hyperliquid-api`, `binance`, `bybit-api`, `okx-api`, `bitget-api`, `kucoin-api`, `gateio-api`, `coinbase-api`, `@siebly/kraken-api` and `@siebly/htx-api`. Each package ships its own type definitions and runs in Node.js.

### Can one TypeScript program call several crypto exchange APIs?

Yes. Install the SDK for each exchange and call each client separately. Each SDK keeps the exchange's own market names and response shapes, so map the fields you need, such as the last price, into your own type. `Promise.allSettled` lets the program continue when one exchange request fails.

### Do I need an API key to read crypto exchange prices?

No. Public tickers, order books and candles need no credentials on these exchanges. Account data and orders need an API key, or an approved API wallet on Hyperliquid. Use a dedicated key, restrict it with a strict IP whitelist, grant only the minimum required permissions, and keep withdrawals disabled.

### Can I use crypto exchange APIs with plain JavaScript?

Yes. All 10 Siebly SDK packages work with ES modules and CommonJS, so Node.js can load them with import or require(). Install only the exchanges your application uses. Each package also includes TypeScript definitions, which editors can use to check JavaScript files without a compilation step.

### Can I test crypto exchange API orders without real funds?

Binance, Bybit, OKX, Bitget, Gate.io and Hyperliquid offer test or demo environments supported by their SDKs. Coinbase sandbox behaviour depends on the product. KuCoin and Kraken Spot support order validation, while the HTX SDK uses production services. See [crypto exchange test environments](#test-environments) for the settings each SDK uses.

### How do I connect TradingView to a crypto exchange API?

TradingView can send alert webhooks to a public HTTPS endpoint that your application hosts. The receiver authenticates each alert, validates its contents and uses the selected exchange SDK to place an order. The [TradingView webhook guide](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) provides a complete receiver.

### What should I do if an order request times out?

Check the order status and open orders before sending another order. The exchange may have accepted the original request even though your application did not receive the response. See [Binance production guidance](/guides/production) for recovering orders after a timeout.

### What is the difference between a crypto exchange REST API and WebSocket API?

A REST API returns data when your application sends a request. A WebSocket API keeps a connection open and sends updates as prices, order books or account activity change. Use REST for initial data and WebSocket for continuous updates.

### How can an application handle a crypto exchange API outage?

Set a timeout for each request and collect results separately for each exchange. For public market data, read another exchange that quotes the same currency, or display recently cached data marked as stale. Check the status of any order before retrying a timed-out trading request.

## Where to go next

- [Hyperliquid API guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html)
- [Binance API guide](/guides/binance-api-nodejs)
- [Binance API SDK quickstart](/getting-started)
- [Bybit API SDK quickstart](https://docs.siebly.com/bybit/getting-started.html)
- [OKX API SDK quickstart](https://docs.siebly.com/okx/getting-started.html)
- [Hyperliquid API SDK quickstart](https://docs.siebly.com/hyperliquid/getting-started.html)
- [All Siebly SDK documentation](https://docs.siebly.com/)
- [Siebly SDK overview on Siebly.io](https://siebly.io/) and [Siebly.com](https://siebly.com/)
