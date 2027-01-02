---
title: "Is there a Hyperliquid TypeScript SDK?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Yes. @siebly/hyperliquid-api is an open-source Hyperliquid TypeScript SDK for Node.js. It ships its own type definitions for REST requests, responses and WebSocket events, so your editor and compiler check Hyperliquid API calls."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Hyperliquid TypeScript SDK?"
    a: "Yes. @siebly/hyperliquid-api on npm is an open-source, MIT-licensed Hyperliquid TypeScript SDK for Node.js. It is written in TypeScript and ships its own type definitions for request parameters, REST responses and WebSocket events. It covers perpetuals, Spot, HIP-3 markets, account queries, signed actions and WebSockets."
  - q: "Does the Hyperliquid TypeScript SDK need extra type packages?"
    a: "No. The type definitions are included in @siebly/hyperliquid-api, so you do not install a separate @types package. Import the client classes and the exported types, such as AllMidsResponse, Candle, SubmitLimitOrderRequest and PerpAssetPosition, from the same package."
  - q: "Can the same Hyperliquid TypeScript SDK be used from plain JavaScript?"
    a: "Yes. The package runs as plain JavaScript with ES module import or CommonJS require. TypeScript is optional, but type checking catches misspelled fields, wrong parameter types and incorrect assumptions about response shapes before the code runs."
  - q: "How do I type Hyperliquid WebSocket messages in TypeScript?"
    a: "Listen to the message event on WebsocketClient. The event is a union, and checking event.channel narrows event.data. For allMids, read prices from event.data.mids; for l2Book, the two arrays in event.data.levels contain bids and asks. All prices are returned as strings."
  - q: "What should I do if TypeScript cannot resolve the Hyperliquid SDK?"
    a: "Install @siebly/hyperliquid-api in the same project as the TypeScript file. Set module and moduleResolution to NodeNext, or follow the Hyperliquid TypeScript project setup. Running a file directly with Node.js 24 executes TypeScript but does not check its types, so keep a separate tsc --noEmit check."
  - q: "Why does a Hyperliquid order fail with Invalid decimal string?"
    a: "Pass order prices and sizes as strings in plain decimal notation, such as \"0.00001\". The SDK rejects exponent notation, leading zeros and incomplete decimal values before signing. It removes unnecessary trailing decimal zeros itself. See Hyperliquid order price and size formatting."
---

# Is there a Hyperliquid TypeScript SDK?

Yes. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) package on npm is an open-source, MIT-licensed Hyperliquid TypeScript SDK for Node.js. It is written in TypeScript and includes its own type definitions for request parameters, REST responses and WebSocket events. You import the clients and the types from the same package, with no separate `@types` package. It covers perpetuals, Spot, HIP-3 markets, account queries, signed trading actions and WebSockets.

## Install and type-check

```sh
npm install @siebly/hyperliquid-api
npm install --save-dev typescript
```

Save the example below as `hyperliquid.ts` and check it with `npx tsc --noEmit --strict hyperliquid.ts`. The [TypeScript quickstart](/environments/typescript) shows a complete project setup, including compiler options and running the compiled file with Node.js.

## Typed market data, orders and positions

The example reads public market data, builds a typed order request without sending it, and reads positions when `HYPERLIQUID_ACCOUNT_ADDRESS` is set. It uses exported types throughout and narrows response unions with `in` checks instead of type casts:

<<< @/../examples/typescript-types.ts

What the types give you:

- **Request types:** `SubmitLimitOrderRequest` fixes `side` to `'buy' | 'sell'` and requires `price` and `size` as strings, so a misspelled field or a numeric price fails at compile time.
- **Response types:** `AllMidsResponse` is a map of coin names to mid prices, and `Candle` describes each OHLCV bar returned by `getCandles()`.
- **Response unions:** order results are an `ExchangeResponse<OrderResponseData>`. Each `OrderStatus` is resting, filled or an error, and checking `'resting' in status` or `'error' in status` narrows it safely.
- **Account types:** `PerpAssetPosition` wraps a position with `coin`, `szi`, `entryPx` and `unrealizedPnl`.
- **WebSocket types:** the `message` event on `WebsocketClient` is a union keyed by `channel`, so checking `event.channel === 'allMids'` narrows `event.data` to that channel's payload. See [WebSocket subscriptions](/guides/websockets).

