---
title: "Bybit Futures API in Node.js and TypeScript: linear, inverse and perpetual contracts"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit Futures API with the bybit-api TypeScript SDK to list linear and inverse contracts, read funding and open interest, export data and check positions."
faq:
  - q: "How do I connect to the Bybit Futures API in Node.js?"
    a: "Install bybit-api and create a RestClientV5 client. Pass category linear for USDT and USDC contracts or category inverse for inverse contracts."
  - q: "Does the Bybit Futures API require an API key?"
    a: "No API key is needed for public contracts, prices, funding rates, open interest and risk limits. Account positions require an API key. Use a strict IP whitelist and the minimum permissions needed."
  - q: "What is the difference between linear and inverse contracts on Bybit?"
    a: "Linear contracts are settled in a stablecoin such as USDT or USDC. Inverse contracts are priced in USD and settled in the underlying cryptocurrency, such as BTC."
---

# Bybit Futures API in Node.js and TypeScript

Use the open-source [`bybit-api`](https://www.npmjs.com/package/bybit-api) SDK from [Siebly](https://siebly.io) to build a Bybit futures application in TypeScript or JavaScript. The same `RestClientV5` client reads Bybit V5 perpetual and delivery contracts. The complete program below discovers contracts, calculates the basis between mark and index prices, downloads funding history, exports CSV or JSON, serves a local dashboard and reads account positions.

## Choose linear or inverse contracts {#products}

| Category | Examples | Settlement | Contract types |
| --- | --- | --- | --- |
| `linear` | `BTCUSDT`, `BTCPERP`, `BTCUSDT-26MAR27` | USDT or USDC | Perpetual and delivery |
| `inverse` | `BTCUSD`, `BTCUSDM27` | Underlying cryptocurrency | Perpetual and delivery |

A perpetual contract has no expiry and exchanges funding payments between long and short positions. A delivery contract expires at its delivery time. Read the instrument list instead of constructing symbols yourself, and check the contract's price and quantity filters before submitting an order.

| Task | `RestClientV5` method |
| --- | --- |
| Discover contracts and trading rules | `getInstrumentsInfo()` |
| Read last, mark and index prices | `getTickers()` |
| Download funding rate history | `getFundingRateHistory()` |
| Read open interest history | `getOpenInterest()` |
| Read risk limits | `getRiskLimit()` |
| Read long and short account ratios | `getLongShortRatio()` |
| Read account positions | `getPositionInfo()` |

## Install the Bybit SDK {#install}

Use Node.js 24 or later.

```sh
mkdir bybit-futures
cd bybit-futures
npm init -y
npm pkg set type=module
npm install bybit-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `bybit-futures-api.ts`, then compile it:

```sh
npx tsc --strict --target es2022 --module nodenext --skipLibCheck --types node --outDir dist bybit-futures-api.ts
node dist/bybit-futures-api.js --help
```

## List and filter Bybit futures and perpetual contracts {#markets}

```sh
# List the largest linear contracts by 24-hour turnover
node dist/bybit-futures-api.js markets --category linear --limit 20

# Compare BTC perpetual and inverse contracts
node dist/bybit-futures-api.js markets --base BTC --sort basis

# List delivery contracts by expiry and export them
node dist/bybit-futures-api.js markets --type delivery --sort expiry --limit 100 --out delivery.csv
```

The program follows `nextPageCursor` through the instrument list and joins each trading contract to its ticker. Missing values are stored as `null`, distinct from a value of zero.

`basisPercent` is the difference between the mark price and the index price, divided by the index price. Funding rates are fractions: `0.0001` is 0.01%. Check `fundingIntervalMinutes` because contracts can use different funding intervals. Turnover, open interest and open interest values use different units across currencies, so filter by category when comparing them.

## Read funding rates, open interest and risk limits {#details}

```sh
node dist/bybit-futures-api.js details --category linear --symbol BTCUSDT --limit 10
node dist/bybit-futures-api.js details --category inverse --symbol BTCUSD --limit 10 --out btcusd.json
```


Download up to 2,000 funding records, ordered from oldest to newest:

```sh
node dist/bybit-futures-api.js funding --symbol BTCUSDT --limit 500 --out funding.csv
node dist/bybit-futures-api.js funding --category inverse --symbol BTCUSD --limit 500 --out inverse-funding.json
```

Each funding request returns at most 200 records. The program sets the next request's `endTime` to one millisecond before the oldest returned timestamp and removes duplicate timestamps.

## Run a local Bybit futures dashboard {#dashboard}

```sh
node dist/bybit-futures-api.js serve --base BTC --sort expiry --limit 50 --port 8787
```

Open `http://127.0.0.1:8787` to search contracts and select one for details. The JSON API is available at `/api/markets` and `/api/contract?category=linear&symbol=BTCUSDT`. The server listens only on `127.0.0.1`, caches market lists for 15 seconds and does not expose account data.

## Read Bybit futures positions {#account}

Create a read-only API key with a strict IP whitelist and the minimum permissions needed. Store the key in environment variables on your server. Use separate credentials for Testnet.

```sh
node --env-file=.env dist/bybit-futures-api.js account
node --env-file=.env dist/bybit-futures-api.js account --category inverse --testnet
```

Put `BYBIT_API_KEY` and `BYBIT_API_SECRET` in the `.env` file and keep that file out of version control. The command discovers the settlement currencies of linear contracts, queries each one and follows pagination. Hedge mode can return separate long and short positions for the same symbol; `positionIndex` distinguishes them. See [authentication](/guides/authentication) and [private account streams](/guides/private-streams) to receive ongoing position updates.

## Testnet, WebSockets and orders

Use the [Bybit order manager](/guides/orders#bybit-order-manager) to place linear futures orders, attach stop-loss and take-profit levels, set trailing stops and close positions on Testnet.

Add `--testnet` to any command to use Bybit Testnet. For continuous updates, subscribe with `WebsocketClient.subscribeV5()` using the `linear` or `inverse` category. Merge ticker delta updates into the initial snapshot, as described in the [Bybit WebSocket guide](/guides/websockets).

To place or cancel orders, follow [order management](/guides/orders) and [WebSocket API requests](/guides/websocket-api). If a request times out, check the order and your positions before sending it again. See [rate limits and production usage](/guides/production) when polling several contracts.

## Complete Bybit futures program {#complete-program}

<<< @/../examples/bybit-futures-api.ts

## Frequently asked questions

### How do I connect to the Bybit Futures API in Node.js?

Install `bybit-api` and create a `RestClientV5` client. Pass `category: 'linear'` for USDT and USDC contracts or `category: 'inverse'` for inverse contracts.

### Does the Bybit Futures API require an API key?

No API key is needed for public contracts, prices, funding rates, open interest and risk limits. Account positions require an API key. Use a strict IP whitelist and the minimum permissions needed.

### How do I get Bybit funding rate history?

Call `getFundingRateHistory()` with the category and symbol, or run the `funding` command above to paginate and export the results.

### Can I use the same SDK for Bybit Spot and options?

Yes. The [Bybit market data guide](/guides/market-data) covers Spot, linear, inverse and options data. Learn more about all Siebly SDKs at [siebly.com](https://siebly.com).

## Futures guides for other exchanges

- [Binance Futures API](https://docs.siebly.com/binance/guides/futures-api.html)
- [OKX Futures API](https://docs.siebly.com/okx/guides/okx-futures-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Bybit Funding Rate API guide {#bybit-funding-rate-api}

To read current and historical Bybit funding rates and estimate funding payments, see the [Bybit Funding Rate API guide](/guides/bybit-funding-rate-api).

## Bybit Positions API guide {#bybit-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Bybit Positions API guide](/guides/bybit-positions-api).
