---
title: "TradingView Coinbase API: connect TradingView alerts to Coinbase Spot"
titleTemplate: ":title | Siebly Docs"
description: "Connect TradingView webhooks to the Coinbase Advanced Trade API in TypeScript. Buy and sell Coinbase Spot, place limit and post-only orders, add take-profit and stop-loss brackets, and cancel orders with coinbase-api."
---

# TradingView Coinbase API: connect TradingView alerts to Coinbase Spot {#coinbase-tradingview-webhook}

To place Coinbase orders from TradingView, send your alert to a webhook server that you control. The Node.js receiver on this page uses [coinbase-api](https://www.npmjs.com/package/coinbase-api), the [Siebly](https://siebly.io/) Coinbase TypeScript SDK, to convert alerts into Coinbase Advanced Trade Spot orders. Its default dry-run mode calculates orders from public market data. You can then ask Coinbase to preview each order with your account before enabling live trading.

The receiver supports market, limit and post-only orders. It can also sell an available balance, place a take-profit and stop-loss bracket, or cancel an earlier order. It saves every accepted alert to disk so that a repeated delivery does not create a second order.

## Run a TradingView Coinbase webhook dry run {#install}

Use Node.js 24 or later.

```sh
mkdir coinbase-tradingview-webhook
cd coinbase-tradingview-webhook
npm init -y
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-tradingview-webhook.mts`. Generate a webhook secret and start the receiver:

```sh
export WEBHOOK_SECRET="$(openssl rand -hex 24)"
node coinbase-tradingview-webhook.mts
```

In another terminal in the same directory, export the same `WEBHOOK_SECRET` and send a test alert:

```sh
curl -X POST http://127.0.0.1:3000/webhook/tradingview \
  -H 'Content-Type: text/plain' \
  -d '{"secret":"'$WEBHOOK_SECRET'","id":"test-btc-001","symbol":"COINBASE:BTCUSD","action":"buy","quoteSize":"50"}'
```

The receiver writes the alert to `data/coinbase-tradingview-dry-run.json` and returns HTTP 202. It processes the order afterwards because TradingView expects a response within three seconds. Read the calculated order with:

```sh
curl -H "Authorization: Bearer $WEBHOOK_SECRET" \
  'http://127.0.0.1:3000/status?id=test-btc-001'
```

This dry run needs no Coinbase API key. The resulting `order` contains `market_market_ioc` with `quote_size: "50"`, meaning a purchase of $50 of BTC-USD.

## Write a TradingView alert message for Coinbase {#alert-message}

Coinbase product IDs separate the two currencies with a hyphen, as in `BTC-USD`. TradingView charts for Coinbase use tickers such as `COINBASE:BTCUSD`. The receiver maps `COINBASE:BTCUSD`, `BTCUSD` and `BTC-USD` to the same product. By default it accepts BTC-USD and ETH-USD. Set `COINBASE_PRODUCTS` to a comma-separated list of Coinbase product IDs to change that list.

For a Bitcoin alert, paste this into the TradingView alert message:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-buy-{{ticker}}-{{timenow}}",
  "symbol": "{{exchange}}:{{ticker}}",
  "action": "buy",
  "type": "limit",
  "quoteSize": "50",
  "price": "{{close}}",
  "time": "{{timenow}}"
}
```

Replace the secret with your generated value. TradingView substitutes the placeholders when the alert fires. Give alerts different `id` prefixes if they could fire at the same time. Send every price and quantity as a JSON string.

| Field | Meaning |
| --- | --- |
| `secret` | Required. Must match `WEBHOOK_SECRET`, which must be at least 32 characters. |
| `id` | Required unique identifier of 1 to 100 letters, digits, underscores, full stops, colons or hyphens. |
| `symbol` | Required Coinbase symbol from `COINBASE_PRODUCTS`. |
| `action` | `buy`, `sell`, `exit`, `protect` or `cancel`. |
| `type` | For `buy`, `sell` and `exit`: `market` (default), `limit` or `post_only`. |
| `quoteSize` | Buy only. Amount to spend in the quote currency, such as USD. |
| `size` | Amount of the base currency, such as BTC. Required for `sell`, optional for `buy` and `protect`. |
| `price` | Required limit price for `limit` and `post_only` orders. |
| `takeProfit`, `stopLoss` | Both required for `protect`. |
| `targetAlert` | Required for `cancel`: the `id` of the alert that created the order. |
| `time` | ISO 8601 timestamp. Required in live mode and optional otherwise. Use `{{timenow}}`. |

A buy must contain either `quoteSize` or `size`. The receiver rejects unknown fields and fields that do not apply to the chosen action. If an alert includes `time`, it must arrive within five minutes of that timestamp and cannot be more than one minute ahead of the server clock.

## Send Pine Script crossover alerts to Coinbase {#pine-script}

This indicator buys 50 units of the chart's quote currency when the 10-bar moving average crosses above the 30-bar average. On the opposite crossover, it sells the available balance. Use it on a Coinbase Spot chart such as `COINBASE:BTCUSD`.

```text
//@version=6
indicator("TradingView to Coinbase crossover", overlay = true)

