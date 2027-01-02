---
title: "Bitget API SDK quickstart in TypeScript and JavaScript"
description: "Install bitget-api and call the Bitget UTA V3 API in Node.js with TypeScript or JavaScript. Read a public BTCUSDT Spot ticker with RestClientV3 and no API key required."
---

# Bitget API SDK quickstart in TypeScript and JavaScript

Read a live BTCUSDT Spot price using Bitget's Unified Trading Account (UTA) V3 API. No API key, secret or passphrase is required.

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
BTCUSDT last price: 65000.1
```

Your price will differ. `getTickers()` returns tickers in `data`. The example reads `data[0]?.lastPrice`, a decimal string, or `undefined` if no ticker is returned.

## Module formats

The `.mjs` extension selects ES modules. For CommonJS, save a `.cjs` file and replace the import with `const { RestClientV3 } = require('bitget-api')`, retaining the async function. TypeScript uses the same import with the SDK's included types.

[Market data](/guides/market-data) · [Streaming](/guides/websockets) · [Choose UTA or Classic](/clients) · [Runtime setup](/compatibility)

For multi-exchange examples using Bitget, browse the [Bitget market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [Bitget market monitor](/#bitget-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Demo trading](/guides/testing-environments#demo-trading) for setup, credentials and limitations.

Follow the [complete Bitget API guide in Node.js and TypeScript](/guides/bitget-api-nodejs) for market data, live prices, balances and orders in one walkthrough.
