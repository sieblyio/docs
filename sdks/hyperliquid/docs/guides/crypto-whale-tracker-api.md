---
title: "Crypto whale tracker API in TypeScript for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto whale tracker API in TypeScript and Node.js. Detect large trades and order book walls on Hyperliquid, Binance and eight other exchanges, with Hyperliquid wallet addresses, saved scans and RSS alerts."
faq:
  - q: "Is there a crypto whale tracker API without an API key?"
    a: "Yes. The program in this guide uses public trades and order books from Hyperliquid and nine other exchanges through the Siebly SDKs. It does not require exchange API keys."
  - q: "What counts as a crypto whale trade?"
    a: "The program treats a trade or a group of same-side fills as large when its value reaches both a minimum value and a percentile calculated separately for each exchange. The defaults are 10,000 in the quote currency and the 95th percentile."
  - q: "Can I see which wallet made a crypto trade?"
    a: "Hyperliquid public trades include the buyer and seller addresses. The tracker records the address of the taker, which initiated the trade. The other exchanges used here do not publish trader addresses in their public trades."
  - q: "Does this crypto whale tracker monitor blockchain transfers?"
    a: "No. It analyses executed exchange trades and resting orders in exchange order books. Blockchain transfers are not included."
---

# Crypto whale tracker API in TypeScript for 10 exchanges {#crypto-whale-tracker-api}

