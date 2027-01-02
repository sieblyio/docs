---
title: "Crypto Basis API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto basis API in TypeScript and Node.js. Compare Spot and perpetual futures prices on Hyperliquid, Binance and eight other exchanges, calculate premiums and discounts, and get historical Hyperliquid basis."
faq:
  - q: "What is a crypto basis API?"
    a: "A crypto basis API provides Spot and futures prices that applications use to calculate the difference between those markets. In this guide, the basis is the perpetual mark price minus the Spot price."
  - q: "Can I use the crypto basis API without API keys?"
    a: "Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."
  - q: "Does the crypto basis API include dated futures?"
    a: "No. It compares Spot markets with perpetual contracts, which have no expiry date. The crypto futures API guide describes the perpetual markets available through the Siebly SDKs."
  - q: "Is historical basis available for every exchange?"
    a: "Current basis is available for all 10 exchanges. The history command retrieves historical candles and funding from Hyperliquid. For the other exchanges, record snapshots with the watch command and analyse them later."
  - q: "What happens if one crypto exchange is unavailable?"
    a: "The program returns comparisons from the other exchanges and marks the snapshot as partial. The errors and missing lists identify the affected exchanges and markets."
---

# Crypto basis API in TypeScript for 10 exchanges {#crypto-basis-api}

A **crypto basis API** supplies the data needed to compare a cryptocurrency's Spot price with its futures price. This guide builds a read-only TypeScript program with [Siebly SDKs](https://siebly.io/) and Node.js. It calculates the difference between Spot and perpetual futures prices on Hyperliquid and nine other exchanges, records changes over time and retrieves historical Hyperliquid basis together with funding rates.

## Crypto basis markets on 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `--exchanges` | Bitcoin Spot market | Bitcoin perpetual market |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | UBTC/USDC | BTC |
| Binance | `binance` | `binance` | BTCUSDT | BTCUSDT |
| Bybit | `bybit-api` | `bybit` | BTCUSDT | BTCUSDT |
| OKX | `okx-api` | `okx` | BTC-USDT | BTC-USDT-SWAP |
| Bitget | `bitget-api` | `bitget` | BTCUSDT | BTCUSDT |
| KuCoin | `kucoin-api` | `kucoin` | BTC-USDT | XBTUSDTM |
| Gate.io | `gateio-api` | `gateio` | BTC_USDT | BTC_USDT |
| Coinbase | `coinbase-api` | `coinbase` | BTC-USD | BTC_USDC-PERPETUAL |
| Kraken | `@siebly/kraken-api` | `kraken` | XXBTZUSD | PF_XBTUSD |
| HTX | `@siebly/htx-api` | `htx` | btcusdt | BTC-USDT |

On Hyperliquid mainnet, the program resolves the Unit representations UBTC, UETH and USOL when comparing Bitcoin, Ethereum and Solana. Other assets use the Spot market whose base token has the same name. The program discovers the Spot identifier from the exchange metadata rather than assuming a fixed identifier.

## Install and get the current crypto basis {#install}

Use Node.js 24 or later and install the SDKs:

```sh
mkdir crypto-basis
cd crypto-basis
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-basis-api.mts` and run:

```sh
node crypto-basis-api.mts snapshot --assets BTC --exchanges hyperliquid
node crypto-basis-api.mts snapshot --assets BTC,ETH,SOL
node crypto-basis-api.mts snapshot --assets BTC --format csv
```

The default snapshot compares Bitcoin, Ethereum and Solana on all 10 exchanges. Each request accepts up to 10 assets. If an exchange does not list either market, or a request fails, that comparison appears in `missing` or `errors` and the other comparisons are still returned.

## How the crypto basis is calculated {#calculation}

The program uses this convention:

```text
basis = perpetual mark price - Spot price
basis in basis points = (basis / Spot price) * 10000
```

For example, if the Spot price is 50,000 and the perpetual mark price is 50,050, the basis is 50, or 10 basis points. A positive basis is a **premium**. A negative basis is a **discount**. Perpetual contracts have no expiry date, so this program does not annualise their basis.

