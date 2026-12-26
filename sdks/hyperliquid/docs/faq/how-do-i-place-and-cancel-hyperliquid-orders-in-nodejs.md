---
title: "How do I place and cancel Hyperliquid orders in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Place limit orders and cancel open orders on the Hyperliquid API in TypeScript and Node.js with @siebly/hyperliquid-api using RestClient, EIP-712 signing and Testnet support."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Hyperliquid order in Node.js?"
    a: "Create a RestClient in @siebly/hyperliquid-api with your approved API wallet privateKey and master accountAddress, then call submitLimitOrder({ symbol, side, price, size, postOnly }). The SDK formats prices and sizes as canonical decimal strings and signs the EIP-712 payload locally before posting to Hyperliquid."
  - q: "How do I cancel a Hyperliquid order in TypeScript?"
    a: "Call client.cancelOrders({ cancels: [{ a: 'BTC', o: orderId }] }) with the numeric exchange order ID returned when the order was accepted. Check result.status and result.response.data.statuses[0] to confirm the cancellation, and follow account WebSocket updates for fills."
---

# How do I place and cancel Hyperliquid orders in Node.js?

Create an authenticated `RestClient` in [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) with an approved API wallet `privateKey` and your master `accountAddress`, then call `submitLimitOrder()` to place orders and `cancelOrders()` to cancel them.

## Place a post-only Testnet limit order

This example places a post-only BTC perpetual buy order on Testnet (`testnet: true`) at 20% below the current mid price so it rests on the book without risking Mainnet funds:

<<< @/../examples/testnet-order.ts

Hyperliquid rejects orders worth less than 10 USDC (`price * size`) on both Testnet and Mainnet. The SDK normalises order prices, sizes and trigger prices into canonical decimal strings before EIP-712 signing.

## Check the order status and cancel

Every `submitLimitOrder()` response includes a per-order status in `result.response.data.statuses[0]` (`resting`, `filled` or `error`). Always inspect that entry rather than assuming an HTTP 200 means the order rested.

To cancel a resting order by its numeric exchange ID (`oid`), call `cancelOrders()`:

```ts
const result = await client.cancelOrders({
  cancels: [{ a: 'BTC', o: orderId }],
});
```

Keep an account WebSocket stream open (`orderUpdates` and `userFills`) for ongoing order state instead of polling `getOrderStatus()` after every request.

## API wallet security

- Approve a dedicated Hyperliquid API wallet (agent wallet) at [app.hyperliquid.xyz/API](https://app.hyperliquid.xyz/API) with an expiry and only the minimum permissions needed.
- Keep the API wallet private key strictly server-side in an environment variable, never in client-side bundles or source control.
- Use a separate Testnet API wallet when running with `testnet: true`.

## Where to go next

- [Full Hyperliquid orders walkthrough](/guides/orders)
- [Private account streams (orderUpdates and userFills)](/guides/private-streams)
- [Hyperliquid API wallet setup](/faq/how-do-i-set-up-a-hyperliquid-api-wallet-in-nodejs)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
