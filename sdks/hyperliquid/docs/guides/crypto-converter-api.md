---
title: "Crypto Converter API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto converter API in TypeScript without an API key. Convert between Bitcoin, Ethereum and other cryptocurrencies using current or historical prices from Hyperliquid and nine other exchanges."
faq:
  - q: "How do I convert one cryptocurrency to another in TypeScript?"
    a: "Get the price of both cryptocurrencies from the same exchange, divide the source price by the target price and multiply by the amount. The example in this guide calculates that rate on each selected exchange and returns the median."
  - q: "Is there a crypto converter API without an API key?"
    a: "Yes. This converter uses public ticker and candle data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key or wallet is required."
  - q: "How can I convert cryptocurrency at a historical price?"
    a: "Add the date option with a completed UTC day, for example --date 2026-12-01. The converter uses the daily closing prices of both assets on that date."
  - q: "Can I convert many cryptocurrency amounts at once?"
    a: "Yes. Save up to 100 rows in a CSV file with the columns amount,from,to,date and run the program with --input and --output."
  - q: "Does the crypto converter execute a trade?"
    a: "No. The converter is read-only and returns reference values. An actual trade can receive a different price because of the bid-ask spread and available order book depth."
  - q: "Which fiat currencies does this crypto converter support?"
    a: "It supports USD, USDT and USDC, each treated as a reference value of 1. It does not retrieve foreign exchange rates for other fiat currencies."
---

# Crypto Converter API in TypeScript for 10 Exchanges {#crypto-converter-api}

