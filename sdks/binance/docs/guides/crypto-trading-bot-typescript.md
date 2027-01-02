---
title: "Crypto trading bot in TypeScript: one bot design for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto trading bot in TypeScript with the open-source Siebly SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Read closed candles from all 10 exchanges, calculate a signal, and add order placement safely."
faq:
  - q: "How do I build a crypto trading bot in TypeScript?"
    a: "Install the Siebly SDK for each exchange you trade, read recent candles with its REST client, keep only closed candles, calculate your signal, and send orders with the SDK's order method using an API key that has trading permission only. Start with a dry run that prints decisions, then test on a testnet or demo environment where the exchange offers one."
  - q: "Can one TypeScript trading bot trade on several crypto exchanges?"
    a: "Yes. Give each exchange its own candle loader that returns the same closed candle format, run the same signal function on each result, and route orders through a small function per exchange. The Siebly SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX all run in one Node.js process."
  - q: "Is there a TypeScript SDK for crypto trading bots?"
    a: "Yes. Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs: @siebly/hyperliquid-api, binance, bybit-api, okx-api, bitget-api, kucoin-api, gateio-api, coinbase-api, @siebly/kraken-api and @siebly/htx-api. They provide typed REST clients for candles and orders, plus WebSocket clients for live prices, candles and account updates."
  - q: "Why should a trading bot use closed candles only?"
    a: "The candle that is still forming changes until its interval ends, so a signal calculated from it can appear and disappear before the candle closes. Most exchanges return the forming candle as the newest row, so a bot should drop it before calculating indicators."
---

# Crypto trading bot in TypeScript: one bot design for 10 exchanges

A crypto trading bot is a program that reads market data on a schedule, calculates a trading signal, and places orders through an exchange API. In TypeScript, the open-source Siebly SDKs give a bot typed REST methods for candles and orders and typed WebSocket streams for live updates, and they handle request signing for private calls. Because all 10 Siebly SDKs run in Node.js, one bot can follow the same markets on several exchanges with one shared signal function.

The example on this page is a dry run skeleton. Every cycle it loads closed 5 minute BTC candles from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, calculates a 9 and 21 period moving average crossover for each exchange, and prints the result. It needs no API keys and never places an order. The crossover is only a readable placeholder: replace it with your own rules, then connect the order methods listed further down.

## The parts of a crypto trading bot

| Part | Job | Siebly SDK support |
| --- | --- | --- |
| Market data | Load recent candles and follow live prices | REST candle methods and WebSocket streams in every SDK |
| Signal | Turn closed candles into a decision | Your own TypeScript code |
| Risk checks | Limit order size, positions and allowed markets | Your own code, using account and position queries |
| Execution | Place, check and cancel orders | Typed order methods that sign requests |
| Monitoring | Track fills, errors and restarts | Private WebSocket streams and typed errors |

## Install the SDKs

Use Node.js 24, which runs TypeScript files directly.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the example below as `crypto-trading-bot.mts` and run one cycle:

```sh
node crypto-trading-bot.mts
```

Set `BOT_CYCLES` to repeat, and `BOT_CYCLE_MS` to change the pause between cycles:

```sh
BOT_CYCLES=12 BOT_CYCLE_MS=300000 node crypto-trading-bot.mts
```

## Example bot

