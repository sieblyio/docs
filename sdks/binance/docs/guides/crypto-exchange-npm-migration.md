---
title: "Migrate crypto exchange npm packages to TypeScript SDKs"
titleTemplate: ":title | Siebly Docs"
description: "Migrate an existing Node.js application from older crypto exchange npm packages to Siebly TypeScript SDKs for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX."
---

# Migrate crypto exchange npm packages to TypeScript SDKs

Replace older crypto exchange npm packages one exchange at a time. Keep the existing package installed, run the [Siebly SDKs](https://siebly.io/) against public market data, translate the response fields your application uses, and move account access and orders after comparing the results. The packages below cover Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX.

## Find the replacement package for each exchange {#packages}

Run `npm ls --depth=0` in the existing project to list its direct dependencies. Install only the Siebly packages for the exchanges your application uses.

| Exchange | Existing integration | Siebly npm package | REST client for a public BTC price |
| --- | --- | --- | --- |
| Hyperliquid | `hyperliquid` | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `RestClient.getAllMids()` |
| Binance | `binance-api-node`, `node-binance-api` | [`binance`](https://www.npmjs.com/package/binance) | `MainClient.getSymbolPriceTicker()` |
| Bybit | `bybit` | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `RestClientV5.getTickers()` |
| OKX | `okex-node` (OKEx V3 API) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `RestClient.getTicker()` |
| Bitget | `bitget-node-sdk` or older Bitget V1 clients | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `RestClientV3.getTickers()` for UTA, `RestClientV2` for Classic accounts |
| KuCoin | `kucoin-node` | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `SpotClient.getTicker()` |
| Gate.io | `gate-api` or direct REST requests | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `RestClient.getSpotTicker()` |
| Coinbase | `gdax`, `coinbase-pro` | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `CBAdvancedTradeClient.getPublicProduct()` |
| Kraken | Unscoped `kraken-api` | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `SpotClient.getTicker()` |
| HTX | Unscoped `htx-api`, `huobi` | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `SpotClient.getTicker()` |

Check scoped names carefully. The unscoped `kraken-api` package and Siebly's `@siebly/kraken-api` are different libraries.

The npm registry marks `gdax`, `okex-node` and the unscoped `kraken-api` as deprecated.

## Compare migrated prices with saved values {#compare}

Install all 10 SDKs to run the comparison program:

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the following as `crypto-migration.mts`. The first argument selects one or more exchanges by comma-separated name, or `all`. The optional second argument is a JSON file containing prices recorded from the old integration.

<<< @/../examples/crypto-exchange-npm-migration.ts

Record baseline prices immediately before running the comparison, using numeric prices in `baseline.json`. This file shows the format:

```json
{
  "hyperliquid": 65000,
  "binance": 65010,
  "coinbase": 65005
}
```

Replace those illustrative prices with your recorded values, then run:

```sh
node crypto-migration.mts hyperliquid,binance,coinbase baseline.json 1
```

The last argument is the allowed difference in percent. The program exits with code 1 if a request fails, a selected exchange has no baseline or a difference exceeds the tolerance. To read several exchanges without a baseline, run `node crypto-migration.mts bybit,okx,kraken`. Market movement between the two readings also affects the difference, so record fresh prices before repeating a failed comparison.

## Update market names and extracted fields {#markets}

| Exchange | Market | Price field |
| --- | --- | --- |
| Hyperliquid | `BTC` perpetual | Mid price at `mids.BTC` |
| Binance | `BTCUSDT` | `price` |
| Bybit | `BTCUSDT` Spot | `result.list[0].lastPrice` |
| OKX | `BTC-USDT` | `last` on the first ticker |
| Bitget | `BTCUSDT` Spot | `data[0].lastPrice` |
| KuCoin | `BTC-USDT` | `data.price` |
| Gate.io | `BTC_USDT` | `last` on the first ticker |
| Coinbase | `BTC-USD` | `price` |
| Kraken | `XBTUSD` | `c[0]` on the ticker in `result` |
| HTX | `btcusdt` | `tick.close` |

Hyperliquid's mid price sits between the best bid and best ask. Coinbase and Kraken return dollar prices in these examples, while the other centralised exchanges use USDT. Keep those distinctions if a cache stores values from several exchanges. See the [crypto trading pairs API guide](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html) to load the current market list.

## Translate credentials for each exchange {#credentials}

Use separate credentials for Testnet or demo environments where the exchange provides them. Keep keys on the server, apply a strict IP whitelist and grant only the minimum permissions needed. Start with read permission and leave withdrawals disabled.

| Exchange | Client options | Details to check |
| --- | --- | --- |
| Hyperliquid | `privateKey`, `accountAddress` | Read accounts by address without a key. Sign orders with an approved API wallet. [Authentication](https://docs.siebly.com/hyperliquid/guides/hyperliquid-sdk-migration.html#client) |
| Binance | `api_key`, `api_secret` | Create separate REST clients for Spot, USD-M Futures and COIN-M Futures. [Authentication](/guides/authentication) |
| Bybit | `key`, `secret` | Convert requests to V5 and include `category`. [Authentication](https://docs.siebly.com/bybit/guides/authentication.html) |
| OKX | `apiKey`, `apiSecret`, `apiPass` | Use the API key passphrase and match the client's regional settings to the account. [Authentication](https://docs.siebly.com/okx/guides/authentication.html) |
| Bitget | `apiKey`, `apiSecret`, `apiPass` | `RestClientV3` is for Unified Trading Accounts. Keep `RestClientV2` for a Classic account; changing clients does not upgrade the account. [Clients](https://docs.siebly.com/bitget/clients.html) |
| KuCoin | `apiKey`, `apiSecret`, `apiPassphrase` | The SDK defaults to `apiKeyVersion` 2. Check the key version if authentication fails. [Authentication](https://docs.siebly.com/kucoin/guides/authentication.html) |
| Gate.io | `apiKey`, `apiSecret` | Pass request settings such as `timeout` in the second constructor argument. [Authentication](https://docs.siebly.com/gateio/guides/authentication.html) |
| Coinbase | `apiKey`, `apiSecret` | Advanced Trade uses a Coinbase Developer Platform key and private key. Coinbase Exchange uses `CBExchangeClient` and Exchange credentials. [Authentication](https://docs.siebly.com/coinbase/guides/authentication.html) |
| Kraken | `apiKey`, `apiSecret` | Replace positional constructor arguments from unscoped `kraken-api` with an options object. [Authentication](https://docs.siebly.com/kraken/guides/authentication.html) |
| HTX | `apiKey`, `apiSecret` | Change imports from unscoped `htx-api` to `@siebly/htx-api`, then type-check. Siebly publishes unscoped `htx-api` as an older mirror. [Authentication](https://docs.siebly.com/htx/guides/authentication.html) |

For an existing Coinbase Pro integration that remains with Coinbase Exchange, use [Coinbase Exchange](https://docs.siebly.com/coinbase/products/exchange.html). Moving that integration to Advanced Trade also changes the account and credential types.

## Replace WebSocket subscriptions {#websockets}

Register listeners for data and exceptions before subscribing. For market data, close the old connection after the new connection starts receiving data. For trading processes, stop the old process before starting the new one.

| Exchange | WebSocket client | Subscription | Data event |
| --- | --- | --- | --- |
| Hyperliquid | `WebsocketClient` | `subscribe({ type: 'allMids' })` | `message` |
| Binance | `WebsocketClient` | `subscribeSpotSymbol24hrTicker('btcusdt')` | `message` |
| Bybit | `WebsocketClient` | `subscribeV5('tickers.BTCUSDT', 'spot')` | `update` |
| OKX | `WebsocketClient` | `subscribe({ channel: 'tickers', instId: 'BTC-USDT' })` | `update` |
| Bitget | `WebsocketClientV3` | `subscribe({ topic: 'ticker', payload: { instType: 'spot', symbol: 'BTCUSDT' } }, WS_KEY_MAP.v3Public)` | `update` |
| KuCoin | `WebsocketClient` | `subscribe('/market/ticker:BTC-USDT', 'spotPublicV1')` | `update` |
| Gate.io | `WebsocketClient` | `subscribe({ topic: 'spot.tickers', payload: ['BTC_USDT'] }, 'spotV4')` | `update` |
| Coinbase | `WebsocketClient` | `subscribe([{ topic: 'ticker', payload: { product_ids: ['BTC-USD'] } }], WS_KEY_MAP.advTradeMarketData)` | `update` |
| Kraken | `WebsocketClient` | `subscribe({ topic: 'ticker', payload: { symbol: ['BTC/USD'] } }, WS_KEY_MAP.spotPublicV2)` | `message` |
| HTX | `WebsocketClient` | `subscribe('market.btcusdt.detail', 'spotPublic')` | `message` |

The [crypto WebSocket API guide](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) streams all 10 exchanges, including connection recovery and shutdown with `closeAll()`.

## Switch live traffic and remove old dependencies {#cutover}

1. Save open order IDs and client order IDs from the existing application.
2. Test signed requests in the [available test environment](/guides/crypto-exchange-api-typescript#test-environments). Some exchanges, including HTX and Kraken Spot, do not provide a Spot testnet.
3. Stop the old trading process and close its streams.
4. Start the new process and load balances, positions and open orders from the exchange before sending new orders.
5. Search the project, including mock files and TypeScript configuration, for the old package name.
6. Run `npm uninstall` with that package name and commit the updated lockfile.

To roll back, stop the new process, check what orders it placed and restore the previous dependency manifest and lockfile. Reconcile open orders again before restarting the old process.

## Crypto exchange migration questions

### Do I need to rewrite a JavaScript project in TypeScript?

No. All 10 Siebly SDKs work with plain JavaScript and include type declarations. See the [Binance Node.js setup](/environments/node) for an example.

### Can old and new crypto exchange packages stay installed together?

Yes. Different npm package names can coexist. Migrate public reads first and keep only one process responsible for placing orders on each account during the switch.

- [Migrate Hyperliquid API code](https://docs.siebly.com/hyperliquid/guides/hyperliquid-sdk-migration.html)
- [Migrate from binance-api-node and node-binance-api](/guides/binance-sdk-migration)
- [Place, check and cancel crypto orders across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Crypto exchange API in TypeScript](/guides/crypto-exchange-api-typescript)
- [Siebly SDK catalogue on Siebly.com](https://siebly.com/)
