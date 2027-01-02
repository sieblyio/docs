---
title: "Hyperliquid Prediction Markets API in TypeScript and Node.js (HIP-4)"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to read HIP-4 prediction markets and outcome prices, stream order books, export holdings and settlements, and preview orders."
---

# Hyperliquid Prediction Markets API in TypeScript and Node.js {#hyperliquid-prediction-markets-api}

Build a Node.js application for Hyperliquid prediction markets with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK. The complete program discovers HIP-4 outcome markets, reads prices and order books, groups related outcomes into questions, exports account holdings and settlements, streams live updates and previews orders.

HIP-4 outcomes are fully collateralised contracts that settle between 0 and 1. Each outcome has two sides, usually Yes and No. They do not use leverage or have liquidations. A price of 0.65 for Yes means that one Yes token currently trades for 0.65 of the market's quote token. On settlement, Yes converts to `settleFraction` quote tokens and No converts to `1 - settleFraction`. Reading markets, prices and public account addresses requires no API key or private key.

## Install and list Hyperliquid prediction markets {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-prediction-markets-program) as `hyperliquid-prediction-markets-api.mts`, then run:

```sh
node hyperliquid-prediction-markets-api.mts list --limit 20 --format table
node hyperliquid-prediction-markets-api.mts list --search BTC --format csv --out exports/btc-markets.csv
node hyperliquid-prediction-markets-api.mts list --venue out --sort probability --limit 30
```

`list` combines `getOutcomeMetadata()` and `getAllMids()`. Search matches market names, descriptions and the descriptions of parent questions. Add `--testnet` to any command to use Hyperliquid Testnet. Market identifiers differ between the two networks, and markets disappear from active metadata after settlement.

Outcome metadata uses two other identifiers besides the price and order book coin:

| Identifier | Calculation | Used for |
| --- | --- | --- |
| Coin `#14880` | `#` + `10 * outcome + side` | Prices, order books, candles, trades and orders |
| Token `+14880` | `+` + `10 * outcome + side` | Balances returned by `getSpotBalances()` |
| Asset ID `100014880` | `100000000` + `10 * outcome + side` | Signed orders and cancellations |

Side `0` is the first side and side `1` is the second. Pass the coin to the SDK and it resolves the asset ID for you. Run `node hyperliquid-prediction-markets-api.mts details --outcome 1488` to see all three identifiers and the full market description. Replace example outcome IDs with current IDs from `list`.

## Read multi-outcome questions {#questions}

```sh
node hyperliquid-prediction-markets-api.mts questions --search NBA --format table
node hyperliquid-prediction-markets-api.mts questions --question 430 --format table
node hyperliquid-prediction-markets-api.mts deployers --format table
```

A question groups mutually exclusive outcomes and includes a fallback outcome for cases that match none of the named results. `questions` adds up the Yes prices of the named and fallback outcomes. Midpoints can come from thin order books, so the sum is not necessarily 1. Compare the settled outcome IDs with the active list to see which parts of a question have already resolved.

## Read prediction market order books and estimate execution {#order-book}

```sh
node hyperliquid-prediction-markets-api.mts book --outcome 1488 --depth 10 --format table
node hyperliquid-prediction-markets-api.mts book --outcome 1488 --side 1 --out exports/no-book.csv
node hyperliquid-prediction-markets-api.mts estimate --outcome 1488 --direction buy --size 500
node hyperliquid-prediction-markets-api.mts compare --search BTC --limit 10 --format table
```

The Yes and No order books share liquidity. Buying Yes at price `p` corresponds to selling the opposite side at `1 - p`; the `oppositePrice` column shows that complementary price. `estimate` walks the asks for a buy or the bids for a sell and reports the average price, the worst price reached and any size that the returned order book cannot fill.

`compare` reads the order book and the latest 24 hours of hourly candles for each selected market. It reports the bid, ask, spread, visible depth and trading volume. Keep `--limit` small when comparing many markets because each market needs two requests.

## Download prediction market prices and trades {#history}

```sh
node hyperliquid-prediction-markets-api.mts candles --outcome 1488 --interval 15m --days 2 --out exports/candles.csv
node hyperliquid-prediction-markets-api.mts trades --outcome 1488 --format json
```


## Get Hyperliquid prediction market settlements {#settlement}

```sh
node hyperliquid-prediction-markets-api.mts settlement --outcome 0,1,1488 --format table
```

`getSettledOutcome()` returns the settlement fraction and details. The program calculates the payout per token for both sides. Active outcomes are reported as `active`.

