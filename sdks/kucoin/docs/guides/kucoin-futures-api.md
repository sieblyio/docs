---
title: "KuCoin Futures API in Node.js and TypeScript: contracts, orders and positions"
titleTemplate: ":title | Siebly Docs"
description: "Use the KuCoin Futures API with the kucoin-api TypeScript SDK to list perpetual and delivery contracts, calculate contract sizes, place futures orders and track positions."
faq:
  - q: "How do I connect to the KuCoin Futures API in Node.js?"
    a: "Install kucoin-api and create a FuturesClient. KuCoin Futures uses different symbols from Spot: Bitcoin against USDT is XBTUSDTM on Futures and BTC-USDT on Spot."
  - q: "How do I calculate KuCoin futures order size?"
    a: "KuCoin Futures orders use a number of contracts. For a linear contract, divide the quantity of the underlying asset by the contract multiplier. For an inverse contract, divide the order value by the absolute value of the multiplier."
  - q: "Does the KuCoin Futures API require an API key?"
    a: "Public contract data and order books do not require an API key. Balances, positions and orders require an API key, secret and passphrase. Use a strict IP whitelist and the minimum permissions needed."
---

# KuCoin Futures API in Node.js and TypeScript

Use the open-source [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) SDK from [Siebly](https://siebly.io) to build a KuCoin futures application in TypeScript or JavaScript. The `FuturesClient` client connects to the KuCoin Futures API. The complete program below discovers linear, inverse and delivery contracts, converts quantities into contracts, previews and places orders, closes positions and exports account history.

## KuCoin Futures symbols and contracts {#contracts}

| Symbol | Contract | Settlement |
| --- | --- | --- |
| `XBTUSDTM` | Bitcoin linear perpetual | USDT |
| `XBTUSDCM` | Bitcoin linear perpetual | USDC |
| `XBTUSDM` | Bitcoin inverse perpetual | BTC (called `XBT` by KuCoin) |
| `XBTMH27` | Bitcoin inverse delivery contract | BTC (called `XBT` by KuCoin) |

KuCoin futures orders specify `size` as a number of contracts, unlike Spot orders, which specify a quantity of the base asset. Read each contract's `multiplier`, `tickSize` and `lotSize` from the API. An inverse contract can return a negative `multiplier`; its absolute value is the size of one contract in the quote currency.

| Task | `FuturesClient` method |
| --- | --- |
| Discover contracts and trading rules | `getSymbols()`, `getSymbol()` |
| Read order books and estimate execution | `getPartOrderBookLevel2Depth100()` |
| Download funding rate history | `getFundingRates()` |
| Place limit, market and stop orders | `submitOrder()` |
| Attach take profit and stop loss | `submitSLTPOrder()` |
| Place several limit orders | `submitMultipleOrders()` |
| Read and close positions | `getPositions()`, `submitOrder()` with `reduceOnly` |
| Read orders, fills and balances | `getOrders()`, `getFills()`, `getBalance()` |

This guide uses the Classic KuCoin Futures API. For Unified Trading Account requests, use `UnifiedAPIClient` as described in the [API reference](/reference).

## Install the KuCoin SDK {#install}

Use Node.js 22 or later.

```sh
mkdir kucoin-futures
cd kucoin-futures
npm init -y
npm pkg set type=module
npm install kucoin-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `kucoin-futures-api.ts`, then compile it:

```sh
npx tsc --strict --target es2022 --module nodenext --skipLibCheck --types node --outDir dist kucoin-futures-api.ts
node dist/kucoin-futures-api.js --help
```

## List KuCoin perpetual and delivery futures {#markets}

```sh
# List the largest contracts by open interest value
node dist/kucoin-futures-api.js contracts --limit 20

# Compare Bitcoin contracts
node dist/kucoin-futures-api.js contracts --base BTC --format csv

# Export inverse contracts sorted by basis
node dist/kucoin-futures-api.js contracts --kind inverse --sort basis --out inverse.csv

# List delivery contracts by expiry
node dist/kucoin-futures-api.js contracts --kind delivery --sort expiry --limit 100
```

`--kind` accepts `perpetual`, `delivery`, `linear` or `inverse`. Filter by settlement currency with `--settle USDT`, `--settle USDC` or `--settle XBT`. The program converts `BTC` filters to KuCoin's `XBT` currency code.

`basisPercent` is the difference between the mark price and the index price, divided by the index price. `openInterest` is measured in contracts, and `openInterestValue` converts it to the quote currency using the contract multiplier. Unavailable values, such as funding on delivery contracts, are `null`.

## Read order book depth and funding rates {#details}

```sh
node dist/kucoin-futures-api.js details --symbol XBTUSDTM --contracts 100
node dist/kucoin-futures-api.js details --symbol XBTUSDM --contracts 1000 --out inverse-details.json
node dist/kucoin-futures-api.js funding --symbol XBTUSDTM --days 60 --limit 150 --out funding.csv
```

The `details` command walks up to 100 order book levels on each side to estimate the average price of a buy or sell. If `complete` is `false`, the available snapshot does not contain enough liquidity for the whole order.

Funding rates are fractions: `0.0001` is 0.01%. Each history request returns at most 100 records. The program pages backwards by setting `to` to one millisecond before the oldest returned timestamp, then removes duplicate timestamps and returns the newest records up to `--limit` in chronological order.

## Calculate contract sizes and place KuCoin futures orders {#orders}

The default symbol is `XBTUSDTM`. Specify the order size in one of three ways:

- `--contracts`: the number of contracts.
- `--quantity`: the quantity of the underlying asset, such as `0.01` Bitcoin.
- `--value`: the order value in the quote currency, such as `100` USDT.

```sh
# Preview a post-only limit order for 0.01 Bitcoin
node dist/kucoin-futures-api.js order --symbol XBTUSDTM --side buy \
  --price 48000 --quantity 0.01 --leverage 2 --margin cross --post-only

# Preview an inverse order worth 100 USD
node dist/kucoin-futures-api.js order --symbol XBTUSDM --side sell \
  --type market --value 100 --margin isolated

# Preview a limit order with attached take profit and stop loss
node dist/kucoin-futures-api.js order --symbol XBTUSDTM --side buy \
  --price 48000 --contracts 10 --take-profit 50000 --stop-loss 47000

# Preview a reduce-only stop order triggered by the mark price
node dist/kucoin-futures-api.js order --symbol XBTUSDTM --side sell \
  --type market --contracts 10 --stop down --stop-price 47000 --reduce-only
```

The program rounds the number of contracts down to a whole lot. It rounds buy prices down and sell prices up to the contract's price increment. The initial margin shown in the preview is an estimate based on the contract value and leverage.

Order, batch, cancellation and close commands only print a preview unless you add `--execute`. Adding `--validate` to an `order` command sends the request to KuCoin's order test endpoint, which checks the authenticated request without creating an order. Attached take profit and stop loss orders are sent through a separate endpoint, so check the underlying order parameters without those triggers when using `--validate`.

Create an API key with a strict IP whitelist and the minimum permissions needed. Use a read-only key for account reports, allow futures trading only for keys that send orders, and do not grant withdrawal permissions. Store the credentials on your server:

```sh
# .env
KUCOIN_API_KEY=your-api-key
KUCOIN_API_SECRET=your-api-secret
KUCOIN_API_PASSPHRASE=your-api-passphrase
```

Keep `.env` out of version control. Before sending an order, the program checks that `--margin` matches the contract's current margin mode and that `--position-side` matches the account's position mode. In hedge mode, use `--position-side long` or `--position-side short`. The program does not change these account settings.

```sh
node --env-file=.env dist/kucoin-futures-api.js order --symbol XBTUSDTM \
  --side buy --price 48000 --contracts 1 --validate

node --env-file=.env dist/kucoin-futures-api.js order --symbol XBTUSDTM \
  --side buy --price 48000 --contracts 1 --client-id kucoin-entry-001 --execute
```

An accepted order is not necessarily filled. Save the client order ID before sending the request, and check the order if the connection fails. The program never automatically repeats an order or cancellation.

## Place several futures orders and cancel an order {#batch}

Save up to 20 orders in `orders.json`:

```json
[
  {"symbol": "XBTUSDTM", "side": "buy", "price": "48000", "contracts": "2", "postOnly": true},
  {"symbol": "XBTUSDM", "side": "sell", "price": "49000", "value": "100"}
]
```

```sh
node dist/kucoin-futures-api.js batch --input orders.json
node --env-file=.env dist/kucoin-futures-api.js status --client-id kucoin-entry-001
node --env-file=.env dist/kucoin-futures-api.js cancel --symbol XBTUSDTM --client-id kucoin-entry-001
```

Add `--execute` to send the batch or cancellation. The program validates every order in a batch before sending any of them, and shows the result for each order because KuCoin can accept some orders and reject others.

## Read balances, positions, orders and fills {#account}

```sh
node --env-file=.env dist/kucoin-futures-api.js account
node --env-file=.env dist/kucoin-futures-api.js account --out positions.csv
node --env-file=.env dist/kucoin-futures-api.js orders --status active
node --env-file=.env dist/kucoin-futures-api.js orders --status stop --symbol XBTUSDTM
node --env-file=.env dist/kucoin-futures-api.js orders --status done --days 7 --out completed.csv
node --env-file=.env dist/kucoin-futures-api.js fills --symbol XBTUSDTM --days 7 --out fills.csv
node --env-file=.env dist/kucoin-futures-api.js risk --symbol XBTUSDTM
node --env-file=.env dist/kucoin-futures-api.js account-funding --symbol XBTUSDTM --days 30 --out account-funding.csv
```

Closed-order and fill queries cover up to seven days. Paginated account commands follow each page, up to 20 pages per query. CSV exports can be opened in a spreadsheet. The program refuses to overwrite an existing export.

To preview a reduce-only order that closes an entire position:

```sh
node --env-file=.env dist/kucoin-futures-api.js close --symbol XBTUSDTM

# Close part of the long position in hedge mode with a limit order
node --env-file=.env dist/kucoin-futures-api.js close --symbol XBTUSDTM \
  --position-side long --contracts 2 --type limit --price 50000
```

Add `--execute` to send the closing order. Review existing open orders as well, because another order can change the position after the preview.

## Monitor KuCoin futures and run a local dashboard {#dashboard}

```sh
node dist/kucoin-futures-api.js watch --symbols XBTUSDTM,XBTUSDM,ETHUSDTM \
  --count 10 --interval 10 --out snapshots.jsonl

node dist/kucoin-futures-api.js serve --limit 50 --port 8787
```

The `watch` command writes one JSON record per contract and shows the change in open interest since the previous snapshot. The `serve` command starts a dashboard at `http://127.0.0.1:8787`, where you can search contracts and select one for details. The JSON API is available at `/api/contracts` and `/api/contract?symbol=XBTUSDTM`. The server listens only on `127.0.0.1` and does not expose account data.

For continuous updates, use the [KuCoin WebSocket guide](/guides/websockets) and [private account streams](/guides/private-streams). See [production usage](/guides/production) when polling several contracts.

## Complete KuCoin futures program {#complete-program}

<<< @/../examples/kucoin-futures-api.ts

## Frequently asked questions

### How do I connect to the KuCoin Futures API in Node.js?

Install `kucoin-api` and create a `FuturesClient`. Pass your API key, secret and passphrase only when you need account data or trading.

### Why does KuCoin use XBTUSDTM instead of BTCUSDT?

KuCoin uses `XBT` as its currency code for Bitcoin in many futures instruments. Look up the contract with `getSymbols()` rather than constructing its symbol from a Spot pair.

### How do I avoid placing a larger futures order than intended?

Read the contract multiplier and calculate the number of contracts before sending an order. Run the `order` command without `--execute` to inspect the converted size, rounded price and estimated margin.

### How do I get KuCoin futures funding rate history?

Call `getFundingRates()` with the symbol and millisecond `from` and `to` values, or run the `funding` command to paginate and export the results.

## Related guides

- [KuCoin market data API](/guides/market-data)
- [KuCoin Spot API orders](/guides/orders)
- [Binance Futures API](https://docs.siebly.com/binance/guides/futures-api.html)
- [Bybit Futures API](https://docs.siebly.com/bybit/guides/bybit-futures-api.html)
- [OKX Futures API](https://docs.siebly.com/okx/guides/okx-futures-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Learn more about Siebly](https://siebly.com)

## KuCoin Funding Rate API guide {#kucoin-funding-rate-api}

To read current and historical KuCoin funding rates and estimate funding payments, see the [KuCoin Funding Rate API guide](/guides/kucoin-funding-rate-api).

## KuCoin Positions API guide {#kucoin-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [KuCoin Positions API guide](/guides/kucoin-positions-api).
