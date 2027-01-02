---
title: "Bitcoin API in TypeScript: live BTC prices, history and conversions from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a Bitcoin API with TypeScript and Node.js. Read Hyperliquid BTC data, compare prices from 10 exchanges, look up historical Bitcoin prices, convert satoshis and stream live trades."
faq:
  - q: "Is there a free Bitcoin API that does not need an API key?"
    a: "All 10 exchanges in this program provide the public Bitcoin market data used here without an API key. Each exchange still applies rate limits, so cache responses when several users request the same data."
  - q: "How do I get today's Bitcoin price in JavaScript?"
    a: "Run `node bitcoin-api.mts price`, or import `bitcoinPrices()` from the program. The returned `mid` is halfway between the best bid and best ask, and `quote` identifies whether the price is in USD, USDC or USDT."
  - q: "Can this Bitcoin API read Bitcoin blockchain transactions?"
    a: "No. It reads exchange market data. To check a Bitcoin address balance, retrieve a block or broadcast a transaction, use a Bitcoin node or a blockchain data service."
  - q: "Why do Bitcoin prices differ between exchanges?"
    a: "Each exchange has its own order book. Spot and perpetual prices can differ, and the quote currencies include USD, USDC and USDT. The snapshots are also collected at slightly different times."
  - q: "Can I download the Bitcoin price for any date in the past?"
    a: "Only if the selected exchange still retains that date's candle. Check `missingDates` and `complete` in the response, or try another exchange."
---

# Bitcoin API in TypeScript and Node.js {#bitcoin-api}

