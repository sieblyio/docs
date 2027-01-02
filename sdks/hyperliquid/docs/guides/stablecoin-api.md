---
title: "Stablecoin API in TypeScript: USDC, USDT and depeg monitoring for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Read stablecoin prices from Hyperliquid and nine other exchanges in TypeScript. Convert USDC, USDT and other dollar stablecoins to USD, detect depegs, value Hyperliquid wallet balances and export CSV."
---

# Stablecoin API in TypeScript for 10 exchanges {#stablecoin-api}

A **stablecoin API** returns the market prices of tokens designed to track a currency, such as USDC and USDT against the US dollar. Use the [Siebly SDKs](https://siebly.io/) to discover stablecoin Spot markets on Hyperliquid and nine other exchanges, calculate their USD prices and record when a price moves away from one dollar. Every command in the [complete program](#complete-program) is read-only and needs no API key.

## Stablecoin markets on 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `--exchanges` | List Spot markets | Read an order book |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `RestClient.getSpotMetadata()` | `RestClient.getOrderBook()` |
| Binance | `binance` | `binance` | `MainClient.getExchangeInfo()` | `MainClient.getOrderBook()` |
| Bybit | `bybit-api` | `bybit` | `RestClientV5.getInstrumentsInfo()` | `RestClientV5.getOrderbook()` |
| OKX | `okx-api` | `okx` | `RestClient.getInstruments()` | `RestClient.getOrderBook()` |
| Bitget | `bitget-api` | `bitget` | `RestClientV3.getInstruments()` | `RestClientV2.getSpotOrderBookDepth()` |
| KuCoin | `kucoin-api` | `kucoin` | `SpotClient.getSymbols()` | `SpotClient.getOrderBookLevel100()` |
| Gate.io | `gateio-api` | `gateio` | `RestClient.getSpotCurrencyPairs()` | `RestClient.getSpotOrderBook()` |
| Coinbase | `coinbase-api` | `coinbase` | `CBAdvancedTradeClient.getPublicProducts()` | `CBAdvancedTradeClient.getPublicProductBook()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `SpotClient.getAssetPairs()` | `SpotClient.getOrderBook()` |
| HTX | `@siebly/htx-api` | `htx` | `SpotClient.getTradingSymbols()` | `SpotClient.getMarketDepth()` |

The program recognises USDC, USDT, USDT0, DAI, USDE, FDUSD, PYUSD, USDS, USD1, RLUSD, USDH, TUSD and USDD. It selects active Spot markets between two of these tokens, or between one of them and USD. USDT0 remains a separate asset from USDT.

## Install and list Hyperliquid stablecoin markets {#install}

Use Node.js 24 or later:

```sh
mkdir stablecoin-api
cd stablecoin-api
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `stablecoin-api.mts` and run:

```sh
node stablecoin-api.mts markets --exchanges hyperliquid --format table
node stablecoin-api.mts markets --assets USDC,USDT --format csv --out exports/stablecoin-markets.csv
```

Hyperliquid identifies many Spot pairs with values such as `@166`. The program reads `getSpotMetadata()` to match each identifier to its base and quote tokens, so it also works when Testnet uses different identifiers. The `symbol` field contains the exchange's identifier, and `pair` contains the readable name, such as `USDT0/USDC`. Omit `--exchanges` to query all ten exchanges.

## Get stablecoin prices in USD {#snapshot}

```sh
node stablecoin-api.mts snapshot --format table
node stablecoin-api.mts snapshot --exchanges hyperliquid --assets USDC,USDT0,USDE --references --quantity 5000
```

The JSON response contains:

- `quotes`: best bid and ask, midpoint, spread, depth close to the midpoint and an estimated sale for each order book.
- `valuations`: the USD price of each selected stablecoin on each exchange, its deviation from one dollar and the markets used to calculate it.
- `summaries`: the median, lowest and highest USD price across the selected exchanges.
- `unavailable`: assets without a USD price on that exchange, with the reason.
- `errors`: failed requests. If one exchange fails, the other exchanges still return data and `partial` is `true`.

Deviations are measured in basis points. One basis point is 0.01%, so a price of 0.995 USD is 50 basis points below the peg. The default threshold is 50 basis points above or below one dollar; change it with `--threshold-bps`.

Hyperliquid quotes stablecoins such as USDT0 in USDC. To convert these prices to USD in a Hyperliquid-only snapshot, add `--references`, which reads the USDC/USD and USDT/USD markets from Coinbase and Kraken. The default snapshot across all ten exchanges already includes both. The program prefers direct USD markets and routes through USDC and USDT. When an exchange has no suitable USD route, it uses the median direct USD price from the other exchanges queried in the same snapshot. The `source` field is then `cross-exchange`, and `path` lists the conversion markets. Without any exchange that provides a direct USD price, `valuations` is empty, but `quotes` still shows each market's `relativeDeviationBps` against its own quote currency.

By default, the program reads up to 12 order books per exchange and caches market lists for five minutes. Increase `--max-markets` to read more markets, up to 100.

## Check order book liquidity before valuing a stablecoin {#liquidity}

```sh
node stablecoin-api.mts snapshot --assets USDC,USDT,DAI --quantity 10000 --max-spread-bps 30 --format csv --out exports/stablecoins.csv
```

Each quote's `sale` estimates the result of selling the requested quantity of the base asset into the current bids. It reports the filled and unfilled quantities and the average price in the quote currency. The KuCoin adapter uses `getOrderBookLevel100()`. The other centralised exchanges are queried with a depth of 20 levels, and Hyperliquid uses the SDK's default order book. `bidDepth` and `askDepth` are quantities of the base asset within 0.1% of the midpoint among the returned levels.

The USD calculation excludes order books with a missing side and books whose spread exceeds `--max-spread-bps`, which defaults to 100. Those books remain in `quotes` with `bookStatus` set to `no-liquidity` or `wide-spread`. CSV output contains the USD valuations. The `--out` option refuses to overwrite an existing file.

## Record stablecoin depeg alerts {#monitor}

```sh
node stablecoin-api.mts monitor --assets USDC,USDT,DAI --threshold-bps 30 --samples 60 --every 60 --out exports/stablecoin-monitor.jsonl
```

The monitor prints one JSON line per sample and optionally saves the same records to a new file. An `alerts` entry is created when the first sample is outside the threshold, when a stablecoin moves outside it, or when it returns to `within-range`. Repeated samples with the same status do not create another alert. If a price is temporarily unavailable, the monitor keeps the last known status instead of reporting a recovery. Press Ctrl+C to stop early.

## Value stablecoins in a Hyperliquid wallet {#wallet}

```sh
node stablecoin-api.mts wallet --wallet 0xYOUR_PUBLIC_WALLET --references
```

Replace the example with a public wallet address, or set `HYPERLIQUID_ACCOUNT_ADDRESS`. The program calls `RestClient.getSpotBalances()` and multiplies each recognised stablecoin balance by its USD price. `pricedValueUsd` adds the balances that have a price, and `unpricedAssets` lists those that do not. The `hold` field contains the held balance reported by Hyperliquid, which is part of `amount`. This command reads HyperCore Spot balances only.

## Serve stablecoin prices from a local REST API {#api}

```sh
node stablecoin-api.mts serve --port 8797
```

In another terminal:

```sh
curl "http://127.0.0.1:8797/stablecoins?exchanges=hyperliquid&assets=USDC,USDT0&references=true"
curl "http://127.0.0.1:8797/stablecoins/markets?exchanges=coinbase,kraken"
curl -fo stablecoins.csv "http://127.0.0.1:8797/stablecoins?assets=USDC,USDT&format=csv"
```

The server caches identical snapshots for 15 seconds. It listens on `127.0.0.1` and has no authentication.

| HTTP status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter |
| 404 | An unknown endpoint |
| 405 | A request method other than GET or HEAD |
| 500 | An unexpected failure |
| 502 | No selected exchange returned market data |
| 503 | Too many concurrent requests |

## Use Hyperliquid Testnet {#testnet}

```sh
node stablecoin-api.mts markets --testnet
node stablecoin-api.mts snapshot --testnet
```

Testnet reads only Hyperliquid Testnet and does not use Mainnet USD references. Read each quote's `relativeDeviationBps` to compare its midpoint with its quote currency. If you later add exchange API keys for trading, apply strict IP whitelists where supported and grant the minimum permissions required.

## Stablecoin API questions {#faq}

### Is there a free stablecoin API?

This program uses public Spot market data from all ten exchanges. You can run it without creating an exchange API key, subject to each exchange's rate limits.

### How do I detect a USDC or USDT depeg?

Run `monitor` with `--assets USDC,USDT` and set `--threshold-bps`. For example, `--threshold-bps 100` reports prices below 0.99 USD or above 1.01 USD.

### Why is a stablecoin missing from an exchange?

The exchange may not list an active Spot market between that stablecoin and USD or another recognised stablecoin. An order book may also be empty or have a wide spread, or the market may fall outside the limit set by `--max-markets`. Check `unavailable` for the reason reported by the program.

### Does the stablecoin API support euro stablecoins?

The program covers dollar stablecoins only. For conversions between other currencies and cryptocurrencies, use the [crypto converter API](/guides/crypto-converter-api).

## Complete stablecoin API program {#complete-program}

<<< @/../examples/stablecoin-api.ts

## Related stablecoin and price guides {#related}

- [Crypto Spot API](/guides/crypto-spot-api): read Spot prices for other cryptocurrencies.
- [Crypto converter API](/guides/crypto-converter-api): convert amounts between currencies.
- [Hyperliquid wallet API](/guides/hyperliquid-wallet-api): read other wallet balances.
- [Crypto order book API](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html): examine market depth.
- [Hyperliquid HyperEVM API](/guides/hyperliquid-hyperevm-api): compare HyperCore and HyperEVM balances.
- [Siebly crypto exchange SDKs](https://siebly.com/): choose an SDK for each exchange.
