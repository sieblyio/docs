---
title: "OKX Options API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get OKX options chains, contract sizes, implied volatility, Greeks, order books and live option data in TypeScript with the Siebly OKX SDK."
---

# OKX Options API in TypeScript and Node.js {#okx-options-api}

Read OKX options data with the [`okx-api`](https://www.npmjs.com/package/okx-api) OKX TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-options-program) builds an options chain for coin-settled and USD-settled contracts, calculates premiums from contract sizes, summarises implied volatility and open interest, streams live Greeks and reads account positions.

OKX options are grouped into instrument families. `BTC-USD` options are inverse contracts settled in BTC, so their premiums are quoted in BTC. Other families, such as `SOL-USD_UM`, are linear contracts whose premiums are quoted in USD. The program reads these details from each contract.

## Install and get the OKX options chain {#install}

Use Node.js 24 or later.

```sh
npm install okx-api
```

Save the complete program as `okx-options-api.mts` and run:

```sh
node okx-options-api.mts markets --format table
node okx-options-api.mts chain --family BTC-USD --strikes 5 --format table
node okx-options-api.mts chain --family SOL --expiry all --type call --out exports/sol-calls.csv
```

Public market data requires no API key. The default family is `BTC-USD`, and the default expiry is the nearest one. You can pass a short underlying name such as `BTC` or `SOL`; the program resolves it to the corresponding family. Set `--expiry` to a UTC date such as `2026-12-31`, an OKX expiry code such as `261231`, or `all`. Filter with `--type call` or `--type put`, sort with `--sort strike`, `open-interest` or `volume`, and limit rows with `--limit`.

| Data | SDK method |
| --- | --- |
| Underlying indexes | `getUnderlying()` |
| Contracts and contract sizes | `getInstruments()` |
| Bids, asks and volume | `getTickers()` |
| Implied volatility and Greeks | `getOptionMarketData()` |
| Mark prices | `getMarkPrice()` |
| Open interest | `getOpenInterest()` |

An option ID such as `BTC-USD-261231-49000-C` contains the family, expiry, strike and type. `C` means call and `P` means put. Replace the example ID below with a current instrument from the chain output.

## Read OKX option contract sizes and premiums {#details}

```sh
node okx-options-api.mts details --instrument BTC-USD-261231-49000-C
```

OKX option orders are measured in contracts. The underlying quantity of one contract is `ctVal` multiplied by `ctMult`. For a BTC option with a contract value of 0.01 BTC, multiply the quoted premium by 0.01 and by the number of contracts to get the premium in BTC. Always read the contract size, because it differs between markets.

The chain includes `markUsdPerUnit`, which converts inverse premiums to USD using the forward price, and `contractPremium`, the mark premium of one contract in the settlement asset. Details also show price tick bands, which can change with the premium, and quantity limits.

OKX returns two sets of Greeks. Fields ending in `BS` are Black-Scholes Greeks. The other fields are the Greeks that OKX adjusts for the contract. Implied volatility is displayed as a percentage.

## Compare expiries, volatility skew and open interest {#expiries}

```sh
node okx-options-api.mts expiries --family BTC,ETH --out exports/expiries.csv
node okx-options-api.mts history --family BTC --period 1D --limit 30 --format table
```

Each expiry summary shows at-the-money implied volatility and the skew between the put nearest to a delta of -0.25 and the call nearest to 0.25. It also calculates put/call ratios for open interest and 24-hour volume. `minimumPayoutStrike`, sometimes called max pain, is the listed strike with the lowest combined intrinsic value of open options at settlement. It describes current positioning and does not predict the settlement price.

`history` downloads historical options open interest and volume for the underlying currency, with a period of `1D` or `8H`, in the units returned by OKX.

## Check order books, trades and mark price candles {#market-data}

```sh
node okx-options-api.mts book --instrument BTC-USD-261231-49000-C --contracts 100 --format table
node okx-options-api.mts trades --family BTC --min-size 100 --limit 50 --format table
node okx-options-api.mts candles --instrument BTC-USD-261231-49000-C --interval 1m --from 2026-12-30T08:00:00Z --out exports/candles.csv
```

Omit `--contracts` from `book` to see up to 50 levels on each side. With `--contracts`, the program estimates the average price and total premium of an immediate purchase and sale.

Recent trades cover both calls and puts in the family. Filter them with `--instruments`, `--type` or `--min-size`. Candle intervals are `1m`, `5m`, `15m`, `1H`, `4H` and `1Dutc`. The candle range includes `--from` and excludes `--to`, and `complete` shows whether the candle has closed.

## Read exercised and expired options and calculate expiry values {#exercise}

```sh
node okx-options-api.mts exercise --family BTC --limit 2 --out exports/exercise.csv
node okx-options-api.mts payoff --instrument BTC-USD-261231-49000-C --side buy --price 0.006 --contracts 100 --format table
```

For `exercise`, `--limit` is the number of past expiries. Filter the result with `--instrument` or `--type`.

`payoff` calculates results at expiry in the settlement asset. For inverse options, the underlying price difference is divided by the settlement price to express it in the underlying asset. Use `--prices` to pass your own comma-separated settlement prices. The calculation excludes trading charges.

## Save and compare option snapshots {#snapshots}

```sh
node okx-options-api.mts snapshot --family BTC --out exports/morning.json
node okx-options-api.mts compare --family BTC --before exports/morning.json --out exports/changes.csv
```

Pass `--after exports/evening.json` to compare two saved files. Snapshots include all expiries by default. Use the same filters for both snapshots. Saved files are never overwritten.

## Stream live OKX option volatility and Greeks {#stream}

```sh
node okx-options-api.mts stream --family BTC --instruments BTC-USD-261231-49000-C --seconds 300 --out exports/stream.jsonl
```

The program subscribes to the `opt-summary` WebSocket channel and writes JSON Lines. Without `--instruments`, it prints updates for the whole family. Use `--count` to stop after a number of updates, or press Ctrl+C.

## Read OKX option positions {#positions}

```sh
node okx-options-api.mts positions --demo --format table
```

Set `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE`. For demo trading, add `--demo` and set `OKX_DEMO_API_KEY`, `OKX_DEMO_API_SECRET` and `OKX_DEMO_API_PASSPHRASE`. Use a read-only API key with the minimum permissions required, and restrict it with a strict IP whitelist.

## Run a local OKX options dashboard {#dashboard}

```sh
node okx-options-api.mts serve --port 3000 --family BTC --strikes 10
```

Open `http://127.0.0.1:3000`. The localhost server provides `/api/expiries`, `/api/chain` and `/api/book`. Change the family with `?family=ETH`, select an expiry with `?expiry=all`, or request `/api/book?instrument=...`. Add `format=csv` to download CSV. The dashboard shows only public data and caches responses for 15 seconds.

## Frequently asked questions {#faq}

### Does the OKX options API require an API key?

No. Market data and public WebSocket streams are available without a key. An API key is required only for account positions.

### In what currency are OKX option prices quoted?

It depends on the contract. Inverse BTC and ETH options quote premiums in the underlying asset. Linear options such as `SOL-USD_UM` quote premiums in USD. Check `settlement` in the output.

### Can I test with OKX demo trading?

Add `--demo` to any command. Demo market data is separate from production.

## Complete options API program {#complete-options-program}

<<< @/../examples/okx-options-api.ts

## Where to go next {#next-steps}

- [Read OKX futures and perpetual swaps](/guides/okx-futures-api)
- [Place and manage OKX orders](/guides/orders)
- [Read the Bybit options chain](https://docs.siebly.com/bybit/guides/bybit-options-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
- [Compare crypto options across exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-options-api.html)
