---
title: "Binance API SDK clients"
description: "Choose a client in the Binance API SDK for Spot, USD-M futures, COIN-M futures, Portfolio Margin, or WebSocket streams and requests."
---

# Binance API SDK clients

Binance has separate REST clients for Spot, futures and Portfolio Margin. WebSocket clients handle streaming updates and request-response operations.

<!-- #region client-list -->
| Client | Purpose |
| --- | --- |
| `MainClient` | Spot and related account endpoints over HTTP. |
| `USDMClient` | USD-M futures endpoints. |
| `CoinMClient` | COIN-M futures endpoints. |
| `PortfolioClient` | Portfolio Margin endpoints. |
| `WebsocketClient` | Market and account streams, with raw `message` events and optional formatted events. |
| `WebsocketAPIClient` | Supported awaitable operations over Binance WebSocket APIs. |
<!-- #endregion client-list -->

## REST requests

<<< @/../examples/first-call.ts

`getSymbolPriceTicker()` returns response data directly. The example checks for a single ticker before reading its `price`.

## WebSocket subscriptions

Register listeners before subscribing with `WebsocketClient`. The [subscription example](/guides/websockets) shows message handling and shutdown.

## WebSocket API requests

`WebsocketAPIClient` returns promises for supported Binance WebSocket API operations.

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

Its [method list](/api/classes/WebsocketAPIClient) differs from the REST clients.

## Full reference

- [MainClient](/api/classes/MainClient)
- [USDMClient](/api/classes/USDMClient)
- [CoinMClient](/api/classes/CoinMClient)
- [PortfolioClient](/api/classes/PortfolioClient)
- [WebsocketClient](/api/classes/WebsocketClient)
- [WebsocketAPIClient](/api/classes/WebsocketAPIClient)
