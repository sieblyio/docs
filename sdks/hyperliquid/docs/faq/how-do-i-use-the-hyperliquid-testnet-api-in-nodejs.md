---
title: "How do I use the Hyperliquid Testnet API in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Connect to the Hyperliquid Testnet API in TypeScript and Node.js with @siebly/hyperliquid-api using testnet: true on RestClient, WebsocketClient and WebsocketAPIClient."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I use the Hyperliquid Testnet API in Node.js?"
    a: "Pass testnet: true when constructing RestClient, WebsocketClient or WebsocketAPIClient in @siebly/hyperliquid-api. That single option configures both Testnet network routing and the EIP-712 signing domain for Testnet actions. Approve a separate Testnet API wallet before sending signed requests."
  - q: "Can I reuse a Mainnet API wallet on Hyperliquid Testnet?"
    a: "No. Mainnet and Testnet have separate balances, markets and API wallet approvals. Create and approve a dedicated Testnet API wallet, store its private key in a separate environment variable, and query account state with the Testnet master account address."
---

# How do I use the Hyperliquid Testnet API in Node.js?

Pass `testnet: true` when creating `RestClient`, `WebsocketClient` or `WebsocketAPIClient` in [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api). That option sets both the Testnet endpoint routing and the Testnet signing domain for authenticated actions.

## Configure public Testnet clients

Public market data calls and public WebSocket subscriptions work on Testnet without a wallet or private key:

<<< @/../examples/testnet-clients.ts

Changing only a base URL is not enough for signed Testnet requests because Hyperliquid validates the signing network as part of each action signature. Using `testnet: true` keeps REST, WebSocket streams and EIP-712 signing aligned.

## Separate Testnet wallets and checks

- **Dedicated Testnet API wallet:** Approve a separate API wallet (agent wallet) on Testnet instead of reusing Mainnet credentials. Store its private key strictly server-side in a dedicated environment variable with only the minimum permissions needed.
- **Master account address:** Query Testnet positions, balances and open orders with the Testnet master `accountAddress`, not the agent wallet address.
- **Network metadata:** Symbols, asset IDs and liquidity differ between Mainnet and Testnet, so fetch Testnet metadata before submitting test orders.

## Where to go next

- [Hyperliquid Testnet guide](/guides/testing-environments)
- [Hyperliquid API wallet setup](/faq/how-do-i-set-up-a-hyperliquid-api-wallet-in-nodejs)
- [Authentication and signing](/guides/authentication)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
