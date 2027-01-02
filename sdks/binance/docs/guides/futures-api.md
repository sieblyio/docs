---
title: "Binance Futures API in Node.js and TypeScript: USD-M and COIN-M guide"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance Futures API with the binance TypeScript SDK to read USD-M and COIN-M contracts, stream market data, export candles, check positions and manage orders."
faq:
  - q: "How do I connect to the Binance Futures API in Node.js?"
    a: "Install the binance package from npm. Create a USDMClient for USD-M futures or a CoinMClient for COIN-M futures, and use WebsocketClient for live streams."
  - q: "Does the Binance Futures API require an API key?"
    a: "Public market data such as prices, candles, funding rates and open interest does not require an API key. Account data and orders require signed requests. Use a strict IP whitelist and only the minimum permissions your application needs."
  - q: "What is the difference between Binance USD-M and COIN-M futures?"
    a: "USD-M contracts are margined and settled in stablecoins such as USDT or USDC, and quantities are expressed in the underlying asset. COIN-M contracts are margined and settled in cryptocurrency, and quantities are expressed as a number of contracts."
  - q: "How do I place stop-loss and take-profit orders with the Binance Futures API?"
    a: "Use submitNewAlgoOrder() with algoType CONDITIONAL and a triggerPrice. Query the resulting conditional order with getAlgoOrder() and cancel it with cancelAlgoOrder()."
  - q: "Can I use the Binance Futures API for testing?"
    a: "Yes. Set demoTrading to true and testnet to false on both REST and WebSocket clients, and use credentials created in Binance Demo Trading."
---

# Binance Futures API in Node.js and TypeScript

