---
title: "Crypto Market Cap API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto market cap and Bitcoin dominance from Hyperliquid and nine other exchanges in TypeScript. Rank cryptocurrencies, download historical market cap data and compare fully diluted valuations."
faq:
  - q: "How do I calculate crypto market cap?"
    a: "Multiply the price of one coin by its circulating supply. A coin priced at 2 USD with 10 million coins in circulation has a market cap of 20 million USD."
  - q: "Is there a crypto market cap API without an API key?"
    a: "Every command in this program reads public exchange data and needs no API key. Each exchange applies its own rate limits."
  - q: "Is the combined value the total crypto market cap?"
    a: "The total covers only the assets you select, up to 30 per run. Market data websites that track thousands of cryptocurrencies report a larger total."
  - q: "What is the difference between market cap and fully diluted valuation?"
    a: "Market cap uses circulating supply. Fully diluted valuation uses maximum supply. The fdv command calculates both for Hyperliquid Spot tokens."
  - q: "Why do different sources report different market caps?"
    a: "Sources can use different prices, currencies and circulating supply figures. Wrapped and bridged tokens can also report a supply that differs from the underlying asset."
---

# Crypto market cap API in TypeScript and Node.js {#crypto-market-cap-api}

Crypto market capitalisation is the price of a cryptocurrency multiplied by its circulating supply. This TypeScript program calculates market caps using prices from Hyperliquid and nine other exchanges through the [Siebly SDKs](https://siebly.io/). It ranks the selected assets, calculates each asset's share of their combined value and builds a daily market cap history. All commands read public data without API keys.

## Install and rank cryptocurrencies by market cap {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-market-cap-api
cd crypto-market-cap-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-market-cap-api.mts` and run:

```sh
node crypto-market-cap-api.mts snapshot
node crypto-market-cap-api.mts snapshot --assets BTC,ETH,SOL,HYPE,PEPE --format json
node crypto-market-cap-api.mts snapshot --exchanges hyperliquid,bybit,coinbase,kraken --format csv --out market-caps.csv
```

The default snapshot covers 12 assets: BTC, ETH, USDC, BNB, XRP, SOL, TRX, DOGE, HYPE, ADA, SUI and LINK. Use `--assets` to select up to 30. `--out` creates a JSON or CSV file according to its extension and refuses to overwrite an existing file.

## Where the prices and circulating supply come from {#sources}

`USDMClient.getOpenInterestStatistics()` from the Binance SDK returns `CMCCirculatingSupply`, the circulating supply reported by Binance. The current snapshot reads the latest five-minute record. The same response includes the USD value of open interest in that Binance futures contract.

| Exchange | SDK | Price market |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot prices and futures supply data |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot |

The program converts USDT and USDC prices to USD using stablecoin prices from Coinbase and Kraken. If neither exchange is selected, it makes a separate conversion request. When a direct rate is missing, it derives one from USDC/USDT prices. If no rate is available, it excludes prices in that currency and records an error.

For each asset, the program takes the median USD Spot price. It uses the Hyperliquid perpetual price only if no Spot price is available. Each asset is counted once in the combined total, regardless of how many exchanges list it.

PEPE, SHIB and BONK use Binance futures contracts quoted per 1,000 tokens, such as `1000PEPEUSDT`. On Hyperliquid, the corresponding perpetuals are `kPEPE`, `kSHIB` and `kBONK`. Historical prices from these contracts are divided by 1,000 to get the price of one token.

## Calculate Bitcoin dominance and market cap categories {#dominance}

`totalMarketCapUsd` adds together the market caps of the assets with available data. Each asset's `sharePercent` is its market cap divided by that total. If you select all the default assets, the BTC percentage is Bitcoin's share of those 12 assets, which differs from Bitcoin dominance across the entire crypto market.

JSON output also includes these fields:

| Field | Meaning |
| --- | --- |
| `rank` | Position among the selected assets, starting with the largest market cap |
| `size` | `large` from 10 billion USD, `mid` from 1 billion USD and `small` below 1 billion USD |
| `spotVolumeUsd` | Combined 24-hour volume of the Spot markets returned |
| `perpetualVolumeUsd` | 24-hour volume of the Hyperliquid perpetual market |
| `volumeToMarketCapPercent` | Spot volume divided by market cap, as a percentage |
| `openInterestToMarketCapPercent` | Binance futures open interest divided by market cap, as a percentage |
| `priceRangePercent` | Difference between the highest and lowest exchange prices, divided by the calculated price |
| `quotes` | Original and converted price, volume and market cap for each exchange |

If an exchange fails or times out after 20 seconds, the program continues with the remaining exchanges and adds the failure to `errors`. An asset without supply or price data is listed in `unavailableAssets`. The CLI exits with code 1 if no usable data is returned.

## Provide your own circulating supply {#custom-supply}

Binance restricts API access from some locations and can return HTTP 451. Other assets have no Binance USD-M contract. To provide circulating supply yourself, create `supplies.json`:

```json
{
  "BTC": 20000000,
  "ETH": 120000000
}
```

These values are illustrative. Replace them with the supply figures you want to use, then run:

```sh
node crypto-market-cap-api.mts snapshot --assets BTC,ETH --supply-file supplies.json --exchanges hyperliquid,coinbase,kraken
```

The file applies to current snapshots. Assets missing from the file still use Binance supply data. If every selected asset has a supplied value, the snapshot makes no Binance supply request.

## Download historical crypto market cap data {#history}

```sh
node crypto-market-cap-api.mts history --assets BTC,ETH,SOL --days 7
node crypto-market-cap-api.mts history --assets BTC,ETH,SOL,HYPE --days 28 --source hyperliquid --format json --out history.json
node crypto-market-cap-api.mts history --assets BTC,ETH --days 14 --out history.csv
```

`history` returns 2 to 28 daily points, each stamped at 00:00 UTC. It combines the circulating supply recorded at that time with the closing price of the daily perpetual candle that ended at the same time. The default price source is Binance USD-M, in USDT. Add `--source hyperliquid` to use Hyperliquid perpetual candles, in USDC. Historical values stay in the source's quote currency.

If an asset is missing on a given day, that point has `complete: false` and lists the asset in `missingAssets`. The `change` field compares the first and last complete points. CSV export contains one combined row per day, while JSON also contains the individual assets and their shares.

## Compare two saved market cap snapshots {#compare}

```sh
node crypto-market-cap-api.mts snapshot --assets BTC,ETH,SOL --out earlier.json
# Run the next command later, for example the following day.
node crypto-market-cap-api.mts snapshot --assets BTC,ETH,SOL --out later.json
node crypto-market-cap-api.mts compare --before earlier.json --after later.json
```

The comparison only totals assets present in both files. Assets found in just one file appear under `added` or `removed`. For each common asset, it separates the market cap change into two parts:

- `priceEffectUsd`: the change in price multiplied by the earlier circulating supply.
- `supplyEffectUsd`: the change in circulating supply multiplied by the later price.

A positive `rankChange` means the asset moved to a higher position in the ranking.

## Rank Hyperliquid Spot tokens and calculate fully diluted valuation {#hyperliquid}

```sh
node crypto-market-cap-api.mts hyperliquid --top 20 --min-volume 10000
node crypto-market-cap-api.mts fdv --token HYPE
```

The `hyperliquid` command uses only the Hyperliquid SDK. `RestClient.getSpotAssetContexts()` returns Spot pairs and their prices and supplies in one request. The program reads USDC pairs, matches contexts to pairs by their API identifier and counts each token once. Tokens with no 24-hour trading volume are skipped.

Keep this ranking separate from the cross-exchange snapshot. Some Hyperliquid tokens report circulating supplies close to the limits of 63-bit or 64-bit integers; the program excludes those tokens and records them in `skipped`. Some wrapped tokens report a nominal supply. The UBTC context, for example, reports nearly 21 million tokens, so multiplying it by the price does not give the value of the tokens bridged to Hyperliquid.

The `fdv` command calls `getTokenDetails()` for a token name or token ID. It multiplies the token's mark price by circulating supply, total supply and maximum supply, returning the three valuations in USDC. A valuation is `null` when its supply is unavailable or close to one of the integer limits.

## Serve a crypto market cap dashboard and REST API {#serve}

```sh
node crypto-market-cap-api.mts serve --port 8787 --days 7
```

Open `http://127.0.0.1:8787` to see the ranked table and a chart of daily market caps. The chart leaves gaps where historical data is incomplete. The server listens only on the local computer and caches each data set for 60 seconds.

| Endpoint | Response |
| --- | --- |
| `/api/market-cap` | Current market caps, conversion rates and errors |
| `/api/market-cap.csv` | Current ranking as CSV |
| `/api/assets/BTC` | Market cap and exchange quotes for one asset |
| `/api/history` | Daily historical market caps |
| `/api/hyperliquid` | Hyperliquid Spot token ranking |

Use `--assets` and `--exchanges` with `serve` to set the assets and exchanges for that server.

## Import the market cap functions {#import}

```ts
import {
  marketCapSnapshot,
  marketCapHistory,
  fullyDilutedValuation,
} from "./crypto-market-cap-api.mts";

const snapshot = await marketCapSnapshot({
  assets: ["BTC", "ETH", "SOL", "HYPE"],
  exchanges: ["hyperliquid", "bybit", "coinbase", "kraken"],
});
for (const asset of snapshot.assets) {
  console.log(asset.rank, asset.asset, asset.marketCapUsd, asset.sharePercent);
}
console.log(snapshot.totalMarketCapUsd);
if (snapshot.errors.length) console.error(snapshot.errors);

const history = await marketCapHistory(["BTC", "ETH"], 7, "hyperliquid");
console.log(history.change);

const hype = await fullyDilutedValuation("HYPE");
console.log(hype.marketCapUsdc, hype.fullyDilutedValuationUsdc);
```

## Crypto market cap questions {#faq}

### How do I calculate crypto market cap?

Multiply the price of one coin by its circulating supply. A coin priced at 2 USD with 10 million coins in circulation has a market cap of 20 million USD.

### Is there a crypto market cap API without an API key?

Every command in this program reads public exchange data and needs no API key. Each exchange applies its own rate limits.

### Is the combined value the total crypto market cap?

The total covers only the assets you select, up to 30 per run. Market data websites that track thousands of cryptocurrencies report a larger total.

### What is the difference between market cap and fully diluted valuation?

Market cap uses circulating supply. Fully diluted valuation uses maximum supply. The fdv command calculates both for Hyperliquid Spot tokens.

### Why do different sources report different market caps?

Sources can use different prices, currencies and circulating supply figures. Wrapped and bridged tokens can also report a supply that differs from the underlying asset.

## Complete crypto market cap program {#complete-program}

<<< @/../examples/crypto-market-cap-api.ts

## Related crypto market data guides {#related}

- [Crypto price API](/guides/crypto-price-api): current and historical prices from 10 exchanges.
- [Crypto heatmap API](/guides/crypto-heatmap-api): visualise price changes across crypto markets.
- [Crypto index API](/guides/crypto-index-api): build an index with fixed or rebalanced weights.
- [Hyperliquid Token API](/guides/hyperliquid-token-api): token metadata, supply and genesis distributions.
- [HYPE price API](/guides/hype-api): HYPE prices, market cap and wallet valuations.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Meme coin API](/guides/crypto-meme-coin-api): meme coin prices and Hyperliquid funding across 10 exchanges.