```typescript
import { RestClient as HyperliquidClient, type Candle } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV3 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinSpotClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenSpotClient } from '@siebly/kraken-api';
import { SpotClient as HtxSpotClient } from '@siebly/htx-api';

// Cross-exchange crypto trading bot skeleton in TypeScript.
// Each cycle reads closed 5 minute BTC candles from all 10 exchanges, calculates a
// moving average crossover signal per exchange, and prints the decision.
// It is a dry run: it needs no API keys and never places an order.

const INTERVAL_MS = 5 * 60 * 1000;
const FAST_PERIOD = 9;
const SLOW_PERIOD = 21;
const CANDLE_COUNT = 60;
const CYCLE_MS = Number(process.env.BOT_CYCLE_MS ?? INTERVAL_MS);
const CYCLES = Number(process.env.BOT_CYCLES ?? 1);

interface ClosedCandle {
  openTime: number; // Milliseconds
  close: number;
}

type Signal = 'bullish cross' | 'bearish cross' | 'no cross';

interface ExchangeFeed {
  exchange: string;
  market: string;
  loadClosedCandles: () => Promise<ClosedCandle[]>;
}

function oldestFirst(candles: ClosedCandle[]): ClosedCandle[] {
  const byTime = new Map<number, ClosedCandle>();
  for (const candle of candles) byTime.set(candle.openTime, candle);
  return [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
}

// A candle is closed once its interval has ended.
function hasClosed(openTime: number, now: number): boolean {
  return openTime + INTERVAL_MS <= now;
}

const feeds: ExchangeFeed[] = [
  {
    exchange: 'Hyperliquid',
    market: 'BTC perpetual',
    async loadClosedCandles() {
      const now = Date.now();
      const candles: Candle[] = await new HyperliquidClient().getCandles({
        coin: 'BTC',
        interval: '5m',
        startTime: now - (CANDLE_COUNT + 1) * INTERVAL_MS,
      });
      return candles
        .filter((candle) => candle.T < now)
        .map((candle) => ({ openTime: candle.t, close: Number(candle.c) }));
    },
  },
  {
    exchange: 'Binance',
    market: 'BTCUSDT spot',
    async loadClosedCandles() {
      const now = Date.now();
      const rows = await new BinanceClient().getKlines({ symbol: 'BTCUSDT', interval: '5m', limit: CANDLE_COUNT + 1 });
      return rows
        .filter((row) => row[6] < now)
        .map((row) => ({ openTime: row[0], close: Number(row[4]) }));
    },
  },
  {
    exchange: 'Bybit',
    market: 'BTCUSDT spot',
    async loadClosedCandles() {
      const now = Date.now();
      const response = await new BybitClient().getKline({ category: 'spot', symbol: 'BTCUSDT', interval: '5', limit: CANDLE_COUNT + 1 });
      return response.result.list
        .map((row) => ({ openTime: Number(row[0]), close: Number(row[4]) }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
  {
    exchange: 'OKX',
    market: 'BTC-USDT spot',
    async loadClosedCandles() {
      const rows = await new OkxClient().getCandles({ instId: 'BTC-USDT', bar: '5m', limit: String(CANDLE_COUNT + 1) });
      // The last field is "1" for a closed candle and "0" for the candle still forming.
      return rows
        .filter((row) => row[8] === '1')
        .map((row) => ({ openTime: Number(row[0]), close: Number(row[4]) }));
    },
  },
  {
    exchange: 'Bitget',
    market: 'BTCUSDT spot',
    async loadClosedCandles() {
      const now = Date.now();
      const response = await new BitgetClient().getCandles({ category: 'SPOT', symbol: 'BTCUSDT', interval: '5m', limit: String(CANDLE_COUNT + 1) });
      return response.data
        .map((row) => ({ openTime: Number(row[0]), close: Number(row[4]) }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
  {
    exchange: 'KuCoin',
    market: 'BTC-USDT spot',
    async loadClosedCandles() {
      const now = Date.now();
      const response = await new KucoinSpotClient().getKlines({ symbol: 'BTC-USDT', type: '5min' });
      // KuCoin tuples are [time, open, close, high, low, volume, turnover], time in seconds.
      return response.data
        .map((row) => ({ openTime: Number(row[0]) * 1000, close: Number(row[2]) }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
  {
    exchange: 'Gate.io',
    market: 'BTC_USDT spot',
    async loadClosedCandles() {
      const rows = await new GateClient().getSpotCandles({ currency_pair: 'BTC_USDT', interval: '5m', limit: CANDLE_COUNT + 1 });
      // Gate.io tuples are [time, quote volume, close, high, low, open, base volume, closed].
      // The closed flag is a boolean in the SDK types and the string "true" in live responses.
      return rows
        .filter((row) => String(row[7]) === 'true')
        .map((row) => ({ openTime: Number(row[0]) * 1000, close: Number(row[2]) }));
    },
  },
  {
    exchange: 'Coinbase',
    market: 'BTC-USD spot',
    async loadClosedCandles() {
      const now = Date.now();
      const end = Math.floor(now / 1000);
      const response = await new CBAdvancedTradeClient().getPublicProductCandles({
        product_id: 'BTC-USD',
        start: String(end - (CANDLE_COUNT + 1) * 300),
        end: String(end),
        granularity: 'FIVE_MINUTE',
      });
      return response.candles
        .map((candle) => ({ openTime: Number(candle.start) * 1000, close: Number(candle.close) }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
  {
    exchange: 'Kraken',
    market: 'XBTUSD spot',
    async loadClosedCandles() {
      const now = Date.now();
      const response = await new KrakenSpotClient().getCandles({ pair: 'XBTUSD', interval: 5 });
      const rows = Object.values(response.result).find((value) => Array.isArray(value));
      if (!rows) throw new Error('Kraken returned no candles');
      // Kraken adds the candle still forming as the last entry.
      return rows
        .slice(0, -1)
        .map((row) => ({ openTime: row[0] * 1000, close: Number(row[4]) }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
  {
    exchange: 'HTX',
    market: 'btcusdt spot',
    async loadClosedCandles() {
      const now = Date.now();
      const response = await new HtxSpotClient().getKlines({ symbol: 'btcusdt', period: '5min', size: CANDLE_COUNT + 1 });
      return response.data
        .map((candle) => ({ openTime: candle.id * 1000, close: candle.close }))
        .filter((candle) => hasClosed(candle.openTime, now));
    },
  },
];

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function crossover(candles: ClosedCandle[]): Signal {
  if (candles.length < SLOW_PERIOD + 1) return 'no cross';
  const closes = candles.map((candle) => candle.close);
  const fastNow = average(closes.slice(-FAST_PERIOD));
  const slowNow = average(closes.slice(-SLOW_PERIOD));
  const fastBefore = average(closes.slice(-FAST_PERIOD - 1, -1));
  const slowBefore = average(closes.slice(-SLOW_PERIOD - 1, -1));
  if (fastBefore <= slowBefore && fastNow > slowNow) return 'bullish cross';
  if (fastBefore >= slowBefore && fastNow < slowNow) return 'bearish cross';
  return 'no cross';
}

async function runCycle(cycle: number) {
  const results = await Promise.allSettled(feeds.map((feed) => feed.loadClosedCandles()));
  const rows = results.map((result, index) => {
    const feed = feeds[index];
    if (!feed) throw new Error('Feed index out of range');
    if (result.status === 'rejected') {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      return { exchange: feed.exchange, market: feed.market, candles: 0, lastClose: 'error', signal: reason };
    }
    const candles = oldestFirst(result.value).slice(-CANDLE_COUNT);
    const last = candles.at(-1);
    return {
      exchange: feed.exchange,
      market: feed.market,
      candles: candles.length,
      lastClose: last ? last.close : 'none',
      signal: crossover(candles),
    };
  });
  console.log(`Cycle ${cycle} at ${new Date().toISOString()} (dry run, no orders)`);
  console.table(rows);
}

async function main() {
  for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
    await runCycle(cycle);
    if (cycle < CYCLES) await new Promise((resolve) => setTimeout(resolve, CYCLE_MS));
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
```