The perpetual price is the mark price. On the exchanges other than Hyperliquid, the Spot price is the midpoint of the best bid and ask when the returned ticker contains a valid bid and ask. Otherwise, the program uses the last traded Spot price, as it does for Coinbase. On Hyperliquid, the Spot price is the midpoint reported by the exchange, or the Spot mark price if no midpoint is available. The `spotPriceSource` field records which price was used.

| Field | Meaning |
| --- | --- |
| `asset`, `exchange`, `spotExchange` | Asset, perpetual exchange and Spot exchange |
| `spotSymbol`, `spotMarket` | The Spot identifier used by the exchange and a readable Spot market name |
| `perpetualSymbol` | Perpetual contract identifier |
| `spotPrice`, `perpetualPrice` | Prices used to calculate the basis |
| `basis`, `basisBps` | Difference in price and in basis points |
| `state` | `premium`, `discount` or `equal` |
| `indexPrice`, `perpetualIndexBps` | Exchange index or Hyperliquid oracle price, and the perpetual mark price's difference from it |
| `spotQuote`, `perpetualQuote`, `quoteMismatch` | Quote currencies and whether they differ |
| `timeDifferenceMs`, `timely` | Time between receiving the Spot and perpetual responses, and whether it is within the allowed limit |

The response time is the local time at which the program received the data, not the time of the last trade. The program does not convert between USD, USDC and USDT. Summaries group timely comparisons by asset and both quote currencies, and report the minimum, maximum, mean, median and population standard deviation of the basis.

## Compare exchanges against one Spot reference {#reference}

By default, each perpetual contract is compared with the Spot market on the same exchange. Use `--spot-exchange` to compare every selected perpetual contract with one common Spot market:

```sh
node crypto-basis-api.mts snapshot --assets BTC --spot-exchange hyperliquid
node crypto-basis-api.mts snapshot --assets ETH,SOL --spot-exchange coinbase --format json
```

The reference Spot market is requested once per snapshot and reused for all perpetual exchanges.

## Filter and sort crypto basis data {#filter}

```sh
node crypto-basis-api.mts snapshot --sort absolute --min-abs-bps 5
node crypto-basis-api.mts snapshot --state premium --sort highest
node crypto-basis-api.mts snapshot --state discount --sort lowest
node crypto-basis-api.mts snapshot --same-quote --timely-only --max-difference 2000 --format csv
```

- `order` keeps the order of the requested assets and exchanges.
- `highest` puts the largest premiums first.
- `lowest` puts the largest discounts first.
- `absolute` puts the largest differences first, regardless of sign.
- `--same-quote` removes comparisons between different quote currencies.
- `--timely-only` removes comparisons whose responses arrived more than the specified number of milliseconds apart. The default limit is 5,000 milliseconds.

## Get historical Hyperliquid basis and funding {#history}

```sh
node crypto-basis-api.mts history --assets BTC --interval 1h --hours 48
node crypto-basis-api.mts history --assets ETH --interval 15m --hours 12 --format csv
node crypto-basis-api.mts history --assets SOL --interval 4h --hours 168 --out sol-history.json
```

The history command reads Hyperliquid Spot and perpetual candles with `getCandles()` and funding payments with `getFundingHistory()`. It joins candles with the same opening time and calculates the basis from their closing prices. Completed candles only are included. The available intervals are `15m`, `1h`, `4h` and `1d`, and the period can be from 1 to 168 hours.

Each row includes the sum of the funding rates paid during that candle, expressed in basis points. A funding payment exactly at the end of a candle belongs to that candle. If no payment is returned for a candle, `fundingBps` is `null`. Historical basis and funding are reported separately.

The summary includes the range and average of the historical basis, the number of changes between premium and discount, and the number of completed perpetual candles that could not be matched.

## Record crypto basis changes and set alerts {#watch}

```sh
node crypto-basis-api.mts snapshot --out data/basis-snapshot.json
node crypto-basis-api.mts watch --assets BTC,ETH --every 60 --count 10 --record data/basis.jsonl --alert-bps 20
node crypto-basis-api.mts recorded --input data/basis.jsonl --format json
node crypto-basis-api.mts recorded --input data/basis.jsonl --assets BTC --exchanges hyperliquid --format csv
```

The watch command takes repeated snapshots. The interval starts after the previous snapshot completes. Use `--count` to stop after a fixed number, or press Ctrl+C. The recording appends one JSON snapshot per line and stores the complete snapshot before filters are applied.

