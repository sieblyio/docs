---
title: "Crypto trading pairs API in TypeScript: list markets on 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "List crypto trading pairs from Hyperliquid, Binance and eight other exchanges in TypeScript and Node.js. Find which exchanges list a coin, map trading symbols, read tick and lot sizes, and detect new listings and delistings without an API key."
faq:
  - q: "How do I get a list of all crypto trading pairs in TypeScript?"
    a: "Install the Siebly SDK for the exchange and call its public market metadata method. For Hyperliquid, `RestClient.getPerpMetadata()` returns perpetual markets and `getSpotMetadata()` returns Spot pairs. For Binance Spot, call `MainClient.getExchangeInfo()`."
  - q: "Is there a crypto trading pairs API without an API key?"
    a: "Yes. All ten SDKs download these market lists from public endpoints without an API key or wallet."
  - q: "How do I find which exchanges list a cryptocurrency?"
    a: "Download the market list from each exchange and filter by the base asset. The cross-exchange program does this with `--base`, for example `node crypto-trading-pairs.mts --base SOL`."
  - q: "How can I detect new crypto exchange listings?"
    a: "Save successive lists of markets and compare their symbols. Run the cross-exchange program with `--track markets-state.json` to report added and removed markets, status changes and changes to order limits."
  - q: "How do I convert a trading symbol from one exchange to another?"
    a: "Read the base and quote assets from each exchange's market metadata and combine them as `BASE/QUOTE`. Keep the exchange's original symbol as well, because data and order requests use that symbol."
  - q: "Why are delisted crypto pairs missing from an exchange API?"
    a: "Some exchanges stop returning a market after delisting it. Others continue to return it with a status such as offline or delisted. Comparing saved snapshots detects both cases."
---

# Crypto trading pairs API in TypeScript: list markets on 10 exchanges

