---
title: "Cardano API in TypeScript: ADA prices, historical data and volatility"
titleTemplate: ":title | Siebly Docs"
description: "Build a Cardano (ADA) API in TypeScript and Node.js. Get ADA prices from 10 exchanges, calculate historical volatility and correlation with Bitcoin, convert ADA to lovelace and stream Hyperliquid trades."
faq:
  - q: "Is there a free Cardano API without an API key?"
    a: "All 10 exchanges provide the public ADA market data used here without an API key, subject to each exchange's rate limits."
  - q: "How do I get the Cardano price in JavaScript?"
    a: "Run node cardano-api.mts price or call adaPrices(). The response contains each exchange's best bid and ask, the midpoint and the quote currency."
  - q: "Can I use this Cardano API to read on-chain balances?"
    a: "This program reads exchange market data for ADA. To read Cardano wallet balances, staking delegations or on-chain transactions, query a Cardano node or an indexer."
  - q: "How many lovelace are in one ADA?"
    a: "One ADA equals 1,000,000 lovelace. Use adaUnits() to convert between ADA and lovelace without losing precision."
---

# Cardano API in TypeScript and Node.js {#cardano-api}

The program below reads market data for Cardano's ADA token from Hyperliquid and nine other exchanges through the [Siebly SDKs](https://siebly.io/). You can download historical prices, compare ADA with Bitcoin and serve the data from a local REST API.

## Install the Cardano API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir cardano-api
cd cardano-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `cardano-api.mts`.

## Read Hyperliquid ADA perpetual and funding data {#hyperliquid}

```sh
node cardano-api.mts hyperliquid
```

`perpetual` contains the ADA mark, midpoint and oracle prices, the percentage change from the previous day's price, hourly funding and open interest. Open interest is returned in ADA and multiplied by the mark price to give a USDC value. `fundingLast24h` lists the funding rates published over the previous 24 hours.

Predicted funding rates from Hyperliquid, Binance and Bybit are divided by each venue's funding interval so that their hourly rates can be compared. If the interval is missing, `hourlyRate` is `null`.

`spotMarkets` lists Hyperliquid Spot markets whose base token is named `ADA`, `UADA` or `WADA`, or whose full name contains Cardano. On Mainnet this list can be empty, while the ADA perpetual still returns prices and funding. If Spot markets are returned, check each token's `tokenId`, `fullName` and `volume24hQuote`.

With `--testnet`, the program reads Hyperliquid Testnet data only. Hyperliquid Testnet may not list an ADA perpetual. In that case, `hyperliquid --testnet` stops and reports that Hyperliquid did not return the ADA perpetual market on Testnet.

## List direct ADA trading pairs {#pairs}

```sh
node cardano-api.mts pairs
node cardano-api.mts pairs --assets BTC,EUR,USDC
```

This command lists active Binance Spot pairs where ADA is either the base or the quote asset, including `ADAUSDT`, `ADABTC` and `ADAEUR`. Each entry includes the best bid and ask, the spread in basis points, the price tick, minimum quantity, quantity step and minimum order value.

`counterPerAda` is always the amount of the other asset equivalent to one ADA. If a pair uses ADA as its quote asset, the program inverts the midpoint. Assets named with `--assets` that have no active ADA pair appear in `unavailable`, and the CLI exits with code 1. This command reads Binance Mainnet and is disabled in Testnet mode.

## Get ADA prices from 10 exchanges {#exchanges}

```sh
node cardano-api.mts price
node cardano-api.mts price --exchanges hyperliquid,binance,coinbase
```

| Exchange | SDK | Current quote market | Historical candle market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | ADA perpetual, USDC | ADA perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | ADAUSDT Spot | ADAUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | ADAUSDT Spot | ADAUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | ADA-USDT Spot | ADA-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | ADAUSDT Spot | ADAUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | ADA-USDT Spot | ADA-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | ADA_USDT Spot | ADA_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | ADA-USD Spot | ADA-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | ADAUSD Spot | ADAUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | adausdt Spot | ADA-USDT perpetual |