With `--alert-bps 20`, the program writes an alert to standard error when a timely comparison first reaches an absolute basis of 20 basis points. It alerts again only after the basis falls below that threshold and later reaches it again.

The recorded command analyses saved snapshots without making exchange requests. It groups observations by market and reports statistics and the change between the first and last observations. It excludes comparisons marked as untimely.

The `--out` option refuses to overwrite an existing file. Recordings also refuse to combine mainnet and testnet data.

## Run a local crypto basis REST API {#rest-api}

```sh
node crypto-basis-api.mts serve --port 8787
```

Open `http://127.0.0.1:8787` for a dashboard that refreshes every 30 seconds. From another terminal:

```sh
curl 'http://127.0.0.1:8787/basis?assets=BTC,ETH&exchanges=hyperliquid,binance,okx'
curl 'http://127.0.0.1:8787/basis?assets=BTC&spotExchange=hyperliquid&sort=absolute'
curl 'http://127.0.0.1:8787/basis?assets=BTC&sameQuote=true&format=csv' -o basis.csv
curl 'http://127.0.0.1:8787/history?asset=BTC&interval=1h&hours=24'
```

| Endpoint | Result |
| --- | --- |
| `GET /` | HTML dashboard |
| `GET /basis` | Current basis, summaries and unavailable markets as JSON, or CSV with `format=csv` |
| `GET /history` | Historical Hyperliquid basis and funding |
| `GET /health` | Server health check |

The `/basis` endpoint accepts `assets`, `exchanges`, `spotExchange`, `maxDifference`, `sort`, `state`, `minAbsBps`, `sameQuote` and `timelyOnly`. Invalid parameters return HTTP 400. If some markets are unavailable, the API returns the remaining data with `partial` set to `true`. If no comparisons are available because of request errors, it returns HTTP 502.

The server caches snapshots for 15 seconds, and concurrent requests for the same markets share one set of exchange requests. Filters are applied after reading the cache. The server listens only on `127.0.0.1`.

## Use the crypto basis API as a library {#library}

Import the program from another `.mts` file:

```ts
import { fetchBasis, parseOptions, summarise } from './crypto-basis-api.mts';

const { options } = parseOptions({
  assets: 'BTC,ETH',
  exchanges: 'hyperliquid,binance,okx',
});
const snapshot = await fetchBasis(options);
console.table(snapshot.rows);
console.log(summarise(snapshot.rows));
```

## Get Hyperliquid Testnet basis {#testnet}

```sh
node crypto-basis-api.mts snapshot --testnet --assets BTC
node crypto-basis-api.mts serve --testnet --port 8788
```

Testnet mode reads only Hyperliquid Testnet and rejects requests that include other exchanges. Testnet Spot markets can be missing, and their prices can differ substantially from mainnet prices.

## Frequently asked questions {#faq}

### What is a crypto basis API?

A crypto basis API provides Spot and futures prices that applications use to calculate the difference between those markets. In this guide, the basis is the perpetual mark price minus the Spot price.

### Can I use the crypto basis API without API keys?

Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required.

### Does the crypto basis API include dated futures?

No. It compares Spot markets with perpetual contracts, which have no expiry date. The crypto futures API guide describes the perpetual markets available through the Siebly SDKs.

### Is historical basis available for every exchange?

Current basis is available for all 10 exchanges. The history command retrieves historical candles and funding from Hyperliquid. For the other exchanges, record snapshots with the watch command and analyse them later.

### What happens if one crypto exchange is unavailable?

The program returns comparisons from the other exchanges and marks the snapshot as partial. The errors and missing lists identify the affected exchanges and markets.

## Complete crypto basis API program {#complete-program}

<<< @/../examples/crypto-basis-api.ts

## Related crypto basis guides {#related}

- [Crypto futures API](/guides/crypto-futures-api): read perpetual contract data from 10 exchanges.
- [Crypto Spot API](/guides/crypto-spot-api): retrieve Spot prices, order books and candles.
- [Crypto funding rate API](/guides/crypto-funding-rate-api): compare perpetual funding rates.
- [Hyperliquid oracle API](/guides/hyperliquid-oracle-api): compare Hyperliquid mark, mid and oracle prices.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
