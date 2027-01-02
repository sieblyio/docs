---
title: "Hyperliquid Oracle API: Mark Price and Oracle Price in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid oracle, mark and mid prices in TypeScript. Compare price deviations, read historical premiums and stream live oracle updates across main and HIP-3 perpetuals."
faq:
  - q: "How do I get the Hyperliquid oracle price?"
    a: "Call getPerpAssetContexts() and read oraclePx for each perpetual market. The same context contains markPx and midPx."
  - q: "Does the Hyperliquid oracle API need an API key?"
    a: "No. These commands read public perpetual market data without a wallet or API key."
  - q: "What is the difference between Hyperliquid oracle price and mark price?"
    a: "oraclePx is the reference price supplied as an oracle price. markPx is the mark price used for liquidations and margin calculations. midPx is the midpoint between the best bid and best ask. This program reports the differences in basis points."
  - q: "Can I stream Hyperliquid oracle prices?"
    a: "Yes. Run stream to subscribe to activeAssetCtx over WebSocket for up to 10 perpetual markets."
---

# Hyperliquid Oracle API: Mark Price and Oracle Price in TypeScript

Use the Hyperliquid oracle API to read reference prices for perpetual markets and compare them with mark and mid prices. This program uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). It reads public data and does not need a wallet.

## Install and get Hyperliquid oracle prices {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-oracle-api.mts`.

```sh
node hyperliquid-oracle-api.mts current --coins BTC,ETH,HYPE --format table
node hyperliquid-oracle-api.mts current --coins BTC,xyz:AAPL
node hyperliquid-oracle-api.mts current --dex all --limit 100 --format csv --out oracle-prices.csv
```

`getPerpAssetContexts()` returns market metadata and asset contexts. The program matches them by position and skips delisted markets. Without options, `current` reads the main perpetual DEX. Use `--dex all` for the main DEX and every HIP-3 DEX, or name one HIP-3 DEX such as `xyz`. Pass up to 20 markets with `--coins`.

| Field | Meaning |
| --- | --- |
| `oraclePrice` | `oraclePx`, the oracle price |
| `markPrice` | `markPx`, the mark price |
| `midPrice` | `midPx`, or `null` when unavailable |
| `impactBid`, `impactAsk` | The two values in `impactPxs` |
| `markDeviationBps` | Difference between mark and oracle prices, divided by the oracle price, in basis points |
| `midDeviationBps` | Difference between mid and oracle prices, divided by the oracle price, in basis points |
| `premiumBps` | The premium reported by Hyperliquid, converted to basis points |
| `fundingRate` | Funding rate as returned by Hyperliquid, as a decimal fraction |

One basis point is 0.01%. A positive deviation means the mark or mid price is above the oracle price.

## Find differences between Hyperliquid mark and oracle prices {#deviations}

```sh
node hyperliquid-oracle-api.mts deviations --dex all --threshold 20 --limit 20 --format table
```

This command lists markets where the absolute difference between the mark and oracle price reaches `--threshold`, which defaults to 10 basis points. The largest absolute differences come first.

## Read historical Hyperliquid premiums {#history}

```sh
node hyperliquid-oracle-api.mts history --coin BTC --hours 24
node hyperliquid-oracle-api.mts history --coin xyz:AAPL --hours 48 --format csv --out aapl-premium.csv
```

`getFundingHistory()` returns the premium and funding rate recorded for each historical funding period. Request 1 to 720 hours. The program follows further pages when needed and reports an incomplete result if it cannot finish. It returns the recorded premium, not historical snapshots of the oracle price itself.

## See which addresses update HIP-3 oracle prices {#operators}

```sh
node hyperliquid-oracle-api.mts operators
node hyperliquid-oracle-api.mts operators --dex flx
```

`getPerpDexs()` returns the deployer and `oracleUpdater` of each HIP-3 DEX. `oracleUpdater` is `null` if the exchange does not report a separate address.

## Stream Hyperliquid oracle prices over WebSocket {#stream}

```sh
node hyperliquid-oracle-api.mts stream --coins BTC,ETH,HYPE --seconds 60 --threshold 10
```

The stream subscribes to up to 10 perpetual markets and writes one JSON line for each update. `deviationAlert` is true when the mark price differs from the oracle price by at least the threshold. If the program receives no updates and the selected duration ends, it exits with an error.

## Serve Hyperliquid oracle prices as a local JSON API {#serve}

```sh
node hyperliquid-oracle-api.mts serve --dex main --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://127.0.0.1:8787/oracle?coin=BTC"
```

The server listens only on 127.0.0.1 and caches responses for five seconds. Add `--testnet` to any command to use Hyperliquid Testnet. Commands other than `stream` and `serve` support JSON, CSV and table output, and `--out` saves to a new file. If some markets or DEXs cannot be read, those commands exit with code 2 when they still have partial results.

## Hyperliquid Oracle API questions {#faq}

### How do I get the Hyperliquid oracle price?

Call getPerpAssetContexts() and read oraclePx for each perpetual market. The same context contains markPx and midPx.

### Does the Hyperliquid oracle API need an API key?

No. These commands read public perpetual market data without a wallet or API key.

### What is the difference between Hyperliquid oracle price and mark price?

oraclePx is the reference price supplied as an oracle price. markPx is the mark price used for liquidations and margin calculations. midPx is the midpoint between the best bid and best ask. This program reports the differences in basis points.

### Can I stream Hyperliquid oracle prices?

Yes. Run stream to subscribe to activeAssetCtx over WebSocket for up to 10 perpetual markets.

## Hyperliquid Oracle API program {#complete-program}

<<< @/../examples/hyperliquid-oracle-api.ts

## Related guides {#related}

- [Hyperliquid Price API](/guides/hyperliquid-price-api)
- [Hyperliquid Funding Rate API](/guides/hyperliquid-funding-rate-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Futures data from 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
