---
title: "Crypto WebSocket API in TypeScript: live prices from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Stream real-time crypto prices over WebSocket in TypeScript and Node.js with the Siebly SDKs. Combine Hyperliquid, Binance and eight other exchanges, detect stale prices and display a live browser dashboard."
faq:
  - q: "How do I stream live crypto prices over WebSocket in TypeScript?"
    a: "Install a Siebly SDK for the exchange, create its WebSocket client, register a message listener and subscribe to a public price stream. For Hyperliquid, subscribe to trades for BTC, ETH or SOL. The same pattern works with the other nine Siebly SDKs, each using its exchange's own topics and market names."
  - q: "Is there a crypto WebSocket API that does not need an API key?"
    a: "Yes. The public trade and ticker streams used in this guide need no API key on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX."
  - q: "What happens when a crypto exchange WebSocket disconnects?"
    a: "The Siebly SDKs reconnect and restore their subscriptions automatically. Treat the affected exchange's last price as stale until a new price arrives. Wait for the SDK to restore the subscriptions instead of subscribing again in the reconnect handler."
  - q: "Can a browser display crypto prices from several exchanges?"
    a: "Yes. Run the SDKs in one Node.js process and forward the latest prices to browsers with Server-Sent Events. All connected browsers then share the same set of exchange connections."
  - q: "Why do live crypto prices differ between exchanges?"
    a: "The exchanges have separate order books and use different quote currencies. In this guide, Hyperliquid is a USDC-margined perpetual market, Coinbase and Kraken quote Spot prices in USD, and the other exchanges quote Spot prices in USDT."
---

# Crypto WebSocket API in TypeScript: live prices from 10 exchanges

