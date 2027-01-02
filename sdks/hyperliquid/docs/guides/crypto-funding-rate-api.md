---
title: "Crypto funding rate API in TypeScript: perpetual funding rates from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical crypto funding rates in TypeScript and Node.js without an API key. Compare annualised perpetual funding rates on Hyperliquid, Binance and eight other exchanges, set alerts and export CSV or JSON."
faq:
  - q: "How do I get crypto funding rates in TypeScript?"
    a: "Install the Siebly SDK for the exchange and call its public funding or market data method. On Hyperliquid, RestClient.getPerpAssetContexts() returns the current hourly funding rate for every perpetual, and getFundingHistory() returns settled rates."
  - q: "Is there a crypto funding rate API without an API key?"
    a: "Yes. Every request in this guide reads public market data. None requires an API key or a wallet."
  - q: "How often are perpetual funding rates paid?"
    a: "Hyperliquid and Kraken perpetual contracts settle funding every hour. Many Binance, Bybit, OKX, Bitget, KuCoin, Gate.io and HTX contracts use 8-hour intervals, although some contracts use shorter intervals. Coinbase Global perpetuals accrue funding continuously."
  - q: "How do I annualise a crypto funding rate?"
    a: "Multiply the funding rate by 24 divided by the funding interval in hours, then by 365. Multiply by 100 to express the result as a percentage. An hourly rate of 0.0000125 is 10.95% a year without compounding."
  - q: "What does negative funding mean?"
    a: "When the funding rate is positive, holders of long perpetual positions pay holders of short positions. When it is negative, short position holders pay long position holders."
  - q: "How can I find funding rate differences between exchanges?"
    a: "Run the cross-exchange program with the assets you want to compare. For each asset, its spread table shows the exchanges with the lowest and highest annualised funding rates and the difference in percentage points."
  - q: "Do Spot markets have funding rates?"
    a: "No. Funding payments apply to perpetual contracts. The programs in this guide read perpetual markets."
---

# Crypto funding rate API in TypeScript: perpetual funding rates from 10 exchanges

