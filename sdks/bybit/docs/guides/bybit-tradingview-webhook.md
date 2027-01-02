---
title: "TradingView Bybit API: connect TradingView alerts to Bybit Spot and Perpetuals"
titleTemplate: ":title | Siebly Docs"
description: "Connect TradingView webhooks to the Bybit V5 API in TypeScript. Place Spot and perpetual orders on Bybit Testnet or Demo Trading, attach stop loss and take profit, close positions and cancel orders with bybit-api."
---

# TradingView Bybit API: connect TradingView alerts to Spot and perpetuals {#bybit-tradingview-webhook}

To send TradingView alerts to Bybit, run a webhook receiver that translates each alert into a Bybit V5 API order. This Node.js receiver uses [bybit-api](https://www.npmjs.com/package/bybit-api), the open-source [Siebly](https://siebly.io/) Bybit TypeScript SDK. It previews orders by default and can submit them to Bybit Testnet or Bybit Demo Trading.

The receiver handles USDT Spot pairs and linear USDT perpetuals. A TradingView alert can place a market, limit or post-only order, reduce or close a perpetual position, or cancel a previous order. Each alert is saved to a journal before the receiver responds, which prevents duplicate orders when the same alert is delivered again.

## Install and run a TradingView Bybit webhook dry run {#install}

Use Node.js 24 or later.

```sh
mkdir bybit-tradingview-webhook
cd bybit-tradingview-webhook
npm init -y
npm install bybit-api
```

Save the [complete program](#complete-program) as `bybit-tradingview-webhook.mts` and start the receiver:

```sh
export WEBHOOK_SECRET="$(openssl rand -hex 24)"
node bybit-tradingview-webhook.mts
```

The default mode is `dry-run`. It reads public instruments and prices from Bybit Testnet without a Bybit API key. In a second terminal in the same directory, export the same `WEBHOOK_SECRET` and send a test alert:

```sh
curl -X POST http://127.0.0.1:3000/webhook/tradingview \
  -H 'Content-Type: text/plain' \
  -d '{"secret":"'$WEBHOOK_SECRET'","id":"test-btc-001","symbol":"BYBIT:BTCUSDT","action":"buy","value":"50"}'
```

The receiver saves the alert and responds with HTTP 202 and a `clientId`. TradingView expects a response within three seconds, so the order is calculated afterwards in a queue. Use the returned value to read the preview:

```sh
export CLIENT_ID='replace-with-clientId'
curl -H "Authorization: Bearer $WEBHOOK_SECRET" \
  http://127.0.0.1:3000/status/$CLIENT_ID
```

To preview orders with the production market data used by Bybit Demo Trading, start the receiver with `BYBIT_DRY_RUN_ENV=demo`.

## Write the TradingView alert message for Bybit {#alert-message}

Bybit uses `BTCUSDT` for both Bitcoin Spot and the USDT perpetual. TradingView adds `.P` to perpetual tickers. The receiver uses that suffix to choose the Bybit category: `BYBIT:BTCUSDT` becomes a `spot` order, and `BYBIT:BTCUSDT.P` becomes a `linear` order.

This alert opens a short position on the BTCUSDT perpetual and attaches take-profit and stop-loss prices:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-perp-short-{{ticker}}-{{timenow}}",
  "symbol": "{{exchange}}:{{ticker}}",
  "action": "sell",
  "type": "limit",
  "price": "{{close}}",
  "value": "50",
  "takeProfit": "45000",
  "stopLoss": "55000",
  "time": "{{timenow}}"
}
```

Replace the secret and adjust the take-profit and stop-loss prices for your chart. TradingView fills in the double-braced placeholders when the alert fires. Give each alert a different `id` prefix if several alerts could fire at once.

| Field | Meaning |
| --- | --- |
| `secret` | Required webhook secret. The receiver does not save it in the journal. |
| `id` | Required unique identifier of 1 to 100 letters, digits, underscores, full stops, colons or hyphens. |
| `symbol` | An allowed symbol, such as `BTCUSDT` for Spot or `BTCUSDT.P` for a linear perpetual. The `BYBIT:` prefix is optional. |
| `action` | `buy`, `sell`, `reduce`, `close` or `cancel`. |
| `type` | Optional: `market` (default), `limit` or `post_only`. |
| `value` | Approximate order value in USDT. Use either `value` or `size`. |
| `size` | Order quantity in the base currency, for both Spot and linear perpetuals. |
| `price` | Required for `limit` and `post_only` orders. |
| `takeProfit`, `stopLoss` | Optional exit prices for linear perpetual buy and sell orders. They trigger on the last traded price. |
| `side` | Required for `reduce`: `sell` reduces a long position and `buy` reduces a short position. |
| `closeSide` | Required for `close`: `long` or `short`. |
| `targetClientId` | Required for `cancel`: the `clientId` returned for the earlier order. |
| `time` | Optional ISO 8601 timestamp. The receiver rejects alerts more than five minutes before or after its own time. |

Write numeric alert fields as JSON strings. Unknown fields are rejected, which catches spelling mistakes.

## Send Pine Script alerts to Bybit {#pine-script}

A Pine Script indicator can send orders and close positions with `alert()`. On a Bybit perpetual chart, the following script buys when the fast moving average crosses above the slow one and closes the long position on the opposite crossover.

```text
//@version=6
indicator("TradingView to Bybit crossover", overlay = true)

fast = ta.sma(close, 10)
slow = ta.sma(close, 30)
webhookSecret = input.string("REPLACE_WITH_WEBHOOK_SECRET", "Webhook secret")

buyAlert = '{"secret":"' + webhookSecret + '","id":"cross-buy-{{ticker}}-{{timenow}}","symbol":"{{exchange}}:{{ticker}}","action":"buy","value":"80","time":"{{timenow}}"}'
closeAlert = '{"secret":"' + webhookSecret + '","id":"cross-close-{{ticker}}-{{timenow}}","symbol":"{{exchange}}:{{ticker}}","action":"close","closeSide":"long","time":"{{timenow}}"}'

if ta.crossover(fast, slow)
    alert(buyAlert, alert.freq_once_per_bar_close)
if ta.crossunder(fast, slow)
    alert(closeAlert, alert.freq_once_per_bar_close)
```

Create the alert in TradingView and choose **Any alert() function call**. Keep scripts containing your webhook secret private.

## How Bybit Spot and perpetual orders are calculated {#order-calculation}

For buy, sell and reduce alerts, the receiver calls `getInstrumentsInfo()` and `getTickers()`. It rounds quantities down to the quantity step and limit prices to the nearest `tickSize`.

| Market | Bybit order fields | Quantity calculation |
| --- | --- | --- |
| USDT Spot | `category: 'spot'`, `isLeverage: 0` | The quantity step is `lotSizeFilter.basePrecision`. Market orders set `marketUnit: 'baseCoin'`, so a Spot market buy also sends a base currency quantity. |
| Linear USDT perpetual | `category: 'linear'`, `positionIdx: 0` | The quantity step is `lotSizeFilter.qtyStep`. Set the account to one-way position mode for these contracts. |

For example, 80 USDT at a BTC price of 50,000 USDT gives 0.0016 BTC. A Spot order keeps six decimal places for BTCUSDT when `basePrecision` is `0.000001`. A linear BTCUSDT order with a `qtyStep` of `0.001` is rounded down to 0.001 BTC. The receiver rejects buy and sell orders below the instrument's minimum quantity or value. Buy, sell and reduce orders also cannot exceed `BYBIT_MAX_ORDER_VALUE`. Market order values are estimates because the execution price can change before the order fills.

A Spot `sell` alert sells the base currency held in the account without borrowing. The receiver attaches take-profit and stop-loss prices only to linear perpetual orders. With `tpslMode: 'Full'`, those exit prices apply to the entire position. The receiver does not change position mode or leverage.

## Reduce or close a Bybit perpetual position {#close-position}

To reduce part of a position, send a `reduce` alert. The receiver sets `reduceOnly: true` and, when account credentials are available, checks the current position:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-perp-reduce-{{ticker}}-{{timenow}}",
  "symbol": "BTCUSDT.P",
  "action": "reduce",
  "side": "sell",
  "size": "0.001",
  "time": "{{timenow}}"
}
```

If the requested quantity is larger than the open position, the receiver reduces it to the position size.

A `close` alert calls `getPositionInfo()` and closes the whole position with a reduce-only market order. The Pine Script above uses this action. If `closeSide` does not match the open position, the alert is rejected. A full close ignores `BYBIT_MAX_ORDER_VALUE`, but it must fit within the exchange's maximum market order size. Otherwise, close the position with several `reduce` alerts. To preview a close in dry-run mode, provide API credentials for the selected environment so the receiver can read the position.

Closing a position does not cancel other open orders. Cancel any remaining entry orders if they could reopen the position.

## Cancel a Bybit order from a TradingView alert {#cancel-order}

Cancel an earlier order using the `clientId` returned when its alert was received:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-cancel-001",
  "symbol": "BTCUSDT",
  "action": "cancel",
  "targetClientId": "replace-with-clientId"
}
```

The receiver calls `cancelOrder()` with the original `orderLinkId`. It accepts cancellations only for orders in its own journal with the same symbol, so a fixed cancellation alert is most useful for a limit order whose `clientId` you have already recorded.

## Send TradingView alerts to Bybit Testnet or Demo Trading {#test-orders}

Create a separate API key and secret for Bybit Testnet or for Bybit Demo Trading. Use a strict IP whitelist containing only your server's public IP address, and grant the minimum permissions needed: account read access and trading for Spot or derivatives. Leave withdrawals disabled.

Stop the dry-run receiver and store the settings in a `.env` file excluded from version control:

```dotenv
WEBHOOK_SECRET=replace_with_your_generated_webhook_secret
BYBIT_WEBHOOK_MODE=testnet
BYBIT_TESTNET_API_KEY=your_testnet_key
BYBIT_TESTNET_API_SECRET=your_testnet_secret
BYBIT_INSTRUMENTS=BTCUSDT,ETHUSDT,BTCUSDT.P,ETHUSDT.P
BYBIT_MAX_ORDER_VALUE=100
```

Run the receiver with that file:

```sh
node --env-file=.env bybit-tradingview-webhook.mts
```

For Demo Trading, set `BYBIT_WEBHOOK_MODE=demo` and use `BYBIT_DEMO_API_KEY` and `BYBIT_DEMO_API_SECRET`. See [Bybit configuration](/guides/configuration#select-an-environment) and the [Bybit testing environments guide](/guides/testing-environments). The program supports only dry-run, Testnet and Demo Trading modes. For Mainnet, adapt the client configuration and use a separate live API key with a strict IP whitelist and the same minimum permissions.

## Publish the TradingView webhook {#publish}

The receiver listens on `127.0.0.1:3000`. Put an HTTPS reverse proxy in front of it and expose only `POST /webhook/tradingview`. TradingView webhooks support ports 80 and 443; use HTTPS and keep the secret out of the URL.

This Caddy configuration forwards only the webhook endpoint. Replace the hostname with your own:

```text
alerts.example.com {
    @tradingview {
        method POST
        path /webhook/tradingview
    }
    handle @tradingview {
        reverse_proxy 127.0.0.1:3000
    }
    handle {
        respond "Not found" 404
    }
}
```

In TradingView, create an alert, open **Notifications**, enable **Webhook URL**, and enter a URL such as `https://alerts.example.com/webhook/tradingview`. Paste your JSON into the alert message. Run a single receiver process per journal file.