A run on 28 December 2026 at 21:02 UK printed:

```text
Cycle 1 at 2026-12-28T21:02:48.624Z (dry run, no orders)
┌─────────┬───────────────┬─────────────────┬─────────┬───────────┬────────────┐
│ (index) │ exchange      │ market          │ candles │ lastClose │ signal     │
├─────────┼───────────────┼─────────────────┼─────────┼───────────┼────────────┤
│ 0       │ 'Hyperliquid' │ 'BTC perpetual' │ 60      │ 48653     │ 'no cross' │
│ 1       │ 'Binance'     │ 'BTCUSDT spot'  │ 60      │ 48670.9   │ 'no cross' │
│ 2       │ 'Bybit'       │ 'BTCUSDT spot'  │ 60      │ 48671.3   │ 'no cross' │
│ 3       │ 'OKX'         │ 'BTC-USDT spot' │ 60      │ 48661.3   │ 'no cross' │
│ 4       │ 'Bitget'      │ 'BTCUSDT spot'  │ 60      │ 48669.71  │ 'no cross' │
│ 5       │ 'KuCoin'      │ 'BTC-USDT spot' │ 60      │ 48680.7   │ 'no cross' │
│ 6       │ 'Gate.io'     │ 'BTC_USDT spot' │ 60      │ 48667.6   │ 'no cross' │
│ 7       │ 'Coinbase'    │ 'BTC-USD spot'  │ 60      │ 48620.4   │ 'no cross' │
│ 8       │ 'Kraken'      │ 'XBTUSD spot'   │ 60      │ 48623.2   │ 'no cross' │
│ 9       │ 'HTX'         │ 'btcusdt spot'  │ 60      │ 48644.4   │ 'no cross' │
└─────────┴───────────────┴─────────────────┴─────────┴───────────┴────────────┘
```