A crypto funding rate API returns the rates used to calculate periodic payments between long and short perpetual futures positions. These payments keep perpetual prices close to the underlying market. Positive rates mean longs pay shorts; negative rates reverse the direction of payment. The open-source [Siebly SDKs](https://siebly.io/) read public funding data from 10 exchanges without an API key.

## Get Hyperliquid funding rates {#hyperliquid}

Install the SDK with `npm install @siebly/hyperliquid-api`. Save this example as `hyperliquid-funding.mts` and run `node hyperliquid-funding.mts` with Node.js 24 or later. It prints the current BTC funding rate, the next funding time and the settlements from the last 24 hours.

<<< @/../examples/hyperliquid-funding.ts

Each entry in `meta.universe` corresponds to the context at the same index in `contexts`. Hyperliquid settles funding at the start of every hour, so the example calculates the next funding time by rounding the current time up to the next hour. Multiplying the hourly rate by 24 and 365 gives a simple annualised rate.

`getPredictedFundingRates()` also returns predicted rates for Hyperliquid and several other venues. See the [Hyperliquid funding rates FAQ](/faq/how-do-i-get-hyperliquid-funding-rates-in-nodejs).

## Funding rate APIs for 10 exchanges {#exchanges}

| Exchange | SDK | BTC perpetual | Current funding | Historical funding |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` | `RestClient.getPerpAssetContexts()` | `RestClient.getFundingHistory()` |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` | `USDMClient.getMarkPrice()` | `USDMClient.getFundingRateHistory()` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` | `RestClientV5.getTickers()` | `RestClientV5.getFundingRateHistory()` |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT-SWAP` | `RestClient.getFundingRate()` | `RestClient.getFundingRateHistory()` |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` | `RestClientV3.getCurrentFundingRate()` | `RestClientV2.getFuturesHistoricFundingRates()` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `XBTUSDTM` | `FuturesClient.getFundingRate()` | `FuturesClient.getFundingRates()` |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` | `RestClient.getFuturesContracts()` | `RestClient.getFundingRates()` |
| [Coinbase](https://docs.siebly.com/coinbase/products/global.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC_USDC-PERPETUAL` | `CBAdvancedTradeGlobalClient.getFundingRateHistory()` | `CBAdvancedTradeGlobalClient.getFundingRateHistory()` |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `PF_XBTUSD` | `DerivativesClient.getTickers()` | `DerivativesClient.getHistoricalFundingRates()` |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` | `FuturesClient.getLinearSwapFundingRates()` | `FuturesClient.getLinearSwapHistoricalFundingRate()` |

All 10 SDKs provide public perpetual funding data. The Coinbase requests go to its Global derivatives markets.

## Install the SDKs

```sh
mkdir crypto-funding
cd crypto-funding
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

## Compare perpetual funding rates across exchanges {#compare}

Save the following program as `crypto-funding-rate.mts`. It requests funding rates from the selected exchanges in parallel and prints the successful responses if another exchange fails.

<<< @/../examples/crypto-funding-rate.ts

```sh
node crypto-funding-rate.mts
node crypto-funding-rate.mts --assets BTC,ETH,HYPE --exchanges hyperliquid,binance,kraken
```

By default, the program reads BTC, ETH and SOL from all 10 exchanges. Assets that an exchange does not list are recorded under `missing`.

| Option | Default | Values |
| --- | --- | --- |
| `--assets` | `BTC,ETH,SOL` | Up to 10 comma-separated asset tickers |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--history` | Off | Include historical funding |
| `--days` | `1` | Include history for 1 to 30 days |
| `--above`, `--below` | Off | Alert threshold for annualised funding, in percent |
| `--spread-above` | Off | Alert threshold for the annualised spread, in percentage points |
| `--watch` | Off | Take repeated snapshots |
| `--json` | No file | JSON file containing the complete snapshot |
| `--csv`, `--history-csv` | No file | CSV files for current and historical funding |

## Annualised funding rates and next funding time {#annualised}

The exchanges return funding rates for different intervals, so compare their 8-hour equivalents or annualised values:

```text
eightHourPercent = fundingRate * 8 / intervalHours * 100
annualisedPercent = fundingRate * 24 / intervalHours * 365 * 100
```

These are simple rates without compounding. If the interval is unavailable, both values are `null`.

- `fundingRate` is a decimal fraction: `0.0001` is 0.01%.
- Binance mark price responses and Bybit tickers include funding rates. The program also reads Binance's adjusted funding intervals with `USDMClient.getFundingRates()`; contracts absent from that list use Binance's default 8-hour interval.
- OKX calls the upcoming settlement `fundingTime`. Its `nextFundingTime` field is the settlement after that one. The difference between the two is the funding interval.
- Kraken's `fundingRate` is an absolute amount per contract. The program uses `relativeFundingRate`, or divides the absolute amount by the mark price when the relative rate is absent.
- Coinbase rows use the latest `interest_8h` value, the funding accumulated over the previous eight hours.
- All timestamps are in UTC. Hyperliquid and Kraken next funding times are calculated from their hourly schedules. Coinbase funding accrues continuously, so its `nextFundingTime` is `null`.

## Funding rate spreads and funding rate arbitrage data {#spreads}

The second table lists the exchanges with the lowest and highest annualised funding rates for each asset. `spreadPercentagePoints` is the highest value minus the lowest. If Hyperliquid is 11% a year and Gate.io is 5%, the spread is 6 percentage points.

Funding rate arbitrage refers to holding a long position where funding is lower and a short position on the same asset where funding is higher, or pairing a Spot holding with a perpetual position. The spread table provides the market data used to measure these differences. It shows rates at the time of the request, and those rates can change before the next settlement. An asset needs data from at least two exchanges to produce a spread.

## Get historical funding rates {#history}

```sh
node crypto-funding-rate.mts --assets BTC --history
node crypto-funding-rate.mts --assets BTC,ETH --days 30 --exchanges hyperliquid,bybit,okx
```

The program downloads funding history for up to 30 days before the current time, requesting further pages when an exchange limits the number of records per response. Records are sorted from oldest to newest, with duplicate timestamps removed.

For each exchange and asset, the summary contains the number of records, the cumulative funding percentage, a simple annualised value based on that cumulative percentage, and the minimum and maximum rate. Coinbase history contains hourly amounts from `interest_1h`. OKX and HTX use the realised rate when the exchange provides one. If pagination stops early or a record is invalid, `complete` is `false`.

## Export funding rates to CSV and JSON {#export}

```sh
node crypto-funding-rate.mts --assets BTC,ETH --days 7 --json funding.json --csv funding.csv --history-csv funding-history.csv
```

`funding.csv` has one row per asset and exchange. `funding-history.csv` has one row per historical record; using `--history-csv` also enables the history download. The JSON file includes current rates, spreads, alerts, missing markets and errors, plus the history and individual historical records when requested. CSV exports use the same decimal and percentage fields as JSON. In watch mode, each snapshot overwrites the previous files.

## Set funding rate alerts {#alerts}

```sh
node crypto-funding-rate.mts --assets BTC,ETH --above 20 --below -10 --spread-above 15 --watch --count 30 --interval 60
```

`--above 20` triggers for each exchange whose annualised rate is 20% or higher. `--below -10` triggers at an annualised rate of -10% or lower. `--spread-above 15` triggers when the difference between the highest and lowest annualised rates reaches 15 percentage points.

Alerts print to the console. In watch mode, an alert is printed when the condition first becomes true and again only after it clears and becomes true once more. The program takes 10 snapshots by default, waiting 60 seconds between them. Press Ctrl+C to stop it.

The program exits with code 0 on success, 2 if a request fails, an asset returns no funding rates or history is incomplete, and 1 if no funding rates are returned or the arguments are invalid.

## Frequently asked questions

### How do I get crypto funding rates in TypeScript?

Install the Siebly SDK for the exchange and call its public funding or market data method. On Hyperliquid, RestClient.getPerpAssetContexts() returns the current hourly funding rate for every perpetual, and getFundingHistory() returns settled rates.

### Is there a crypto funding rate API without an API key?

Yes. Every request in this guide reads public market data. None requires an API key or a wallet.

### How often are perpetual funding rates paid?

Hyperliquid and Kraken perpetual contracts settle funding every hour. Many Binance, Bybit, OKX, Bitget, KuCoin, Gate.io and HTX contracts use 8-hour intervals, although some contracts use shorter intervals. Coinbase Global perpetuals accrue funding continuously.

### How do I annualise a crypto funding rate?

Multiply the funding rate by 24 divided by the funding interval in hours, then by 365. Multiply by 100 to express the result as a percentage. An hourly rate of 0.0000125 is 10.95% a year without compounding.

### What does negative funding mean?

When the funding rate is positive, holders of long perpetual positions pay holders of short positions. When it is negative, short position holders pay long position holders.

### How can I find funding rate differences between exchanges?

Run the cross-exchange program with the assets you want to compare. For each asset, its spread table shows the exchanges with the lowest and highest annualised funding rates and the difference in percentage points.

### Do Spot markets have funding rates?

No. Funding payments apply to perpetual contracts. The programs in this guide read perpetual markets.

## Related funding rate and market data guides

- [Read crypto futures data and open interest from 10 exchanges](/guides/crypto-futures-api).
- [Read crypto prices from 10 exchanges](/guides/crypto-price-api).
- [Download historical crypto data](/guides/historical-crypto-data-api).
- [Read crypto order books and market depth](/guides/crypto-order-book-api).
- [Read Hyperliquid market data](/guides/market-data).
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/).
- [Siebly exchange SDKs](https://siebly.com/).

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |
