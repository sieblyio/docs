---
title: "Hyperliquid API SDK quickstart in TypeScript and JavaScript"
description: "Install @siebly/hyperliquid-api and call the Hyperliquid API in Node.js with TypeScript or JavaScript. Read the BTC mid price in one REST request with no wallet or private key."
---

# Hyperliquid API SDK quickstart in TypeScript and JavaScript {#node-js-quickstart-with-javascript}

Install [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) and retrieve the BTC mid price with one REST request in Node.js. The example is plain JavaScript and needs no TypeScript compiler, wallet or private key.

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

<!--@include: @/.vitepress/shared/getting-started/runtime-compatibility.md-->

## Make a request

Save this as `prices.mjs` in the project where the package is installed.

<<< @/../examples/first-call.ts{js}

Run the script:

```sh
node prices.mjs
```

## Example output {#verify-the-result}

`getAllMids()` returns a map of coin names to price strings. The script prints the `BTC` entry, for example:

```text
BTC mid price: 65000.5
```

The request uses Mainnet by default and returns prices as strings.

[getAllMids reference](/api/classes/RestClient#getallmids) · [Error handling](/guides/errors)

For import errors, failed requests or a missing BTC price, see [Troubleshooting](/guides/troubleshooting).

## Place a Testnet order {#place-a-testnet-order}

Orders and other signed actions need an API wallet. Create one on the [Testnet API page](https://app.hyperliquid-testnet.xyz/API), approve it for your Testnet account and fund that account with test USDC. Hyperliquid has no API key and secret; see [Account access](/guides/authentication#api-keys).

Save this as `testnet-order.mjs` next to `prices.mjs`. It reads the BTC mid price and places a post-only buy 20% below it, so the order rests on the book instead of filling:

<<< @/../examples/testnet-order.ts{js}

Put your Testnet API wallet key and account address in a private `.env` file, add it to `.gitignore`, then run the script:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111 # Your Testnet account
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222 # Your Testnet API wallet key
```

```sh
node --env-file=.env testnet-order.mjs
```

Check `response.data.statuses[0]` for `resting`, `filled` or `error`. The [order management guide](/guides/orders) covers cancelling, account streams and recovery.

## Module formats

The `.mjs` extension tells Node.js to use ES modules and `import`. For CommonJS, use a `.cjs` file with `const { RestClient } = require('@siebly/hyperliquid-api')` and keep the async `main()` function. The [complete Node.js project](/environments/node) includes both formats. TypeScript projects can use the same imports and the included type definitions; the [Node.js TypeScript guide](/environments/typescript) adds a compiler configuration and build commands.

## Choose a client

| Your task | Client |
| --- | --- |
| Make an HTTP request and await the result | [`RestClient`](/api/classes/RestClient) |
| Receive market data and account updates | [`WebsocketClient`](/api/classes/WebsocketClient) |
| Make an awaitable request over WebSocket | [`WebsocketAPIClient`](/api/classes/WebsocketAPIClient) |

## Next steps

- [Follow the complete Hyperliquid API guide in Node.js and TypeScript](/guides/hyperliquid-api-nodejs).
- [Build a live dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk).
- [Read an order book or candle history](/guides/market-data).
- [Stream prices over WebSocket](/guides/websockets).
- [Choose a network and configure request timeouts](/guides/configuration).
- [Read account state and configure a signer](/guides/authentication).
- [Configure retries, recovery and shutdown for production](/guides/production).
- [Follow the full Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial).

For multi-exchange examples using Hyperliquid, browse the [Hyperliquid market data, trading and bot guides](/#cross-exchange-guides). Start with [crypto prices](/guides/crypto-price-api), [live WebSocket prices](/guides/crypto-websocket-api) or [historical crypto data](/guides/historical-crypto-data-api), none of which requires an API key.

## TypeScript integrations

<!--@include: @/.vitepress/shared/getting-started/typescript.md-->

See [Testnet](/guides/testing-environments#testnet) for setup, credentials and limitations.

For a typed monitor that reads Hyperliquid perpetual, Spot and HIP-3 markets and streams their order books, see the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor).
