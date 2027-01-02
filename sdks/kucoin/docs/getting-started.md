---
title: "KuCoin API SDK quickstart in TypeScript and JavaScript"
description: "Install kucoin-api and call the KuCoin API in Node.js with TypeScript or JavaScript. Read a public BTC-USDT Spot ticker in one REST request with no API key required."
---

# KuCoin API SDK quickstart in TypeScript and JavaScript

Read the live BTC-USDT last price. This public request needs no API key, secret or passphrase.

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
BTC-USDT last price: 65000.1
```

Your price will differ. `getTicker()` returns an envelope with `code` and `data`; the last price is `response.data.price`. Price and quantity fields are decimal strings. Spot symbols use hyphens, as in `BTC-USDT`.

## Module formats

The `.mjs` extension selects ES modules. For CommonJS, save a `.cjs` file, replace the import with `const { SpotClient } = require('kucoin-api')`, and keep the async function. TypeScript uses the same import with included types.

[Market data](/guides/market-data) · [Streaming](/guides/websockets) · [Runtime setup](/compatibility) · [API reference](/reference)

For multi-exchange examples using KuCoin, browse the [KuCoin market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [KuCoin market monitor](/#kucoin-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Test order validation](/guides/testing-environments#test-order) for the validation endpoint, or [Testing without orders](/guides/testing-environments#test-without-placing-orders) for offline recovery tests.

Follow the [complete KuCoin API guide in Node.js and TypeScript](/guides/kucoin-api-nodejs) for market data, live prices, balances and orders in one walkthrough.