The Binance Futures API gives applications access to perpetual and delivery contracts. The open-source [`binance`](https://www.npmjs.com/package/binance) SDK from [Siebly](https://siebly.io) provides `USDMClient` for USD-M futures and `CoinMClient` for COIN-M futures. Those clients are separate from Spot (`MainClient`) and from Portfolio Margin (`PortfolioClient`). Symbols, keys and rate limits are not interchangeable across those products.

This guide builds a complete futures integration: discover contracts, read and export market data, serve live WebSocket updates, inspect an account, and manage orders. Start with the public requests, which need no API key.

The [Binance API guide](/guides/binance-api-nodejs#binance-api-products) includes a module that reads Spot, USD-M and COIN-M markets and converts COIN-M contract quantities into the underlying asset.

## Choose between USD-M and COIN-M futures {#products}

| Feature | USD-M futures | COIN-M futures |
| --- | --- | --- |
| SDK REST client | `USDMClient` | `CoinMClient` |
| Example perpetual symbol | `BTCUSDT` | `BTCUSD_PERP` |
| Example delivery symbol | `BTCUSDT_270326` | `BTCUSD_270326` |
| Margin asset | Usually USDT or USDC | The underlying cryptocurrency, such as BTC |
| Order quantity | Amount of the underlying asset | Number of contracts |
| Status in exchange information | `status` | `contractStatus` |
| WebSocket product key | `usdm` | `coinm` |

Query the current contract list rather than relying on a delivery symbol: delivery contracts expire and are replaced.

## Install the Binance Futures SDK {#install}

Use Node.js 24:

```sh
mkdir binance-futures
cd binance-futures
npm init -y
npm pkg set type=module
npm install binance
npm install --save-dev typescript @types/node
```

## First request

This public USD-M ticker request needs no API key:

<<< @/../examples/usdm-ticker.ts

`CoinMClient` follows the same pattern for COIN-M contracts, with that product's symbols.

## Read Binance futures market data {#futures-market-data}

Save this program as `binance-futures-market-data.ts`:

<<< @/../examples/binance-futures-market-data.ts

Every data command takes a product (`usdm` or `coinm`) followed by an optional symbol:

```sh
# List trading perpetual and delivery contracts for a pair
node binance-futures-market-data.ts contracts usdm ETHUSDT

# Read prices, funding, open interest and order book depth
node binance-futures-market-data.ts snapshot usdm BTCUSDT
node binance-futures-market-data.ts snapshot coinm BTCUSD_PERP

# Export closed candles to CSV
node binance-futures-market-data.ts candles usdm BTCUSDT 1m 1200 candles.csv
node binance-futures-market-data.ts mark-candles coinm BTCUSD_PERP 1h 24

# Read historical funding rates and open interest
node binance-futures-market-data.ts funding usdm BTCUSDT 30
node binance-futures-market-data.ts open-interest usdm BTCUSDT

# Use the demo environment for public data
BINANCE_DEMO=1 node binance-futures-market-data.ts snapshot usdm BTCUSDT
```

### Last price, mark price and index price

The last price is the price of the most recent trade. The index price represents the underlying market, and the mark price is the reference used for unrealised profit and liquidations. `snapshot` retrieves these values together, but the responses are separate requests and are not an atomic snapshot.

USD-M `getMarkPrice()` returns one object for a single symbol in its type definition. COIN-M can return an array, so the program handles both shapes.

### Trading filters and contract sizes

Use the `PRICE_FILTER` tick size and `LOT_SIZE` step size to prepare orders. These filters are more precise than the general `pricePrecision` and `quantityPrecision` fields, and demo contracts can have different filters from production contracts. Reload exchange information for the environment you use.

For COIN-M, multiply the number of contracts by `contractSize` to get the value in USD, then divide by the price to estimate the amount of cryptocurrency. For example, a `BTCUSD_PERP` contract has a size of 100 USD. USD-M open interest is already expressed in the underlying asset.

### Historical candles, funding and open interest

The candle command downloads closed candles in pages of 500 and removes overlapping duplicates. It stops after 20 pages and exits with code 2 if the result is incomplete. Binance limits how much historical data some endpoints retain, so store the data you need for longer periods.

- `candles` uses last traded prices. `mark-candles` uses mark prices.
- `funding` returns settled public funding rates. A rate of `0.0001` means 0.01%. It is not the amount paid by your account.
- `open-interest` returns hourly USD-M open interest statistics.

## Stream live Binance futures data {#futures-websocket}

Save this service as `binance-futures-stream.ts`. It combines mark prices, best bid and ask, one-minute candles and liquidations for USD-M and COIN-M contracts. The SDK selects the appropriate Binance connection for each topic.

<<< @/../examples/binance-futures-stream.ts

```sh
node binance-futures-stream.ts

# In another terminal
curl http://127.0.0.1:8787/markets
curl http://127.0.0.1:8787/markets/coinm/BTCUSD_PERP
curl -N http://127.0.0.1:8787/events
```

Set `BINANCE_USDM_SYMBOLS` and `BINANCE_COINM_SYMBOLS` to comma-separated lists to change the symbols, or change `PORT` to use another port.

| Endpoint | Response |
| --- | --- |
| `/markets` | Current state of every subscribed market |
| `/markets/<product>/<symbol>` | Current state of one market |
| `/events` | Server-sent events: an initial `snapshot`, followed by an `update` for each change |

The service subscribes before loading 60 recent candles. When a connection drops, the SDK reconnects and restores its subscriptions, and the service reloads candles through REST. Each market includes `stale` flags, which also become true on quiet markets after 15 seconds without an update. Missed liquidations are not recovered, because the public liquidation stream is sampled and does not contain every liquidation.

To record mark prices, closed candles, liquidations and connection gaps as JSON Lines, set a file name:

```sh
BINANCE_FUTURES_RECORDING=futures-events.jsonl node binance-futures-stream.ts
```

The HTTP service listens only on the local machine. Add authentication before exposing it to other users. See [WebSocket streams](/guides/websockets) for more subscription options.

## Authentication and keys

Account reads and orders need a futures API key.

- Restrict the key with a strict IP whitelist containing only the addresses of your server.
- Grant the minimum permissions needed. Use read-only access for account reports, and enable futures trading only for a key that places orders. Leave withdrawals disabled.
- Keep the key and secret in your server environment, never in browser code or version control.

Store the credentials in a private `.env` file and exclude it from version control.

The private examples below use **demo trading by default**. Create separate credentials in [Binance Demo Trading](https://developers.binance.com/en/docs/products/spot/demo-mode/general-info). To use a production account, set `BINANCE_FUTURES_ENV=production` and supply production credentials for the same product. See [API key setup](/guides/api-key), [authentication](/guides/authentication) and [Futures Testnet and demo trading](/guides/testing-environments#futures-testnet).

## Read futures balances, positions and funding payments {#futures-account}

Save this read-only program as `binance-futures-account.ts`:

<<< @/../examples/binance-futures-account.ts

```sh
node --env-file=.env binance-futures-account.ts usdm BTCUSDT
node --env-file=.env binance-futures-account.ts coinm BTCUSD_PERP
```

The report includes balances, open positions, the position mode, regular and conditional open orders, recent fills and the account's funding payments over the last seven days. USD-M uses the current account and position methods, while COIN-M uses its own account methods. For USD-M, the report also shows the symbol's margin type and leverage. The program does not change any account setting.

## Place and cancel Binance futures orders {#futures-orders}

The [USD-M order walkthrough](/guides/usdm-orders) covers account reads, a post-only order, cancellation, position mode and recovery on production USD-M futures, with optional demo trading configuration. Follow those steps to place a USD-M limit order.

For COIN-M, save this as `binance-futures-coinm-order.ts`. It creates a post-only buy order in one-way mode, with the quantity given as a number of contracts.

<<< @/../examples/binance-futures-coinm-order.ts

```sh
# Preview a demo order. Replace the price with one below the current best ask.
export BINANCE_COINM_CONTRACTS=1
export BINANCE_COINM_PRICE=40000
node --env-file=.env binance-futures-coinm-order.ts place coinm-demo-001

# Submit only when the preview is correct
node --env-file=.env binance-futures-coinm-order.ts place coinm-demo-001 --execute
node --env-file=.env binance-futures-coinm-order.ts status coinm-demo-001
node --env-file=.env binance-futures-coinm-order.ts cancel coinm-demo-001 --execute
```

Use a new client order ID for each new order. If a submission times out, query its status with the same client order ID before sending another order.

## Place stop-loss and take-profit orders {#conditional-orders}

USD-M conditional orders use the SDK's algo order methods. Save this program as `binance-futures-conditional.ts`. It reads an existing position and prepares a conditional market order that closes the entire position when the mark price reaches your trigger.

<<< @/../examples/binance-futures-conditional.ts

```sh
# Preview a stop order for an existing demo position
BINANCE_TRIGGER_PRICE=40000 node --env-file=.env binance-futures-conditional.ts stop btc-stop-001

# Submit the order
BINANCE_TRIGGER_PRICE=40000 node --env-file=.env binance-futures-conditional.ts stop btc-stop-001 --execute

# Check or cancel it
node --env-file=.env binance-futures-conditional.ts status btc-stop-001
node --env-file=.env binance-futures-conditional.ts cancel btc-stop-001 --execute
```

Use `take-profit` instead of `stop` for a take-profit order. In hedge mode, set `BINANCE_POSITION_SIDE` to `LONG` or `SHORT`. A triggered market order fills at the available market price, which can differ from the trigger price. Stop-loss and take-profit orders are independent: cancelling or triggering one does not cancel the other.

## Market data and streams

Use the futures client for REST snapshots such as `getSymbolPriceTicker()` and `getOrderBook()`, and the matching WebSocket market for live updates. Public streams need no key. See [market data](/guides/market-data) and [WebSocket streams](/guides/websockets) for the basic patterns.

To collect liquidations for all symbols on the futures streams, see [How do I get Binance futures liquidations in Node.js?](/faq/how-do-i-get-binance-futures-liquidations-in-nodejs)

## Place and cancel a USD-M order

See the [USD-M order walkthrough](/guides/usdm-orders). For orders sent over a persistent connection, see the [WebSocket API](/guides/websocket-api).

## Rate limits and account updates

Futures REST traffic has its own request-weight and order-count limits. Read them with `getExchangeInfo()` and `getRateLimitStates()` on the futures client. See [rate limits](/guides/rate-limits). Follow fills and position changes on the [user data stream](/guides/private-streams), using the futures WebSocket client. On USD-M, call `subscribeUsdFuturesUserDataStream()`; on COIN-M, call `subscribeCoinFuturesUserDataStream()`.

If a request fails with error `-2015`, check the key's permissions, IP whitelist and environment, as described in [Why does Binance return error -2015?](/faq/why-does-binance-return-error-2015) For error `-1021`, compare your system clock with the exchange server time. See [error handling](/guides/errors).

For perpetual contract sizes, mark prices and open interest from Hyperliquid, Binance and eight other exchanges, see the [crypto futures API guide](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html).

## Frequently asked questions

### How do I connect to the Binance Futures API in Node.js?

Install the `binance` package from npm. Create a `USDMClient` for USD-M futures or a `CoinMClient` for COIN-M futures, and use `WebsocketClient` for live streams.

### Does the Binance Futures API require an API key?

Public market data such as prices, candles, funding rates and open interest does not require an API key. Account data and orders require signed requests. Use a strict IP whitelist and only the minimum permissions your application needs.

### What is the difference between Binance USD-M and COIN-M futures?

USD-M contracts are margined and settled in stablecoins such as USDT or USDC, and quantities are expressed in the underlying asset. COIN-M contracts are margined and settled in cryptocurrency, and quantities are expressed as a number of contracts.

### How do I place stop-loss and take-profit orders with the Binance Futures API?

Use `submitNewAlgoOrder()` with `algoType` set to `CONDITIONAL` and a `triggerPrice`. Query the resulting conditional order with `getAlgoOrder()` and cancel it with `cancelAlgoOrder()`.

### Can I use the Binance Futures API for testing?

Yes. Set `demoTrading` to `true` and `testnet` to `false` on both REST and WebSocket clients, and use credentials created in Binance Demo Trading.

## Reference

- [`USDMClient`](/api/classes/USDMClient)
- [`CoinMClient`](/api/classes/CoinMClient)
- [Portfolio Margin](/api/classes/PortfolioClient)

[API reference](/reference) · [USD-M orders](/guides/usdm-orders) · [Binance Futures trading bot](/guides/binance-futures-trading-bot) · [Testnet and demo trading](/guides/testing-environments) · [Siebly crypto exchange SDKs](https://siebly.com)

## Binance futures compared with other exchanges

- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Bybit Futures API](https://docs.siebly.com/bybit/guides/bybit-futures-api.html)
- [OKX Futures API](https://docs.siebly.com/okx/guides/okx-futures-api.html)
- [Get started with the Binance TypeScript SDK](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs)

Stream USD-M and COIN-M prices, funding and order books with the [Binance live market data service](/guides/websockets#live-service).

## Binance Positions API guide {#binance-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Binance Positions API guide](/guides/binance-positions-api).