`mid` is halfway between the best bid and best ask. The spread is expressed in basis points relative to the midpoint. Store USD, USDC and USDT quotes separately. If an exchange request fails or takes longer than 20 seconds, the error is added to `errors`, the other exchanges still return data and the CLI exits with code 1.

## Calculate ADA/BTC and ADA/ETH ratios {#ratio}

```sh
node cardano-api.mts ratio
node cardano-api.mts ratio --against ETH --exchanges hyperliquid,binance,coinbase
```

The program divides the ADA midpoint by the BTC or ETH midpoint from the same exchange and quote currency. `reference` identifies the denominator, `adaInReference` is the amount of BTC or ETH equivalent to one ADA, and `referenceInAda` is the reverse. These ratios are calculated from separate order books, with a receipt time for each book.

## Estimate an ADA buy or sell order {#estimate}

```sh
node cardano-api.mts estimate --side buy --amount 100
node cardano-api.mts estimate --side sell --amount 50 --exchanges hyperliquid,okx
```

A buy estimate uses the ask side of the order book, and a sell estimate uses the bid side, up to 20 levels. Both return the average price and its difference from the midpoint in basis points. When the available levels are insufficient, `complete` is `false` and `unfilledAda` gives the remaining amount. The estimate excludes trading costs and sends no order.

## Download historical ADA prices {#history}

```sh
node cardano-api.mts history
node cardano-api.mts history --date 2026-12-01 --count 7 --ratio --against ETH --csv ada.csv
node cardano-api.mts history --date 2026-12-20 --interval 1h --count 24 --exchanges hyperliquid,coinbase
```

Without a date, the program downloads the seven completed UTC days before today. A request can cover up to 31 daily candles or up to 168 hourly candles. Add `--ratio` to include `adaInReference`, calculated from closing prices for the same interval. BTC is the default reference asset. CSV output records the chosen asset in the `reference` column.

HTX daily candles are assembled from six 4-hour candles, and an incomplete day is omitted. Each exchange retains a limited number of candles: roughly the latest 5,000 per interval on Hyperliquid and 720 on Kraken Spot. Missing intervals are listed in `missing`, and the CLI exits with code 1 if any selected exchange returns incomplete history.

## Analyse Cardano price history {#analysis}

```sh
node cardano-api.mts analysis
node cardano-api.mts analysis --date 2026-12-01 --count 30 --exchanges hyperliquid,binance,kraken
```

The `analysis` command uses completed daily candles, with the previous 30 UTC days as the default. Each exchange is calculated separately, so results in USD, USDC and USDT remain distinct.

- `changePercent` compares the first day's opening price with the last day's closing price.
- `maxDrawdownPercent` is the largest percentage decline from a previous peak. Peaks start with the first opening price; subsequent values use daily closing prices.
- `annualisedVolatilityPercent` is the sample standard deviation of daily logarithmic returns, multiplied by the square root of 365.
- `correlationWithBtc` compares daily logarithmic ADA and BTC returns from the same exchange.
- `adaBtcChangePercent` is the change in the ADA/BTC ratio between the first and last closing prices.
- `estimatedVwap` weights the average of each candle's high, low and close by its reported volume. It is an approximation because the calculation uses candles rather than individual trades.

Volatility and correlation are `null` when fewer than three daily candles are available. Correlation is also `null` if either series of returns has no variation. If an exchange returns incomplete data, its `analysis` is `null`, `missing` and `errors` describe the gap, and the CLI exits with code 1.

## Convert Cardano ADA and lovelace {#convert}

One ADA equals 1,000,000 lovelace. Cardano records native ADA amounts as whole numbers of lovelace.

```sh
node cardano-api.mts convert --amount 1.000001 --from ada --units
node cardano-api.mts convert --amount 2500000 --from lovelace --exchange coinbase
node cardano-api.mts convert --amount 100 --from quote --exchange binance
```

Conversions use `BigInt` and return decimal strings. The program rejects fractional lovelace and amounts above 45 billion ADA, the maximum supply of Cardano.

Add `--units` to convert between ADA and lovelace offline. Otherwise, the selected exchange's midpoint, rounded to eight decimal places, determines the value in that exchange's quote currency. When converting a quote amount, fractional lovelace is rounded down. When converting ADA to a quote amount, the result is rounded down to eight decimal places.

