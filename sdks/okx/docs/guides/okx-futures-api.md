---
title: "OKX Futures API in Node.js and TypeScript: futures and perpetual swaps"
titleTemplate: ":title | Siebly Docs"
description: "Use the OKX Futures API with the okx-api TypeScript SDK to read perpetual swaps and futures, compare basis, convert contract sizes, download funding and check positions."
faq:
  - q: "How do I connect to the OKX Futures API in Node.js?"
    a: "Install okx-api and create a RestClient. Use instType SWAP for perpetual swaps and instType FUTURES for futures contracts."
  - q: "Does the OKX Futures API require an API key?"
    a: "Public instruments, prices, funding and open interest do not require credentials. Reading account positions requires an API key, secret and passphrase. Use a strict IP whitelist and the minimum permissions needed."
  - q: "What is the difference between SWAP and FUTURES on OKX?"
    a: "SWAP identifies perpetual swaps. FUTURES identifies futures contracts, most of which settle on an expiry date."
---

# OKX Futures API in Node.js and TypeScript

Use the open-source [`okx-api`](https://www.npmjs.com/package/okx-api) SDK from [Siebly](https://siebly.com) to work with OKX futures and perpetual swaps in TypeScript or JavaScript. The complete program below lists contracts, builds a futures term structure, converts contract quantities, downloads funding history, exports data and reads account positions.

## Choose perpetual swaps or futures {#products}

| Instrument type | Example | Description |
| --- | --- | --- |
| `SWAP` | `BTC-USDT-SWAP` | Perpetual swap settled in USDT |
| `SWAP` | `BTC-USD-SWAP` | Inverse perpetual swap settled in BTC |
| `FUTURES` | `BTC-USD-270129` | Futures contract with an expiry date |

OKX expresses derivatives order sizes in contracts. The instrument's `ctVal` and `ctMult` fields define the value of one contract, and `ctType` tells you whether the contract is linear or inverse. Some instruments returned under `FUTURES` are X-Perp contracts, identified by `ruleType` equal to `xperp`; these can have funding payments.

| Task | `RestClient` method |
| --- | --- |
| Discover instruments and contract values | `getInstruments()` |
| Read last prices | `getTickers()` |
| Read mark prices and index prices | `getMarkPrice()`, `getIndexTickers()` |
| Read current and historical funding | `getFundingRate()`, `getFundingRateHistory()` |
| Read open interest and its history | `getOpenInterest()`, `getOpenInterestHistory()` |
| Read position tiers | `getPositionTiers()` |
| Read account positions | `getPositions()` |

## Install the OKX SDK {#install}

Use Node.js 24 or later.

```sh
mkdir okx-futures
cd okx-futures
npm init -y
npm pkg set type=module
npm install okx-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `okx-futures-api.ts`, then compile it:

```sh
npx tsc --strict --target es2022 --module nodenext --skipLibCheck --types node --outDir dist okx-futures-api.ts
node dist/okx-futures-api.js --help
```

## List OKX futures and perpetual swaps {#markets}

```sh
# List contracts with the largest open interest in USD
node dist/okx-futures-api.js markets --limit 20

# Export inverse perpetual swaps
node dist/okx-futures-api.js markets --type SWAP --contract inverse --limit 100 --out inverse.csv

# List ETH futures by expiry
node dist/okx-futures-api.js markets --type FUTURES --base ETH --sort expiry
```

The program joins instruments, tickers, mark prices, index prices and open interest. Index prices come from the underlying index named in the instrument's `uly` field. Open interest in USD lets you compare contracts with different contract sizes.

## Read the OKX futures term structure {#term-structure}

```sh
node dist/okx-futures-api.js term --base BTC --contract inverse --out btc-term.csv
```

The `term` command groups contracts by underlying index and lists perpetual swaps before dated futures. `basisPercent` compares each contract's mark price with its index price. For dated futures with at least one day remaining, `annualisedBasisPercent` scales that difference to 365 days using simple scaling. It is unset for perpetual and X-Perp contracts.

## Convert OKX contracts to coin and notional value {#convert}

```sh
node dist/okx-futures-api.js convert --instrument BTC-USDT-SWAP --contracts 10
node dist/okx-futures-api.js convert --instrument BTC-USD-SWAP --contracts 100
```

The program multiplies the number of contracts by the contract value and contract multiplier:

- For a linear contract, the result is an amount of the underlying coin. Multiplying by the mark price gives the notional value.
- For an inverse contract, the result is a value in the contract value currency, usually USD. Dividing by the mark price gives the amount of coin.

The output also checks the minimum size and lot size. The calculation uses the current mark price and is informational; this program does not submit orders.

## Download funding rates and read contract details {#funding}

```sh
node dist/okx-futures-api.js funding --instrument BTC-USDT-SWAP --limit 500 --out funding.csv
node dist/okx-futures-api.js details --instrument BTC-USDT-SWAP --limit 10 --out details.json
```

Funding history moves backwards using the OKX `after` cursor and returns the collected records from oldest to newest. The export includes both `fundingRate` and `realisedRate`, taken from the exchange's `realizedRate` field. Rates are fractions: `0.0001` is 0.01%.

The `details` command also returns open interest history and cross-margin position tiers. Dated delivery contracts without funding return empty funding fields.

## Run a local OKX futures dashboard {#dashboard}

```sh
node dist/okx-futures-api.js serve --base BTC --limit 50 --port 8788
```

Open `http://127.0.0.1:8788`. Select a contract to load its details. Local applications can read `/api/markets` and `/api/contract?instrument=BTC-USDT-SWAP`. The server listens only on `127.0.0.1`, caches market lists for 15 seconds and does not expose account data.

## Read OKX futures positions {#account}

Create a read-only API key with a strict IP whitelist and the minimum permissions needed. Store `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE` in a server-side `.env` file, and keep that file out of version control.

```sh
node --env-file=.env dist/okx-futures-api.js account
node --env-file=.env dist/okx-futures-api.js account --type SWAP --demo
```

A `net` position is positive for long and negative for short. In long/short mode, `side` identifies each position separately. Use [private account streams](/guides/private-streams) to receive ongoing updates.

## Demo trading, WebSockets and orders

Add `--demo` to use OKX demo trading. Demo mode needs separate demo credentials for account requests. The program uses the global service; for a regional account, set the SDK's `market` option on both clients as described in [configuration](/guides/configuration).

For live prices, use the [OKX WebSocket guide](/guides/websockets) with the relevant instrument ID. To submit orders, see [order management](/guides/orders) and [WebSocket API requests](/guides/websocket-api). If an order request times out, reconcile the order before retrying.

## Complete OKX futures program {#complete-program}

<<< @/../examples/okx-futures-api.ts

## Frequently asked questions

### How do I connect to the OKX Futures API in Node.js?

Install `okx-api` and create a `RestClient`. Use `instType: 'SWAP'` for perpetual swaps and `instType: 'FUTURES'` for futures contracts.

### Does the OKX Futures API require an API key?

Public instruments, prices, funding and open interest do not require credentials. Reading account positions requires an API key, secret and passphrase. Use a strict IP whitelist and the minimum permissions needed.

### How do I know how much one OKX contract is worth?

Read `ctVal`, `ctMult`, `ctType` and `ctValCcy` from `getInstruments()`, or run the `convert` command.

### Can the same SDK read OKX Spot data?

Yes. See the [OKX market data guide](/guides/market-data). Find the other Siebly exchange SDKs at [siebly.io](https://siebly.io).

## Futures guides for other exchanges

- [Binance Futures API](https://docs.siebly.com/binance/guides/futures-api.html)
- [Bybit Futures API](https://docs.siebly.com/bybit/guides/bybit-futures-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## OKX Funding Rate API guide {#okx-funding-rate-api}

To read current and historical OKX funding rates and estimate funding payments, see the [OKX Funding Rate API guide](/guides/okx-funding-rate-api).

## OKX Positions API guide {#okx-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [OKX Positions API guide](/guides/okx-positions-api).