## Candle formats differ by exchange

Each loader converts its exchange response into the same `ClosedCandle` shape, oldest first, and drops the candle that is still forming.

| Exchange | npm package | Candle method | Response shape | Closed candle check |
| --- | --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `RestClient.getCandles()` | Objects with `t`, `T` and `c` | Close time `T` is in the past |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | `MainClient.getKlines()` | Tuples, close at index 4 | Close time at index 6 is in the past |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `RestClientV5.getKline()` | Newest first tuples, close at index 4 | Start time plus 5 minutes is in the past |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | `RestClient.getCandles()` | Newest first tuples, close at index 4 | Confirm flag at index 8 is `"1"` |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `RestClientV3.getCandles()` | Tuples in `data`, close at index 4 | Start time plus 5 minutes is in the past |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `SpotClient.getKlines()` | Newest first tuples, close at index 2, time in seconds | Start time plus 5 minutes is in the past |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `RestClient.getSpotCandles()` | Tuples, close at index 2, time in seconds | Closed flag at index 7 is true |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `CBAdvancedTradeClient.getPublicProductCandles()` | Newest first objects with `start` and `close` | Start time plus 5 minutes is in the past |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `SpotClient.getCandles()` | Tuples keyed by pair, close at index 4, time in seconds | Drop the last entry, then check the interval |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `SpotClient.getKlines()` | Newest first objects in `data` with `id` and `close` | Start time plus 5 minutes is in the past |

