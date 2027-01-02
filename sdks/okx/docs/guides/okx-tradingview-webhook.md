---
title: "TradingView OKX API: connect TradingView alerts to OKX Spot and Futures"
titleTemplate: ":title | Siebly Docs"
description: "Connect TradingView webhooks to the OKX API in TypeScript. Send Spot and perpetual swap orders to OKX Demo Trading, attach stop-loss and take-profit orders, and prevent duplicate alerts with okx-api."
---

# TradingView OKX API: connect TradingView alerts to Spot and Futures {#okx-tradingview-webhook}

TradingView can send a webhook when an alert fires, but it does not turn that message into an OKX API order. This guide builds a Node.js receiver with [okx-api](https://www.npmjs.com/package/okx-api), the open-source [Siebly](https://siebly.io/) OKX TypeScript SDK. The receiver checks each alert, calculates a valid order and either records a preview or submits the order to OKX Demo Trading.

It supports USDT Spot pairs and linear USDT perpetual swaps, market, limit and post-only orders, attached take-profit and stop-loss orders, and reduce-only perpetual orders. The [complete program](#complete-program) stores alerts in a JSON journal so that repeated deliveries do not create repeated orders, even after a restart.

## Install and run a TradingView OKX webhook dry run {#install}

Use Node.js 24 or later.

```sh
mkdir okx-tradingview-webhook
cd okx-tradingview-webhook
npm init -y
npm install okx-api
```

Save the [complete program](#complete-program) as `okx-tradingview-webhook.mts`. Generate a webhook secret and start the receiver:

```sh
export WEBHOOK_SECRET="$(openssl rand -hex 24)"
node okx-tradingview-webhook.mts
```

The default mode is `dry-run`. It reads public instruments and prices from OKX Demo Trading and needs no OKX API key. In a second terminal in the same directory, export the same `WEBHOOK_SECRET`, then send a test alert:

```sh
curl -X POST http://127.0.0.1:3000/webhook/tradingview \
  -H 'Content-Type: text/plain' \
  -d '{"secret":"'$WEBHOOK_SECRET'","id":"test-btc-001","symbol":"BTCUSDT","action":"buy","value":"50"}'
```

The receiver saves the alert and responds with HTTP 202 and a `clientId` before it calculates the order. TradingView expects a webhook response within three seconds, so the order is processed in a queue. Use the returned `clientId` to read the preview or the eventual order:

```sh
export CLIENT_ID='replace-with-clientId'
curl -H "Authorization: Bearer $WEBHOOK_SECRET" \
  http://127.0.0.1:3000/status/$CLIENT_ID
```

## Write the TradingView alert message for OKX {#alert-message}

To buy Bitcoin on OKX Spot with an approximate value of 50 USDT, use this message:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-spot-buy-{{ticker}}-{{timenow}}",
  "symbol": "{{exchange}}:{{ticker}}",
  "action": "buy",
  "type": "market",
  "value": "50",
  "time": "{{timenow}}"
}
```

Replace the secret with your generated value. TradingView fills in the double-braced placeholders when the alert fires. Give each alert a different `id` prefix if two alerts could fire at the same time. `{{timenow}}` is the time of the alert; `{{time}}` is the opening time of the candle.

The receiver accepts TradingView perpetual symbols ending in `.P`. This alert opens a short position on `BTC-USDT-SWAP` and attaches take-profit and stop-loss orders:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-perp-short-{{ticker}}-{{timenow}}",
  "symbol": "BTCUSDT.P",
  "action": "sell",
  "type": "limit",
  "price": "{{close}}",
  "value": "50",
  "takeProfit": "45000",
  "stopLoss": "55000",
  "time": "{{timenow}}"
}
```

Replace the example take-profit and stop-loss prices with prices suitable for your alert, or omit both fields.

| Field | Meaning |
| --- | --- |
| `secret` | Required webhook secret. The receiver does not save it in the journal. |
| `id` | Required unique identifier of 1 to 100 letters, digits, underscores, full stops, colons or hyphens. |
| `symbol` | An allowed OKX instrument, such as `BTC-USDT` or `BTC-USDT-SWAP`, or its TradingView equivalent, such as `OKX:BTCUSDT` or `OKX:BTCUSDT.P`. |
| `action` | `buy`, `sell` or `reduce`. |
| `type` | Optional: `market` (default), `limit` or `post_only`. |
| `value` | Approximate order value in USDT. Provide either `value` or `size`. |
| `size` | Base currency amount for Spot, or number of contracts for perpetual swaps. |
| `price` | Required for `limit` and `post_only` orders. |
| `takeProfit`, `stopLoss` | Optional trigger prices attached to the order. Both trigger on the last traded price and execute as market orders. |
| `side` | Required only for `reduce`: `sell` reduces a long position and `buy` reduces a short position. |
| `time` | Optional ISO 8601 timestamp. The receiver rejects alerts more than five minutes before or after its own time. |

Write numeric alert fields as JSON strings. Unknown fields are rejected, which catches spelling mistakes.

## Send Pine Script alerts to OKX {#pine-script}

A Pine Script indicator can create the same JSON message with `alert()`. Choose **Any alert() function call** when creating the TradingView alert.

```text
//@version=6
indicator("TradingView to OKX crossover", overlay = true)

fast = ta.sma(close, 10)
slow = ta.sma(close, 30)
webhookSecret = input.string("REPLACE_WITH_WEBHOOK_SECRET", "Webhook secret")

buyAlert = '{"secret":"' + webhookSecret + '","id":"cross-buy-{{ticker}}-{{timenow}}","symbol":"{{exchange}}:{{ticker}}","action":"buy","value":"50","time":"{{timenow}}"}'
reduceAlert = '{"secret":"' + webhookSecret + '","id":"cross-reduce-{{ticker}}-{{timenow}}","symbol":"{{exchange}}:{{ticker}}","action":"reduce","side":"sell","value":"50","time":"{{timenow}}"}'

if ta.crossover(fast, slow)
    alert(buyAlert, alert.freq_once_per_bar_close)
if ta.crossunder(fast, slow)
    alert(reduceAlert, alert.freq_once_per_bar_close)
```

This indicator is intended for an OKX perpetual chart because it uses `reduce`. Do not publish or share a script containing your webhook secret.

## How OKX Spot and perpetual orders are calculated {#order-calculation}

For every alert, the receiver calls `getInstruments()` and `getTicker()`. It rounds order sizes down to the instrument's `lotSz`, rounds limit prices to the nearest `tickSz`, and checks the minimum and maximum order sizes.

| Market | OKX order fields | Size calculation |
| --- | --- | --- |
| USDT Spot | `tdMode: 'cash'` | `sz` is the amount of the base currency. Market orders set `tgtCcy: 'base_ccy'`, including buys. |
| Linear USDT perpetual swap | `tdMode: 'cross'`, `posSide: 'net'` | `sz` is the number of contracts. A USDT value is divided by the price, `ctVal` and `ctMult`. |

For example, if a BTC perpetual contract represents 0.01 BTC, a value of 60 USDT at a price of 50,000 USDT gives 0.12 contracts. Set perpetual accounts to net position mode before using this receiver. The receiver does not change position mode or leverage.

On Spot, `sell` sells the base currency held in your account. On perpetual swaps in net mode, `buy` and `sell` can reduce an opposing position before opening one in the other direction. To reduce a long perpetual position without reversing it, send:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-perp-reduce-{{ticker}}-{{timenow}}",
  "symbol": "BTCUSDT.P",
  "action": "reduce",
  "side": "sell",
  "size": "0.1",
  "time": "{{timenow}}"
}
```

This sets `reduceOnly: true`. Market order values are estimates because the execution price can change before the order fills.

## Send TradingView alerts to OKX Demo Trading {#demo-orders}

Create a separate API key, secret and passphrase in OKX Demo Trading. Enable read and trade permissions, leave withdrawal permission disabled, and use the strictest IP whitelist available, allowing only the public IP address of your server.

Stop the dry-run receiver and load these variables on the server, for example from a `.env` file that is excluded from version control:

```dotenv
WEBHOOK_SECRET=replace_with_your_generated_webhook_secret
OKX_WEBHOOK_MODE=demo
OKX_DEMO_API_KEY=your_demo_key
OKX_DEMO_API_SECRET=your_demo_secret
OKX_DEMO_API_PASSPHRASE=your_demo_passphrase
OKX_MARKET=GLOBAL
OKX_INSTRUMENTS=BTC-USDT,ETH-USDT,BTC-USDT-SWAP,ETH-USDT-SWAP
OKX_MAX_ORDER_VALUE=100
```

If you stored the webhook secret only in your first terminal, include that same value in `.env` to keep using the alert messages you configured. Then run:

```sh
node --env-file=.env okx-tradingview-webhook.mts
```

Set `OKX_MARKET` to the service used by your account: `GLOBAL`, `OPENAPI_GLOBAL`, `EEA` or `US`. See [OKX configuration](/guides/configuration#environments) and the [OKX Demo Trading guide](/guides/testing-environments). The complete program offers only dry-run and demo modes. For a production integration, adapt the client configuration to use a separate live API key and set `demoTrading: false` after completing your tests.

## Publish the TradingView webhook {#publish}

The receiver listens on `127.0.0.1:3000`. Put an HTTPS reverse proxy in front of it and expose only `POST /webhook/tradingview`. TradingView webhooks support ports 80 and 443; use HTTPS without putting secrets in the URL.

For example, this Caddy configuration forwards only the webhook endpoint. Replace the hostname with your own:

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

In TradingView, create an alert, open **Notifications**, enable **Webhook URL**, and enter a URL such as `https://alerts.example.com/webhook/tradingview`. Paste your JSON into the alert message. If the message is valid JSON, TradingView sends it as JSON; the receiver also accepts other content types as long as the body contains valid JSON. Run a single receiver process per journal file.

## Check order status and prevent duplicate orders {#status}

The receiver derives an alphanumeric OKX `clOrdId` from the mode and alert `id`. The same alert sent again returns HTTP 200 with `duplicate: true`. Reusing an `id` for different alert content returns HTTP 409.

| Journal status | Meaning |
| --- | --- |
| `queued` | Saved and waiting for processing. |
| `preview` | Dry run calculated the order without submitting it. |
| `submitting` | The receiver is submitting the order. |
| `accepted` | OKX accepted the order. This does not mean the order has filled. |
| `rejected` | Validation failed or OKX rejected the order. See `message`. |
| `unknown` | Submission failed or was interrupted, and its outcome is unknown. |

In demo mode, the authenticated status endpoint calls `getOrderDetails()` with the client order ID and returns the exchange state, filled size and average price. The receiver never retries an uncertain submission automatically. Check that order before sending a new alert. On restart, an unfinished submission becomes `unknown`, and an alert that was still queued is marked rejected because it may be stale.

## Frequently asked questions {#faq}

### Can TradingView place orders on OKX through webhooks?

TradingView sends the alert to a server that you run. The receiver in this guide converts that alert into an order with the OKX SDK's `submitOrder()` method.

### Can I test a TradingView OKX webhook without an API key?

Yes. The default dry-run mode uses public OKX Demo Trading market data. You still need to generate a webhook secret.

### What happens if TradingView sends the same alert twice?

Keep the same `id` in the repeated message. The persistent journal recognises it and does not submit another order. Keep the journal file when restarting or deploying the receiver.

### Why was my OKX alert rejected?

Read the `message` field through the status endpoint or in `data/okx-tradingview.json`. Common causes are an order below the minimum size, a value above `OKX_MAX_ORDER_VALUE`, a take-profit or stop-loss price on the wrong side of the entry price, or an instrument unavailable in Demo Trading. A perpetual order can also fail if the account is not in net position mode.

## Complete TradingView OKX webhook program {#complete-program}

<<< @/../examples/okx-tradingview-webhook.ts

## Related guides {#related}

- [OKX API orders](/guides/orders)
- [Create and secure an OKX API key](/guides/api-key)
- [OKX positions API](/guides/okx-positions-api)
- [OKX private WebSocket streams](/guides/private-streams)
- [Connect TradingView webhooks to other crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [OKX SDK on Siebly](https://siebly.com/)
