---
title: "Hyperliquid Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid Spot API with the @siebly/hyperliquid-api TypeScript SDK to list Spot pairs, read prices, order books, candles and trades, stream live data, value balances and place Spot orders."
---

# Hyperliquid Spot API in TypeScript and Node.js {#hyperliquid-spot-api}

The Hyperliquid Spot API gives your application access to Spot token markets on Hyperliquid. With the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK, you can discover Spot pairs by readable names such as `HYPE/USDC`, retrieve prices and market depth, download candles, stream trades and read token balances. The same SDK sends and cancels signed Spot orders.

The program on this page combines these tasks into one Node.js application. Market data and account reads need no private key. Orders and cancellations are dry runs unless you add `--send`.

## Install and run the Spot API example {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-spot-program) as `hyperliquid-spot-api.mts`, then run:

```sh
node hyperliquid-spot-api.mts markets --quote USDC --limit 20
node hyperliquid-spot-api.mts snapshot --pair HYPE/USDC
```

Public requests use Mainnet by default. Add `--testnet` to any command to use Hyperliquid Testnet. Mainnet and Testnet have separate markets, token identifiers and balances, so resolve pairs on the network you intend to use.

## List Hyperliquid Spot pairs and tokens {#spot-pairs}

`RestClient.getSpotAssetContexts()` returns Spot metadata and current market contexts together. The metadata contains two lists:

| Field | Meaning |
| --- | --- |
| `tokens` | Token names, indexes, unique token IDs and size precision |
| `universe` | Spot pairs, each referring to a base token and a quote token by index |
| Market contexts | Mid price, mark price, previous day price, daily volume and token supply |

Some Spot pairs have readable API names, such as `PURR/USDC`. Many others use identifiers such as `@107`, which is `HYPE/USDC` on Mainnet. The program joins the token indexes to build readable pair names and matches market contexts to pairs by their coin identifier, because the contexts are not guaranteed to follow the order of the pair list.

Filter the results by quote token or search text:

```sh
node hyperliquid-spot-api.mts markets --search HYPE --format csv --out data/hype-pairs.csv
node hyperliquid-spot-api.mts markets --testnet --limit 10
```

The output includes the token ID, so you can distinguish tokens that share a name. Your application can pass either a readable pair or the API's coin identifier to the other commands.

## Read Spot prices, order books, candles and trades {#spot-market-data}

```sh
# Order book depth and spread
node hyperliquid-spot-api.mts book --pair HYPE/USDC --limit 10

# Closed hourly candles exported to CSV
node hyperliquid-spot-api.mts candles --pair HYPE/USDC --interval 1h --hours 48 --closed-only --format csv --out data/hype-candles.csv

# Recent public trades
node hyperliquid-spot-api.mts trades --pair PURR/USDC --limit 20
```

| Command | SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getSpotAssetContexts()`, `getOrderBook()`, `getRecentTrades()` | Current prices, daily volume, order book and recent trades |
| `book` | `getOrderBook()` | Best bid and ask, spread, and cumulative size and value on each side |
| `candles` | `getCandles()` | Open, high, low, close, volume and trade count for each candle |
| `trades` | `getRecentTrades()` | Recent trades, newest first, with duplicates removed |

A mid price can be `null` when there is no midpoint for a market. The program preserves that value instead of treating it as zero.

The candle intervals range from `1m` to `1M`. Hyperliquid retains only a limited number of recent candles for each interval, so a request for a long period can return less history than requested. Use `--closed-only` to exclude the candle that is still open. For longer downloads, see the [historical crypto data API guide](/guides/historical-crypto-data-api).

Every JSON export keeps the original decimal strings returned for prices in candles and trades. To save any command's output, add `--out FILE`. Files are written with permissions that restrict access to your user.

## Stream live Hyperliquid Spot data {#spot-websocket}

```sh
node hyperliquid-spot-api.mts stream --pair HYPE/USDC --seconds 60 --out data/hype-stream.jsonl
```

`WebsocketClient` subscribes to the order book, trades, one minute candles and the Spot market context. Set `HYPERLIQUID_ACCOUNT_ADDRESS` as well to include Spot balance updates through `spotState`. Each update is printed as one JSON line and, when `--out` is given, appended to a JSON Lines recording.

The SDK reconnects automatically and restores subscriptions. After a reconnect, the program requests a fresh order book if no new book has arrived. Streamed trades are deduplicated within a bounded set of recent trade IDs. Stop the stream with Ctrl+C; the program closes the connection and finishes writing the recording.

## Read and value Hyperliquid Spot balances {#spot-balances}

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
node hyperliquid-spot-api.mts account --out data/spot-account.json
node hyperliquid-spot-api.mts account --format csv --out data/spot-balances.csv
```

