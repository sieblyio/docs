---
title: "Google Sheets and Excel Crypto API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Export crypto prices to Google Sheets and Excel with TypeScript. Download current and historical prices from Hyperliquid, Binance and eight other exchanges, value holdings and refresh spreadsheets automatically."
faq:
  - q: "How do I get crypto prices into Google Sheets?"
    a: "Use the direct Google Sheets export in this guide to write current prices and daily history to dedicated tabs. You can also upload the generated Excel workbook or CSV files, or connect Google Sheets to the CSV server with IMPORTDATA."
  - q: "How do I export cryptocurrency prices to Excel?"
    a: "Run the program with --xlsx crypto-prices.xlsx. It creates a workbook with Summary, Prices, History and Issues worksheets. Prices are stored as numbers, and each worksheet has a frozen header row and filters."
  - q: "Do I need a crypto exchange API key for this spreadsheet?"
    a: "No. The program reads public market data from all ten exchanges. Only the direct Google Sheets export needs a Google access token."
  - q: "Can I update the crypto spreadsheet automatically?"
    a: "Yes. Add --watch to refresh the files or the connected Google spreadsheet at a chosen interval. The minimum interval is 60 seconds."
  - q: "Does this guide convert every price to US dollars?"
    a: "No. Hyperliquid prices are quoted in USDC, Coinbase and Kraken prices in USD, and the other exchanges in USDT. The Prices worksheet records the quote currency. Filter the selected exchanges to use a single quote currency."
---

# Google Sheets and Excel Crypto API in TypeScript for 10 Exchanges {#crypto-google-sheets-excel}