fast = ta.sma(close, 10)
slow = ta.sma(close, 30)
webhookSecret = input.string("REPLACE_WITH_WEBHOOK_SECRET", "Webhook secret")

stamp = str.format_time(timenow, "yyyy-MM-dd'T'HH:mm:ss'Z'", "UTC")
symbol = syminfo.prefix + ":" + syminfo.ticker
unique = syminfo.ticker + "-" + str.tostring(timenow)

buyAlert = '{"secret":"' + webhookSecret + '","id":"buy-' + unique + '","symbol":"' + symbol + '","action":"buy","quoteSize":"50","time":"' + stamp + '"}'
exitAlert = '{"secret":"' + webhookSecret + '","id":"exit-' + unique + '","symbol":"' + symbol + '","action":"exit","time":"' + stamp + '"}'

buySignal = ta.crossover(fast, slow)
sellSignal = ta.crossunder(fast, slow)

if buySignal
    alert(buyAlert, alert.freq_once_per_bar_close)
if sellSignal
    alert(exitAlert, alert.freq_once_per_bar_close)
```

Create an alert for the indicator and select **Any alert() function call**. Keep the script private because its input contains the webhook secret.

## Calculate Coinbase order sizes and check balances {#order-calculation}

For each new order, the receiver calls `getPublicProduct()` and `getPublicProductBook()`. It reads the current increments and minimums from the product and rejects products that are not open Coinbase Spot markets.

| Alert | Coinbase order configuration |
| --- | --- |
| Market buy with `quoteSize` | `market_market_ioc.quote_size`, rounded down to `quote_increment` |
| Market buy with `size`, market `sell` or `exit` | `market_market_ioc.base_size`, rounded down to `base_increment` |
| `limit` or `post_only` | `limit_limit_gtc` with `base_size`, `limit_price` and `post_only` |
| `protect` | `trigger_bracket_gtc` selling order with two exit prices |

Limit prices use `price_increment`. Buy prices round down and sell prices round up. For example, a limit buy of $50 at a BTC price of 50,000 USD buys 0.001 BTC. A market buy with `quoteSize` sends the quote amount directly, so Coinbase determines how much BTC the order receives.

`COINBASE_MAX_ORDER_VALUE` defaults to 100. The receiver compares it with every order's estimated value in the product's quote currency, including exits. If you allow products quoted in different currencies, choose a cap that works for all of them. Market execution prices can differ from the estimate, and a buy needs enough quote currency to cover any additional trading costs.

In preview and live modes, the receiver also reads all pages of `getAccounts()`. It checks available USD or another quote currency before a buy, and available base currency before a sell. Funds held by open orders are excluded.

## Sell Coinbase holdings or add take-profit and stop-loss orders {#exit-and-protect}

An `exit` alert sells the whole available balance of the base currency in the API key's portfolio:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-exit-{{ticker}}-{{timenow}}",
  "symbol": "COINBASE:BTCUSD",
  "action": "exit",
  "time": "{{timenow}}"
}
```

The exit sells all available BTC, including BTC bought outside TradingView. Use `sell` with a fixed `size` to sell only part of it. Dry-run mode cannot read account balances. To test an exit in that mode, send a `sell` alert with a fixed `size`. A dry-run `protect` alert also needs `size`.

To protect BTC that you already hold, send a `protect` alert:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-protect-001",
  "symbol": "COINBASE:BTCUSD",
  "action": "protect",
  "size": "0.001",
  "takeProfit": "55000",
  "stopLoss": "45000",
  "time": "{{timenow}}"
}
```

Adjust both prices to your market. `stopLoss` must be below the current best bid and `takeProfit` above it. If you omit `size`, the receiver uses the whole available balance. Coinbase holds the base currency while the bracket is open and disables the remaining side when one side fills. A stop order is not guaranteed to execute at its trigger price. Cancel the bracket before sending an `exit` for the same holdings.

## Cancel a Coinbase order from TradingView {#cancel-order}

Cancel an order by referring to the original alert:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-cancel-001",
  "symbol": "COINBASE:BTCUSD",
  "action": "cancel",
  "targetAlert": "test-btc-001",
  "time": "{{timenow}}"
}
```

The receiver cancels only orders recorded in its journal for the same product. It calls `cancelOrders()` and checks the individual result. A fill can occur before cancellation reaches Coinbase, so check the order status afterwards.

## Preview Coinbase orders and enable live trading {#live}

Create a [Coinbase CDP API key](/guides/api-key) with a strict IP whitelist limited to your server's public IP address. Grant the minimum permissions: view permission, plus trade permission only when you enable live trading. Disable transfers and withdrawals. Store the key in a `.env` file on the server, exclude the file and the `data/` directory from version control, and restrict access to the file.

