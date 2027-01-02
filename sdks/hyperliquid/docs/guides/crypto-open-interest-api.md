---
title: "Crypto Open Interest API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto open interest API in TypeScript and Node.js. Aggregate perpetual futures open interest from Hyperliquid, Binance and eight other exchanges, track changes and export CSV without an API key."
faq:
  - q: "What is a crypto open interest API?"
    a: "A crypto open interest API returns the outstanding contracts or positions in derivatives markets. This guide reads public open interest from perpetual futures markets on Hyperliquid and nine other exchanges with the Siebly TypeScript SDKs."
  - q: "What is the difference between open interest and trading volume?"
    a: "Open interest is the quantity of contracts that remain open at a point in time. Trading volume counts the contracts traded during a period. A coin can have high trading volume while its open interest stays stable."
  - q: "Do I need an API key to get crypto open interest?"
    a: "No. All ten exchanges provide the public market data used in this guide without an API key."
  - q: "How can I compare open interest between exchanges?"
    a: "Convert every exchange's open interest into the underlying coin before adding the values. Then multiply by the mark price to calculate its notional value. The program performs both conversions and ranks exchanges separately for each asset."
  - q: "Does open interest show whether traders are long or short?"
    a: "No. Every futures contract has a long side and a short side. Open interest measures outstanding contracts and does not by itself identify the direction of the market."
  - q: "What happens if one crypto exchange request fails?"
    a: "The program retains data from the other exchanges, lists the failures in the errors array and sets complete to false. Comparisons exclude markets that are unavailable in either snapshot."
---

# Crypto Open Interest API in TypeScript for 10 Exchanges {#crypto-open-interest-api}

Use this **crypto open interest API** to see how many perpetual futures contracts remain open across ten cryptocurrency exchanges. Built with the [Siebly](https://siebly.io/) SDKs, the TypeScript program converts open interest into comparable coin quantities and notional values, calculates each exchange's share, and measures changes between snapshots. It exports JSON and CSV, records monitoring data and runs as a local REST API.

## Crypto open interest APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Open interest method | Quote | Example Bitcoin perpetual |
| --- | --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `getPerpAssetContexts()` | USDC | `BTC` |
| Binance | `binance` | `binance` | `getOpenInterest()` | USDT | `BTCUSDT` |
| Bybit | `bybit-api` | `bybit` | `getTickers()` | USDT | `BTCUSDT` |
| OKX | `okx-api` | `okx` | `getOpenInterest()` | USDT | `BTC-USDT-SWAP` |
| Bitget | `bitget-api` | `bitget` | `getTickers()` | USDT | `BTCUSDT` |
| KuCoin | `kucoin-api` | `kucoin` | `getSymbols()` | USDT | `XBTUSDTM` |
| Gate.io | `gateio-api` | `gateio` | `getFuturesContracts()` | USDT | `BTC_USDT` |
| Coinbase | `coinbase-api` | `coinbase` | `getTicker()` | USDC | `BTC_USDC-PERPETUAL` |
| Kraken | `@siebly/kraken-api` | `kraken` | `getTickers()` | USD | `PF_XBTUSD` |
| HTX | `@siebly/htx-api` | `htx` | `getLinearSwapOpenInterest()` | USDT | `BTC-USDT` |

These are public endpoints, so the clients do not need API keys. The program selects one linear perpetual market per asset on each exchange. It excludes inverse contracts and Spot markets.

## Install and run the crypto open interest API {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-open-interest
cd crypto-open-interest
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-open-interest-api.mts` and run it:

```sh
node crypto-open-interest-api.mts --assets BTC,ETH,SOL --out first.json
node crypto-open-interest-api.mts --assets BTC --exchanges hyperliquid,binance,bybit,okx,coinbase --format csv --out bitcoin-open-interest.csv
node crypto-open-interest-api.mts --testnet --assets BTC
```

The default asset is BTC, and the default selection includes all ten exchanges. You can request up to ten assets. Testnet mode reads Hyperliquid Testnet only. The CLI writes JSON to standard output unless you specify an output file or CSV. Output files are created as new files, so an existing report is not overwritten.

## How crypto open interest is normalised {#normalise}

Exchanges report open interest in different units. The program converts each value into `openInterest`, measured in the underlying coin:

```text
open interest value = open interest in coins * mark price
exchange share = exchange open interest / total open interest * 100
```

- **Hyperliquid and Binance:** the selected endpoints return open interest in the underlying coin.
- **Bybit:** the program prefers `singleOpenInterest`. If that field is unavailable, it divides `openInterest` by two to obtain a single-sided value.
- **OKX:** `oiCcy` gives open interest in the underlying currency.
- **Bitget and Coinbase:** the selected perpetual ticker fields provide open interest in the underlying coin.
- **KuCoin, Gate.io and Kraken:** contract quantities are multiplied by the contract size.
- **HTX:** the open interest response provides the coin quantity in `amount`.

The summary for each asset ranks exchanges by notional value and returns separate totals for USD, USDC and USDT. The field `totalNotionalApproximate` adds the values from all three quote currencies as an approximation. Use `byQuote` when you need to keep the currencies separate. If an exchange does not return open interest, the value remains `null` rather than being treated as zero.

## Compare saved crypto open interest snapshots {#compare}

Collect a later snapshot, then compare the two JSON reports offline:

```sh
node crypto-open-interest-api.mts --assets BTC,ETH,SOL --out second.json
node crypto-open-interest-api.mts compare --before first.json --after second.json --threshold 5
node crypto-open-interest-api.mts compare --before first.json --after second.json --threshold 5 --format csv --out changes.csv
```

The comparison matches markets by asset, exchange, symbol and quote currency. Markets missing from either snapshot are listed under `unmatched`, and aggregate changes use only matched markets. This prevents an unavailable exchange from appearing as a sudden drop in open interest.

The value of open interest can change because the number of open contracts changes or because the price changes. The program separates these effects:

```text
quantity effect = (later open interest - earlier open interest) * earlier mark price
price effect = (later mark price - earlier mark price) * later open interest
value change = quantity effect + price effect
```

Each matched market also includes `movement`, which describes whether price and open interest rose, fell or remained unchanged. `thresholdExceeded` becomes `true` when the absolute percentage change in the coin quantity reaches the threshold. The default threshold is 5%. If the earlier open interest was zero, the percentage change is `null`.

The earlier snapshot must precede or have the same start time as the later snapshot. Mainnet and Testnet reports cannot be compared with each other.

## Monitor open interest changes {#monitor}

Collect three snapshots, waiting 30 seconds between collections:

```sh
node crypto-open-interest-api.mts monitor --assets BTC,ETH --samples 3 --interval 30 --threshold 2 --out monitoring.ndjson
```

Monitoring writes one JSON object per line. Each line contains the current `report` and a `comparison` with the previous sample. The first comparison is `null`.

To use a recorded report for an offline comparison, extract it by saving the following script as `extract.mjs` and running `node extract.mjs`:

```js
import { readFile, writeFile } from 'node:fs/promises';

const lines = (await readFile('monitoring.ndjson', 'utf8'))
  .trim()
  .split('\n');
const entry = JSON.parse(lines[1]);
await writeFile('monitor-report.json', JSON.stringify(entry.report, null, 2), {
  flag: 'wx',
});
```

## Start the crypto open interest REST API {#api}

```sh
node crypto-open-interest-api.mts serve --port 4200
```

In another terminal:

```sh
curl "http://127.0.0.1:4200/health"
curl "http://127.0.0.1:4200/open-interest?assets=BTC,ETH"
curl "http://127.0.0.1:4200/open-interest?assets=BTC&exchanges=hyperliquid,binance&format=csv"
```

The server caches identical market selections for ten seconds after a collection completes. It listens only on `127.0.0.1`.

| Endpoint | Result |
| --- | --- |
| `GET /health` | Server status and available exchanges |
| `GET /open-interest` | Current open interest, summaries and exchange errors |
| `POST /compare` | Changes between two saved reports |

To compare reports through the API, send a JSON object containing `before` and `after`, with an optional numeric `threshold`. Save this client as `compare.mjs` and run `node compare.mjs`:

```js
import { readFile } from 'node:fs/promises';

const before = JSON.parse(await readFile('first.json', 'utf8'));
const after = JSON.parse(await readFile('second.json', 'utf8'));
const response = await fetch('http://127.0.0.1:4200/compare', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ before, after, threshold: 5 }),
});
console.log(await response.json());
```

Invalid parameters return HTTP 400. If some exchanges fail, the API returns the available markets with `complete: false`. If no market data is returned, it returns HTTP 502.

## Frequently asked questions {#faq}

### What is a crypto open interest API?

A crypto open interest API returns the outstanding contracts or positions in derivatives markets. This guide reads public open interest from perpetual futures markets on Hyperliquid and nine other exchanges with the Siebly TypeScript SDKs.

### What is the difference between open interest and trading volume?

Open interest is the quantity of contracts that remain open at a point in time. Trading volume counts the contracts traded during a period. A coin can have high trading volume while its open interest stays stable.

### Do I need an API key to get crypto open interest?

No. All ten exchanges provide the public market data used in this guide without an API key.

### How can I compare open interest between exchanges?

Convert every exchange's open interest into the underlying coin before adding the values. Then multiply by the mark price to calculate its notional value. The program performs both conversions and ranks exchanges separately for each asset.

### Does open interest show whether traders are long or short?

No. Every futures contract has a long side and a short side. Open interest measures outstanding contracts and does not by itself identify the direction of the market.

### What happens if one crypto exchange request fails?

The program retains data from the other exchanges, lists the failures in the errors array and sets complete to false. Comparisons exclude markets that are unavailable in either snapshot.

## Complete crypto open interest API program {#complete-program}

<<< @/../examples/crypto-open-interest-api.ts

## Related crypto open interest guides {#related}

- [Hyperliquid open interest API](/guides/hyperliquid-open-interest-api): include Hyperliquid HIP-3 markets and inspect open interest caps.
- [Binance open interest API](https://docs.siebly.com/binance/guides/binance-open-interest-api.html): read Binance open interest.
- [Crypto futures API](/guides/crypto-futures-api): read perpetual contract specifications and prices.
- [Crypto funding rate API](/guides/crypto-funding-rate-api): compare perpetual funding rates.
- [Crypto liquidations API](/guides/crypto-liquidations-api): read liquidation data.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
