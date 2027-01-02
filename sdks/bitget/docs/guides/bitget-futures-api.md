---
title: "Bitget Futures API in Node.js and TypeScript: USDT, USDC and coin-margined contracts"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bitget Futures API in TypeScript to read perpetual and delivery contracts, funding, leverage tiers, liquidations and positions, and place futures orders with the Siebly SDK."
---

# Bitget Futures API in Node.js and TypeScript {#bitget-futures-api}

Work with Bitget futures using the [`bitget-api`](https://www.npmjs.com/package/bitget-api) Bitget TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-futures-program) uses Bitget's Unified Trading Account (UTA) API to read contracts, funding, position tiers, long/short data and liquidations, stream live futures prices, and manage positions, leverage and orders.

## Install and list Bitget futures contracts {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Save the complete program as `bitget-futures-api.mts` and run:

```sh
node bitget-futures-api.mts markets --limit 10 --format table
node bitget-futures-api.mts markets --category USDC-FUTURES --sort funding --out exports/usdc-funding.csv
node bitget-futures-api.mts markets --category COIN-FUTURES --base BTC,ETH --format table
```

| Category | Default symbol | Description |
| --- | --- | --- |
| `USDT-FUTURES` | `BTCUSDT` | Futures margined in USDT |
| `USDC-FUTURES` | `BTCPERP` | Futures margined in USDC |
| `COIN-FUTURES` | `BTCUSD_CM` | Coin-margined futures |

Public market data requires no API key. Sort markets by `turnover`, `funding`, `open-interest`, `premium`, `change` or `symbol`. Filter with `--base` or `--symbols`.

The output combines `getInstruments()`, `getTickers()`, `getCurrentFundingRate()` and `getOpenInterest()`. Premium is the difference between mark price and index price. Annualised funding accounts for each contract's funding interval and assumes that the current rate remains unchanged.

## Read leverage and maintenance margin tiers {#details}

```sh
node bitget-futures-api.mts details --symbol BTCUSDT --format table
node bitget-futures-api.mts margin --symbol BTCUSDT --side long --quantity 0.1 --leverage 5 --stop-loss 47000
```

`details` returns the maximum leverage and maintenance margin rate for each position tier, together with the open interest limits returned by Bitget.

`margin` estimates the initial margin, maintenance margin, liquidation price, loss at a stop price and funding for one interval of a USDT or USDC futures position. Omit `--price` to use the current mark price. The liquidation estimate assumes isolated margin and excludes trading charges, funding and additional margin. Use the liquidation price reported for an actual position instead.

## Download Bitget funding rate history {#funding}

```sh
node bitget-futures-api.mts funding --symbols BTCUSDT,ETHUSDT --days 7 --notional 1000 --out exports/funding.csv
```

The program pages through funding history using Bitget's page numbers. Pass ISO dates with `--from` and `--to` for an exact range; the start is included and the end is excluded. With `--notional`, it estimates the payment for a long position of that constant value. Negative payments are paid by the long position; positive payments are received.

## Read long/short ratios and liquidations {#sentiment}

```sh
node bitget-futures-api.mts sentiment --symbol BTCUSDT --period 4h --out exports/sentiment.csv
node bitget-futures-api.mts liquidations --limit 100 --min-value 1000 --format table
node bitget-futures-api.mts liquidations --category COIN-FUTURES --symbol BTCUSD_CM --limit 20
```

`sentiment` joins long/short data, account long/short ratios and active buy and sell volume by timestamp. `liquidations` returns recent public liquidations for all contracts in the category, or for one `--symbol`. `side` is returned as Bitget reports it. For USDT and USDC contracts, `quoteValue` is price multiplied by amount.

## Stream Bitget futures prices {#stream}

```sh
node bitget-futures-api.mts stream --symbols BTCUSDT,ETHUSDT --seconds 300 --out exports/stream.jsonl
```

The WebSocket program writes JSON Lines with the last, mark and index prices, funding rate and open interest. Stop after a number of updates with `--count`, or press Ctrl+C.

## Read Bitget futures positions and open orders {#positions}

```sh
node bitget-futures-api.mts positions --demo --format table
node bitget-futures-api.mts history --demo --days 7 --format table
node bitget-futures-api.mts orders --demo --format table
```

Set `BITGET_API_KEY`, `BITGET_API_SECRET` and `BITGET_API_PASSPHRASE`. With `--demo`, use `BITGET_DEMO_API_KEY`, `BITGET_DEMO_API_SECRET` and `BITGET_DEMO_API_PASSPHRASE`. Grant only the minimum permissions needed, restrict every API key with a strict IP whitelist and never enable withdrawals. Use a read-only key if you only need account data.

`positions` shows leverage, funding, distance to the reported liquidation price and auto-deleveraging rank when Bitget returns a matching rank. `history` reads closed positions, and `orders` lists open orders.

## Place futures orders with stop-loss and take-profit {#orders}

```sh
node bitget-futures-api.mts order --demo --symbol BTCUSDT --side buy --quantity 0.01 --price 40000 --stop-loss 39000 --take-profit 42000
node bitget-futures-api.mts cancel --demo --client-id YOUR_CLIENT_ORDER_ID
node bitget-futures-api.mts leverage --demo --symbol BTCUSDT --leverage 3
```

These commands show a preview. Add `--execute` to send the request. Without `--demo`, an executed command changes the production account.

Orders are post-only limit orders. The program checks quantity, price increments and minimum order value first. Use `--reduce-only` to reduce a position. In hedge mode, pass `--position-side long` or `--position-side short`. Stop-loss and take-profit orders trigger on the mark price and close with a market order.

If submitting an order fails, check open orders and order history for the printed client order ID before trying again.

## Run a local Bitget futures dashboard {#dashboard}

```sh
node bitget-futures-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/markets`, `/api/sentiment` and `/api/funding`. Add `?category=USDC-FUTURES`, `?base=ETH` to markets, or `?symbol=ETHUSDT` to sentiment and funding. Add `format=csv` to download CSV. Only public data is shown.

## Frequently asked questions {#faq}

### Does the Bitget Futures API need an API key?

No API key is needed for public contracts, prices, funding, position tiers or liquidations. Account data, orders and leverage changes require one.

### Can I use Bitget demo trading?

Yes. Add `--demo`. Demo and production accounts and market data are separate.

### Which SDK client does this guide use?

It uses `RestClientV3` and `WebsocketClientV3` for the Unified Trading Account. See the [market data guide](/guides/market-data) for Classic V2 alternatives.

## Complete futures API program {#complete-futures-program}

<<< @/../examples/bitget-futures-api.ts

## Where to go next {#next-steps}

- [Read Bitget market data and historical candles](/guides/market-data)
- [Stream Bitget WebSocket data](https://docs.siebly.com/bitget/guides/websockets.html)
- [Compare crypto futures across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## Bitget Funding Rate API guide {#bitget-funding-rate-api}

To read current and historical Bitget funding rates and estimate funding payments, see the [Bitget Funding Rate API guide](/guides/bitget-funding-rate-api).

## Bitget Positions API guide {#bitget-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Bitget Positions API guide](/guides/bitget-positions-api).
