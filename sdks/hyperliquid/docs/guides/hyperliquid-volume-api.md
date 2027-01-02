---
title: "Hyperliquid Volume API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid trading volume in TypeScript across perpetual, Spot and HIP-3 markets. Rank markets, build volume profiles and detect volume spikes."
faq:
  - q: "How do I get Hyperliquid trading volume through the API?"
    a: "Call getPerpAssetContexts() for perpetual markets or getSpotAssetContexts() for Spot markets, and read dayNtlVlm and dayBaseVlm. Use getCandles() for historical volume."
  - q: "Does the Hyperliquid volume API need an API key?"
    a: "No. All commands in this program read public market data."
  - q: "Can I compare Hyperliquid Spot and perpetual volume?"
    a: "Yes. The markets command lists both market types and groups their volume. Each row identifies whether its market is Spot, a main-DEX perpetual or a HIP-3 perpetual."
---

# Hyperliquid Volume API in TypeScript and Node.js

Use the Hyperliquid volume API to find the most actively traded markets and analyse how trading volume changes over time. This program uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/) to read public data without a wallet or API key.

## Install the Hyperliquid TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-volume-api.mts`.

## List Hyperliquid markets by trading volume {#markets}

```sh
node hyperliquid-volume-api.mts markets --markets all --limit 20 --format table
node hyperliquid-volume-api.mts markets --markets spot --limit 20
node hyperliquid-volume-api.mts markets --markets xyz --min-volume 100000 --limit 10
```

Use `--markets main` for the main perpetual DEX, `spot` for Spot, `all` for every supported market, or a HIP-3 DEX name such as `xyz`. The default is `all`. Perpetual data comes from `getPerpAssetContexts()`, and Spot data comes from `getSpotAssetContexts()`, which returns readable pair names in this program after matching token metadata.

| Field | Meaning |
| --- | --- |
| `baseVolume24h` | Rolling 24-hour volume in the base asset |
| `quoteVolume24h` | Rolling 24-hour volume in the quote or collateral currency |
| `sharePercent` | Share of the selected markets' volume in the same quote currency |

The JSON output also groups volume by market type, DEX and currency. Shares are calculated separately for each currency because the program does not convert between currencies. Sorting by `quoteVolume24h` compares the reported numeric values directly. If one DEX fails during a scan across all markets, the program returns the remaining data and exits with code 2.

## Download historical Hyperliquid volume {#history}

```sh
node hyperliquid-volume-api.mts history --coins BTC,HYPE/USDC,xyz:AAPL --interval 1d --limit 30 --format csv --out volume.csv
```

Use a coin name for a main-DEX perpetual, a readable pair or identifier for Spot, and a DEX prefix for HIP-3. Pass up to 10 markets. Intervals are `5m`, `15m`, `1h`, `4h` and `1d`. The default is 48 hourly candles. Request 6 to 1,000 closed candles; Hyperliquid limits how much recent candle history it retains, so fewer candles may be returned.

The candle field `v` is base volume and `n` is the number of trades. The program estimates quote volume by multiplying base volume by the mean of the candle's high, low and close. `averageVolumeChangePercent` compares the average volume in the second half of the returned candles with the first half.

## Build a Hyperliquid volume profile {#profile}

```sh
node hyperliquid-volume-api.mts profile --coins BTC --interval 4h --limit 48 --bins 12 --format table
```

The profile divides the range of candle typical prices into 2 to 50 bins and assigns each candle's volume to one bin. It approximates where trading occurred; it does not distribute each candle across individual trades. The JSON output identifies `highestVolumeRange`.

## Detect Hyperliquid volume spikes {#spikes}

```sh
node hyperliquid-volume-api.mts spikes --coins BTC,ETH,HYPE --interval 15m --limit 96 --threshold 3
node hyperliquid-volume-api.mts watch --coins BTC --interval 5m --threshold 2 --every 60 --count 10
```

`relativeVolume` divides a candle's volume by the median volume of up to 20 preceding candles. At least five preceding candles are needed. The default spike threshold is 2. If the baseline is zero, `relativeVolume` is `null`. `watch` repeatedly checks the latest closed candle and prints JSON lines. Polling more often than the candle interval can repeat the same candle.

## Serve and export Hyperliquid volume data {#serve}

```sh
node hyperliquid-volume-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/history?coins=BTC,ETH&interval=1d&limit=14"
```

The local server supports `markets`, `history`, `profile`, `spikes` and `latest`. It caches responses for 15 seconds. To use Testnet, add `--testnet` to the command that starts the server.

For commands other than `watch` and `serve`, choose `--format json`, `csv` or `table`, and add `--out` to save the result to a new file. Saving table output writes JSON. To record `watch` output, redirect standard output to a file.

## Hyperliquid Volume API questions {#faq}

### How do I get Hyperliquid trading volume through the API?

Call getPerpAssetContexts() for perpetual markets or getSpotAssetContexts() for Spot markets, and read dayNtlVlm and dayBaseVlm. Use getCandles() for historical volume.

### Does the Hyperliquid volume API need an API key?

No. All commands in this program read public market data.

### Can I compare Hyperliquid Spot and perpetual volume?

Yes. The markets command lists both market types and groups their volume. Each row identifies whether its market is Spot, a main-DEX perpetual or a HIP-3 perpetual.

## Hyperliquid Volume API program {#complete-program}

<<< @/../examples/hyperliquid-volume-api.ts

## More Hyperliquid API guides {#related}

- [Hyperliquid Price API](/guides/hyperliquid-price-api)
- [Hyperliquid Volatility API](/guides/hyperliquid-volatility-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Compare crypto volume across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-volume-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
