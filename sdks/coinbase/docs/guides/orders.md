---
title: "Coinbase Advanced Trade API orders in TypeScript & JavaScript"
description: "Preview, submit, track and cancel Advanced Trade orders on the Coinbase API in TypeScript and JavaScript with coinbase-api over REST and private WebSocket streams."
---

# Order management

Preview an Advanced Trade order, submit it when ready, and track changes through the private WebSocket stream. The runnable example only previews an order. Submission and cancellation make live requests.

## Check account access and balances

Configure [Advanced Trade credentials](/guides/authentication) and call `getApiKeyPermissions()` to inspect access. Use `getAccounts()` to read accounts and their available and held balances, following `cursor` while `has_next` is true. Each account has its own UUID; use `getAccount({ account_id })` for a targeted read. Check product rules, permissions and margin requirements as well as balances.

<<< @/../examples/account-state.ts

## 1. Prepare and preview {#preview}

Read current product increments, minimums and trading restrictions. Keep amounts as decimal strings. Save this as `preview-order.ts` alongside the [credential module](/guides/authentication), then use that guide's compile and run commands:

<<< @/../examples/preview-order.ts

The example previews a market buy with a USD quote size of `10`. This is an illustrative amount, not a recommendation or a guarantee that the order meets current minimums. Inspect `errs`, `warning`, commissions and totals. A successful preview does not reserve funds or guarantee later execution.

## 2. Submit an order {#submit}

For a real order, call [`submitOrder()`](/api/classes/CBAdvancedTradeClient#submitorder) with the reviewed `product_id`, `side` and `order_configuration`, plus `preview_id` when using the preview result. This sends a **live trading request** with the default mainnet client.

Generate a client order ID with `client.generateNewOrderId()` and persist it before submission. Keep the exchange's returned `order_id` and `client_order_id` for recovery. Inspect `success`: a resolved HTTP request can contain `success: false` and `error_response`. On success, read `success_response` and save its identifiers.

Connect and confirm the [private user stream](/guides/private-streams) before submitting. Use subsequent order events to track fills and terminal states; do not query REST simply because submission returned.

### Application functions

These functions send live requests when called; loading the module does not place or cancel an order. Generate and persist the client order ID before passing the request to `submitReviewedOrder()`. Catch errors when calling these functions. If the connection fails, resolve the order outcome before retrying.

<<< @/../examples/manage-orders.ts

## 3. Check an unresolved outcome {#check-order}

Use [`getOrder({ order_id })`](/api/classes/CBAdvancedTradeClient#getorder) when the response or stream leaves a specific order unresolved. `getOrders()` and `getFills()` help reconcile gaps or discover the matching order when no exchange ID was received. Match saved client ID, product and request context, and follow pagination.

After a request times out, its outcome is unknown. Do not submit a new order with a new ID simply because the first reply was lost. Resolve the original request before deciding whether another order is needed.

## 4. Cancel when needed {#cancel}

[`cancelOrders({ order_ids: [...] })`](/api/classes/CBAdvancedTradeClient#cancelorders) initiates cancellation for up to 100 IDs per request. Inspect every item in `results`: each has its own `success` and `failure_reason`. A successful cancellation request does not rule out a fill racing with cancellation. Continue applying private order events and reconcile through REST only if the final state remains unclear.

`updateOrderPreview()` previews an edit; `updateOrder()` changes the live order. Changes can affect queue priority. Refer to the method and exchange rules before enabling amendments.

[Production usage](/guides/production) · [Errors](/guides/errors)

## Coinbase orders in trading bots and cross-exchange programs

- [Build a Coinbase Advanced Trade Spot trading bot](/guides/coinbase-trading-bot)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to Coinbase Spot](/guides/coinbase-tradingview-webhook)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html)