A crypto trading pairs API returns every market listed by an exchange, with its trading symbol, status and order limits. Binance and OKX name their Bitcoin and USDT markets `BTCUSDT` and `BTC-USDT`, while Kraken names its Bitcoin and US dollar market `XBTUSD`. The open-source [Siebly SDKs](https://siebly.io/) download these lists from Hyperliquid and nine other exchanges without an API key.

## List Hyperliquid Spot and perpetual markets {#hyperliquid}

Install the Hyperliquid SDK with `npm install @siebly/hyperliquid-api`. Save this file as `hyperliquid-trading-pairs.mts`. The commands below use Node.js 24 or later.

<<< @/../examples/hyperliquid-trading-pairs.ts

```sh
node hyperliquid-trading-pairs.mts
node hyperliquid-trading-pairs.mts HYPE
node hyperliquid-trading-pairs.mts TSLA --hip3
```

The optional argument filters the output by the text of the pair. `getSpotMetadata()` stores each Spot pair as two token indices, which the example resolves through the `tokens` array. For example, Hyperliquid identifies the `HYPE/USDC` Spot pair as `@107`.

Each perpetual's base name is in `meta.universe`, and its collateral token index is `meta.collateralToken`. With `--hip3`, `getAllPerpMetadata()` also returns HIP-3 markets, whose names include the DEX prefix, for example `xyz:TSLA`. The example prints the numeric asset ID used when placing orders and leaves out delisted perpetuals. See [Hyperliquid market data](/guides/market-data#asset-ids) for the asset ID numbering.

## Crypto trading pair APIs for 10 exchanges {#exchanges}

| Exchange | SDK | Markets downloaded | SDK method |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | Spot, perpetuals, optional HIP-3 | `RestClient.getSpotMetadata()`, `getPerpMetadata()`, `getAllPerpMetadata()` |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | Spot | `MainClient.getExchangeInfo()` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | Spot | `RestClientV5.getInstrumentsInfo()` |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | Spot | `RestClient.getInstruments()` |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | Spot | `RestClientV3.getInstruments()` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | Spot | `SpotClient.getSymbols()` |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | Spot | `RestClient.getSpotCurrencyPairs()` |
| [Coinbase](https://docs.siebly.com/coinbase/guides/market-data.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | Spot | `CBAdvancedTradeClient.getPublicProducts()` |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | Spot | `SpotClient.getAssetPairs()` |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | Spot | `SpotClient.getTradingSymbols()` |

For perpetual contracts on the nine centralised exchanges, see the [crypto futures API guide](/guides/crypto-futures-api).

## Download all crypto trading pairs {#download}

```sh
mkdir crypto-trading-pairs
cd crypto-trading-pairs
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the following program as `crypto-trading-pairs.mts`:

<<< @/../examples/crypto-trading-pairs.ts

```sh
node crypto-trading-pairs.mts --summary
node crypto-trading-pairs.mts --base ETH,SOL --quote USDC,USDT,USD
node crypto-trading-pairs.mts --exchanges hyperliquid --type spot
node crypto-trading-pairs.mts --exchanges binance,kraken --inactive --limit 100
```

By default, the program downloads markets from all 10 exchanges, then prints a summary and the first 30 active markets. Add `--inactive` to include halted, restricted and delisted markets that the exchanges still return. If one exchange fails or takes longer than 30 seconds, the program prints the other exchanges' results, reports the error and exits with status 1.

## Find which crypto exchanges list a coin {#find-coin}

Set `--base` to the asset's ticker:

```sh
node crypto-trading-pairs.mts --base HYPE --limit 100
node crypto-trading-pairs.mts --exchanges hyperliquid --base UBTC --type spot
```

The filter matches the base asset exactly. Hyperliquid's Spot market for Unit Bitcoin uses `UBTC`, while its Bitcoin perpetual uses `BTC`, so search for both names if you need both Hyperliquid markets. HIP-3 assets keep their DEX prefix, such as `--base xyz:TSLA`.

Unrelated tokens can share a ticker across exchanges. Compare their contract addresses before treating markets with the same ticker as the same asset.

## Map crypto trading symbols between exchanges

Every result keeps the exchange's original symbol in `symbol` and adds a normalised `pair` in the form `BASE/QUOTE`. Use `pair` to look up a market and `symbol` in requests to that exchange.

| Exchange | Example `symbol` | Normalised `pair` |
| --- | --- | --- |
| Hyperliquid perpetual | `BTC` | `BTC/USDC` |
| Hyperliquid Spot | `@107` for HYPE | `HYPE/USDC` |
| Binance | `BTCUSDT` | `BTC/USDT` |
| Bybit | `BTCUSDT` | `BTC/USDT` |
| OKX | `BTC-USDT` | `BTC/USDT` |
| Bitget | `BTCUSDT` | `BTC/USDT` |
| KuCoin | `BTC-USDT` | `BTC/USDT` |
| Gate.io | `BTC_USDT` | `BTC/USDT` |
| Coinbase | `BTC-USD` | `BTC/USD` |
| Kraken | `XBTUSD` | `BTC/USD` |
| HTX | `btcusdt` | `BTC/USDT` |

Kraken uses older asset codes such as `XXBT`, `XETH` and `ZUSD`. The program converts a fixed list of those codes and leaves other codes unchanged, because Kraken also lists tokens whose names start with X or Z. USD, USDT and USDC remain separate quote currencies.

Bitget returns tokenised stocks in its `SPOT` category, and the program includes those instruments in its output.

## Read tick sizes, lot sizes and minimum orders {#limits}

- `priceTick` is the smallest price increment, in the quote currency.
- `sizeStep` is the smallest quantity increment, in the base asset.
- `minSize` is the minimum order quantity, in the base asset.
- `minValue` is the minimum order value, in the quote currency.

A field is `null` when the downloaded response has no value for it or the published value is zero. Bitget and HTX publish decimal precision for prices and quantities, which the program converts to increments: two decimal places becomes `0.01`. For OKX, the instruments response used here has no minimum order value, and HTX's trading symbol response supplies neither minimum field.

Hyperliquid does not publish a fixed price tick for each market. Its prices can have up to five significant figures, with further limits on decimal places based on the market's size decimals. Integer prices are always allowed. The program sets Hyperliquid's `priceTick` to `null` and its `minValue` to 10, the minimum order value for Hyperliquid markets.

The `status` field retains the exchange's status, with a few additions for Coinbase products that are online but disabled, cancel-only, in an auction or view-only. Kraken markets marked `post_only` or `cancel_only` count as inactive. Hyperliquid Spot metadata has no trading status, so every Spot pair it returns is marked `listed`.

## Detect new crypto listings and delistings {#listings}

Use `--track` to save the complete catalogue and compare it with the next run:

```sh
node crypto-trading-pairs.mts --track markets-state.json --summary
node crypto-trading-pairs.mts --track markets-state.json --summary
```

The first run saves a snapshot. Each later run reports four kinds of change:

| Change | Meaning |
| --- | --- |
| `added` | A market appears that was absent from the previous snapshot |
| `removed` | A market no longer appears in the exchange's response |
| `status` | The exchange changed the market's trading status |
| `rules` | A price tick, size step or minimum order changed |

Some exchanges remove a delisted market from their list, while others keep it and change its status. Check both `removed` and `status` to detect delistings.

The tracking file stores every market returned by each exchange, including inactive markets, regardless of the filters used for printing. If an exchange request fails, its previous snapshot remains in the file and no removals are reported for that exchange. The file is replaced atomically after the new content has been written. Keep separate tracking files for runs with and without `--hip3`, and run only one process against each tracking file.

Add `--watch` to repeat the comparison. The following command takes 12 snapshots at five-minute intervals:

```sh
node crypto-trading-pairs.mts --track markets-state.json --watch --interval 300 --count 12 --summary
```

## Export crypto trading pairs to CSV and JSON {#export}

```sh
node crypto-trading-pairs.mts --csv markets.csv --json markets.json --summary
node crypto-trading-pairs.mts --quote EUR --csv eur-markets.csv --summary
```

Both exports contain all markets matching the filters, independently of the console's `--limit`. The JSON file also contains the capture time, the selected exchanges and any errors. `null` values are empty cells in the CSV file.

## Serve crypto trading pairs from a local JSON API {#serve}

```sh
node crypto-trading-pairs.mts --serve --port 8787
```

In another terminal:

```sh
curl "http://127.0.0.1:8787/markets?base=ETH&quote=USDC,USDT"
curl "http://127.0.0.1:8787/markets?exchanges=hyperliquid,coinbase&limit=50&offset=50"
```

The server listens on `127.0.0.1` and caches the downloaded catalogue for 60 seconds. Responses include `total`, `offset` and `limit` for pagination. Query parameters `base`, `quote`, `type`, `inactive` and `exchanges` filter the results. Any omitted filter uses the value given when the server started.

## Command options

| Option | Default | Values |
| --- | --- | --- |
| `--exchanges` | All 10 | Comma-separated lowercase names: `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--base` | All | Comma-separated base assets |
| `--quote` | All | Comma-separated quote assets |
| `--type` | Both | `spot` or `perpetual` |
| `--inactive` | Off | Include markets that are not fully open for trading |
| `--hip3` | Off | Include Hyperliquid HIP-3 perpetual markets |
| `--limit` | 30 | Maximum number of markets printed |
| `--summary` | Off | Print only the per-exchange summary and tracking changes |
| `--csv`, `--json` | No file | Export paths |
| `--track` | No file | Tracking snapshot path |
| `--watch` | Off | Repeat the download; requires `--track` |
| `--count` | 10 | Number of downloads in watch mode |
| `--interval` | 300 | Seconds between downloads, minimum 60 |
| `--serve` | Off | Start the local JSON API |
| `--port` | 8787 | Local API port |

## Frequently asked questions

### How do I get a list of all crypto trading pairs in TypeScript?

Install the Siebly SDK for the exchange and call its public market metadata method. For Hyperliquid, `RestClient.getPerpMetadata()` returns perpetual markets and `getSpotMetadata()` returns Spot pairs. For Binance Spot, call `MainClient.getExchangeInfo()`.

### Is there a crypto trading pairs API without an API key?

Yes. All ten SDKs download these market lists from public endpoints without an API key or wallet.

### How do I find which exchanges list a cryptocurrency?

Download the market list from each exchange and filter by the base asset. The cross-exchange program does this with `--base`, for example `node crypto-trading-pairs.mts --base SOL`.

### How can I detect new crypto exchange listings?

Save successive lists of markets and compare their symbols. Run the cross-exchange program with `--track markets-state.json` to report added and removed markets, status changes and changes to order limits.

### How do I convert a trading symbol from one exchange to another?

Read the base and quote assets from each exchange's market metadata and combine them as `BASE/QUOTE`. Keep the exchange's original symbol as well, because data and order requests use that symbol.

### Why are delisted crypto pairs missing from an exchange API?

Some exchanges stop returning a market after delisting it. Others continue to return it with a status such as offline or delisted. Comparing saved snapshots detects both cases.

## Related crypto market and trading guides

- [Place, check and cancel crypto orders on 10 exchanges](/guides/crypto-trading-api).
- [Read crypto futures contract specifications](/guides/crypto-futures-api).
- [Get Bitcoin and crypto prices](/guides/crypto-price-api).
- [Download historical crypto data](/guides/historical-crypto-data-api).
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/).
- [Binance SDK overview](https://siebly.io/sdk/binance/).

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |
