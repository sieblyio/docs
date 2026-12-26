---
title: "Binance API SDK quickstart in TypeScript and JavaScript"
description: "Install binance and call the Binance API in Node.js with TypeScript or JavaScript. Read a public BTCUSDT Spot price with MainClient in one REST request and no API key."
---

# Binance API SDK quickstart in TypeScript and JavaScript

Install [`binance`](https://www.npmjs.com/package/binance) and read the BTCUSDT Spot price with one REST request from `MainClient` in Node.js. The example is plain JavaScript and needs no TypeScript compiler or API credentials.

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

`getSymbolPriceTicker()` returns one ticker or an array. This single-symbol example rejects an unexpected array and prints the price string.

## Module formats

The `.mjs` extension tells Node.js to use ES modules and `import`. In a CommonJS `.cjs` file, use `const { MainClient } = require('binance')` and keep the async `main()` function. The [complete Node.js project](/environments/node) includes both formats. TypeScript projects can use the same imports and the included type definitions; the [Node.js TypeScript guide](/environments/typescript) adds a compiler configuration and build commands.

## Next steps

Read [Market data](/guides/market-data), select a [client](/clients), or [subscribe to WebSocket updates](/guides/websockets). If the request fails, start with [Troubleshooting](/guides/troubleshooting).

[getSymbolPriceTicker reference](/api/classes/MainClient#getsymbolpriceticker)

## TypeScript integrations

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Spot Testnet](/guides/testing-environments#spot-testnet) and [Demo trading](/guides/testing-environments#demo-trading) for setup, credentials and limitations.
