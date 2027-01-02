---
title: "Crypto tax API in TypeScript: export annual records from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Prepare crypto tax records in TypeScript from Hyperliquid, Binance, Bybit, OKX and six other exchanges. Calculate FIFO or average cost basis, check missing history and export annual CSV files."
---

# Crypto tax API in TypeScript for 10 exchanges {#crypto-tax-api}

To prepare crypto tax records from exchange APIs, download your executed trades into a local archive and generate a report for the year you need. The program below combines trades from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX using the [Siebly SDKs](https://siebly.io/).

Each report contains Spot trades, sales matched to acquisitions, monthly totals and remaining lots. Hyperliquid perpetual and HIP-3 trades are saved separately. Use these files as source records for your accountant or accounting software. The program does not determine tax liability, and tax authorities differ in how they calculate cost basis.

## Crypto tax data from 10 exchange APIs {#exchanges}

| Exchange | SDK package | SDK method | Downloaded trades |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `getUserFillsByTime()` | Spot, perpetual and HIP-3 |
| Binance | `binance` | `getAccountTradeList()` | Selected Spot pairs |
| Bybit | `bybit-api` | `getExecutionList()` | Spot |
| OKX | `okx-api` | `getFillsHistory()` | Spot |
| Bitget | `bitget-api` | `getSpotFills()` | Selected Spot pairs |
| KuCoin | `kucoin-api` | `getHFFilledOrders()` | Selected Spot pairs |
| Gate.io | `gateio-api` | `getSpotTradingHistory()` | Spot |
| Coinbase | `coinbase-api` | `getFills()` | Advanced Trade |
| Kraken | `@siebly/kraken-api` | `getTradesHistory()` | Spot |
| HTX | `@siebly/htx-api` | `getMatchResults()` | Selected Spot pairs |

## Install the SDKs and set up the crypto tax program {#install}

Use Node.js 24 or later.

```sh
mkdir crypto-tax
cd crypto-tax
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-tax-api.mts`. Set `HYPERLIQUID_ACCOUNT_ADDRESS` to your public wallet address. Hyperliquid fills can be read without signing a request.

For the other exchanges, use strict IP whitelists and the minimum API key permissions needed to read trade history. Disable trading and withdrawals.

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_PUBLIC_WALLET
export KRAKEN_API_KEY=YOUR_KRAKEN_API_KEY
export KRAKEN_API_SECRET=YOUR_KRAKEN_API_SECRET
node crypto-tax-api.mts config
```

The `config` command lists the environment variables for every exchange. Use one archive per owner, and use a separate archive for each additional account on the same exchange.

## Collect crypto trades for a tax year {#collect}

```sh
node crypto-tax-api.mts collect --year 2026 --exchange hyperliquid
node crypto-tax-api.mts collect --year 2026 --pairs BTC/USDT,ETH/USDT,BTC/USD,HYPE/USDC
node crypto-tax-api.mts collect --days 7 --pairs BTC/USDT,ETH/USDT
```

Without a date option, the program uses the previous calendar year. Dates are in UTC. If you omit `--exchange`, it downloads from every configured exchange. The default pairs are `BTC/USDT` and `ETH/USDT`. Binance, Bitget, KuCoin and HTX require one request series per pair, so list every pair you traded there. The other exchanges return trades across their supported markets.

Downloads are merged into `records/archive.json`; change this with `--archive`. The archive also records which exchange, pairs and dates each download covered. Repeated downloads do not duplicate trades. If two records have the same key but different trade details, the program stops without changing the archive.

For Binance periods of 14 days or longer, the program starts with the first trade ID for each pair and reads forward, up to 1,000 trades per request. Shorter periods use daily time windows. Binance, Bitget, KuCoin and HTX can still require many requests when you include several pairs. Increase `--pages` if a download reaches its page limit.

Some exchanges retain only recent history:

- HTX returns the last 120 days of trades.
- OKX returns approximately the last three months.
- Hyperliquid makes only the 10,000 most recent fills available.

When an HTX or OKX download starts before the available period, the program downloads the available part and records the earlier dates as a gap. Collect new trades regularly throughout the year to retain them.

## Import earlier crypto trade exports {#import}

```sh
node crypto-tax-api.mts import --input earlier-trades.json --input another-archive.json
```

The input can be another archive from this program or a JSON array saved by the [crypto trade history API](/guides/crypto-trade-history-api). Older JSON arrays do not contain download periods, so reports based on them list those periods for review unless recorded downloads also cover the dates.

## Generate an annual crypto tax CSV report {#report}

```sh
node crypto-tax-api.mts report --year 2026 --method fifo --out reports/2026-fifo
node crypto-tax-api.mts report --year 2026 --method average --out reports/2026-average
node crypto-tax-api.mts report --from 2026-04-06 --to 2026-12-31 --out reports/custom
```

`--from` and `--to` include both dates and let you choose a reporting period that does not start in January. A current period ends at the time you run the command. Each report needs a new output directory.

| File | Contents |
| --- | --- |
| `trades.csv` | Spot trades during the reporting period |
| `disposals.csv` | Each sold quantity matched to an acquisition, with proceeds, cost basis and difference |
| `monthly.csv` | Purchases, proceeds and cost basis by month and trading pair |
| `remaining.csv` | Unsold lots at the end of the period |
| `derivatives.csv` | Derivative fills, with closed profit and loss where Hyperliquid reports it |
| `coverage.csv` | Download coverage for each exchange and pair |
| `review.csv` | Missing history, unmapped symbols, missing cost basis and missing conversion rates |
| `report.json` | The complete report as JSON |
| `manifest.json` | Reporting period, calculation method and SHA-256 checksum of each file |

The report command exits with status 2 after writing a report that contains review items. Exit status 1 means the command failed. Monthly totals include only matched cost basis and the gains or losses of matched quantities; `unmatchedQuantity` shows any quantity sold without a recorded acquisition.

## Calculate FIFO and average cost basis {#cost-basis}

FIFO matches each sale to the oldest remaining purchase. Average cost divides the total cost of the remaining units by their quantity and applies that average to the sale.

For example, suppose you buy one unit for 100 USDT and another for 200 USDT, then sell 1.5 units for 450 USDT. FIFO assigns a cost of 200 USDT to the sale. Average cost assigns 225 USDT.

The calculation uses all archived trades up to the end of the reporting period, including purchases from earlier years. It pools lots for the same pair across exchanges. Different quote currencies remain separate, so `BTC/USDT`, `BTC/USDC` and `BTC/USD` each have their own lots.

Symbols such as `BTCUSDT` on Binance, `BTC-USDT` on Coinbase and `XBTUSDT` on Kraken are mapped to `BTC/USDT`. The program reuses the pairs recorded during collection. Add further mappings with `--pairs` on the report command. Unmapped trades appear in `review.csv`.

Calculations use execution values and do not deduct separate trading charges. Deposits, withdrawals, staking rewards and transfers between wallets are not included; download those with the [crypto transaction history API](/guides/crypto-transaction-history-api). When a Spot trade receives another cryptocurrency as its quote asset, the program does not create an acquisition lot for that quote asset. Add those records separately when preparing your final accounts.

### Add assets bought before the saved history {#opening}

Create `opening.json` with the acquisition date, quantity and total cost in the pair's quote currency:

```json
[
  {
    "pair": "BTC/USDT",
    "time": "2025-12-31T23:59:59Z",
    "quantity": 0.25,
    "cost": 12500
  }
]
```

```sh
node crypto-tax-api.mts report --year 2026 --opening opening.json --out reports/2026-opening
```

Opening lots are added to the archived trades. Include only quantities that are not already represented by purchases in the archive.

## Convert crypto tax records to another currency {#convert}

Save daily conversion rates in `rates.json`. Each rate is the value of one unit of the quote currency in your chosen reporting currency.

```json
{
  "currency": "USD",
  "rates": {
    "2026-01-10": { "USDT": 0.999, "USDC": 1.0 },
    "2026-02-02": { "USDT": 1.001, "USDC": 1.0 }
  }
}
```

```sh
node crypto-tax-api.mts report --year 2026 --rates rates.json --out reports/2026-usd
```

The rate for the UTC sale date converts proceeds. With FIFO, the rate for the acquisition date converts cost basis. Missing dates leave the converted fields empty and add a review item. Average-cost reports convert proceeds but leave converted cost basis empty because the pooled lots can have different acquisition dates.

## Value remaining crypto assets at the end of the year {#valuation}

```sh
node crypto-tax-api.mts report --year 2026 --value --out reports/2026-valued
```

`--value` adds `values.csv`. The program calls Hyperliquid `getCandles()` for the daily perpetual candle of each remaining asset and uses its closing price as a USDC reference value. These values describe the remaining lots calculated from your trades; compare them with your actual [portfolio balances](/guides/crypto-portfolio-api), which also reflect deposits, withdrawals and transfers. If the day is incomplete or the reporting period ends before the end of that day, `provisional` is true.

## Verify the exported crypto tax files {#verify}

```sh
node crypto-tax-api.mts verify reports/2026-fifo
```

This compares every file listed in `manifest.json` with its saved checksum and reports the first changed file. Archives and reports contain private account activity. On systems that support file permissions, the program creates report directories and files for the owner only.

## Use crypto tax calculations in a TypeScript application {#import-library}

```ts
import {
  buildReport,
  parsePairs,
  readArchive,
  writeReport,
} from "./crypto-tax-api.mts";

const archive = await readArchive("records/archive.json");
const report = buildReport(archive, {
  period: {
    start: Date.UTC(2026, 0, 1),
    end: Date.UTC(2027, 0, 1) - 1,
  },
  pairs: parsePairs("BTC/USDT,ETH/USDT,HYPE/USDC"),
  method: "fifo",
});
await writeReport("reports/2026-library", report);
console.table(report.monthly);
```

The optional `exchanges` property of the report options limits the calculation to selected exchanges.

## Crypto tax API questions {#faq}

### How do I download my crypto history for taxes?

Run `collect` for the required year, then `report` to write CSV and JSON files. Include earlier years in the same archive so that sales can be matched to the purchases that preceded them.

### Can I get Hyperliquid tax data without an API key?

Yes. Set `HYPERLIQUID_ACCOUNT_ADDRESS` to the public account address. The program reads Hyperliquid Spot and perpetual fills and writes the perpetual fills to a separate CSV file.

### Does the crypto tax report include transfers and rewards?

No. It reads executed trades. Keep separate records of deposits, withdrawals, rewards and transfers, and reconcile them before using the report for a tax return.

### What happens if an exchange request fails?

The program saves successful downloads from the other exchanges and keeps previously archived trades. The failed download is recorded as incomplete, and the collection command exits with status 2. Run the same collection again to retry it.

## Complete crypto tax API program {#complete-program}

<<< @/../examples/crypto-tax-api.ts

## Related crypto accounting guides {#related}

- [Crypto trade history API](/guides/crypto-trade-history-api)
- [Crypto transaction history API](/guides/crypto-transaction-history-api)
- [Crypto deposits and withdrawals API](/guides/crypto-deposits-withdrawals-api)
- [Crypto PnL API](/guides/crypto-pnl-api)
- [Siebly SDKs for crypto exchanges](https://siebly.com/)

| Exchange | SDK documentation |
| --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](https://docs.siebly.com/hyperliquid/) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) |
