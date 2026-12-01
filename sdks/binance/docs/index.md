---
title: "Binance API SDK documentation"
description: "The leading community maintained open-source JavaScript and TypeScript SDK for the Binance API. Documentation for REST and WebSocket, including API keys, market data and streams."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Binance API SDK for JavaScript and TypeScript

[`binance`](https://www.npmjs.com/package/binance) provides JavaScript and TypeScript clients for Binance REST and WebSocket APIs, covering market data, account queries and trading.

Start with a public price request, subscribe to market updates, or connect an account to place and manage orders.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public BTC price. It includes the complete JavaScript program, run command and expected output. No credentials are needed.

## Choose a client

<!--@include: ./clients.md#client-list-->

## Why use JavaScript or TypeScript for the Binance API {#why-javascript}

The Binance API is the same REST and WebSocket interface in every language. This is the leading community maintained open-source JavaScript and TypeScript SDK for that API:

- One package covers Spot, USD-M futures, COIN-M futures, REST and WebSockets.
- Plain JavaScript runs in Node.js with no compile step. TypeScript types ship with the package if you want them later.
- The same client works in Node.js, Bun, Deno, Cloudflare Workers, and browser apps.
- Signing, reconnects and rate-limit headers are handled by the SDK.

If you build with AI coding agents, starting from a proven SDK also saves time and tokens. The SDK has been maintained since 2017 and is used heavily in production, so signing, reconnect and resubscribe logic, and the edge cases in between, are already solved. Your agent can spend its effort on your trading logic instead of rebuilding, debugging and maintaining exchange connectivity from scratch.

The [quickstart](/getting-started) is a public price request in plain JavaScript. No API key is required.

## Next steps

- [Run your first request](/getting-started).
- [Read market data, order books and klines](/guides/market-data).
- [Subscribe to WebSocket streams](/guides/websockets) or use the [WebSocket API](/guides/websocket-api).
- [Create an API key](/guides/api-key) and [authenticate](/guides/authentication).
- [Use Testnet or demo trading](/guides/testing-environments).
- [Call the Futures API](/guides/futures-api).
- [Stay within rate limits](/guides/rate-limits).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Browse the complete API reference](/reference).

For a longer walkthrough, see the [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial).