A **crypto whale tracker API** helps you find unusually large cryptocurrency trades and orders. This guide builds a Node.js tracker with the [Siebly SDKs](https://siebly.io/). It scans Hyperliquid and nine other exchanges, groups fills that occurred together, identifies Hyperliquid taker wallets and finds large resting levels in order books.

## Supported crypto exchanges and SDKs {#exchanges}

| Exchange | SDK package | Value for `--exchanges` | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | BTC perpetual | USDC |
| Binance | `binance` | `binance` | BTCUSDT Spot | USDT |
| Bybit | `bybit-api` | `bybit` | BTCUSDT Spot | USDT |
| OKX | `okx-api` | `okx` | BTC-USDT Spot | USDT |
| Bitget | `bitget-api` | `bitget` | BTCUSDT Spot | USDT |
| KuCoin | `kucoin-api` | `kucoin` | BTC-USDT Spot | USDT |
| Gate.io | `gateio-api` | `gateio` | BTC_USDT Spot | USDT |
| Coinbase | `coinbase-api` | `coinbase` | BTC-USD Spot | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | XBTUSD Spot | USD |
| HTX | `@siebly/htx-api` | `htx` | btcusdt Spot | USDT |

Hyperliquid data comes from its perpetual market. The other exchanges use Spot markets. Values remain in each market's quote currency, and the summary reports each exchange separately. USD, USDC and USDT amounts are not converted into one another.

## Install and scan for crypto whale trades {#install}

Use Node.js 24 or later and install the SDKs:

```sh
mkdir crypto-whale-tracker
cd crypto-whale-tracker
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-whale-tracker-api.mts` and run:

```sh
node crypto-whale-tracker-api.mts --asset BTC --stream 15 --store btc-data.json
node crypto-whale-tracker-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --stream 15
```

Each scan queries the selected exchanges in parallel and reads recent trades and the best 20 order book levels on each side. The default is up to 100 recent trades per exchange. Hyperliquid's REST response usually contains only 10 trades, so `--stream` 15 also collects Hyperliquid trades over its WebSocket for 15 seconds. Bybit Spot returns up to 60 trades per request. Set `--count` to request up to 1,000 trades, subject to each exchange's limits.

## How crypto whale trades are detected {#detection}

The tracker converts every trade to the taker side: buy means the buyer initiated the trade, and sell means the seller initiated it.

By default, consecutive fills on the same exchange with the same side and the same timestamp are grouped. On Hyperliquid, the fills must also have the same taker wallet. Use `--sweep-ms` to group fills over a longer window measured from the first fill, or `--individual` to examine every fill separately. On exchanges other than Hyperliquid, grouped fills can come from different traders because public trades do not identify them.

For each exchange, the detection threshold is the greater of `--min-value` (10,000 by default) and the 95th percentile of individual trade values. A trade or group is reported when its combined value reaches that threshold. This allows several smaller fills from a large order to be detected together.

```sh
# Fixed threshold of 50,000
node crypto-whale-tracker-api.mts --min-value 50000 --percentile 0

# Analyse individual fills
node crypto-whale-tracker-api.mts --individual --min-value 25000 --percentile 90

# Group same-side fills within 100 milliseconds
node crypto-whale-tracker-api.mts --sweep-ms 100
```

The report includes the average price, total quantity and value, number of fills and price change between the first and last fill. For each exchange it also shows detected buying and selling value and the share of observed traded value accounted for by detected trades.

## Find Hyperliquid whale wallets {#wallets}

Hyperliquid trades contain buyer and seller addresses. The tracker records the buyer for a buy and the seller for a sell, then ranks those taker wallets by the value of their detected trades.

```sh
node crypto-whale-tracker-api.mts --exchanges hyperliquid --stream 30 --store hyperliquid-btc.json --out wallets.json
node crypto-whale-tracker-api.mts --input hyperliquid-btc.json --wallet 0x1111111111111111111111111111111111111111
```

Replace the example address with a wallet from your report. Filtering by wallet omits order book walls, because order books do not identify the owners of resting orders. To read a wallet's positions and balances, see the [Hyperliquid whale tracker API](/guides/hyperliquid-whale-tracker-api).

## Detect crypto order book walls {#walls}

An order book wall is a price level with substantially more resting orders than other levels nearby. The tracker examines levels within 2% of the midpoint between the best bid and best ask. A level is reported if its value reaches `--min-value` and is at least five times the median level value on the same side of that order book.

```sh
node crypto-whale-tracker-api.mts --exchanges hyperliquid,binance,okx --wall-multiple 10 --band-percent 0.5
node crypto-whale-tracker-api.mts --side sell --min-value 50000
```

The `--side` filter applies to both datasets: buy selects buy trades and bids, while sell selects sell trades and asks. Resting orders can be filled or cancelled after a snapshot is taken. A wall that disappears between snapshots does not by itself show which happened.

## Save, monitor and export crypto whale activity {#monitor}

```sh
node crypto-whale-tracker-api.mts --asset BTC --store btc-data.json --watch 30 --rounds 10 --out whales.html --format html
node crypto-whale-tracker-api.mts --input btc-data.json --min-value 50000 --out whales.csv --format csv
```

`--store` creates a dataset or updates an existing one, removing duplicate trades by exchange and trade identifier. It keeps the latest 5,000 trades and the latest successful order book for each exchange. If an exchange request fails, the tracker keeps previously saved data and includes the error in the report. A retained order book keeps its original observation time. A command-line scan exits with status 1 if the report contains request errors.

`--watch` repeats the scan after the specified number of seconds, at least 10. Without `--rounds` it continues until you press Ctrl+C. Trades can be missed if an exchange completes more trades between polls than its next response contains. `--input` analyses a saved dataset offline, so you can try different thresholds without making new requests.

Exports support json, csv, html and rss. CSV includes both detected trades and order book walls. HTML is a standalone report, and RSS lists the 100 most recent detected trades or groups.

## Serve a crypto whale tracker dashboard and REST API {#api}

```sh
node crypto-whale-tracker-api.mts --asset BTC --stream 5 --store btc-data.json --port 8787
```

Open http://127.0.0.1:8787 for the dashboard. The server listens only on localhost and caches a live scan for 30 seconds. Requests received while a scan is running share that scan. The dashboard reloads every minute.

| Endpoint | Response |
| --- | --- |
| `/api/whales` | Complete report |
| `/api/trades` | Detected trades and groups |
| `/api/walls` | Order book walls |
| `/api/wallets` | Hyperliquid taker wallets |
| `/feed.xml` | RSS feed of detected trades |
| `/api/export?format=csv` | Export in json, csv, html or rss |

Add `?exchange=hyperliquid` to the dashboard or the `/api/whales`, `/api/trades`, `/api/walls` and `/api/wallets` endpoints to filter the response. To serve a saved dataset, add `--input` instead of `--store`.

## Use Hyperliquid Testnet {#testnet}

```sh
node crypto-whale-tracker-api.mts --testnet --asset ETH --stream 10 --min-value 100 --store testnet-eth.json
```

The tracker stores the asset and network with each dataset and rejects a dataset if the asset or network does not match.

## Frequently asked questions {#faq}

### Is there a crypto whale tracker API without an API key?

Yes. The program in this guide uses public trades and order books from Hyperliquid and nine other exchanges through the Siebly SDKs. It does not require exchange API keys.

### What counts as a crypto whale trade?

The program treats a trade or a group of same-side fills as large when its value reaches both a minimum value and a percentile calculated separately for each exchange. The defaults are 10,000 in the quote currency and the 95th percentile.

### Can I see which wallet made a crypto trade?

Hyperliquid public trades include the buyer and seller addresses. The tracker records the address of the taker, which initiated the trade. The other exchanges used here do not publish trader addresses in their public trades.

### Does this crypto whale tracker monitor blockchain transfers?

No. It analyses executed exchange trades and resting orders in exchange order books. Blockchain transfers are not included.

## Complete crypto whale tracker API program {#complete-program}

<<< @/../examples/crypto-whale-tracker-api.ts

## Related crypto whale tracking guides {#related}

- [Hyperliquid whale tracker API](/guides/hyperliquid-whale-tracker-api): read Hyperliquid wallet positions and balances.
- [Crypto trades API](/guides/crypto-trades-api): stream and record individual trades.
- [Crypto order book API](/guides/crypto-order-book-api): calculate market depth and spreads.
- [Crypto liquidations API](/guides/crypto-liquidations-api): read forced position closures.
- [Crypto price alerts API](/guides/crypto-price-alerts-api): send notifications when prices cross thresholds.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