## Stream live ADA prices and trades {#stream}

```sh
node cardano-api.mts stream --seconds 30
```

The command subscribes to Hyperliquid's ADA best bid and offer and trades channels and prints each update as a JSON line. Press Ctrl+C to disconnect. Initial messages can contain trades from shortly before the subscription.

## Serve ADA data over REST and server-sent events {#serve}

```sh
node cardano-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/ada` | Hyperliquid ADA perpetual, Spot markets and funding |
| `/api/pairs?assets=BTC,EUR,USDC` | Direct ADA Spot pairs and order rules on Binance |
| `/api/analysis?date=2026-12-01&count=30&exchanges=hyperliquid,binance` | Historical ADA returns, volatility, drawdown and correlation with BTC |
| `/api/prices?exchanges=hyperliquid,binance` | Current quotes |
| `/api/ratios?against=ETH` | Derived ADA ratios against BTC or ETH |
| `/api/estimate?side=buy&amount=100` | Estimated order execution |
| `/api/convert?amount=1.5&from=ada&exchange=kraken` | Currency and unit conversion |
| `/api/history?date=2026-12-20&count=3&format=csv&ratio=true&against=ETH` | Historical candles as JSON or CSV |
| `/api/events` | Server-sent events named `bbo` and `trade` |

Read the event stream in a browser:

```js
const events = new EventSource('http://127.0.0.1:8080/api/events');
events.addEventListener('bbo', (event) => {
  const quote = JSON.parse(event.data);
  console.log(quote.bid, quote.ask);
});
events.addEventListener('trade', (event) => {
  console.log(JSON.parse(event.data));
});
```

The server opens one Hyperliquid WebSocket connection when the first browser connects and shares it with later clients. It closes the connection after the last client disconnects and sends a heartbeat every 15 seconds.

The server listens only on `127.0.0.1`. Prices, ratios, order estimates, direct ADA pairs and Hyperliquid market details are cached for ten seconds. Invalid input returns HTTP 400, and requests other than GET return HTTP 405. CSV responses include an `X-Complete` header. Add authentication, rate limits and the required cross-origin settings before allowing other machines or websites to connect.

## Import Cardano API functions {#import}

```ts
import {
  adaPrices,
  adaUnits,
  analyseAda,
} from './cardano-api.mts';

const { prices, errors } = await adaPrices(['hyperliquid', 'coinbase']);
for (const price of prices) {
  console.log(price.exchange, price.mid, price.quote);
}
if (errors.length) console.error(errors);

console.log(adaUnits('2.5', 'ada').lovelace);
console.log(await analyseAda('2026-12-01', 30, ['hyperliquid']));
```

Imported functions use Mainnet unless you call `configureAdaNetwork(true)`, which changes the network for every function in the module.

If you add private account access or trading, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## Cardano API questions {#faq}

### Is there a free ADA API without an API key?

All 10 exchanges provide the public ADA market data used here without an API key, subject to each exchange's rate limits.

### How do I get the ADA price in JavaScript?

Run `node cardano-api.mts price` or call `adaPrices()`. The response contains each exchange's best bid and ask, the midpoint and the quote currency.

### Can I use this Cardano API to read on-chain balances?

This program reads exchange market data for ADA. To read Cardano wallet balances, staking delegations or on-chain transactions, query a Cardano node or an indexer.

### How many lovelace are in one ADA?

One ADA equals 1,000,000 lovelace. Use `adaUnits()` to convert between ADA and lovelace without losing precision.

## Complete Cardano API program {#complete-program}

<<< @/../examples/cardano-api.ts

## Related Cardano and crypto API guides {#related}

- [Bitcoin API](/guides/bitcoin-api): Bitcoin prices, satoshi conversions and live trades.
- [Ethereum API](/guides/ethereum-api): ETH prices, funding and wei conversions.
- [Solana API](/guides/solana-api): SOL prices, ecosystem tokens and lamports.
- [ADA API](/guides/cardano-api): ADA prices, trading pairs and destination tags.
- [Crypto volatility API](/guides/crypto-volatility-api): volatility across crypto markets.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): current and historical perpetual funding.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
