---
title: "How do I place and cancel Gate.io orders in Node.js?"
titleTemplate: ":title | Gate.io SDK FAQ | Siebly Docs"
description: "Submit, check, amend and cancel Gate.io Spot orders in TypeScript and Node.js with RestClient from the gateio-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Gate.io Spot order in Node.js?"
    a: "Create a RestClient from gateio-api with your Gate.io API key and secret, then call submitSpotOrder() with currency_pair, account, type, side, price, amount, time_in_force and a t- prefixed text client order ID."
  - q: "How do I amend or cancel a Gate.io order in TypeScript?"
    a: "Call updateSpotOrder() to amend price or amount and cancelSpotOrder() to cancel by order_id or your t- prefixed text client order ID on RestClient. Follow private WebSocket streams for real-time fill updates."
---

# How do I place and cancel Gate.io orders in Node.js?

Use `RestClient` from [`gateio-api`](https://www.npmjs.com/package/gateio-api) to submit, inspect, amend and cancel Gate.io Spot orders in TypeScript and Node.js.

## Place, inspect, amend and cancel a post-only Spot order

This example validates Gate.io's `t-` client order ID format and calls `submitSpotOrder()`, `getSpotOrder()`, `updateSpotOrder()` and `cancelSpotOrder()`:

<<< @/../examples/first-order.ts

Gate.io requires custom client order IDs in the `text` field to start with `t-` followed by 1 to 28 alphanumeric, underscore, hyphen or dot characters.

## API key security

- Generate dedicated Gate.io API keys for each service, keeping TestNet keys separate from mainnet keys.
- Apply strict IP whitelists and grant only the minimum API key permissions required for your integration.
- Store `GATEIO_API_KEY` and `GATEIO_API_SECRET` in server-side environment variables, never in browser code or source control.

## Where to go next

- [Full Gate.io orders guide](/guides/orders)
- [How to use the Gate.io TestNet API in Node.js](/faq/how-do-i-use-the-gateio-testnet-api-in-nodejs)
- [Private account WebSocket streams](/guides/private-streams)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/gateio-api)
- [More Gate.io SDK questions](/faq/)