Replace the example address with the account you want to read. The account command calls `getSpotBalances()`, `getOpenOrders()` and `getUserFills()`, then keeps only the Spot orders and fills. It estimates each token's value in USDC using that token's most active USDC Spot pair and lists any tokens without such a pair separately.

`total` is the whole token balance and `hold` is the amount reserved, for example by open orders. The program calculates available balance as the difference between them. This report covers Spot balances only. For perpetuals and other exchanges, use the [crypto portfolio API guide](/guides/crypto-portfolio-api).

## Place and cancel Hyperliquid Spot orders {#spot-orders}

Start on Testnet:

```sh
node hyperliquid-spot-api.mts order --testnet --pair PURR/USDC --side buy --price 0.02 --size 100
```

This prints the prepared order without sending it. The program checks that the selected market is a Spot market, rounds the size down to the token's `szDecimals` and adjusts the price to Hyperliquid's Spot precision rules. Spot prices can have at most five significant figures and at most `8 - szDecimals` decimal places; integer prices are allowed. Buy prices are rounded down and sell prices are rounded up.

To send an order, store your account address and an approved API wallet key in a private `.env` file, add that file to `.gitignore`, and add `--send`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node --env-file=.env hyperliquid-spot-api.mts order --testnet --pair PURR/USDC --side buy --price 0.02 --size 100 --send

node --env-file=.env hyperliquid-spot-api.mts cancel --testnet --pair PURR/USDC --order-id 123456789
node --env-file=.env hyperliquid-spot-api.mts cancel --testnet --pair PURR/USDC --order-id 123456789 --send
```

Orders are post-only limit orders and include a unique client order ID. The program checks the individual order status in the response, because a successful request can still contain a rejected order. If a request times out, check the account's orders before sending another one. See [error handling](/guides/errors#order-results). Without `--testnet`, `--send` places a Mainnet order with real funds.

Use a dedicated API wallet with an expiry and only the permissions it needs. Keep its key on your server, restrict access with strict IP whitelists wherever supported, and never expose the key in browser code.

## Serve a live Spot dashboard and JSON API {#spot-dashboard}

```sh
node hyperliquid-spot-api.mts serve --pair HYPE/USDC --port 8787
```

Open `http://127.0.0.1:8787` to see live updates delivered with server-sent events. The local server also provides:

| Route | Data |
| --- | --- |
| `/api/stream` | Latest streamed values and connection status |
| `/events` | Server-sent event stream |
| `/api/markets?quote=USDC&limit=20` | Spot market list; add `&format=csv` for CSV |
| `/api/snapshot?pair=HYPE/USDC` | Current market snapshot |
| `/api/candles?pair=HYPE/USDC&interval=1h` | Candles from the last 24 hours, including the current candle |
| `/api/trades?pair=HYPE/USDC` | Recent trades |

The server listens only on `127.0.0.1`. If you set an account address, the dashboard also displays that account's Spot balance updates, so keep this service local.

## Frequently asked questions {#faq}

### Does the Hyperliquid Spot API need an API key?

No. Listing Spot pairs and reading prices, order books, candles, trades and public account balances need no key. Only sending or cancelling orders requires signing with an API wallet.

### How are Hyperliquid Spot pairs different from perpetual markets?

Spot pairs trade one token against another, and their identifiers usually start with `@`. Perpetual markets such as `BTC` use a different set of symbols. The `HyperliquidSpot` class in this guide works only with pairs listed in the Spot metadata.

### Can I use the same SDK for Hyperliquid Spot and perpetuals?

Yes. `RestClient` and `WebsocketClient` support both. The SDK resolves readable Spot names and perpetual symbols to the identifiers required by each request.

## Complete Spot API program {#complete-spot-program}

<<< @/../examples/hyperliquid-spot-api.ts

## Next steps {#next-steps}

- [Complete Hyperliquid API guide](/guides/hyperliquid-api-nodejs)
- [Hyperliquid futures API for 10 exchanges](/guides/crypto-futures-api)
- [Hyperliquid order management](/guides/orders)
- [Build a Hyperliquid Spot rebalancing bot](/guides/hyperliquid-rebalancing-bot)
- [Binance API in Node.js and TypeScript](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Hyperliquid SDK on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Use exported types from the Hyperliquid TypeScript SDK](/faq/is-there-a-hyperliquid-typescript-sdk)

## Cross-exchange crypto Spot API {#crypto-spot-api}

To compare Hyperliquid Spot markets with Spot markets on nine other exchanges, see the [crypto Spot API guide](/guides/crypto-spot-api).

To load Spot and perpetual markets through the same function, see the [Hyperliquid TypeScript SDK](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor-markets).
