---
title: "OKX API SDK quickstart in TypeScript and JavaScript"
description: "Install okx-api and call the OKX V5 API in Node.js with TypeScript or JavaScript. Read a public BTC-USDT Spot ticker in one REST request with no API key required."
---

# OKX API SDK quickstart in TypeScript and JavaScript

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

Your price will differ. `getTicker()` returns an array of ticker objects, not the raw REST envelope. Numeric values such as `last` are decimal strings.

If your account belongs to a regional OKX service, [select its market](/guides/configuration) before adding authenticated requests.

## Module formats

The `.mjs` extension selects ES modules. For CommonJS, save a `.cjs` file, replace the import with `const { RestClient } = require('okx-api')`, and keep the async function. TypeScript uses the same import with included types.

[Market data](/guides/market-data) · [Streaming](/guides/websockets) · [Runtime setup](/compatibility) · [API reference](/reference)

For multi-exchange examples using OKX, browse the [OKX market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [OKX market monitor](/#okx-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Demo trading](/guides/testing-environments#demo-trading) for setup, credentials and limitations.

Follow the [complete OKX API guide in Node.js and TypeScript](/guides/okx-api-nodejs) for market data, live prices, balances and demo orders in one walkthrough.