A crypto WebSocket API pushes prices to your program whenever the exchange publishes an update, so you do not need to poll REST endpoints. With the open-source [Siebly SDKs](https://siebly.io/), one Node.js program can receive public price streams from 10 exchanges. The complete program below prints a table of BTC, ETH or SOL prices and can also serve those prices to a web browser. It needs no API keys.

## Public price streams on each crypto exchange

| Exchange and WebSocket docs | SDK | BTC market | Stream | Price field |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/websockets.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` | `trades` | `data[].px` |
| [Binance](https://docs.siebly.com/binance/guides/websockets.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` | Mini 24-hour ticker | `close` |
| [Bybit](https://docs.siebly.com/bybit/guides/websockets.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` | `tickers.BTCUSDT` | `data.lastPrice` |
| [OKX](https://docs.siebly.com/okx/guides/websockets.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` | `tickers` | `data[].last` |
| [Bitget](https://docs.siebly.com/bitget/guides/websockets.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` | `ticker` (V3) | `data[].lastPrice` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/websockets.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` | `/market/ticker:BTC-USDT` | `data.price` |
| [Gate.io](https://docs.siebly.com/gateio/guides/websockets.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` | `spot.tickers` | `result.last` |
| [Coinbase](https://docs.siebly.com/coinbase/guides/websockets.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` | `ticker` | `events[].tickers[].price` |
| [Kraken](https://docs.siebly.com/kraken/guides/websockets.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `BTC/USD` | `ticker` (V2) | `data[].last` |
| [HTX](https://docs.siebly.com/htx/guides/websockets.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `btcusdt` | `market.btcusdt.detail` | `tick.close` |

Every stream supplies a trade price. Hyperliquid sends individual trades for its perpetual market. The other exchanges send ticker or market statistics updates for Spot markets. Binance mini ticker messages arrive as `formattedMessage`; Hyperliquid, Kraken and HTX use `message`, and the remaining clients use `update`.

## Install the crypto WebSocket SDKs

Use Node.js 24 or later, which runs TypeScript files directly.

```sh
mkdir crypto-websocket
cd crypto-websocket
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

If you remove an exchange's client from the program, you can also leave that SDK out of the installation command.

## Stream live crypto prices from 10 exchanges {#live-prices}

Save this as `crypto-websocket.mts`.

<<< @/../examples/crypto-websocket.ts

```sh
node crypto-websocket.mts
node crypto-websocket.mts ETH
node crypto-websocket.mts SOL
```

The program prints a table every five seconds and closes after 15 seconds. To use another asset, add its ticker to `assets` only after checking that all 10 exchanges list it under the market naming pattern in the code.

## Show live crypto prices in a browser {#browser-dashboard}

Start the same program with `--serve`:

```sh
node crypto-websocket.mts BTC --serve
```

Open `http://127.0.0.1:8080` to see the price table. The server has three routes:

- `/` serves an HTML page that connects to `/events` with `EventSource`.
- `/events` sends the latest prices to each browser once a second using Server-Sent Events.
- `/prices` returns the current prices as JSON for another script or application.

All browser tabs share the server's exchange connections. If a browser reads too slowly, the server skips that browser's next snapshot. The HTTP server listens only on `127.0.0.1`. Before exposing it to other machines, put it behind a reverse proxy with TLS and restrict access as needed. Press Ctrl+C to stop the server and close the exchange connections.

## Detect stale prices and handle reconnects {#reconnects}

Each row has a `status`:

| Status | Meaning |
| --- | --- |
| `waiting` | No price or error has arrived yet. |
| `live` | A price arrived within the last 60 seconds and no interruption has been reported since. |
| `stale` | The last price is more than 60 seconds old. |
| `interrupted` | The connection is reconnecting or reported an error, and no new price has arrived since. |

Several exchanges publish ticker updates only when the market changes, so a quiet market can exceed this threshold. Increase `staleAfterMs` for less active assets. `receivedAt` is the local time when the program received the message.

The SDKs restore subscriptions after reconnecting. When an exchange starts reconnecting, its row changes to `interrupted` until the next price arrives. An error on one exchange leaves the other feeds running, and repeated errors from the same exchange are logged at most once every 10 seconds. If one row stays interrupted, open that exchange's WebSocket guide and check the market name and whether the exchange accepts connections from your server.

The custom logger suppresses the SDKs' own logging. Connection errors still appear through the program's exception handlers. Remove the second constructor argument to restore each SDK's default logging. If your server must send traffic through a proxy, see [WebSocket and REST proxy setup](/guides/proxies).

## Stream Hyperliquid order books and account updates

For the best bid and ask on Hyperliquid, use `bbo`; for depth, use `l2Book`. Both are covered in [Hyperliquid WebSocket streams](/guides/websockets). Hyperliquid `l2Book` messages replace the previous book, so store each message as a new snapshot.

Private streams report orders, fills and balances. [Hyperliquid account updates](/guides/private-streams) describes how to subscribe to an account by its address. If another exchange's private stream needs an API key, create a dedicated read-only key, grant only the minimum permissions required, and restrict the key with a strict IP whitelist. Keep private WebSocket connections on the server and send browsers only the data they are authorised to see.

## Frequently asked questions

### How do I stream live crypto prices over WebSocket in TypeScript?

Install a Siebly SDK for the exchange, create its WebSocket client, register a message listener and subscribe to a public price stream. For Hyperliquid, subscribe to trades for BTC, ETH or SOL. The same pattern works with the other nine Siebly SDKs, each using its exchange's own topics and market names.

### Is there a crypto WebSocket API that does not need an API key?

Yes. The public trade and ticker streams used in this guide need no API key on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX.

### What happens when a crypto exchange WebSocket disconnects?

The Siebly SDKs reconnect and restore their subscriptions automatically. Mark the affected exchange's last price as unavailable for decisions until a new price arrives, and do not subscribe again inside the reconnect handler.

### Can a browser display crypto prices from several exchanges?

Yes. Run the SDKs in one Node.js process and forward the latest prices to browsers with Server-Sent Events. All connected browsers then share the same set of exchange connections.

### Why do live crypto prices differ between exchanges?

The exchanges have separate order books and use different quote currencies. In this guide, Hyperliquid is a USDC-margined perpetual market, Coinbase and Kraken quote Spot prices in USD, and the other exchanges quote Spot prices in USDT.

## REST prices, trading bots and MCP tools

For current prices, 24-hour changes and volume without opening a stream, see the [crypto price API guide](/guides/crypto-price-api).

- [Read crypto prices over REST from 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Crypto trading bot in TypeScript](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Crypto MCP server for AI agents](/guides/mcp-server)
- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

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

## Crypto tickers for 10 exchanges {#crypto-ticker-api}

To get normalised prices, bid and ask spreads and 24-hour volume from Hyperliquid and nine other exchanges, see the [crypto ticker API guide](/guides/crypto-ticker-api).
