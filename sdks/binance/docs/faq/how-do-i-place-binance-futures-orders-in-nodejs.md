---
title: "How do I place Binance futures orders in Node.js?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Place, check and cancel Binance USD-M futures limit orders in TypeScript and Node.js with USDMClient from the binance npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Binance USD-M futures order in Node.js?"
    a: "Create a USDMClient from the binance npm package with your Binance API key and secret, then call submitNewOrder() with symbol, side, positionSide, type, timeInForce, price and quantity. The SDK signs private requests automatically and handles USD-M futures routing."
  - q: "How do I cancel or check a Binance futures order in TypeScript?"
    a: "Pass the numeric orderId returned by submitNewOrder() to client.cancelOrder({ symbol, orderId }) to cancel an open order, or client.getOrder({ symbol, orderId }) to inspect its current status. Keep a USD-M private WebSocket stream open for live order and fill updates."
---

# How do I place Binance futures orders in Node.js?

Use `USDMClient` from the [`binance`](https://www.npmjs.com/package/binance) npm package to place, query and cancel Binance USD-M perpetual futures orders in TypeScript and Node.js.

## Place, check and cancel a post-only USD-M limit order

This example uses `USDMClient` with `type: 'LIMIT'` and `timeInForce: 'GTX'` (post-only) on `BTCUSDT`, and supports `place`, `status` and `cancel` commands from the command line:

<<< @/../examples/usdm-order.ts

Set `positionSide: 'BOTH'` when your Binance USD-M futures account is in one-way position mode. If your account uses hedge mode, pass `'LONG'` or `'SHORT'` instead.

## Track fills with the private WebSocket stream

Subscribe to the USD-M private user data stream before placing orders so fills, partial fills and cancellations arrive in real time. Fall back to `client.getOrder({ symbol, orderId })` only when a request times out or a WebSocket update is missing.

## API key security

- Create a dedicated Binance API key with Futures permission enabled only if the service actually trades futures.
- Apply strict IP whitelists in Binance API Management and grant only the minimum permissions required.
- Store `BINANCE_API_KEY` and `BINANCE_API_SECRET` in server-side environment variables, never in browser code or source control.

## Where to go next

- [USD-M futures orders walkthrough](/guides/usdm-orders)
- [Binance futures API guide](/guides/futures-api)
- [Binance Testnet and demo trading FAQ](/faq/how-do-i-use-the-binance-testnet-api-in-nodejs)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/binance)
- [More Binance SDK questions](/faq/)

For USD-M stop-loss and take-profit orders and COIN-M orders, see the [complete Binance Futures API guide](/guides/futures-api#conditional-orders).
