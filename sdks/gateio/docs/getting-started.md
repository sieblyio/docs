---
title: "Gate.io API SDK quickstart in TypeScript and JavaScript"
description: "Install gateio-api and call the Gate.io V4 API in Node.js with TypeScript or JavaScript. Read a public BTC_USDT Spot ticker in one REST request with no API key required."
---

# Gate.io API SDK quickstart in TypeScript and JavaScript

Read the live BTC_USDT last price. This public request needs no API key or secret.

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

<!--@include: @/.vitepress/shared/getting-started/runtime-compatibility.md-->

## Make a request

Save this as `prices.mjs`:

<<< @/../examples/first-call.ts{js}

```sh
node prices.mjs
```

## Example output {#verify-the-result}

```text
BTC_USDT last price: 65000.1
```

Your price will differ. `getSpotTicker()` returns an array, even when you request one pair. Price and quantity fields such as `last` are decimal strings. Pair names use underscores, as in `BTC_USDT`.

## Module formats

The `.mjs` extension selects ES modules. For CommonJS, save a `.cjs` file, replace the import with `const { RestClient } = require('gateio-api')`, and keep the async function. TypeScript uses the same import with included types.

[Market data](/guides/market-data) · [Streaming](/guides/websockets) · [Runtime setup](/compatibility) · [API reference](/reference)

For multi-exchange examples using Gate.io, browse the [Gate.io market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [Gate.io market monitor](/#gateio-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [TestNet](/guides/testing-environments#testnet) for testing credentials, client settings and limitations.

Follow the [complete Gate.io API guide in Node.js and TypeScript](/guides/gateio-api-nodejs) for market data, live prices, balances and orders in one walkthrough.