## Check Bybit order status and prevent duplicate orders {#status}

The receiver derives the Bybit `orderLinkId` from the mode and alert `id`. A repeated alert returns HTTP 200 with `duplicate: true`. Reusing an `id` for different alert content returns HTTP 409. Each mode writes to its own journal under `data/`.

| Journal status | Meaning |
| --- | --- |
| `queued` | Saved and waiting for processing. |
| `preview` | Dry run calculated the request without submitting it. |
| `submitting` | The receiver is submitting the request. |
| `accepted` | Bybit accepted the request. An order may still be waiting to fill. |
| `rejected` | Validation failed or Bybit rejected the request. See `message`. |
| `unknown` | The request timed out or was interrupted, and its outcome is unknown. |

In Testnet and Demo Trading modes, the authenticated status endpoint calls `getActiveOrders()` and, if necessary, `getHistoricOrders()`. It returns the order state, filled and remaining quantities, average price and any rejection reason. The receiver never retries an uncertain submission automatically. Check that order before sending a new alert. On restart, an unfinished submission becomes `unknown`. An alert that was still queued is marked rejected.

## TradingView Bybit webhook questions {#faq}

### Can TradingView place orders on Bybit through webhooks?

TradingView sends the alert to a server that you run. This receiver converts the alert into a Bybit V5 order with `RestClientV5.submitOrder()`.

### Can I test a TradingView Bybit webhook without an API key?

Yes. The default dry-run mode previews buy and sell orders using public Bybit Testnet market data. You still need to generate a webhook secret. Previewing a position close requires API credentials because the receiver reads your position.

### What happens if TradingView sends the same alert twice?

Keep the same `id` in the repeated message. The persistent journal recognises it and does not submit another order. Keep the journal file when restarting or deploying the receiver.

### Why was my Bybit alert rejected?

Read the `message` field through the status endpoint or in the journal under `data/`. Common causes are an order below the minimum size or value, a value above `BYBIT_MAX_ORDER_VALUE`, a take-profit or stop-loss price on the wrong side of the entry price, or a symbol that is unavailable on Testnet. Linear orders can also fail if the account uses hedge mode.

## Complete TradingView Bybit webhook program {#complete-program}

<<< @/../examples/bybit-tradingview-webhook.ts

## Related guides {#related}

- [Bybit API orders](/guides/orders)
- [Create and secure a Bybit API key](/guides/api-key)
- [Bybit positions API](/guides/bybit-positions-api)
- [Bybit private WebSocket streams](/guides/private-streams)
- [Connect TradingView webhooks to other crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Bybit SDK on Siebly](https://siebly.com/sdk/bybit/)