For live bots, WebSocket candle or trade streams avoid polling. See the WebSocket guides linked from [crypto exchange APIs in TypeScript](/guides/crypto-exchange-api-typescript#live-data-over-websocket).

## Add order placement

Keep the dry run until the signals match what you expect. Then add one order function per exchange, check balances or positions before each order, and record the client order ID so a restart cannot repeat an order. Start on a test environment where the exchange offers one, as described in each SDK's testing environments guide.

| Exchange | Order method | Order guide |
| --- | --- | --- |
| Hyperliquid | `RestClient.submitLimitOrder()` or `submitMarketOrder()` | [Hyperliquid orders](https://docs.siebly.com/hyperliquid/guides/orders.html) |
| Binance | `MainClient.submitNewOrder()` | [Binance orders](https://docs.siebly.com/binance/guides/orders.html) |
| Bybit | `RestClientV5.submitOrder()` | [Bybit orders](https://docs.siebly.com/bybit/guides/orders.html) |
| OKX | `RestClient.submitOrder()` | [OKX orders](https://docs.siebly.com/okx/guides/orders.html) |
| Bitget | `RestClientV3.submitNewOrder()` | [Bitget orders](https://docs.siebly.com/bitget/guides/orders.html) |
| KuCoin | `SpotClient.submitHFOrder()` | [KuCoin orders](https://docs.siebly.com/kucoin/guides/orders.html) |
| Gate.io | `RestClient.submitSpotOrder()` | [Gate.io orders](https://docs.siebly.com/gateio/guides/orders.html) |
| Coinbase | `CBAdvancedTradeClient.submitOrder()` | [Coinbase orders](https://docs.siebly.com/coinbase/guides/orders.html) |
| Kraken | `SpotClient.submitOrder()` | [Kraken orders](https://docs.siebly.com/kraken/guides/orders.html) |
| HTX | `SpotClient.submitOrder()` | [HTX orders](https://docs.siebly.com/htx/guides/orders.html) |

A fulfilled order call does not always mean the order was accepted or filled. Read the per-order result in the response, and follow private WebSocket streams for fills. The [Hyperliquid trading bot guide](https://docs.siebly.com/hyperliquid/guides/trading-bot.html) shows a complete bot that checks positions and sends Testnet orders, with a dry run by default.

## Run a trading bot safely

- Use a dedicated API key for the bot, with trading permission only and withdrawals disabled. On Hyperliquid, use a dedicated API wallet with an expiry.
- Apply a strict IP whitelist to the key wherever the exchange supports it, and keep keys on a server you control, never in browser code or a public repository.
- Grant only the minimum required permissions.
- Cap order sizes and the number of orders per hour in your own code.
- Treat a failed request as unknown until you have checked order status or account updates, and do not retry blindly.

## Frequently asked questions

### How do I build a crypto trading bot in TypeScript?

Install the Siebly SDK for each exchange you trade, read recent candles with its REST client, keep only closed candles, calculate your signal, and send orders with the SDK's order method using an API key that has trading permission only. Start with a dry run that prints decisions, then test on a testnet or demo environment where the exchange offers one.

### Can one TypeScript trading bot trade on several crypto exchanges?

Yes. Give each exchange its own candle loader that returns the same closed candle format, run the same signal function on each result, and route orders through a small function per exchange. The Siebly SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX all run in one Node.js process.

### Is there a TypeScript SDK for crypto trading bots?

Yes. Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs: `@siebly/hyperliquid-api`, `binance`, `bybit-api`, `okx-api`, `bitget-api`, `kucoin-api`, `gateio-api`, `coinbase-api`, `@siebly/kraken-api` and `@siebly/htx-api`. They provide typed REST clients for candles and orders, plus WebSocket clients for live prices, candles and account updates.

### Why should a trading bot use closed candles only?

The candle that is still forming changes until its interval ends, so a signal calculated from it can appear and disappear before the candle closes. Most exchanges return the forming candle as the newest row, so a bot should drop it before calculating indicators.

## Where to go next

- [Crypto exchange APIs in TypeScript across 10 exchanges](/guides/crypto-exchange-api-typescript)
- [Build a Hyperliquid trading bot in TypeScript](https://docs.siebly.com/hyperliquid/guides/trading-bot.html)
- [TradingView webhook alerts to crypto exchange orders](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use the Siebly SDKs from an MCP server or AI agent](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Siebly SDK overview on Siebly.com](https://siebly.com/)
- [Siebly.io](https://siebly.io/)

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](/guides/crypto-exchange-api-typescript).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](https://docs.siebly.com/hyperliquid/) | [Hyperliquid API in Node.js](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html) |
| Binance | [Binance TypeScript SDK](/) | [Binance API in Node.js](/guides/binance-api-nodejs) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |
