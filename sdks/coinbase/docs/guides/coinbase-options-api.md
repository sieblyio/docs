---
title: "Coinbase Options API: Options Chains, Greeks and IV in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get Coinbase options data in TypeScript and Node.js. Read options chains, expirations, strikes, Greeks, implied volatility and open interest, calculate expiry payoffs and export CSV."
faq:
  - q: "Does Coinbase have an options API?"
    a: "Yes. Coinbase Global derivatives provides options market data. In the coinbase-api TypeScript SDK, use CBAdvancedTradeGlobalClient to list option contracts and read their prices."
  - q: "Do I need a Coinbase API key to get options data?"
    a: "No. The market data methods in this guide are public and do not require a Coinbase API key."
  - q: "How do I get Coinbase options Greeks?"
    a: "Call CBAdvancedTradeGlobalClient.getTicker() with the option's instrument name. The ticker contains delta, gamma, vega, theta and rho in its greeks field."
  - q: "In which currency are Coinbase options priced?"
    a: "The inverse BTC and ETH options returned for those currencies are priced in BTC and ETH respectively. Linear options returned under USDC are priced in USDC. Check the contract's quote and settlement currencies."
---

# Coinbase Options API: Options Chains, Greeks and IV in TypeScript

Use the **Coinbase options API** to download an options chain, find call and put contracts, and read implied volatility, Greeks and open interest. This guide uses [coinbase-api](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/), with Coinbase Global derivatives.

## Install and list Coinbase options {#install}

Use Node.js 24 or later.

```sh
mkdir coinbase-options
cd coinbase-options
npm init -y
npm pkg set type=module
npm install coinbase-api
```

Save the following as `options.mts`:

```typescript
import { CBAdvancedTradeGlobalClient } from 'coinbase-api';

const client = new CBAdvancedTradeGlobalClient();
const options = await client.getInstruments({ currency: 'BTC', kind: 'option' });

for (const option of options.slice(0, 10)) {
  console.log({
    instrument: option.instrument_name,
    type: option.option_type,
    strike: option.strike,
    expiry: new Date(option.expiration_timestamp).toISOString(),
    currency: option.quote_currency,
  });
}
```

```sh
node options.mts
```

This request needs no credentials. Global derivatives instrument names differ from Advanced Trade spot product IDs such as `BTC-USD`. Use the names returned by `getInstruments()` for subsequent Global requests.

Save the [complete program](#complete-program) as `coinbase-options-api.ts`. It joins the contract definitions from `getInstruments()` with the market statistics from `getBookSummaryByCurrency()` using `instrument_name`, and leaves out inactive or expired contracts.

## List Coinbase options expirations {#expirations}

```sh
node coinbase-options-api.ts expirations --currency BTC
node coinbase-options-api.ts expirations --currency ETH --limit 10
node coinbase-options-api.ts expirations --currency USDC --underlying AVAX
```

Each row shows the expiration time in UTC, the number of calls and puts, and the lowest and highest strike. `--currency` defaults to `BTC`. A shared settlement currency such as `USDC` can contain options on several assets; use `--underlying` to select one.

## Get a Coinbase options chain {#chain}

```sh
node coinbase-options-api.ts chain --currency BTC
node coinbase-options-api.ts chain --currency ETH --type put --limit 10
node coinbase-options-api.ts chain --currency BTC --format csv --out btc-options.csv --limit 1000
```

Without `--expiry`, the program reads the nearest expiration. To choose another, pass the date from the expiration list with `--expiry YYYY-MM-DD`. It selects the contracts closest to the underlying price, up to `--limit` (20 by default), and then displays them in strike order. With `--currency USDC` and no `--underlying`, it selects the first underlying asset in the chosen expiration.

| Field | Meaning |
| --- | --- |
| `type`, `strike` | Call or put, and the strike price |
| `bid`, `ask` | Best bid and best ask |
| `mark` | Mark price reported by Coinbase |
| `priceCurrency` | Currency in which the option price is quoted |
| `spread` | Ask minus bid, or `null` if either is unavailable |
| `markIv` | Implied volatility of the mark price, in percent |
| `openInterest` | Outstanding options contracts, as reported by Coinbase |
| `volume24h` | Trading volume over the previous 24 hours |
| `contractSize`, `minTradeAmount`, `tickSize` | Contract size and minimum order size and price increments |

JSON and CSV exports include all of these fields. A missing market value is returned as `null`. Table output shows the main pricing and open interest columns.

## Get Coinbase options Greeks and implied volatility {#greeks}

Copy an instrument name from the chain output into `OPTIONS_CONTRACT`:

```sh
OPTIONS_CONTRACT=$(node coinbase-options-api.ts chain --currency BTC --type call --limit 1 --format json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[0].instrument))")
node coinbase-options-api.ts details --instrument "$OPTIONS_CONTRACT"
node coinbase-options-api.ts trades --instrument "$OPTIONS_CONTRACT" --count 20
```

`details` combines the contract definition with `getTicker()`. It returns the current quotes, bid and ask sizes, open interest, bid, ask and mark implied volatility, and these Greeks:

| Greek | Description |
| --- | --- |
| `delta` | Sensitivity of the option price to the underlying price |
| `gamma` | Rate of change of delta as the underlying price changes |
| `vega` | Sensitivity to implied volatility |
| `theta` | Sensitivity to the passage of time |
| `rho` | Sensitivity to interest rates |

`trades` returns recent public trades for the contract, newest first, including each trade's implied volatility. If Coinbase has more trades available, the program prints a notice. Increase `--count`, up to 1,000, to request more.

## Summarise Coinbase options open interest and put/call ratios {#summary}

```sh
node coinbase-options-api.ts summary --currency BTC --limit 10
node coinbase-options-api.ts summary --currency USDC --underlying AVAX --format json
```

The summary groups contracts by underlying asset, contract type, settlement currency and expiration. For each group it adds call and put open interest and 24-hour volume, and divides the put total by the call total. A ratio is `null` when the call total is zero. The summary also averages the mark implied volatility of the contracts at the strike nearest to the underlying price.

## Read historical and implied volatility {#volatility}

```sh
node coinbase-options-api.ts volatility --currency BTC --hours 24
node coinbase-options-api.ts volatility --currency ETH --hours 336 --format csv --out eth-volatility.csv
```

This command reads `getHistoricalVolatility()` and `getVolatilityIndexData()` and combines values that have the same timestamp. `--hours` accepts 1 to 720. The volatility index uses hourly intervals for ranges up to 168 hours and 12-hour intervals for longer ranges. Values are percentages. A missing value means that the corresponding series has no entry at that timestamp. Add `--limit` to keep only the most recent entries.

## Calculate Coinbase options payoffs at expiry {#payoff}

```sh
node coinbase-options-api.ts payoff --instrument "$OPTIONS_CONTRACT" --side buy --amount 1
node coinbase-options-api.ts payoff --instrument "$OPTIONS_CONTRACT" --side sell --premium 0.02 --strikes 45000,50000,55000
```

A call's intrinsic value is the settlement price minus the strike, and a put's intrinsic value is the strike minus the settlement price, with a minimum of zero in both cases. For inverse contracts, the program divides this value by the settlement price to express it in the underlying currency. For linear contracts, it keeps the value in the settlement currency.

The result subtracts the premium for a buyer and reverses the sign for a seller. The premium defaults to the current mark price; use `--premium` to supply the premium per unit of the underlying asset. `--amount` is the quantity of the underlying asset. Without `--strikes`, the program uses five settlement prices between 80% and 120% of the strike. The calculation excludes trading costs and does not place an order.

## Save, compare and monitor Coinbase options {#monitor}

```sh
node coinbase-options-api.ts save --currency BTC --file btc-options-1.json
node coinbase-options-api.ts compare --currency BTC --file btc-options-1.json --limit 20
node coinbase-options-api.ts monitor --currency BTC --count 5 --interval 30 --file btc-options-monitor.jsonl
```

`save` writes a JSON snapshot and refuses to overwrite an existing file. `compare` reads that snapshot and the current market, then lists changes in open interest and mark implied volatility, together with added and removed contracts. The largest absolute open interest changes come first. Use the same `--currency`, `--underlying`, `--expiry` and `--type` filters when saving and comparing.

`monitor` takes `--count` readings, 3 by default, at intervals of `--interval` seconds, 30 by default and at least 5. With `--file`, it appends one JSON object per reading. Press Ctrl+C to stop. If a request fails, the command exits with an error.

## Export options {#exports}

Most read commands accept `--format table`, `--format json` or `--format csv`. Add `--out file` to write the result to a file. List commands default to 20 rows; `--limit` accepts up to 10,000. All commands in this guide are read-only.

## Frequently asked questions {#faq}

### Does Coinbase have an options API?

Yes. Coinbase Global derivatives provides options market data. In the `coinbase-api` TypeScript SDK, use `CBAdvancedTradeGlobalClient` to list option contracts and read their prices.

### Do I need a Coinbase API key to get options data?

No. The market data methods in this guide are public and do not require a Coinbase API key.

### How do I get Coinbase options Greeks?

Call `CBAdvancedTradeGlobalClient.getTicker()` with the option's instrument name. The ticker contains delta, gamma, vega, theta and rho in its `greeks` field.

### In which currency are Coinbase options priced?

The inverse BTC and ETH options returned for those currencies are priced in BTC and ETH respectively. Linear options returned under `USDC` are priced in `USDC`. Check the contract's quote and settlement currencies.

## Complete Coinbase options API program {#complete-program}

<<< @/../examples/coinbase-options-api.ts

## Related Coinbase API guides {#related}

- [Coinbase Global derivatives](/products/global)
- [Coinbase Futures API](/guides/coinbase-futures-api)
- [Coinbase Funding Rate API](/guides/coinbase-funding-rate-api)
- [Bybit Options API](https://docs.siebly.com/bybit/guides/bybit-options-api.html)
- [Hyperliquid API Testing](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-testing.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
- [Compare crypto options across exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-options-api.html)