Export cryptocurrency prices to **Google Sheets and Excel** with one TypeScript program. The open-source [Siebly](https://siebly.io/) SDKs retrieve current prices and historical daily candles from Hyperliquid, Binance and eight other exchanges. Create a multi-sheet Excel workbook, update a Google spreadsheet directly, or serve CSV data for a spreadsheet to import.

| Exchange | SDK package | Value for --exchanges | Current prices | Daily history |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | Perpetual, USDC | Perpetual, USDC |
| Binance | `binance` | `binance` | Spot, USDT | Spot, USDT |
| Bybit | `bybit-api` | `bybit` | Spot, USDT | Spot, USDT |
| OKX | `okx-api` | `okx` | Spot, USDT | Spot, USDT |
| Bitget | `bitget-api` | `bitget` | Spot, USDT | Spot, USDT |
| KuCoin | `kucoin-api` | `kucoin` | Spot, USDT | Spot, USDT |
| Gate.io | `gateio-api` | `gateio` | Spot, USDT | Spot, USDT |
| Coinbase | `coinbase-api` | `coinbase` | Spot, USD | Spot, USD |
| Kraken | `@siebly/kraken-api` | `kraken` | Spot, USD | Spot, USD |
| HTX | `@siebly/htx-api` | `htx` | Spot, USDT | Perpetual, USDT |

## Install the SDKs and export crypto prices to Excel {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-spreadsheet
cd crypto-spreadsheet
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-google-sheets-excel.mts`. Create your first workbook:

```sh
node crypto-google-sheets-excel.mts --xlsx crypto-prices.xlsx
```

By default, the program exports BTC, ETH, SOL and HYPE prices from all ten exchanges, together with seven completed days of Hyperliquid history. It creates the Excel file using built-in Node.js modules, so you do not need to install a spreadsheet library.

| Worksheet | Contents |
| --- | --- |
| Summary | Median, lowest and highest current prices for each asset, the preferred exchange's price, 24-hour change and optional holding values |
| Prices | One row per asset and exchange, including market type, quote currency and retrieval time |
| History | Daily opening, high, low and closing prices and trading volume |
| Issues | Missing markets, failed requests and incomplete historical data |

If one exchange fails, the other exchanges are still exported. Check the Issues worksheet for missing data. If no current price can be retrieved, the program stops without replacing previous output.

The program does not overwrite an existing file when it starts. Choose a new filename for each separate export, or use [automatic refresh](#refresh).

## Add Hyperliquid prices to a spreadsheet {#hyperliquid}

The [Hyperliquid API](https://docs.siebly.com/hyperliquid/) returns current perpetual prices through `getPerpAssetContexts()` and historical candles through `getCandles()`. Export only Hyperliquid data with:

```sh
node crypto-google-sheets-excel.mts --exchanges hyperliquid --assets BTC,ETH,HYPE --days 30 --xlsx hyperliquid.xlsx
```

To check a spreadsheet integration against Hyperliquid Testnet data:

```sh
node crypto-google-sheets-excel.mts --testnet --assets BTC,ETH --days 2 --xlsx hyperliquid-testnet.xlsx
```

## Understand the spreadsheet prices and quote currencies {#prices}

The Summary worksheet calculates the median price across the exchanges that returned a valid price. Hyperliquid uses the midpoint between the best bid and best ask, falling back to its mark price. The other exchanges use their latest traded price.

The program does not convert between USD, USDC and USDT. To keep the summary in one quote currency, select matching exchanges:

```sh
node crypto-google-sheets-excel.mts --exchanges coinbase,kraken --assets BTC,ETH --xlsx usd-prices.xlsx
```

The preferred exchange is the first selected exchange that returned a price for that asset, in the order given by `--exchanges`. Its 24-hour percentage change appears in the Summary worksheet. A change of 2.5 means 2.5%. Hyperliquid compares the current price with the previous day's price returned by the exchange. Kraken Spot tickers do not provide a rolling 24-hour change in this program, so that cell is empty for Kraken.

## Export historical crypto prices to Excel {#history}

Use `--days` to export from 0 to 30 completed days in UTC. The current, unfinished day is excluded. Set `--days 0` to export current prices only.

History comes from the first selected exchange unless you specify `--history-exchanges`. Include every selected exchange when you want to compare historical daily prices:

```sh
node crypto-google-sheets-excel.mts --assets BTC,ETH --days 7 --history-exchanges all --xlsx crypto-history.xlsx
```

Daily history uses UTC midnight as the start of each day. Missing candles remain missing and are recorded in Issues. HTX history is assembled from four-hour perpetual candles, and a daily row is included only when all six candles are available.

To look up a particular date in the downloaded workbook, filter the History worksheet. For longer date ranges and database storage, see the [historical crypto data API guide](/guides/historical-crypto-data-api).

## Calculate cryptocurrency holdings in a spreadsheet {#holdings}

Pass the quantities you hold with `--holdings`:

```sh
node crypto-google-sheets-excel.mts --assets BTC,ETH,SOL --holdings BTC:0.1,ETH:2 --xlsx crypto-holdings.xlsx
```

The holding value in column K is an Excel formula that multiplies the median price in column B by the quantity in column J. Change a quantity in the exported workbook to recalculate that value. Add `=SUM(K2:K4)` to total the holding values, taking the differences between quote currencies into account.

## Write crypto prices directly to Google Sheets {#google-sheets}

The program can update an existing Google spreadsheet through the Google Sheets API. This method does not require a publicly accessible server.

1. Create a Google spreadsheet and copy its ID from the address, between `/d/` and `/edit`.
2. Enable the Google Sheets API in your Google Cloud project.
3. Obtain an OAuth access token from an account that can edit that spreadsheet. For recurring exports, use a dedicated service account and share only this spreadsheet with it as an editor. Keep the token private and grant only the permissions required for the export.
4. Set the token in your shell and run the export:

```sh
export GOOGLE_OAUTH_ACCESS_TOKEN='YOUR_GOOGLE_ACCESS_TOKEN'
node crypto-google-sheets-excel.mts --google-sheet YOUR_SPREADSHEET_ID
```

Replace the example token and spreadsheet ID with your own values. Keep the token private. If you later add authenticated exchange requests, use separate API keys with the minimum permissions required and strict IP whitelists.

The first export creates the tabs **Siebly Summary**, **Siebly Prices**, **Siebly History** and **Siebly Issues**. Testnet exports use separate tabs with **Testnet** added to their names. Later exports replace the contents of these tabs in a single batch request, including removing rows left over from larger exports. Other tabs are left unchanged. If a tab with the same name already exists and was not created by this program, the export stops without changing the spreadsheet.

Keep your own calculations on separate tabs that refer to these export tabs, for example `='Siebly Summary'!B2`, because each refresh replaces the exported cells.

Google access tokens expire. Renew the token and restart the program if Google returns HTTP 401.

## Import crypto prices into Google Sheets with IMPORTDATA {#importdata}

Start a local server to preview the spreadsheet feeds:

```sh
node crypto-google-sheets-excel.mts --serve --port 8787 --assets BTC,ETH,SOL
```

Open `http://127.0.0.1:8787/` to download the files.

| Endpoint | Response |
| --- | --- |
| `/summary.csv` | Summary for each asset |
| `/prices.csv` | Prices from each exchange |
| `/history.csv` | Historical daily candles |
| `/issues.csv` | Missing data and request errors |
| `/data.json` | The complete report as JSON |
| `/crypto-prices.xlsx` | Excel workbook |

Google Sheets retrieves IMPORTDATA URLs from Google's servers, so it cannot read a server running only on your computer. For a hosted feed, set a long random token and place the server behind an HTTPS reverse proxy:

```sh
export CRYPTO_SPREADSHEET_TOKEN=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
node crypto-google-sheets-excel.mts --serve --host 0.0.0.0 --port 8787
```

With this token, each endpoint starts with the token as its first path segment. In Google Sheets, use:

```text
=IMPORTDATA("https://prices.example.com/YOUR_FEED_TOKEN/summary.csv")
```

Replace the example address and token with your own. Anyone who has this URL can read the feed. Keep the URL private and do not record full request paths in publicly accessible server logs. Google controls when imported data refreshes. For updates on a schedule you control, use the direct Google Sheets export.

The server caches a report for the number of seconds set by `--interval`, which defaults to 300. It is configured here for the assets and exchanges passed when the server starts.

## Connect Excel to the crypto price feed {#excel-refresh}

You can import the same CSV feed into Excel without repeatedly creating workbook files:

1. Start the server with `--serve`.
2. In Excel, choose **Data**, then **Get Data**, **From Other Sources**, and **From Web**. Menu names vary slightly between Excel versions.
3. Enter `http://127.0.0.1:8787/prices.csv`, or the corresponding URL on your hosted server.
4. Load the table into Excel and use **Refresh** to retrieve updated data.

## Export CSV files and refresh automatically {#refresh}

Export four CSV files alongside an Excel workbook:

```sh
node crypto-google-sheets-excel.mts --csv-dir crypto-csv --xlsx crypto-csv-export.xlsx
```

The directory must be new, and its parent must already exist. CSV exports protect against spreadsheet formulas by prefixing text that begins with a formula character. You can upload these CSV files or the Excel workbook to Google Sheets through **File** and **Import**.

Refresh an export every five minutes:

```sh
node crypto-google-sheets-excel.mts --watch --interval 300 --xlsx crypto-live.xlsx
```

Watch mode updates only the files created during that run. Add `--count 3` to stop after three refreshes, or press Ctrl+C to stop. To print a single report as JSON instead, use `--json`.

## Frequently asked questions {#faq}

### How do I get crypto prices into Google Sheets?

Use the direct Google Sheets export in this guide to write current prices and daily history to dedicated tabs. You can also upload the generated Excel workbook or CSV files, or connect Google Sheets to the CSV server with IMPORTDATA.

### How do I export cryptocurrency prices to Excel?

Run the program with --xlsx crypto-prices.xlsx. It creates a workbook with Summary, Prices, History and Issues worksheets. Prices are stored as numbers, and each worksheet has a frozen header row and filters.

### Do I need a crypto exchange API key for this spreadsheet?

No. The program reads public market data from all ten exchanges. Only the direct Google Sheets export needs a Google access token.

### Can I update the crypto spreadsheet automatically?

Yes. Add --watch to refresh the files or the connected Google spreadsheet at a chosen interval. The minimum interval is 60 seconds.

### Does this guide convert every price to US dollars?

No. Hyperliquid prices are quoted in USDC, Coinbase and Kraken prices in USD, and the other exchanges in USDT. The Prices worksheet records the quote currency. Filter the selected exchanges to use a single quote currency.

## Complete Google Sheets and Excel crypto program {#complete-program}

<<< @/../examples/crypto-google-sheets-excel.ts

## Related guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Historical crypto data API](/guides/historical-crypto-data-api): download longer price histories.
- [Crypto converter API](/guides/crypto-converter-api): convert between cryptocurrencies.
- [Binance API documentation](https://docs.siebly.com/binance/): read Binance market data.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with Hyperliquid in JavaScript.
