---
title: "Bybit Options API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Bybit options chains, implied volatility, Greeks, order books and live option prices in TypeScript with the Siebly Bybit SDK. Export CSV and JSON."
---

# Bybit Options API in TypeScript and Node.js {#bybit-options-api}

Read the Bybit options chain with the [`bybit-api`](https://www.npmjs.com/package/bybit-api) Bybit TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-options-program) lists expiries, combines calls and puts with their quotes and Greeks, summarises implied volatility and open interest, streams live data and manages option positions and orders.

A call option gives its holder a payoff when the underlying settles above the strike price. A put option gives its holder a payoff when the underlying settles below the strike. Each option expires at a fixed time. Options use the `option` category in Bybit V5, alongside `spot`, `linear` and `inverse`.

## Install and get the Bybit options chain {#install}

Use Node.js 24 or later.

```sh
npm install bybit-api
```

Save the complete program as `bybit-options-api.mts` and run:

```sh
node bybit-options-api.mts coins --format table
node bybit-options-api.mts chain --base BTC --strikes 5 --format table
node bybit-options-api.mts chain --base ETH --expiry all --type call --out exports/eth-calls.csv
```

Public market data requires no API key. The default underlying asset is BTC, and the default expiry is the nearest one. Use the `expiry` value returned by the expiry command, or its UTC date, with `--expiry`. Filter with `--type call` or `--type put`. Sort by `strike`, `open-interest` or `volume`, and limit the number of rows with `--limit`.

| Data | SDK method |
| --- | --- |
| Underlying assets | `getOptionBaseCoins()` |
| Contracts, quantity steps and price ticks | `getInstrumentsInfo()` |
| Quotes, implied volatility and Greeks | `getTickers()` |
| Order book | `getOrderbook()` |
| Recent trades | `getPublicTradingHistory()` |
| Mark price candles | `getMarkPriceKline()` |
| Delivery prices | `getNewDeliveryPrice()` |

An option symbol contains the underlying asset, expiry, strike, option type and settlement asset. For example, in `BTC-1JAN27-47500-P-USDT`, `47500` is the strike and `P` means put; `C` means call. Options expire, so copy a current symbol from the chain output instead of reusing an old one. The examples below use that symbol; replace it with a current contract.

The program follows pagination cursors to read every contract and joins contracts with tickers by symbol. Implied volatility is displayed as a percentage. A spread is calculated only when both the bid and the ask are greater than zero.

## Read implied volatility, skew and put/call ratios {#expiries}

```sh
node bybit-options-api.mts expiries --base BTC,ETH --out exports/expiries.csv
node bybit-options-api.mts details --symbol BTC-1JAN27-47500-P-USDT
```

For each expiry, the summary reports the implied volatility of the options nearest to the underlying price. Skew is the implied volatility of the put whose delta is closest to -0.25, minus that of the call whose delta is closest to 0.25. Put/call ratios are calculated separately for open interest and 24-hour volume.

`minimumPayoutStrike` is the listed strike at which the combined intrinsic value of all open options for that expiry would be lowest, sometimes called max pain. It is calculated from current open interest and is not a prediction of the settlement price.

Greeks describe how an option's value changes: delta with the underlying price, gamma as the change in delta, vega with volatility and theta with time.

## Check option order books, trades and candles {#market-data}

```sh
node bybit-options-api.mts book --symbol BTC-1JAN27-47500-P-USDT --format table
node bybit-options-api.mts book --symbol BTC-1JAN27-47500-P-USDT --quantity 5 --format table
node bybit-options-api.mts trades --base BTC --limit 50 --format table
node bybit-options-api.mts trades --symbol BTC-1JAN27-47500-P-USDT --block-only
node bybit-options-api.mts candles --symbol BTC-1JAN27-47500-P-USDT --interval 60 --from 2026-12-28 --out exports/mark-prices.csv
node bybit-options-api.mts delivery --base BTC --limit 10 --format table
```

Passing `--quantity` to `book` walks up to 25 levels of the current order book and estimates the average price of an immediate purchase and sale. It reports any quantity that those levels cannot fill.

Without a symbol, `trades` reads the ten contracts with the highest 24-hour volume for the underlying asset. Use `--symbols` to choose contracts, `--min-size` to filter by quantity or `--block-only` to show only block trades.

Candles are mark prices. Intervals are `1`, `5`, `15`, `60` and `240` minutes, or `D` for daily candles. The range includes `--from` and excludes `--to`. Dates without a time zone are read as UTC. By default, the program downloads the latest 100 intervals.

```sh
node bybit-options-api.mts payoff --symbol BTC-1JAN27-47500-P-USDT --side buy --price 200 --quantity 1 --prices 44000,46000,48000,50000 --format table
```

`payoff` calculates an option's value at expiry for different settlement prices, subtracting or adding the premium. It excludes trading charges.

## Save and compare option snapshots {#snapshots}

```sh
node bybit-options-api.mts snapshot --base BTC --out exports/morning.json
node bybit-options-api.mts snapshot --base BTC --out exports/evening.json
node bybit-options-api.mts compare --before exports/morning.json --after exports/evening.json --out exports/changes.csv
```

A snapshot saves all expiries unless you pass `--expiry`. The comparison lists added and removed contracts and changes in mark price, implied volatility and open interest. Omit `--after` to compare a saved snapshot with current data, using the same filters in both commands. Saved files are never overwritten.

## Stream Bybit option prices and trades {#stream}

```sh
node bybit-options-api.mts stream --symbols BTC-1JAN27-47500-P-USDT --seconds 300 --out exports/stream.jsonl
node bybit-options-api.mts stream --base ETH --min-size 10 --seconds 60
```

The WebSocket program prints JSON Lines. Ticker updates are merged when Bybit sends only changed fields, and duplicate trades are discarded. With `--symbols`, trades are filtered to those contracts. Without it, the program streams trades for every option on `--base`. Stop it with Ctrl+C.

## Read option positions and settlements {#positions}

```sh
node bybit-options-api.mts positions --testnet --format table
node bybit-options-api.mts settlements --testnet --format table
```

Set `BYBIT_API_KEY` and `BYBIT_API_SECRET`, or `BYBIT_TESTNET_API_KEY` and `BYBIT_TESTNET_API_SECRET` with `--testnet`. For account reads, use read-only keys. Grant only the minimum permissions needed, restrict every key with a strict IP whitelist and never enable withdrawals. Keep `BYBITTRACE` unset so that signed requests are not logged.

Settlements default to the latest seven days. Choose another range of up to seven days with `--from` and `--to`.

## Place and cancel Bybit option orders {#orders}

```sh
node bybit-options-api.mts order --testnet --symbol BTC-1JAN27-47500-P-USDT --side buy --quantity 0.01 --price 100
node bybit-options-api.mts cancel --testnet --symbol BTC-1JAN27-47500-P-USDT --order-id YOUR_ORDER_ID
```

These commands only preview the request. Add `--execute` to send it. Without `--testnet`, an executed command uses the production account. The order is a post-only limit order, which is cancelled if it would execute immediately. Add `--reduce-only` to reduce an existing position.

Before sending, the program checks the contract's quantity and price increments, including price-dependent ticks. If a request fails, check open orders and order history for the printed client order ID before trying again, because the exchange may have received it.

## Run a local Bybit options dashboard {#dashboard}

```sh
node bybit-options-api.mts serve --port 3000 --base BTC --strikes 10
```

Open `http://127.0.0.1:3000`. The server listens only on localhost and shows public data. It provides `/api/expiries`, `/api/chain` and `/api/book`. Change the underlying asset with `?base=ETH`, select an expiry with `?expiry=all`, or request an order book with `/api/book?symbol=...`. Add `format=csv` to download CSV. Responses are cached for 15 seconds.

## Frequently asked questions {#faq}

### Does the Bybit options API require an API key?

No API key is needed for the options chain, Greeks, trades, order books or public WebSocket streams. Positions, account settlements and orders require one.

### Can I use the same SDK for Bybit Spot, futures and options?

Yes. Change `category` to `spot`, `linear`, `inverse` or `option`.

### How do I use Bybit Testnet for options?

Add `--testnet`. Testnet contracts and prices differ from production, so find the contract on Testnet first.

### Which export formats are supported?

Use `--format json`, `jsonl`, `csv` or `table`. When you save a file with `--out`, its extension determines the format unless you specify one.

## Complete options API program {#complete-options-program}

<<< @/../examples/bybit-options-api.ts

## Where to go next {#next-steps}

- [Read Bybit futures and perpetual contracts](/guides/bybit-futures-api)
- [Stream Bybit market data over WebSocket](https://docs.siebly.com/bybit/guides/websockets.html)
- [Configure Bybit API authentication](/guides/authentication)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
- [Compare crypto options across exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-options-api.html)
