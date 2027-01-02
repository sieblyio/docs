---
title: "How do I get Hyperliquid Spot prices in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Read Hyperliquid Spot prices in Node.js with @siebly/hyperliquid-api. List Spot pairs with getSpotAssetContexts(), map @107 style coin names to token names, and read Spot order books with readable aliases such as HYPE/USDC."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I get Hyperliquid Spot prices in Node.js?"
    a: "Create a RestClient from @siebly/hyperliquid-api with no credentials and call getSpotAssetContexts(). It returns Spot metadata and market contexts, including midPx. Most Spot pairs are named with an identifier such as @107, so use the token indices in each pair to show readable names such as HYPE/USDC."
  - q: "Why do Hyperliquid Spot pairs use names like @107?"
    a: "Only a few Spot pairs, such as PURR/USDC, use a readable name. Other Spot pairs are identified by @ followed by the pair index. In @siebly/hyperliquid-api, getOrderBook() and getCandles() accept readable aliases such as HYPE/USDC, and nameToCoin() returns the @ identifier for a readable alias."
---

# How do I get Hyperliquid Spot prices in Node.js?

Hyperliquid Spot markets are separate from perpetuals. Most Spot pairs are not named after their tokens: apart from a few pairs such as `PURR/USDC`, a Spot pair is identified by `@` followed by its index, for example `@107` for HYPE/USDC. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK reads Spot metadata and resolves readable aliases for you. No wallet or private key is needed.

## List Spot pairs with mid prices

`getSpotAssetContexts()` returns `[meta, contexts]`. `meta.universe` lists the pairs, `meta.tokens` lists the tokens, and each context includes `midPx`, which is `null` when the book has no midpoint.

<<< @/../examples/spot-prices.ts

Two details matter when you join this data:

- Use each pair's `tokens` indices to look up token names in `meta.tokens`. The pair `name` is usually the `@` identifier.
- Match contexts to pairs by `coin`, which equals the pair `name`. Do not match by array position: the context list also contains outcome entries named `#...`, and pair indices have gaps.

## Use readable Spot names

`getOrderBook()`, `getCandles()` and `getFundingHistory()` resolve readable Spot aliases such as `HYPE/USDC` through metadata, as the example above shows. Other info methods and WebSocket subscriptions expect the coin name itself, so call `nameToCoin('HYPE/USDC')` first when you need the `@107` identifier. See [asset names](/guides/market-data#asset-names).

## Spot orders and balances

Spot orders use the same `submitLimitOrder()` method as perpetuals, with the Spot pair as `symbol`. The SDK resolves the name to the Spot asset ID, which is `10000` plus the pair index. See [asset IDs](/guides/market-data#asset-ids) and [order management](/guides/orders). Read Spot balances with `getSpotBalances()`. Signed actions need an approved API wallet; see [API wallet setup](/guides/api-key).

## Where to go next

- [Complete Hyperliquid Spot API guide](/guides/hyperliquid-spot-api)
- [Market data guide](/guides/market-data)
- [L2 order book and candles FAQ](/faq/how-do-i-get-hyperliquid-orderbook-and-candles-in-nodejs)
- [How do I use the Hyperliquid API in Node.js?](/faq/how-do-i-use-the-hyperliquid-api-in-nodejs)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
