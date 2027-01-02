---
title: "Hyperliquid REST API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid REST API with @siebly/hyperliquid-api. Map info and exchange requests to typed SDK methods, run batches, serve a cached JSON API and send signed orders."
faq:
  - q: "Does the Hyperliquid REST API require an API key?"
    a: "No API key is needed for public market data or account queries. Signed trading actions on the exchange endpoint require a private key or signer, usually a Hyperliquid API wallet."
  - q: "What is the difference between Hyperliquid info and exchange requests?"
    a: "The info endpoint reads market data and account state. The exchange endpoint accepts signed actions such as placing, modifying and cancelling orders."
  - q: "How do I send the same request to Hyperliquid Testnet?"
    a: "Create the RestClient with testnet set to true. In this guide, add --testnet to read commands. Trading commands use Testnet by default and require --mainnet to trade with real funds."
  - q: "Can I use the Hyperliquid REST API without compiling TypeScript?"
    a: "Yes. Save the complete program with the .mts extension and run it directly on Node.js 24 or later."
---

# Hyperliquid REST API in TypeScript and Node.js

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK from [Siebly](https://siebly.io/) to call the Hyperliquid REST API from TypeScript or JavaScript. Hyperliquid has two HTTP endpoints. `/info` reads market and account data, and `/exchange` accepts signed trading actions. Both accept POST requests with JSON bodies.

The [complete program](#complete-program) accepts the common request bodies described in Hyperliquid's API documentation and sends them through the corresponding SDK methods. It can run from the command line, process a file of requests or serve a local JSON API.

## Install and send a Hyperliquid REST API request {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-rest-api.mts`, then run:

```sh
node hyperliquid-rest-api.mts list
node hyperliquid-rest-api.mts query --json '{"type":"allMids"}'
node hyperliquid-rest-api.mts query --json '{"type":"l2Book","coin":"BTC","nSigFigs":5}'
node hyperliquid-rest-api.mts query --json '{"type":"meta","dex":""}' --out hyperliquid-markets.json
```

`list` prints every supported request type, its SDK method and its fields. `query` prints the data returned by Hyperliquid. Use `--out` to save the result to a new JSON file.

## Map Hyperliquid info requests to SDK methods {#requests}

| Hyperliquid request type | SDK method | Data returned |
| --- | --- | --- |
| `allMids` | `getAllMids()` | Mid prices by coin |
| `meta` | `getPerpMetadata()` | Perpetual market definitions |
| `metaAndAssetCtxs` | `getPerpAssetContexts()` | Perpetual markets with mark prices, funding and open interest |
| `perpDexs` | `getPerpDexs()` | Perpetual DEXs, including HIP-3 |
| `spotMeta` | `getSpotMetadata()` | Spot tokens and pairs |
| `spotMetaAndAssetCtxs` | `getSpotAssetContexts()` | Spot pairs and market context |
| `l2Book` | `getOrderBook()` | Order book bids and asks |
| `candleSnapshot` | `getCandles()` | OHLCV candles |
| `recentTrades` | `getRecentTrades()` | Recent public trades |
| `fundingHistory` | `getFundingHistory()` | Historical funding rates |
| `clearinghouseState` | `getPerpAccountSummary()` | Perpetual positions and margin |
| `spotClearinghouseState` | `getSpotBalances()` | Spot balances |
| `openOrders` | `getOpenOrders()` | Open orders |
| `frontendOpenOrders` | `getFrontendOpenOrders()` | Open orders with additional trigger details |
| `orderStatus` | `getOrderStatus()` | Status of one order |
| `historicalOrders` | `getOrderHistory()` | Recent order history |
| `userFills` | `getUserFills()` | Recent fills |
| `userFillsByTime` | `getUserFillsByTime()` | Fills within a time range |
| `userFunding` | `getUserFundingHistory()` | Account funding payments |
| `portfolio` | `getPortfolio()` | Account value and performance history |

For a HIP-3 perpetual market, set `dex` to the DEX name on requests that support it, and prefix the coin with that name, for example `xyz:XYZ100`. Spot and perpetual identifiers are explained in the [market data guide](/guides/market-data#asset-ids).

## Read Hyperliquid candles and funding over a time range {#time-ranges}

All timestamps are Unix milliseconds. In a native `candleSnapshot` request, the candle parameters sit inside `req`. The program keeps that structure and passes the inner fields to `getCandles()`.

```sh
node hyperliquid-rest-api.mts query --json "$(node -e '
const endTime = Date.now();
console.log(JSON.stringify({
  type: "candleSnapshot",
  req: { coin: "BTC", interval: "1h", startTime: endTime - 86400000, endTime }
}));
')"
```

By default, `getCandles()` ends the range at the current time if `endTime` is omitted. A single response contains up to 5,000 of the newest candles in the requested range. To build a longer local archive, see the [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api).

## Get a Hyperliquid account through the REST API {#account}

Account queries need only the account's public address:

```sh
node hyperliquid-rest-api.mts query --json '{"type":"clearinghouseState"}' --user 0x1111111111111111111111111111111111111111
node hyperliquid-rest-api.mts account --user 0x1111111111111111111111111111111111111111
```

Replace the example address with the main account, subaccount or vault address. The `--user` option adds the address to a single query. The `account` command reads perpetual positions, Spot balances, open orders and recent fills together.

For a unified account or portfolio margin, read `spotClearinghouseState` for the balance shared across Spot and perpetuals.

## Send several Hyperliquid REST requests {#batch}

Save requests in `requests.json`:

```json
[
  {"type": "allMids"},
  {"type": "l2Book", "coin": "BTC"},
  {"type": "recentTrades", "coin": "ETH"},
  {"type": "allMids"}
]
```

Then run:

```sh
node hyperliquid-rest-api.mts batch --file requests.json --concurrency 2
```

<<< @/../examples/hyperliquid-rest-api.ts#batches

A batch accepts up to 20 requests. The program checks every entry before sending any of them, runs three requests at a time by default and returns results in the original order. Identical requests within one batch share a single call. Each request is still a separate HTTP request to Hyperliquid.

If one request fails, the other results remain available. The failed entry contains `ok: false` and an error message, and the command exits with a non-zero status.

## Run a local Hyperliquid REST API server {#server}

```sh
node hyperliquid-rest-api.mts serve --port 8789 --cache 2000
```

In another terminal:

```sh
curl http://127.0.0.1:8789/api/requests
curl -X POST http://127.0.0.1:8789/api/info \
  -H 'Content-Type: application/json' \
  -d '{"type":"allMids"}'
curl -X POST http://127.0.0.1:8789/api/batch \
  -H 'Content-Type: application/json' \
  --data @requests.json
```

The server listens only on `127.0.0.1` and never loads a private key. It caches successful responses for two seconds and combines simultaneous identical requests. Set `--cache 0` to disable stored results. Failed requests are not cached. Invalid input returns HTTP 400, a failed single query returns HTTP 502, and the server returns HTTP 503 when four requests are already being handled.

See [Hyperliquid API rate limits](/guides/rate-limits) before increasing concurrency or reducing the cache time.

## Send signed Hyperliquid exchange requests {#exchange}

The `limit`, `market` and `cancel` commands print a preview unless you add `--execute`:

```sh
node hyperliquid-rest-api.mts limit --json '{"coin":"BTC","side":"buy","price":"40000","size":"0.001"}'
```

To submit the action, put your Testnet account address and API wallet key in a private `.env` file excluded from version control:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=your_testnet_api_wallet_key
```

Hyperliquid uses API wallets instead of exchange API keys. Use a separate API wallet for each application, grant only the minimum permissions needed, and restrict access to the server holding the key with a strict IP whitelist. The SDK signs each action.

```sh
node --env-file=.env hyperliquid-rest-api.mts limit --json '{"coin":"BTC","side":"buy","price":"40000","size":"0.001"}' --execute
node --env-file=.env hyperliquid-rest-api.mts cancel --json '{"coin":"BTC","oid":123456}' --execute
```

Cancel with the order ID returned by the original order. Limit orders are post-only by default; set `"postOnly": false` for a regular limit order. Market orders allow up to 0.5% slippage in this program.

<<< @/../examples/hyperliquid-rest-api.ts#exchange

The trading commands default to Testnet. Add `--mainnet` together with `--execute` only when you intend to use real funds. If an action times out, query `orderStatus` with the client order ID printed before sending. The program does not resend trading actions.

## Switch networks and change timeouts {#networks}

```sh
node hyperliquid-rest-api.mts query --json '{"type":"allMids"}' --testnet --timeout 5000
node hyperliquid-rest-api.mts serve --testnet
```

`--timeout` sets the HTTP timeout in milliseconds, with a default of 10,000. Unknown fields, invalid addresses and reversed time ranges are rejected before the program contacts Hyperliquid. For continuous updates, use the [Hyperliquid WebSocket API](/guides/websockets) instead of polling these REST requests.

## Hyperliquid REST API questions {#faq}

### Does the Hyperliquid REST API require an API key?

No API key is needed for public market data or account queries. Signed trading actions on the exchange endpoint require a private key or signer, usually a Hyperliquid API wallet.

### What is the difference between Hyperliquid info and exchange requests?

The info endpoint reads market data and account state. The exchange endpoint accepts signed actions such as placing, modifying and cancelling orders.

### How do I send the same request to Hyperliquid Testnet?

Create the RestClient with testnet set to true. In this guide, add `--testnet` to read commands. Trading commands use Testnet by default and require `--mainnet` to trade with real funds.

### Can I use the Hyperliquid REST API without compiling TypeScript?

Yes. Save the complete program with the `.mts` extension and run it directly on Node.js 24 or later.

## Complete Hyperliquid REST API program {#complete-program}

<<< @/../examples/hyperliquid-rest-api.ts

## Related Hyperliquid API guides {#next-steps}

- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid HyperCore API](/guides/hyperliquid-hypercore-api)
- [Hyperliquid WebSocket API requests](https://docs.siebly.com/hyperliquid/guides/websocket-api.html)
- [Hyperliquid Testnet API](/guides/testing-environments)
- [Hyperliquid API errors](/guides/errors)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
