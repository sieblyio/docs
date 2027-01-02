---
title: "HTX Spot API orders in TypeScript & JavaScript"
description: "Validate, submit, track and cancel Spot orders on the HTX API in TypeScript and JavaScript with @siebly/htx-api while preserving client order identifiers."
---

# Spot order management

These methods submit live production orders. Before calling them, confirm the intended account, permissions, symbol constraints and order values. The exported functions below do not run automatically.

## Prepare the order

Read [your Spot account ID](/guides/authentication) and current symbol metadata. For a limit order, `amount` is base-asset quantity and `price` is the quote price. A `buy-market` order uses quote-currency value for `amount`; do not reuse limit-order sizing without adapting it.

Generate a client order ID with `client.generateNewOrderID()` and persist it with the intended parameters **before** submission. Pass it as `'client-order-id'`. Keep the returned exchange order ID for later queries.

## Place, query and cancel

<<< @/../examples/first-order.ts

The example uses `buy-limit-maker`. An order acknowledgment is not a fill, and a cancellation request is not proof that nothing filled. Read `getOrder()` and `getOrderMatch()` and reconcile private order and execution updates. A replacement order is a separate trade; cancellation cannot reverse earlier fills.

## Recover an uncertain outcome {#recover-an-uncertain-outcome}

If a timeout or disconnection leaves submission uncertain, do not immediately place another order. Query `getOrderByClientId({ clientOrderId })`, inspect private events and reconcile fills. Observe the exchange's query retention windows. A missing result alone is not proof that no order was accepted.

Use a new client order ID for each new trading intent. Client IDs help correlate requests and recovery; do not assume every endpoint guarantees idempotency merely because it accepts one.

## Batch and futures orders

Batch requests can contain accepted and rejected items. Check each item's result before retrying only the operations that remain necessary.

Futures orders use different contract quantities, account modes and method families. Start from the relevant [FuturesClient method](/api/classes/FuturesClient), not a Spot request with renamed fields.

[Private account updates](/guides/private-streams) · [Error handling](/guides/errors) · [Testing without orders](/guides/testing-environments#test-without-placing-orders)

## HTX orders in trading bots and cross-exchange programs

- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html)
