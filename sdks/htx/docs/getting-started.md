---
title: "HTX API SDK quickstart in TypeScript and JavaScript"
description: "Install @siebly/htx-api and call the HTX API in Node.js with TypeScript or JavaScript. Read a public Bitcoin/USDT Spot price with SpotClient and no API key required."
---

# HTX API SDK quickstart in TypeScript and JavaScript

Install [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) and read the Bitcoin/USDT Spot ticker with `SpotClient`. This example uses plain JavaScript, with no TypeScript compiler or API credentials.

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
btcusdt last price: 65000
```

Your price will differ. The ticker payload is in `tick`, and `close` is the last traded price. Other endpoints may return `data`; retain the response shape for the method you call.

## Module formats

The `.mjs` extension selects ES modules. In a CommonJS `.cjs` file, use `const { SpotClient } = require('@siebly/htx-api')` and retain the async `main()` function. TypeScript uses the same imports with the package's included types.

## Next steps

[Market data](/guides/market-data) · [Public streams](/guides/websockets) · [Choose a client](/clients) · [Troubleshooting](/guides/troubleshooting)

For multi-exchange examples using HTX, browse the [HTX market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [HTX market monitor](/#htx-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Testing without orders](/guides/testing-environments#test-without-placing-orders) for checks that do not submit trades.

Follow the [complete HTX API guide in Node.js and TypeScript](/guides/htx-api-nodejs) for market data, live prices, balances and orders in one walkthrough.