```dotenv
WEBHOOK_SECRET=replace_with_your_generated_webhook_secret
COINBASE_WEBHOOK_MODE=preview
COINBASE_API_KEY=organizations/your-organization/apiKeys/your-key
COINBASE_API_SECRET="your-full-PEM-private-key-with-\n-line-breaks"
COINBASE_PRODUCTS=BTC-USD,ETH-USD
COINBASE_MAX_ORDER_VALUE=100
```

Stop the dry-run receiver with Ctrl+C and run:

```sh
node --env-file=.env coinbase-tradingview-webhook.mts
```

| Mode | Behaviour |
| --- | --- |
| `dry-run` | Default. Calculates orders from public production market data. |
| `preview` | Checks balances and calls `previewOrder()`. Records errors and warnings without placing orders. |
| `live` | Previews the order and, if there are no preview errors, calls `submitOrder()` with the returned `preview_id`. |

Both authenticated modes refuse keys that can transfer funds. Start with a view-only key in preview mode; if Coinbase refuses the preview request, add trade permission. Live mode moves real funds, so enable it only after checking the preview output.

Coinbase Advanced Trade's [sandbox](/guides/testing-environments) returns static mock responses and does not simulate fills. This receiver uses the preview and dry-run modes for testing instead.

## Publish the Coinbase webhook over HTTPS {#publish}

The server listens on `127.0.0.1:3000`; change the port with `PORT`. Put it behind an HTTPS reverse proxy on port 443. This Caddy configuration forwards only POST requests to `/webhook/tradingview`:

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

In the TradingView alert's **Notifications** settings, enable **Webhook URL** and enter `https://alerts.example.com/webhook/tradingview`, replacing the hostname with your own. TradingView webhooks require two-factor authentication. See [TradingView's webhook documentation](https://www.tradingview.com/support/solutions/43000529348-about-webhooks/). Keep `/status` private; query it on the server itself. Never put your Coinbase API secret in a TradingView alert.

## Check Coinbase fills and prevent duplicate orders {#status}

Each mode has a separate journal in `data/`. The receiver derives a stable `client_order_id` from the mode and alert `id`, starting with `cbnode`, and saves it before submitting an order. Repeating an identical alert returns HTTP 200 with `duplicate: true`. Sending different content with the same `id` returns HTTP 409.

| Journal status | Meaning |
| --- | --- |
| `queued` | Saved and waiting to be processed. |
| `preview` | Calculated or previewed without placing or cancelling an order. |
| `submitting` | A live request is in progress. |
| `accepted` | Coinbase accepted the request. An order may still be open. |
| `rejected` | The receiver or Coinbase rejected the request. Read `message`. |
| `unknown` | The submission failed or stopped before its outcome was recorded. |

In live mode, `/status` calls `getOrder()` and adds the Coinbase order status, filled size and average filled price. If the receiver does not know the Coinbase order ID after an uncertain submission, it searches `getOrders()` by product and matches `client_order_id`.

The receiver never automatically resubmits an uncertain order. On restart, interrupted submissions become `unknown`, and alerts that were still queued become `rejected`. Keep the journal when deploying. Run one receiver per journal: the program creates a `.lock` file beside it and removes the lock on a normal shutdown. After a forced shutdown, confirm that the old process has stopped before deleting the lock file. For continuous updates, use the [Coinbase private WebSocket stream](/guides/private-streams).

## TradingView Coinbase webhook questions {#faq}

### Can TradingView place orders on Coinbase through webhooks?

TradingView sends the webhook to your server. This receiver then uses `CBAdvancedTradeClient.submitOrder()` to place a Coinbase Advanced Trade Spot order when live mode is enabled.

### Can I test a Coinbase TradingView webhook without an API key?

Yes. The default dry-run mode reads public Coinbase products and order books. You only need to generate `WEBHOOK_SECRET`.

### Why is my Coinbase webhook rejected?

If the HTTP request itself fails, check the error response for an incorrect secret, an unsupported symbol or an expired timestamp. If the request returns 202, read `message` from `/status`. Orders can fail because they are below Coinbase's minimum size, exceed `COINBASE_MAX_ORDER_VALUE`, or need more funds than are available.

### Does this receiver support Coinbase Futures?

No. It checks that `product_type` is `SPOT`. See the [Coinbase Futures API guide](/guides/coinbase-futures-api) for futures orders.

## Complete TradingView Coinbase webhook program {#complete-program}

<<< @/../examples/coinbase-tradingview-webhook.ts

## Related guides {#related}

- [Coinbase API orders](/guides/orders)
- [Coinbase Spot API](/guides/coinbase-spot-api)
- [Coinbase trading pairs and minimum orders](/guides/coinbase-trading-pairs-api)
- [Coinbase API errors](/guides/errors)
- [Connect TradingView webhooks to other crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Coinbase SDK on Siebly](https://siebly.com/sdk/coinbase/)