Build a crypto converter API that converts between Bitcoin, Ethereum, HYPE and other cryptocurrencies, or converts cryptocurrency to US dollars. The [Siebly](https://siebly.io/) TypeScript SDKs provide public exchange data, so you can run the converter without an API key. The same program supports current conversions, historical dates, CSV files and a browser-based converter.

## Install the crypto converter SDKs {#install}

Use Node.js 24 or later, which runs TypeScript files directly:

```sh
mkdir crypto-converter
cd crypto-converter
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-converter-api.mts`.

## Convert between cryptocurrencies {#convert}

```sh
node crypto-converter-api.mts --amount 0.5 --from BTC --to ETH
node crypto-converter-api.mts --amount 1000 --from USD --to BTC
node crypto-converter-api.mts --amount 10 --from HYPE --to ETH --exchanges hyperliquid --json
node crypto-converter-api.mts --amount 2 --from ETH --to SOL --exchanges hyperliquid,binance,kraken
```

Without options, the program converts 1 BTC to USD using all 10 exchanges. Use `--json` to print the full response. The `--exchanges` option accepts `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` and `htx`. Asset names are not case-sensitive in the command line.

## Crypto conversion rates from 10 exchanges {#exchanges}

| Exchange | SDK | Markets | Current prices | Historical prices |
| --- | --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals | `getPerpAssetContexts()` | `getCandles()` |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot | `get24hrChangeStatistics()` | `getKlines()` |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot | `getTickers()` | `getKline()` |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot | `getTickers()` | `getHistoricCandles()` |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot | `getSpotTicker()` | `getSpotCandles()`, `getSpotHistoricCandles()` |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot | `getTickers()` | `getKlines()` |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot | `getSpotTicker()` | `getSpotCandles()` |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot | `getPublicProducts()` | `getPublicProductCandles()` |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot | `getAssetPairs()`, `getTicker()` | `getCandles()` |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot; USDT perpetual candles | `getTickers()`, `get24hMarketSummary()` | `getLinearSwapKlines()` |

## How the crypto conversion rate is calculated {#calculation}

For each exchange, the program reads both asset prices and calculates:

```text
rate = source asset price / target asset price
result = amount * rate
```

An exchange contributes only when it returns prices for both assets. This avoids combining the source price from one exchange with the target price from another. The final `rate` is the median of the available exchange rates. The response also contains the inverse rate, the lowest and highest rates, and each exchange's individual result.

USD, USDT and USDC are reference units with a value of 1. This makes conversions involving stablecoins approximate, because USDT and USDC can trade above or below one US dollar. The current Hyperliquid price is the perpetual market's midpoint, or its mark price when no midpoint is available. Most other current prices come from Spot markets. Converting an asset to itself returns the original amount with a rate of 1.

## Get historical cryptocurrency conversion rates {#historical}

```sh
node crypto-converter-api.mts --amount 1 --from BTC --to ETH --date 2026-12-01 --json
node crypto-converter-api.mts --amount 250 --from USD --to SOL --date 2026-11-15
```

The date is a completed day in UTC. The converter uses the closing price at the end of that day, which is 00:00 UTC on the following day. HTX supplies four-hour candles for this calculation, and the program uses the candle that closes at the end of the requested UTC day. If an exchange has no closing candle for either asset, that exchange is excluded. Historical availability depends on each exchange's retention limits.

## Convert a CSV file of cryptocurrency amounts {#csv}

Create `conversions.csv`:

```csv
amount,from,to,date
0.5,BTC,ETH,
1,ETH,USD,
1000,USD,SOL,2026-12-01
2,BTC,ETH,2026-12-01
```

Run:

```sh
node crypto-converter-api.mts --input conversions.csv --output converted.csv
```

The output includes the date, original amount, source and target assets, conversion rate, result, number of exchanges and status. Leave `date` empty to use current prices. Each file can contain up to 100 conversions. Rows that cannot be converted are marked `unavailable`, and the command exits with status 2 after writing the file. Invalid input stops the command before it reads exchange data.

## Use the crypto converter in your TypeScript application {#import}

```typescript
import { createCryptoConverter } from './crypto-converter-api.mts';

const converter = createCryptoConverter(['hyperliquid', 'binance', 'kraken']);
const conversion = await converter.convert({ from: 'BTC', to: 'ETH', amount: 0.25 });
console.log(conversion.result, conversion.rate);

for (const item of conversion.exchanges) {
  console.log(item.exchange, item.result);
}
```

Call `createCryptoConverter()` without arguments to query all 10 exchanges. The optional second argument sets how long current prices remain cached, in milliseconds. The default is 10,000 milliseconds. Historical closing prices are cached for one hour. Create one converter and reuse it so that repeated conversions share its cache.

## Serve a crypto converter API and web page {#serve}

```sh
node crypto-converter-api.mts --serve --port 8080
curl 'http://127.0.0.1:8080/api/convert?amount=0.5&from=BTC&to=ETH'
curl 'http://127.0.0.1:8080/api/convert?amount=100&from=USD&to=HYPE&date=2026-12-01'
```

Open `http://127.0.0.1:8080` to use the converter in your browser. Restrict the server to selected exchanges by adding `--exchanges` to the start command. The server listens only on `127.0.0.1`. Invalid parameters return HTTP 400. If no selected exchange can convert the requested assets, the endpoint returns HTTP 503. Add authentication and rate limits before making the service available to other users.

## Handle missing cryptocurrency prices {#errors}

Each exchange request has a 15-second timeout. If an exchange fails or does not list one of the assets, the conversion continues with the remaining exchanges and records the reason in `unavailable`. Use this list to show users whether a result includes every selected source. For assets with different exchange symbols, check the [Hyperliquid API market data guide](https://docs.siebly.com/hyperliquid/guides/market-data.html) and the trading pairs guide below.

If you add private account data or trading to this program, use separate API keys with the minimum permissions required and enable strict IP whitelists wherever supported.

## Frequently asked questions {#faq}

### How do I convert one cryptocurrency to another in TypeScript?

Get the price of both cryptocurrencies from the same exchange, divide the source price by the target price and multiply by the amount. The example in this guide calculates that rate on each selected exchange and returns the median.

### Is there a crypto converter API without an API key?

Yes. This converter uses public ticker and candle data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key or wallet is required.

### How can I convert cryptocurrency at a historical price?

Add the date option with a completed UTC day, for example --date 2026-12-01. The converter uses the daily closing prices of both assets on that date.

### Can I convert many cryptocurrency amounts at once?

Yes. Save up to 100 rows in a CSV file with the columns amount,from,to,date and run the program with --input and --output.

### Does the crypto converter execute a trade?

No. The converter is read-only and returns reference values. An actual trade can receive a different price because of the bid-ask spread and available order book depth.

### Which fiat currencies does this crypto converter support?

It supports USD, USDT and USDC, each treated as a reference value of 1. It does not retrieve foreign exchange rates for other fiat currencies.

## Complete crypto converter API program {#complete-program}

<<< @/../examples/crypto-converter-api.ts

## Related guides {#related}

- [Financial data API for 10 exchanges](/guides/financial-data-api): read crypto, stock, commodity and forex prices through one TypeScript program.
- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Stablecoin API](/guides/stablecoin-api): read stablecoin prices in USD and monitor deviations from the dollar peg.
- [Historical crypto data API](/guides/historical-crypto-data-api): download candles for a date range.
- [Crypto trading pairs API](/guides/crypto-trading-pairs-api): find the symbols used by each exchange.
- [Crypto arbitrage API](/guides/crypto-arbitrage-api): estimate execution prices from order book depth.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
