---
title: "Coinbase API SDK quickstart in TypeScript and JavaScript"
description: "Install coinbase-api and call the Coinbase Advanced Trade API in Node.js with TypeScript or JavaScript. Read a public Bitcoin price in one REST request with no API key required."
---

# Coinbase API SDK quickstart in TypeScript and JavaScript

Read the public Advanced Trade Bitcoin/USD product with `CBAdvancedTradeClient`. This example uses plain JavaScript, with no compiler or API credentials.

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

Use Node.js 24 for this quickstart. For other runtimes and required configuration, see [Runtime setup](/compatibility).

## Make a request

Save this as `prices.mjs`:

<<< @/../examples/first-call.ts{js}

```sh
node prices.mjs
```

## Example output {#verify-the-result}

```text
BTC-USD price: 65000
```

The price is illustrative. The method returns the product directly, not an Axios response wrapper. Public REST market data can be cached; use [WebSockets](/guides/websockets) for streaming prices.

## Module formats

The `.mjs` extension selects ES modules. For CommonJS, save a `.cjs` file and replace the import with `const { CBAdvancedTradeClient } = require('coinbase-api');`. Keep the async `main()` function. TypeScript uses the same imports with the package's included types.

The other guides show TypeScript examples, but TypeScript is not required to use the SDK. If you choose to run those examples as TypeScript, Node.js 24 can execute their erasable syntax directly without type checking. When copying an example that imports `./authenticated-client.js`, compile both TypeScript files with TypeScript first, or change that local import to `./authenticated-client.ts` for Node.js type stripping.

[Complete Coinbase API guide in Node.js and TypeScript](/guides/coinbase-api-nodejs) · [Choose a client](/clients) · [Market data](/guides/market-data) · [Troubleshooting](/guides/troubleshooting)

For multi-exchange examples using Coinbase, browse the [Coinbase market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [Coinbase market monitor](/#coinbase-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Advanced Trade sandbox](/guides/testing-environments#advanced-trade-static-sandbox) and [Exchange sandbox](/guides/testing-environments#exchange-sandbox) for setup, credentials and limitations.
