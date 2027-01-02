---
title: "Bybit API SDK quickstart in TypeScript and JavaScript"
description: "Install bybit-api and call the Bybit V5 API in Node.js with TypeScript or JavaScript. Read a public BTCUSDT Spot price in one REST request with no API key required."
---

# Bybit API SDK quickstart in TypeScript and JavaScript

Install [`bybit-api`](https://www.npmjs.com/package/bybit-api) and read the BTCUSDT Spot price with one REST request from `RestClientV5` in Node.js. The example is plain JavaScript and needs no TypeScript compiler or API credentials.

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

<!--@include: @/.vitepress/shared/getting-started/runtime-compatibility.md-->

## Make a request

Save this example as `prices.mjs` in your project.

<<< @/../examples/first-call.ts{js}

Run it with:

```sh
node prices.mjs
```

## Example output {#verify-the-result}

```text
BTCUSDT last price: 65000.00
```

`getTickers()` returns tickers in `result.list`. The example enables `throwExceptions: true`, so API errors reach the `catch` handler.

## Module formats

The `.mjs` extension tells Node.js to use ES modules and `import`. In a CommonJS `.cjs` file, use `const { RestClientV5 } = require('bybit-api')` and keep the async `main()` function. The [complete Node.js project](/environments/node) includes both formats. TypeScript projects can use the same imports and the included type definitions; the [Node.js TypeScript guide](/environments/typescript) adds a compiler configuration and build commands.

## Next steps

Follow the [complete Bybit API guide in Node.js and TypeScript](/guides/bybit-api-nodejs) for market data, live prices, balances and Testnet orders in one walkthrough.

Read [Market data](/guides/market-data), select a [client](/clients), or [subscribe to WebSocket updates](/guides/websockets). If the request fails, start with [Troubleshooting](/guides/troubleshooting).

[getTickers reference](/api/classes/RestClientV5#gettickers)

For multi-exchange examples using Bybit, browse the [Bybit market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html), [live WebSocket prices](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) or [historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html), none of which requires an API key.

## TypeScript integrations

Build a [Bybit market monitor](/#bybit-market-monitor) that combines prices, order books and candles with live WebSocket updates, CSV exports and a browser dashboard.

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Testnet](/guides/testing-environments#testnet) and [Demo trading](/guides/testing-environments#demo-trading) for setup, credentials and limitations.
