---
title: "TradingView Binance API: connect TradingView alerts to Binance Spot and Futures"
titleTemplate: ":title | Siebly Docs"
description: "Connect TradingView to the Binance API with a TypeScript webhook receiver. Turn TradingView alerts and Pine Script strategy messages into Binance Spot and USD-M Futures orders using the binance SDK."
faq:
  - q: "Can TradingView send orders to Binance?"
    a: "TradingView can send alert messages to a webhook URL. A server you control receives those messages and places orders through the Binance API. The receiver in this guide uses the binance TypeScript SDK for Spot and USD-M Futures."
  - q: "Do I need a Binance API key to test TradingView webhooks?"
    a: "No. The receiver starts in dry-run mode and uses public Binance market data to calculate and check orders. You need API credentials only when you enable order submission."
  - q: "How do I send Pine Script strategy alerts to Binance?"
    a: "Put JSON in the strategy alert message and use TradingView placeholders for the ticker, exchange, order action and time. The receiver maps TradingView symbols to Binance markets and checks each order against the current market filters."
  - q: "What happens if TradingView sends the same alert twice?"
    a: "The receiver stores every accepted alert id in a journal on disk. A repeated id with the same content returns the original record without placing another order, including after a restart."
  - q: "Can I use the same receiver for Binance Spot and Futures?"
    a: "Each process trades one market, selected with BINANCE_MARKET. Run separate processes with separate ports, credentials and journal files if you want to receive alerts for both Spot and USD-M Futures."
---

# TradingView Binance API: connect TradingView alerts to Spot and Futures

