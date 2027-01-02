---
title: "Crypto Heatmap API in TypeScript for Hyperliquid and 9 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto market heatmap in TypeScript with the Hyperliquid API and nine other crypto exchange SDKs. Size tiles by trading volume, colour them by price change and export SVG, JSON and CSV."
faq:
  - q: "How do I build a crypto heatmap API in TypeScript?"
    a: "Fetch market prices, price changes and trading volume from each exchange with the Siebly SDKs. Draw one tile per market, with area based on trading volume and colour based on the price change."
  - q: "Does a Hyperliquid heatmap need an API key?"
    a: "No. This guide uses public market data and needs no API key or wallet."
  - q: "Can I create a heatmap of all Hyperliquid markets?"
    a: "Yes. Use --scan for Hyperliquid perpetual markets, --spot for Hyperliquid Spot markets quoted in USDC, or --dex to scan a HIP-3 DEX."
  - q: "Why are Kraken tiles grey?"
    a: "The Kraken Spot ticker reports the opening price at the start of the current UTC day rather than a rolling 24-hour price. The program leaves that change unavailable instead of mixing different time periods."
---

# Crypto Heatmap API in TypeScript for Hyperliquid and 9 Exchanges

Build a crypto market heatmap in TypeScript that shows which markets are rising or falling and where trading is concentrated. Start with the Hyperliquid API using [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), or combine Hyperliquid with Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The same [Siebly](https://siebly.com/) maintainers publish all ten SDKs.

The program generates an SVG treemap, returns market breadth statistics and serves a dashboard that refreshes automatically. It reads public market data only.

## Install the crypto heatmap SDKs {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-heatmap
cd crypto-heatmap
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-heatmap-api.mts`.

## Create a Hyperliquid crypto heatmap {#hyperliquid}

```sh
node crypto-heatmap-api.mts --scan --limit 40 --svg hyperliquid.svg
```

`--scan` calls `RestClient.getPerpAssetContexts()` to read every active perpetual market on Hyperliquid's default DEX. The largest markets by 24-hour notional volume appear first. `--limit 40` keeps the 40 largest markets. Set `--limit 0` to include every matching market.

Each tile uses the Hyperliquid mid price, or the mark price if there is no mid price. The percentage change compares that price with `prevDayPx`. Delisted markets and markets without a usable price are excluded.

Scan Hyperliquid Spot markets quoted in USDC, or a HIP-3 perpetual DEX:

```sh
node crypto-heatmap-api.mts --spot --limit 30 --svg spot.svg
node crypto-heatmap-api.mts --dex xyz --min-volume 100000 --svg hip3.svg
```

Replace `xyz` with a HIP-3 DEX that uses USD, USDC or USDT as collateral. The Spot scan includes only USDC pairs so that all tile values use the same currency.

## Compare crypto markets across 10 exchanges {#exchanges}

```sh
node crypto-heatmap-api.mts --assets BTC,ETH,SOL,HYPE --exchanges hyperliquid,binance,bybit,okx,bitget,kucoin,gateio,coinbase,kraken,htx --svg markets.svg
```

| Exchange | SDK method | Market |
| --- | --- | --- |
| Hyperliquid | `RestClient.getPerpAssetContexts()` | Perpetual, USDC |
| Binance | `MainClient.get24hrChangeStatistics()` | Spot, USDT |
| Bybit | `RestClientV5.getTickers()` | Spot, USDT |
| OKX | `RestClient.getTickers()` | Spot, USDT |
| Bitget | `RestClientV2.getSpotTicker()` | Spot, USDT |
| KuCoin | `SpotClient.getTickers()` | Spot, USDT |
| Gate.io | `RestClient.getSpotTicker()` | Spot, USDT |
| Coinbase | `CBAdvancedTradeClient.getPublicProducts()` | Spot, USD |
| Kraken | `SpotClient.getTicker()` | Spot, USD |
| HTX | `SpotClient.getTickers()` and `SpotClient.get24hMarketSummary()` | Spot, USDT |

Without arguments, the program requests twelve default assets from all ten exchanges. You can pass up to 30 assets. Exchanges are queried in parallel. If one exchange fails or an asset is not listed there, the output records that problem and the other markets still appear.

## Understand heatmap size, colour and market breadth {#layout}

By default, a tile's area is proportional to its 24-hour trading volume in the quote currency. USD, USDC and USDT values are treated as approximately equivalent for layout. The program keeps a very small minimum area for markets with no volume and uses equal areas if every market has zero volume. Volume is an approximate measure for Kraken, where the program multiplies 24-hour volume by the volume-weighted average price.

To give every market the same area, and to change how sensitive the colours are:

```sh
node crypto-heatmap-api.mts --scan --size equal --scale 10 --svg equal.svg
```

Green tiles are rising, red tiles are falling and grey tiles are unchanged or have no change value. Darker green and darker red indicate larger movements. With the default `--scale 5`, a movement of 5% or more in either direction receives the darkest colour.

The JSON output also includes market breadth: the number of rising, falling and unchanged tiles, plus the median price change. These statistics describe only the tiles retained after filtering and limiting. The result is not a synchronous snapshot, because each exchange responds at a slightly different time.

## Export crypto heatmap data as JSON, CSV or SVG {#export}

```sh
node crypto-heatmap-api.mts --exchanges hyperliquid,coinbase --format json --out heatmap.json --svg heatmap.svg
node crypto-heatmap-api.mts --scan --format csv --out heatmap.csv
```

`--format csv` prints CSV to standard output. Files written by `--out` and `--svg` are not overwritten if they already exist. You can open the SVG file in a browser and hover over a tile to see its price, change and volume.

## Serve a live crypto heatmap dashboard {#serve}

```sh
node crypto-heatmap-api.mts --serve --port 8787
```

Open `http://127.0.0.1:8787`. The dashboard refreshes every 30 seconds, and the server reuses exchange responses for 15 seconds to reduce repeated requests.

| Endpoint | Response |
| --- | --- |
| `/` | HTML dashboard |
| `/api/heatmap` | JSON with summary, exchange status and tile coordinates |
| `/heatmap.svg` | SVG heatmap |
| `/heatmap.csv` | CSV market data |

The server listens on `127.0.0.1`. If you expose it through another service, add your own access controls and request limits.

## Create a Hyperliquid Testnet heatmap {#testnet}

```sh
node crypto-heatmap-api.mts --scan --testnet --limit 20 --svg testnet.svg
```

`--testnet` uses Hyperliquid Testnet and only the Hyperliquid SDK.

## Frequently asked questions {#faq}

### How do I build a crypto heatmap API in TypeScript?

Fetch market prices, price changes and trading volume from each exchange with the Siebly SDKs. Draw one tile per market, with area based on trading volume and colour based on the price change.

### Does a Hyperliquid heatmap need an API key?

No. This guide uses public market data and needs no API key or wallet.

### Can I create a heatmap of all Hyperliquid markets?

Yes. Use `--scan` for Hyperliquid perpetual markets, `--spot` for Hyperliquid Spot markets quoted in USDC, or `--dex` to scan a HIP-3 DEX.

### Why are Kraken tiles grey?

The Kraken Spot ticker reports the opening price at the start of the current UTC day rather than a rolling 24-hour price. The program leaves that change unavailable instead of mixing different time periods.

## Complete crypto heatmap API program {#complete-program}

<<< @/../examples/crypto-heatmap-api.ts

## Related guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Crypto market cap API](/guides/crypto-market-cap-api): rank cryptocurrencies by market capitalisation and track historical changes.
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api): list and read builder-deployed perpetual markets.
- [Hyperliquid chart API](/guides/hyperliquid-chart-api): draw live candlestick charts.
- [Crypto market screener API](/guides/crypto-market-screener-api): filter markets by volume, price and spread.
- [Siebly exchange SDKs](https://siebly.io/): explore all ten TypeScript SDKs.

## Crypto market sentiment API {#crypto-market-sentiment-api}

To calculate a sentiment score for each asset and compare it across exchanges, see the [crypto market sentiment API guide](/guides/crypto-market-sentiment-api).