The generated [API reference](/reference) lists every exported type and method signature.

## Typed clients

- [`RestClient`](/api/classes/RestClient) for market data, account queries and signed exchange actions over HTTP.
- [`WebsocketClient`](/api/classes/WebsocketClient) for live market and account streams.
- [`WebsocketAPIClient`](/api/classes/WebsocketAPIClient) for awaitable request and response calls over a WebSocket.

See [Clients](/clients) for setup and cleanup.

## Typed Hyperliquid WebSocket streams {#typed-websockets}

Save this as `hyperliquid-stream.mts` and run `node hyperliquid-stream.mts`. It streams public BTC and ETH prices and the BTC order book for 15 seconds. No API wallet is needed.

<<< @/../examples/hyperliquid-api-nodejs-stream.ts

Each `l2Book` message replaces the stored order book. For account streams and other channels, see [Hyperliquid WebSocket subscriptions](/guides/websockets). To turn these streams into orders, follow the [Hyperliquid trading bot guide](/guides/trading-bot).

## Signing and API wallets in TypeScript

Signed actions such as orders and cancels need an API wallet (agent wallet) that your main account approves. Pass its `privateKey` and the main `accountAddress` to `RestClient`. The SDK handles EIP-712 and MessagePack signing, nonces and asset IDs, and the request and response types stay the same as for public calls.

- Use a dedicated API wallet for each trading process, and give it an expiry.
- Keep the API wallet key on a server you control, never in browser code or a public repository.
- Apply strict IP whitelists on your servers and infrastructure wherever supported, and grant only the minimum required permissions.

Try signed actions on [Testnet](/guides/testing-environments) first with `testnet: true`. See [API wallet setup](/guides/api-key) for the full steps.

## More questions about the Hyperliquid TypeScript SDK

### How do I type Hyperliquid WebSocket messages in TypeScript?

Listen to the `message` event on `WebsocketClient`. The event is a union, and checking `event.channel` narrows `event.data`. For `allMids`, read prices from `event.data.mids`; for `l2Book`, the two arrays in `event.data.levels` contain bids and asks. All prices are returned as strings.

### What should I do if TypeScript cannot resolve the Hyperliquid SDK?

Install `@siebly/hyperliquid-api` in the same project as the TypeScript file. Set `module` and `moduleResolution` to `NodeNext`, or follow the [Hyperliquid TypeScript project setup](/environments/typescript). Running a file directly with Node.js 24 executes TypeScript but does not check its types, so keep a separate `tsc --noEmit` check.

### Why does a Hyperliquid order fail with Invalid decimal string?

Pass order prices and sizes as strings in plain decimal notation, such as `"0.00001"`. The SDK rejects exponent notation, leading zeros and incomplete decimal values before signing. It removes unnecessary trailing decimal zeros itself. See [Hyperliquid order price and size formatting](/guides/orders#canonical-decimal-strings).

## Where to go next

- [Hyperliquid TypeScript SDK quickstart](/environments/typescript)
- [Hyperliquid API SDK quickstart](/getting-started)
- [Build a live dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
- [Is there a Hyperliquid SDK for TypeScript and Node.js?](/faq/is-there-a-hyperliquid-sdk-for-typescript-and-nodejs)
- [Place and cancel Hyperliquid orders in Node.js](/faq/how-do-i-place-and-cancel-hyperliquid-orders-in-nodejs)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)

Run the [Hyperliquid TypeScript and JavaScript SDK examples](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor) to load market data and stream order books with one module.
