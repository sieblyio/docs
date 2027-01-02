---
title: "How do I get Hyperliquid positions and account balances in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Read Hyperliquid perpetual positions, margin summary and open orders in TypeScript and Node.js with @siebly/hyperliquid-api using only a public master account address."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I read Hyperliquid positions and balances in Node.js?"
    a: "Pass your public master accountAddress to RestClient in @siebly/hyperliquid-api and call client.getPerpAccountSummary(). No private key or API wallet signature is required for read-only account queries."
  - q: "Should I pass the master account address or the API wallet address for Hyperliquid account reads?"
    a: "Always pass the master accountAddress (or vault address) that holds the funds and positions. The API wallet address only signs actions on behalf of the master account and has no positions of its own."
---

# How do I get Hyperliquid positions and account balances in Node.js?

Pass your public master `accountAddress` to `RestClient` in [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) and call `getPerpAccountSummary()`. Read-only account queries do not need a private key.

## Read perpetual positions and margin summary

<<< @/../examples/account-state.ts

The response includes `assetPositions` alongside margin and withdrawable balance fields for the configured `accountAddress`.

## Master address versus API wallet address

- **Read-only queries:** Always pass the master `accountAddress` (or sub-account / vault address) that holds the positions and balances. Querying an API wallet address returns an empty account.
- **Live account changes:** For ongoing position, order and fill updates, subscribe over `WebsocketClient` rather than polling `getPerpAccountSummary()` in a tight loop.
- **Adding trading later:** Only add an approved API wallet `privateKey` via a server-side environment variable with minimum permissions and an expiry when your app needs to sign orders.

## Where to go next

- [Complete Hyperliquid positions and account API guide](/guides/hyperliquid-positions-api)
- [Read Hyperliquid account balances and order history in JavaScript](/guides/hyperliquid-javascript-sdk#account)
- [Authentication and API wallets guide](/guides/authentication)
- [Private WebSocket streams guide](/guides/private-streams)
- [How to place and cancel Hyperliquid orders](/faq/how-do-i-place-and-cancel-hyperliquid-orders-in-nodejs)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
