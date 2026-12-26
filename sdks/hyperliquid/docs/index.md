---
title: "Hyperliquid TypeScript & JavaScript SDK for Node.js"
description: "Open-source Hyperliquid TypeScript and JavaScript SDK for Node.js (@siebly/hyperliquid-api). Typed REST, WebSocket streams, WebSocket API, perpetuals, Spot, HIP-3, Testnet and API wallet signing."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Hyperliquid TypeScript & JavaScript API SDK

[`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) is a Hyperliquid TypeScript and JavaScript SDK for Node.js covering perpetuals, Spot, HIP-3, market data, account queries, signed trading actions and WebSocket subscriptions. Use a dedicated API wallet with minimum required permissions when enabling authenticated actions.

Start with a public price request, then add account access, orders or streaming updates as needed.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <template v-if="sdk.license"><span>·</span> {{ sdk.license }} license</template></p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public BTC price. It includes the complete JavaScript program, run command and expected output. No credentials are needed.

## Clients

| Client                                                  | Purpose                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`RestClient`](/api/classes/RestClient)                 | Query market data and account state, or submit signed actions over HTTP. |
| [`WebsocketClient`](/api/classes/WebsocketClient)       | Subscribe to market data and account updates.                            |
| [`WebsocketAPIClient`](/api/classes/WebsocketAPIClient) | Call the REST client's methods over a WebSocket connection.              |

See [Clients](/clients) for setup and cleanup, or the [API reference](/reference) for methods and types.

## Common tasks

| Task                                 | Guide                                         |
| ------------------------------------ | --------------------------------------------- |
| Read prices, order books and candles | [Market data](/guides/market-data)            |
| Receive market updates               | [WebSocket subscriptions](/guides/websockets) |
| Query accounts or configure a signer | [Authentication](/guides/authentication)      |
| Choose a network and set timeouts    | [Configuration](/guides/configuration)        |

## Why use JavaScript or TypeScript for the Hyperliquid API {#why-javascript}

The Hyperliquid API is the same REST and WebSocket interface in every language. This is the leading community maintained open-source JavaScript and TypeScript SDK for that API:

- One package covers perpetuals, Spot, HIP-3 markets, account queries, signed exchange actions, WebSocket streams and the WebSocket API.
- Plain JavaScript runs in Node.js with no compile step. TypeScript types ship with the package if you want them later.
- The same client works in Node.js, Bun, Deno, Cloudflare Workers, and browser apps.
- Signing, nonces, asset IDs, reconnects and resubscribes are handled by the SDK, on Mainnet and Testnet.

### Why not build your own Hyperliquid client? {#why-not-diy}

A basic info request is easy to write. The work is everything after it: EIP-712 and MessagePack action signing, API wallet (agent wallet) approvals, nonces that stay unique per signer, mapping coin names to asset IDs across perpetuals, Spot and HIP-3, WebSocket heartbeats, reconnects and resubscribes, rate limits, and keeping up when Hyperliquid changes the API. That work never really finishes, and it becomes a real maintenance burden over time, especially at scale when a platform runs several exchange integrations in production. Lean on ours instead, and spend your time on what matters.

If you build with AI coding agents, the same applies to your usage limits. Every hour or token spent rebuilding, debugging and maintaining exchange connectivity is one not spent on your actual product. Point your agent at this SDK and it can get straight to your trading logic.

Frequently raised questions:

- **Dependencies:** a short list of well known packages: `ws`, `isomorphic-ws` and `axios` for networking, `ethers` and `@msgpack/msgpack` for signing, `fflate` for compressed WebSocket messages, and `events`. The network libraries `ws` and `axios` are pinned to exact versions.
- **Track record:** built and maintained by Siebly, the team behind 10 open-source exchange SDKs dating back to 2017, with over 4.8 million npm downloads and more than 1,900 GitHub stars so far. Every change runs test suites against the live Hyperliquid REST and WebSocket APIs.
- **Lock-in:** MIT licensed and fully typed. Trading methods accept Hyperliquid's own coin names and asset IDs, so the official API docs still map directly to your code.
- **Size of change:** you can adopt it for one part of your app, such as market data or account streams, without rewriting the rest.

The [quickstart](/getting-started) is a public price request in plain JavaScript. No wallet or private key is required.

## Next steps

- [Run your first request](/getting-started).
- [Read market data, order books and candles](/guides/market-data).
- [Subscribe to WebSocket streams](/guides/websockets) or use the [WebSocket API](/guides/websocket-api).
- [Set up an API wallet, the Hyperliquid API key](/guides/api-key), and [authenticate](/guides/authentication).
- [Use Testnet](/guides/testing-environments).
- [Stay within rate limits](/guides/rate-limits).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Read the Hyperliquid SDK FAQ](/faq/).
- [Browse the complete API reference](/reference).

## Using the SDK

[Error handling](/guides/errors) covers failed requests and rejected orders. [Production usage](/guides/production) covers retries, recovery and shutdown. Start with [Troubleshooting](/guides/troubleshooting) for a specific failure.

For an overview of the [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) ([Siebly.com](https://siebly.com/sdk/hyperliquid/)) and a longer walkthrough, see the [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial).