TradingView alerts can trigger Binance orders through a webhook receiver. TradingView sends an HTTP POST request when an alert fires, and your server checks the message before placing an order with the [Binance API](https://siebly.io/). This guide builds that receiver in TypeScript with the [`binance`](https://www.npmjs.com/package/binance) SDK from [Siebly](https://siebly.com/sdk/binance/).

The same program supports **Binance Spot** through `MainClient` and **Binance USD-M Futures** through `USDMClient`. It starts as a dry run against Binance Demo Trading, so you can test your TradingView setup without API keys. It stores alerts on disk, processes them in order and responds before calling Binance, which keeps the webhook response well within TradingView's timeout.

## How to connect TradingView to Binance {#overview}

1. Run the Node.js receiver and send it a test alert in dry-run mode.
2. Publish the receiver through an HTTPS reverse proxy.
3. Create a TradingView alert and enable its webhook notification.
4. Check the calculated orders, then enable order submission with Binance Demo Trading credentials.
5. Switch to production only after you have checked the complete flow.

## Write the TradingView alert message {#alert-message}

Use `quoteAmount` to specify an approximate order value in USDT. For a price alert that should buy Bitcoin, create the alert on **BINANCE:BTCUSDT** and paste this into the message field:

```json
{
  "id": "btc-buy-{{ticker}}-{{timenow}}",
  "exchange": "{{exchange}}",
  "ticker": "{{ticker}}",
  "action": "buy",
  "time": "{{timenow}}",
  "quoteAmount": "80"
}
```

TradingView replaces each placeholder when the alert fires. Give every alert a different prefix, such as `btc-sell`, if several alerts could fire at the same time. Replace the fixed `buy` with `sell` for a selling alert.

| Field | Meaning |
| --- | --- |
| `id` | Unique identifier for the alert, up to 120 characters. Letters, digits, underscores, full stops, colons and hyphens are accepted. |
| `exchange` | Must be `BINANCE`. Use `{{exchange}}` so alerts from charts on other exchanges are rejected. |
| `ticker` | `BTCUSDT`, `ETHUSDT` or `SOLUSDT`. The futures receiver also accepts the corresponding perpetual symbols ending in `.P`. Edit `MAP` in the program to change the allowed markets. |
| `action` | `buy`, `sell` or `close`. |
| `time` | Time the alert fired. Use `{{timenow}}`, not `{{time}}`, which is the opening time of the candle. |
| `quoteAmount` | Approximate value in USDT. The receiver divides it by the current price. |
| `quantity` | Amount of the base asset, such as `0.001` BTC. Use this instead of `quoteAmount`. |

Every buy or sell alert needs exactly one of `quantity` and `quoteAmount`. A close alert must omit both. The receiver rejects unknown fields so that a spelling mistake does not silently change how an alert is handled.

## Send Pine Script strategy alerts to Binance {#pine-script}

For a Pine Script strategy, include the strategy order action in the alert message:

```text
//@version=6
strategy("Webhook crossover", overlay = true)

fast = ta.sma(close, 10)
slow = ta.sma(close, 30)

if ta.crossover(fast, slow)
    strategy.entry("long", strategy.long)

if ta.crossunder(fast, slow)
    strategy.close("long")
```

Set the strategy's order-fill alert message to:

```json
{
  "id": "crossover-{{ticker}}-{{timenow}}-{{strategy.order.action}}",
  "exchange": "{{exchange}}",
  "ticker": "{{ticker}}",
  "action": "{{strategy.order.action}}",
  "time": "{{timenow}}",
  "quoteAmount": "80"
}
```

This example sends `buy` when the fast average crosses above the slow average and `sell` when the strategy closes its long position. TradingView's simulated strategy position and your Binance account are separate. A sell alert sized with a fixed USDT amount does not necessarily sell everything previously bought on Spot. Use a separate close alert to exit the whole holding:

```json
{
  "id": "exit-{{ticker}}-{{timenow}}",
  "exchange": "{{exchange}}",
  "ticker": "{{ticker}}",
  "action": "close",
  "time": "{{timenow}}"
}
```

See TradingView's [placeholder reference](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/) for the available variables.

## Run a TradingView webhook dry run {#dry-run}

Use Node.js 24. Copy the [complete program](#complete-program) into `binance-tradingview-webhook.mts`.

```sh
npm install binance
export WEBHOOK_TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
node binance-tradingview-webhook.mts
```

By default, `BINANCE_MARKET=spot`, `BINANCE_ENV=demo` and `WEBHOOK_MODE=dry-run`. The server listens only on `127.0.0.1:3000`.

In a second terminal in the same directory, export the same `WEBHOOK_TOKEN` and send a test alert with the current time:

```sh
node -e '
fetch("http://127.0.0.1:3000/webhook/" + process.env.WEBHOOK_TOKEN, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    id: "test-" + Date.now(),
    exchange: "BINANCE",
    ticker: "BTCUSDT",
    action: "buy",
    time: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    quoteAmount: "80"
  })
}).then(async (r) => console.log(r.status, await r.text()));
'
```

The receiver returns HTTP `202` with a `clientOrderId`. This means the alert was saved and queued. Retrieve the calculated order with:

```sh
curl http://127.0.0.1:3000/status/$WEBHOOK_TOKEN/CLIENT_ORDER_ID
```

Replace `CLIENT_ORDER_ID` with the value returned by the webhook. A dry run records the state as `dry-run`, together with the rounded quantity, current price and estimated order value. The records are also in the local JSON journal.

To test USD-M Futures, stop the process with Ctrl+C and start it again with:

```sh
BINANCE_MARKET=usdm node binance-tradingview-webhook.mts
```

## Place Binance Demo Trading orders from TradingView {#demo-orders}

Create separate demo credentials as described in [Binance Testnet and demo trading](/guides/testing-environments). Use demo credentials only with the demo environment.

Any key used by the receiver should have a strict IP whitelist containing only your server's outbound IP addresses. Grant only the minimum permissions required: reading the account and trading the selected market. Disable withdrawals.

```sh
export BINANCE_API_KEY=your-demo-api-key
export BINANCE_API_SECRET=your-demo-api-secret
BINANCE_MARKET=spot WEBHOOK_MODE=live node binance-tradingview-webhook.mts
```

Load real credentials from your server's secret manager rather than storing them in alert messages or shell history. In live mode, `WEBHOOK_MODE=live` enables order submission, while `BINANCE_ENV=demo` still routes those orders to Binance Demo Trading.

| Market | Buy and sell | Close |
| --- | --- | --- |
| Spot | Places a market order after checking the available quote or base asset balance. | Sells the entire free balance of the base asset, including assets acquired outside TradingView. |
| USD-M Futures | Places a market order in one-way position mode. Rejects an opposite order while a position is open. | Closes the current long or short position with a reduce-only market order. |

Change leverage and position mode before starting the receiver. The futures implementation requires one-way mode; it rejects alerts when it finds a hedge-mode position. See the [Binance Futures API guide](/guides/futures-api) for position settings.

## How Binance order sizes and limits are checked {#order-limits}

Before each order, the receiver reads the current price and uses cached exchange information, refreshed after five minutes. It rounds quantities down to the applicable `LOT_SIZE` or `MARKET_LOT_SIZE` step and checks minimum and maximum quantities and order values. Market prices can move between this check and execution, so the filled value can differ from the estimate.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MAX_ORDER_USDT` | `100` | Maximum estimated value of a buy or sell alert. |
| `MAX_DAILY_ORDERS` | `20` | Maximum number of buy or sell submissions per UTC day. |
| `WEBHOOK_STOP_FILE` | `tradingview.stop` | Creating this file blocks new buy and sell alerts. Close alerts remain available. |
| `WEBHOOK_JOURNAL` | `tradingview-<market>-<environment>-<mode>.json` | Persistent record of alerts and results. |
| `PORT` | `3000` | Local HTTP port. |

Closing orders are exempt from the configured value and daily limits so that you can exit a position. They still undergo exchange quantity checks. A close alert discards any fractional remainder smaller than the quantity step, and a very small Spot remainder may be below the exchange minimum.

The receiver rejects alerts older than two minutes and timestamps more than one minute ahead of the server clock. Synchronise your server clock to avoid rejected alerts.

## Publish the webhook for TradingView {#publish}

According to [TradingView's webhook documentation](https://www.tradingview.com/support/solutions/43000529348-how-to-configure-webhook-alerts/), the account must have two-factor authentication enabled. TradingView supports ports 80 and 443, uses IPv4, and cancels a request after three seconds. It does not send custom headers.

1. Point an HTTPS reverse proxy with an IPv4 address at `127.0.0.1:3000`.
2. Forward only `/webhook/` publicly. Keep `/status/` available only locally, or protect it with an additional access control.
3. Disable access logging for webhook paths, or redact the token, because the token is part of the URL.
4. Optionally restrict incoming webhook requests to the IP addresses listed in TradingView's documentation.
5. In TradingView, create an alert, open **Notifications**, enable **Webhook URL**, and enter `https://your-domain.example/webhook/<token>`.

The incoming TradingView IP allowlist protects your receiver. It is separate from the strict IP whitelist on your Binance API key, which controls where the key can be used.

To use production, stop the receiver, load production credentials restricted to your server and to the required trading permissions, and explicitly set `BINANCE_ENV=production`. Start with `WEBHOOK_MODE=dry-run` to check production market data, then enable live orders. Production orders use real funds.

## Duplicates, restarts and uncertain orders {#recovery}

The receiver writes each accepted alert to its journal before returning `202`. Orders derived from an alert use a deterministic Binance client order ID. If the same alert arrives again, TradingView's retry receives the existing record.

After a restart, alerts that were queued but not processed are marked `skipped`. An alert that was being submitted when the process stopped is marked `unknown`. The receiver never automatically resends an order after a submission error, because a timeout can occur after Binance has accepted the order.

| State | Meaning |
| --- | --- |
| `queued` | Saved and waiting for processing. |
| `dry-run` | Calculated without submitting an order. |
| `submitting` | Order submission has started. |
| `submitted` | Binance returned an order response. Check the status endpoint or [private streams](/guides/private-streams) for fills. |
| `skipped` | There was nothing to close, or the process stopped before processing. |
| `failed` | Validation or preparation failed before submission. |
| `unknown` | The submission outcome is unclear. Query Binance by the client order ID before taking further action. |

Run one process per journal on a Linux or macOS server. A lock file prevents a second process from opening the same journal. If the process crashes, remove the `.lock` file only after confirming that the old process has stopped. Archive and replace a full journal only when all earlier alerts have expired and no outstanding orders remain unresolved.

## Troubleshoot TradingView to Binance webhooks {#troubleshooting}

| Problem | What to check |
| --- | --- |
| TradingView reports a webhook error | Check the alert log, HTTPS certificate, IPv4 access and reverse proxy. |
| HTTP 404 | The webhook URL must be `/webhook/` followed by the exact token. |
| HTTP 400 | Check JSON syntax, unresolved placeholders, allowed symbols and alert time. |
| HTTP 409 | The same alert id was reused with different content. |
| HTTP 500 | Check the server log. A status request also returns an error if Binance cannot find the submitted order. |
| HTTP 503 | The stop file exists, the queue or journal is full, or the receiver is stopping. |
| Accepted alert, but no order | Read the journal entry. The order may have failed a market filter, balance check or local limit. |
| Order below the minimum | Read the current market filters. Minimum order values differ between Spot and Futures and between symbols. |

## Frequently asked questions {#faq}

### Can TradingView send orders to Binance?

TradingView can send alert messages to a webhook URL. A server you control receives those messages and places orders through the Binance API. The receiver in this guide uses the `binance` TypeScript SDK for Spot and USD-M Futures.

### Do I need a Binance API key to test TradingView webhooks?

No. The receiver starts in dry-run mode and uses public Binance market data to calculate and check orders. You need API credentials only when you enable order submission.

### How do I send Pine Script strategy alerts to Binance?

Put JSON in the strategy alert message and use TradingView placeholders for the ticker, exchange, order action and time. The receiver maps TradingView symbols to Binance markets and checks each order against the current market filters.

### What happens if TradingView sends the same alert twice?

The receiver stores every accepted alert id in a journal on disk. A repeated id with the same content returns the original record without placing another order, including after a restart.

### Can I use the same receiver for Binance Spot and Futures?

Each process trades one market, selected with `BINANCE_MARKET`. Run separate processes with separate ports, credentials and journal files if you want to receive alerts for both Spot and USD-M Futures.

## Related guides {#related}

- [Create and secure a Binance API key](/guides/api-key)
- [Binance Spot orders](/guides/orders)
- [Binance Futures USD-M orders](/guides/usdm-orders)
- [Build a Binance trading bot](/guides/binance-trading-bot)
- [Binance trading pairs and market filters](/guides/binance-trading-pairs-api)
- [TradingView webhooks for 10 crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Binance SDK on Siebly.com](https://siebly.com/sdk/binance/)

## Complete TradingView Binance webhook program {#complete-program}

<<< @/../examples/binance-tradingview-webhook.ts
