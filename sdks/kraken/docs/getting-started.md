---
title: "Kraken API SDK quickstart in TypeScript and JavaScript"
description: "Install @siebly/kraken-api and call the Kraken API in Node.js with TypeScript or JavaScript. Read a public Bitcoin price in one REST request with no API key required."
---

# Kraken API SDK quickstart in TypeScript and JavaScript

Install [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) and read the Bitcoin/USD Spot ticker with `SpotClient`. This example uses plain JavaScript, with no TypeScript compiler or API credentials.

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

<!--@include: @/.vitepress/shared/getting-started/runtime-compatibility.md-->

## Make a request

Save this as `prices.mjs`:

<<< @/../examples/first-call.ts{js}

Run it with:

```sh
node prices.mjs
```

## Example output {#verify-the-result}

```text
XXBTZUSD last price: 65000.00000
```

Your price will differ. The loop reads each returned pair name from `result`, since Kraken may return a different name from the requested alias. The first entry in `c` is the last trade price.

## Module formats

The `.mjs` extension selects ES modules. In a CommonJS `.cjs` file, use `const { SpotClient } = require('@siebly/kraken-api')` and retain the async `main()` function. TypeScript uses the same imports with the package's included types.

## Next steps

[Market data](/guides/market-data) · [WebSocket subscriptions](/guides/websockets) · [Choose a client](/clients) · [Troubleshooting](/guides/troubleshooting)

For multi-exchange examples using Kraken, browse the [Kraken market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [Kraken market monitor](/#kraken-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Testing without orders](/guides/testing-environments#test-without-placing-orders) for ways to validate your integration without placing orders.

Follow the [complete Kraken API guide in Node.js and TypeScript](/guides/kraken-api-nodejs) for market data, live prices, balances and orders in one walkthrough.