## Read account holdings, open orders and fills {#account}

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_ACCOUNT_ADDRESS
node hyperliquid-prediction-markets-api.mts holdings --format table
node hyperliquid-prediction-markets-api.mts orders --format table
node hyperliquid-prediction-markets-api.mts fills --days 1 --out exports/fills.csv
```

`holdings` selects outcome tokens from spot balances and values them at the current midpoint. For holdings of a settled outcome, it uses the settlement payout. `mergeable` is the quantity of matching Yes and No tokens that are not held by open orders. Compare values only within the same quote token, because different markets can use different quote tokens.

`fills` pages through the account's fills and keeps outcome trades. Hyperliquid makes only the 10,000 most recent fills available to this request. If pagination reaches its limit, the program writes the collected rows and exits with an error; request a shorter period with `--days`.

## Stream Hyperliquid prediction markets over WebSocket {#stream}

```sh
node hyperliquid-prediction-markets-api.mts watch --outcome 1488,1489 --seconds 60 --threshold 0.005 --out exports/updates.jsonl
```

Watch up to 20 outcomes with one WebSocket client. The stream writes JSON Lines for order book changes and for outcomes that are created or settled. `--threshold` is the minimum absolute change in midpoint between recorded book updates. If `--user` or `HYPERLIQUID_ACCOUNT_ADDRESS` is set, the program also records that account's fills in the watched markets. The SDK reconnects automatically.

## Run a local prediction markets dashboard {#dashboard}

```sh
node hyperliquid-prediction-markets-api.mts serve --port 3000 --outcome 1488
```

Open `http://127.0.0.1:3000` to filter markets and download CSV files. The read-only server listens only on localhost. It provides `/api/markets` and `/api/questions`, plus `/api/book`, `/api/candles` and `/api/settlement` when you pass `--outcome`. Setting an account address adds `/api/holdings` and `/api/orders`. Add `?format=csv` to a JSON path to download CSV. Responses are cached for 15 seconds.

## Place and cancel prediction market orders {#orders}

```sh
node hyperliquid-prediction-markets-api.mts order --outcome 1488 --side 0 --direction buy --price 0.10 --size 100 --tif ALO
node hyperliquid-prediction-markets-api.mts cancel --outcome 1488
node hyperliquid-prediction-markets-api.mts convert --outcome 1488 --action split --amount 10
node hyperliquid-prediction-markets-api.mts convert --outcome 1488 --action merge --amount 10
```

These commands print a preview by default. The price must be between 0 and 1, and the size must be a whole number of outcome tokens. Choose `GTC`, `IOC` or post-only `ALO`. The default maximum value is 100 quote tokens; change it with `--max-value`. If an account address is available, the preview also checks the available balance.

`split` converts the quote token into equal quantities of both sides. `merge` converts equal quantities of both sides back into the quote token.

To submit a reviewed request, add `--send`. Orders and cancellations read `HYPERLIQUID_API_WALLET_KEY`; splits and merges read `HYPERLIQUID_OWNER_PRIVATE_KEY`. Use an API wallet with only the minimum permissions needed, store keys in a secrets manager and restrict access to servers holding keys with strict IP whitelists. The program checks each order result, because an accepted HTTP request can still contain a rejected order. If a request times out, check open orders and fills before sending it again.

## Export formats {#exports}

Add `--format json`, `--format jsonl`, `--format csv` or `--format table` to report commands. `--out` saves a report and infers the format from `.csv`, `.json` or `.jsonl`. The program does not overwrite an existing file. CSV exports prefix text that a spreadsheet could interpret as a formula, including token names that begin with `+`.

## Frequently asked questions {#faq}

### Does Hyperliquid have a prediction markets API?

Yes. `getOutcomeMetadata()` lists active HIP-4 outcomes and questions, and the standard Hyperliquid market data methods accept outcome coin names. See [Siebly](https://siebly.io/) for the Hyperliquid SDK and its other features.

### Do I need an API key to get Hyperliquid prediction market prices?

No. Outcome metadata, prices, order books, candles, settlements and account balances are public. You need a signing key only to send an order, cancellation, split or merge.

### What is the difference between HIP-3 and HIP-4?

HIP-3 lets builders deploy perpetual markets; see the [Hyperliquid HIP-3 API guide](/guides/hyperliquid-hip3-api). HIP-4 adds fully collateralised outcome markets that settle within a fixed range.

## Complete prediction markets API program {#complete-prediction-markets-program}

<<< @/../examples/hyperliquid-prediction-markets-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid Spot markets](/guides/hyperliquid-spot-api)
- [Stream Hyperliquid market and account data](https://docs.siebly.com/hyperliquid/guides/websockets.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
