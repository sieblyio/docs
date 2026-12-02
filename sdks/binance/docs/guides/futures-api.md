---
title: "Binance Futures API in the SDK"
description: "Use the Binance Futures API in the SDK for USD-M and COIN-M contracts: market data, orders and WebSocket updates, in JavaScript and TypeScript."
---

# Binance Futures API in the SDK

The Binance Futures API covers USD-M and COIN-M contracts. In the SDK, use `USDMClient` for USD-M futures and `CoinMClient` for COIN-M futures. Those clients are separate from Spot (`MainClient`) and from Portfolio Margin (`PortfolioClient`). Symbols, keys and rate limits are not interchangeable across those products.

## First request

This public USD-M ticker request needs no API key:

<<< @/../examples/usdm-ticker.ts

`CoinMClient` follows the same pattern for COIN-M contracts, with that product's symbols.

## Authentication and keys

Account reads and orders need a futures-capable API key. Create it with the permissions you need, then pass `api_key` and `api_secret` into `USDMClient` or `CoinMClient`. See [API key setup](/guides/api-key) and [authentication](/guides/authentication).

For a futures demo environment (called a testnet in Binance futures documentation), set `demoTrading: true` and use demo credentials. Leave `testnet` false or omitted. See [Futures Testnet and demo trading](/guides/testing-environments#futures-testnet).

## Market data and streams

Use the futures client for REST snapshots such as `getSymbolPriceTicker()` and `getOrderBook()`, and the matching WebSocket market for live updates. Public streams need no key. See [market data](/guides/market-data) and [WebSocket streams](/guides/websockets) for the pattern, then switch the client to `USDMClient` or `CoinMClient`.

To collect liquidations from the futures streams, see [How do I get Binance futures liquidations in Node.js?](/faq/how-do-i-get-binance-futures-liquidations-in-nodejs)

## Place and cancel a USD-M order

The [USD-M order walkthrough](/guides/usdm-orders) covers account reads, a post-only order, cancellation, position mode and recovery on production USD-M futures, with optional demo trading configuration.

## Rate limits and account updates

Futures REST traffic has its own request-weight and order-count limits. Read them with `getExchangeInfo()` and `getRateLimitStates()` on the futures client. See [rate limits](/guides/rate-limits). Follow fills and position changes on the [user data stream](/guides/private-streams), using the futures WebSocket client.

## Reference

- [`USDMClient`](/api/classes/USDMClient)
- [`CoinMClient`](/api/classes/CoinMClient)
- [Portfolio Margin](/api/classes/PortfolioClient)

[API reference](/reference) · [USD-M orders](/guides/usdm-orders) · [Testnet and demo trading](/guides/testing-environments)