To record the value of a Bitcoin payment or display a BTC price in an app, you need the market, quote currency and time of the price as well as the number itself. This program reads those details from Hyperliquid and nine other exchanges using the [Siebly SDKs](https://siebly.io/). You can run it from the terminal or start its local REST server. All requests are public and read-only.

To connect to the same exchanges for other assets, see the [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html).

## Install the Bitcoin API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run the TypeScript file directly.

```sh
mkdir bitcoin-api
cd bitcoin-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `bitcoin-api.mts`. Then read Bitcoin prices from all 10 exchanges:

```sh
node bitcoin-api.mts price
node bitcoin-api.mts price --exchanges hyperliquid,binance,coinbase
```

## Bitcoin markets on Hyperliquid and 9 other exchanges {#exchanges}

| Exchange | SDK | Current quote market | Daily history market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | BTC perpetual, USDC | BTC perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | BTCUSDT Spot | BTCUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | BTCUSDT Spot | BTCUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | BTC-USDT Spot | BTC-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | BTCUSDT Spot | BTCUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | BTC-USDT Spot | BTC-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | BTC_USDT Spot | BTC_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | BTC-USD Spot | BTC-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | XBTUSD Spot | BTCUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | btcusdt Spot | BTC-USDT perpetual |

The current price is the midpoint between the best bid and best ask. Each quote includes the bid, ask, spread in basis points and the time the program received the order book. Median prices are calculated separately for each market type and quote currency, because USDC and USDT can trade above or below one US dollar.

If an exchange fails or times out, its error appears in `errors` and the other quotes are still returned. The command exits with code 2 when any selected exchange fails.

## Read Hyperliquid Bitcoin perpetual and Spot data {#hyperliquid}

```sh
node bitcoin-api.mts hyperliquid
node bitcoin-api.mts hyperliquid --testnet
```

This command returns the BTC perpetual mark, oracle and mid prices, hourly funding, open interest in BTC and ten order book levels on each side when available. It also finds Bitcoin Spot markets quoted in USDC from Hyperliquid's Spot metadata. On Mainnet, Unit Bitcoin trades as `UBTC/USDC`. UBTC is a token backed by Bitcoin; owning it differs from holding BTC at a Bitcoin address.

The `perpetualPremiumPercent` field compares the perpetual mark price with the Spot mark price. It is negative when the perpetual trades below Spot. Testnet can list other Bitcoin Spot markets, and an inactive market may have no midpoint.

## Get the Bitcoin price on a past date {#history}

```sh
node bitcoin-api.mts history
node bitcoin-api.mts history --date 2026-12-01 --days 7 --csv bitcoin-december.csv
node bitcoin-api.mts history --date 2026-12-31 --exchanges hyperliquid,kraken
```

With no date, the command reads yesterday in UTC. Specify a start date and up to 31 days to download consecutive completed days. Each day starts at 00:00 UTC and returns open, high, low, close and volume in BTC. HTX daily candles are assembled from six 4-hour candles.

Exchanges retain different amounts of candle history. Hyperliquid's candle requests return roughly the latest 5,000 bars per interval, and Kraken Spot returns approximately its most recent 720 candles. Older dates can therefore produce `missingDates`. The program lists those dates instead of substituting nearby prices, and only calculates `changePercent` when every requested day is available. Save CSV exports regularly if your application needs a longer archive. The CLI refuses to overwrite an existing CSV file.

## Convert Bitcoin, satoshis and quote currencies {#convert}

One bitcoin equals 100,000,000 satoshis.

```sh
node bitcoin-api.mts convert --amount 0.01 --from btc
node bitcoin-api.mts convert --amount 100000 --from sats --exchange coinbase
node bitcoin-api.mts convert --amount 250 --from quote --exchange binance
```

The conversion uses the selected exchange's current midpoint and returns BTC, satoshis and the value in that exchange's quote currency. Satoshi output is rounded down to a whole satoshi. An actual market order can execute at a different average price depending on the order book.

## Stream live Bitcoin prices and trades {#stream}

```sh
node bitcoin-api.mts stream --seconds 30
```

The program subscribes to Hyperliquid's best bid and offer and BTC trades over WebSocket, and prints each update as a JSON line. Press Ctrl+C to stop early. Hyperliquid can send recent trades when the subscription starts.

## Serve your own Bitcoin REST API {#serve}

```sh
node bitcoin-api.mts serve --port 3000
```

In another terminal:

```sh
curl 'http://127.0.0.1:3000/bitcoin?exchanges=hyperliquid,binance'
curl 'http://127.0.0.1:3000/bitcoin/hyperliquid'
curl 'http://127.0.0.1:3000/bitcoin/history?date=2026-12-31&exchanges=hyperliquid&format=csv'
curl 'http://127.0.0.1:3000/bitcoin/convert?amount=0.25&from=btc&exchange=kraken'
```

The server listens on `127.0.0.1` and caches repeated responses for ten seconds, including sharing an in-flight request between callers. Invalid parameters return HTTP 400. CSV responses include an `X-Bitcoin-Data-Complete` header, which is `false` if any requested days are missing. Add authentication and rate limits before exposing the server to other machines.

## Use the Bitcoin API functions in your application {#import}

```ts
import { bitcoinPrices, bitcoinHistory, convertBitcoin } from './bitcoin-api.mts';

const prices = await bitcoinPrices(['hyperliquid', 'binance', 'coinbase']);
for (const price of prices.prices) {
  console.log(price.exchange, price.mid, price.quote);
}

const history = await bitcoinHistory('2026-12-31', 1, ['hyperliquid']);
console.log(history.results);

const conversion = await convertBitcoin(100_000, 'sats', 'hyperliquid');
console.log(conversion.btc, conversion.quoteValue, conversion.quote);
```

The imported module uses Mainnet by default. To use Hyperliquid Testnet, call `configureBitcoinNetwork(true)` before making requests and keep using that network for the lifetime of the process. This setting applies to the whole module.

If you extend the program to read private accounts or place orders, use strict IP whitelists where supported and grant API keys only the minimum permissions required. For Hyperliquid trading, use a separate API wallet.

## Bitcoin API questions {#faq}

### Is there a free Bitcoin API that does not need an API key?

All 10 exchanges in this program provide the public Bitcoin market data used here without an API key. Each exchange still applies rate limits, so cache responses when several users request the same data.

### How do I get today's Bitcoin price in JavaScript?

Run `node bitcoin-api.mts price`, or import `bitcoinPrices()` from the program. The returned `mid` is halfway between the best bid and best ask, and `quote` identifies whether the price is in USD, USDC or USDT.

### Can this Bitcoin API read Bitcoin blockchain transactions?

No. It reads exchange market data. To check a Bitcoin address balance, retrieve a block or broadcast a transaction, use a Bitcoin node or a blockchain data service.

### Why do Bitcoin prices differ between exchanges?

Each exchange has its own order book. Spot and perpetual prices can differ, and the quote currencies include USD, USDC and USDT. The snapshots are also collected at slightly different times.

### Can I download the Bitcoin price for any date in the past?

Only if the selected exchange still retains that date's candle. Check `missingDates` and `complete` in the response, or try another exchange.

## Complete Bitcoin API program {#complete-program}

<<< @/../examples/bitcoin-api.ts

## Related Bitcoin and crypto API guides {#related}

- [Crypto price API](/guides/crypto-price-api): get prices for Bitcoin and other assets.
- [Historical crypto data API](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html): download intraday candles and longer date ranges.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): read current and historical perpetual funding.
- [Crypto trading API](/guides/crypto-trading-api): place and cancel orders on 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Siebly](https://siebly.io/): explore the TypeScript SDKs.
