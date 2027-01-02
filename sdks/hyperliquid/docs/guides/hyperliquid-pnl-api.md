---
title: "Hyperliquid PnL API in TypeScript: realised and unrealised profit and loss"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid PnL history for any public wallet in TypeScript. Break down closed profit and loss, funding and unrealised PnL by market, day and month, including HIP-3 markets."
---

# Hyperliquid PnL API in TypeScript {#hyperliquid-pnl-api}

Read a Hyperliquid account's profit and loss (PnL) with the [Siebly Hyperliquid SDK](https://siebly.io/). The [complete program](#complete-program) downloads fills and funding payments for a time range, groups them by perpetual market, UTC day and month, and lists the unrealised PnL of current positions. These are public account records, so you only need the account address.

## Install and export Hyperliquid PnL {#install}

Use Node.js 22 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-pnl-api.mts`. Set `HYPERLIQUID_ACCOUNT_ADDRESS` in a `.env` file to the main account, subaccount or vault address.

```sh
node --env-file=.env hyperliquid-pnl-api.mts summary --days 30
node --env-file=.env hyperliquid-pnl-api.mts markets --days 7 --coins BTC,ETH,HYPE
node --env-file=.env hyperliquid-pnl-api.mts daily --start 2026-12-01 --end 2026-12-08 --out exports/hyperliquid-pnl.csv
node --env-file=.env hyperliquid-pnl-api.mts monthly --days 90 --subaccounts --out exports/hyperliquid-pnl.json
```

The default period is the last 30 days. `--start` is included and `--end` is excluded; a range can cover up to 365 days. Use UTC dates or ISO timestamps with a time zone. Without `--out`, results print as a table, or as JSON with `--format json`. A `.csv` export contains the view selected by the command, and a `.json` export contains every view.

## Closed PnL, funding and unrealised PnL {#calculations}

| Field | Source |
| --- | --- |
| `closedPnl` | Sum of `closedPnl` on perpetual fills returned by `getUserFillsByTime()` |
| `funding` | Sum of `delta.usdc` from `getUserFundingHistory()`; positive values are funding received |
| `closedPnlAndFunding` | Closed PnL plus funding for the selected period |
| `tradedValue` | Fill price multiplied by fill size, added across buys and sells |
| `currentUnrealisedPnl` | Unrealised PnL of open positions, read by `getPerpAccountSummary()` when the report runs |

Current unrealised PnL is separate from the historical totals because it describes the position now, even when the selected period ended earlier. The historical totals do not deduct trading commissions, and Spot and outcome-market fills are excluded.

Deposits and withdrawals change account value without creating a fill or a funding payment. Adding closed PnL and funding therefore avoids counting those transfers as trading results.

## Include HIP-3 markets and subaccounts {#hip3}

```sh
node --env-file=.env hyperliquid-pnl-api.mts markets --dex all --days 30 --subaccounts
node --env-file=.env hyperliquid-pnl-api.mts summary --dex all --days 1 --testnet
```

By default, `--dex native` reads Hyperliquid's native perpetuals. Pass a HIP-3 DEX name or `--dex all` to include builder-deployed markets. HIP-3 markets can use different collateral tokens, so the program totals each collateral token separately.

`--subaccounts` adds a separate report for each subaccount found by `getSubAccounts()`. To find a market's DEX name, see the [Hyperliquid HIP-3 API guide](/guides/hyperliquid-hip3-api).

## Compare Hyperliquid portfolio history {#portfolio}

```sh
node --env-file=.env hyperliquid-pnl-api.mts portfolio
```

`getPortfolio()` returns Hyperliquid's own history for the last day, week, month and all time, with separate perpetual-only series. Each row shows the change between the first and last PnL samples. `largestPnlDecline` is the largest fall from an earlier peak in that PnL series.

These series are independent of the date, market and DEX filters. They can differ from the fill-based report because they cover the whole account and Hyperliquid samples them at its own intervals.

## Handle incomplete Hyperliquid PnL history {#pagination}

The program downloads up to 2,000 fills or 500 funding payments per request. When a page is full, it requests the next page starting at the last timestamp and removes duplicates. Hyperliquid makes only the 10,000 most recent fills available through `getUserFillsByTime()`. Save regular exports if you need a longer history; see the [crypto trade history API guide](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html).

If pagination stops early or current positions cannot be read, the program prints a warning and exits with status 2. Respect the [Hyperliquid rate limits](/guides/rate-limits) when collecting reports for many accounts.

## Run a local Hyperliquid PnL dashboard {#dashboard}

```sh
node --env-file=.env hyperliquid-pnl-api.mts serve --days 30 --port 3000
```

Open `http://127.0.0.1:3000` for a chart of cumulative closed PnL and funding, with tables and CSV downloads. The server listens only on localhost and caches each report for 60 seconds. Its JSON endpoint is `http://127.0.0.1:3000/api/pnl`.

## Frequently asked questions {#faq}

### How do I get Hyperliquid PnL from the API?

Call `getUserFillsByTime()` for closed PnL on individual fills, `getUserFundingHistory()` for funding payments and `getPerpAccountSummary()` for unrealised PnL on open positions.

### Do I need an API wallet to read Hyperliquid PnL?

No. Pass the main account address. If you pass an API wallet address, this program stops and tells you which main account owns it. If your application also signs orders or uses other exchange API keys, grant the minimum permissions required. Use a strict IP whitelist on exchanges that support IP restrictions, and keep exported account reports private.

### Why does my account value change differ from my PnL?

Account value also changes with deposits, withdrawals and transfers. Use the [Hyperliquid transfers API guide](/guides/hyperliquid-transfers-api) to export those ledger entries.

## Complete Hyperliquid PnL API program {#complete-program}

<<< @/../examples/hyperliquid-pnl-api.ts

## Related Hyperliquid PnL guides {#next-steps}

- [Read Hyperliquid positions and account balances](/guides/hyperliquid-positions-api)
- [Export Hyperliquid funding payments](/guides/hyperliquid-funding-rate-api)
- [Simulate orders with the crypto paper trading API](/guides/crypto-paper-trading-api)
- [Explore Hyperliquid APIs](https://siebly.com/)

## Hyperliquid Trade History API guide {#hyperliquid-trade-history-api}

To download, filter and archive the individual fills in a Hyperliquid account, see the [Hyperliquid Trade History API guide](/guides/hyperliquid-trade-history-api).

## Cross-exchange crypto PnL API {#crypto-pnl-api}

To calculate realised and unrealised PnL for long and short positions on Hyperliquid and nine other exchanges, see the [crypto PnL API guide](/guides/crypto-pnl-api).
