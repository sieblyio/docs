---
title: "How do I set up a Hyperliquid API wallet in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Hyperliquid uses an approved API wallet (agent wallet) instead of an API key and secret. Approve one, store its private key in an environment variable and pass privateKey and accountAddress to RestClient."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I set up a Hyperliquid API wallet in Node.js?"
    a: "Approve a dedicated API wallet (agent wallet) at app.hyperliquid.xyz/API, store its private key in an environment variable, and pass privateKey plus your main accountAddress to RestClient from @siebly/hyperliquid-api."
---

# How do I set up a Hyperliquid API wallet in Node.js?

Public market data on Hyperliquid needs no credentials. Signed actions such as placing or cancelling orders require an approved **API wallet** (also called an agent wallet) rather than an exchange-style API key and secret pair.

## Create and scope the API wallet

1. Connect your main account on the [Hyperliquid API page](https://app.hyperliquid.xyz/API), generate a new API wallet and approve it.
2. Save the API wallet private key immediately in a secrets manager or server-side environment variable.
3. Follow strict key hygiene: use a dedicated API wallet per trading process, grant only the minimum permissions needed, set an expiry date, keep signing keys separated from main funds, never ship private keys in browser or mobile bundles, and apply strict IP whitelists on your server and infrastructure wherever supported.
4. Approve a separate API wallet on Testnet if you test there.

## Pass it to the SDK

Pass the API wallet `privateKey` and your main `accountAddress` to `RestClient`:

<<< @/../examples/authenticated-client.ts

Account balances and positions belong to `accountAddress`; the API wallet only signs actions on its behalf.

## Where to go next

- [Full Hyperliquid API wallet guide](/guides/api-key)
- [Authentication and custom signers](/guides/authentication)
- [Testnet setup](/guides/testing-environments)
- [Hyperliquid SDK overview on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [More Hyperliquid SDK questions](/faq/)
