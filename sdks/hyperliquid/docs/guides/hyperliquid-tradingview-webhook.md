---
title: "TradingView Hyperliquid API: connect TradingView alerts to Hyperliquid"
titleTemplate: ":title | Siebly Docs"
description: "Connect TradingView webhooks and Pine Script strategies to the Hyperliquid API in TypeScript. Open, reverse and close perpetuals, trade Spot and HIP-3 markets, and add stop-loss and take-profit orders."
---

# TradingView to Hyperliquid API in TypeScript {#hyperliquid-tradingview-webhook}

To connect TradingView to Hyperliquid, run a webhook receiver that converts alert messages into signed orders. This Node.js receiver uses the open-source [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/).

A Pine Script strategy can send its current position, and the receiver calculates the difference from your Hyperliquid account. It supports default and HIP-3 perpetuals, Spot markets quoted in USDC, market and limit orders, and reduce-only stop-loss and take-profit orders.

## Install and preview a TradingView Hyperliquid order {#install}

Use Node.js 24 or later.

```sh
mkdir hyperliquid-tradingview-webhook
cd hyperliquid-tradingview-webhook
npm init -y
npm install @siebly/hyperliquid-api
export WEBHOOK_SECRET="$(openssl rand -hex 24)"
```

Save the [complete program](#complete-program) as `hyperliquid-tradingview-webhook.mts`, then run:

```sh
node hyperliquid-tradingview-webhook.mts
```

The default is a dry run on Testnet. Without `HYPERLIQUID_ACCOUNT_ADDRESS`, the preview assumes the account has no position or Spot holdings. To preview against an existing account, set that variable to its public address before starting the receiver. No private key is needed.

In a second terminal in the same directory, export the same `WEBHOOK_SECRET` and send an alert:

```sh
node --input-type=module -e '
const secret = process.env.WEBHOOK_SECRET;
const base = "http://127.0.0.1:3000";
const response = await fetch(base + "/webhook/tradingview", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    secret,
    id: "test-" + Date.now(),
    ticker: "BTCUSDC",
    action: "long",
    value: "100",
    time: new Date().toISOString(),
    stopLossPercent: "2",
    takeProfitPercent: "4"
  })
});
const accepted = await response.json();
console.log(response.status, accepted);
if (accepted.key) {
  const auth = { headers: { Authorization: "Bearer " + secret } };
  for (let i = 0; i < 20; i++) {
    const alert = await (await fetch(base + "/alerts/" + accepted.key, auth)).json();
    if (alert.state !== "queued" && alert.state !== "processing") {
      console.log(JSON.stringify(alert, null, 2));
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
'
```

The receiver saves the alert to a local JSON journal and returns HTTP 202 with a `key`. It then processes queued alerts one at a time, allowing it to answer before TradingView's three-second timeout. A dry-run record has state `dry-run`. Its `plan` contains the current and target positions, proposed orders and protective exits.

## Connect a Pine Script strategy to Hyperliquid {#pine-script}

Create a TradingView alert for your strategy and choose the option to send order fill events. Enable two-factor authentication on your TradingView account, select **Webhook URL** in the alert's notifications, and enter your public HTTPS address followed by `/webhook/tradingview`.

Paste this message into the alert:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "btc-4h-{{timenow}}-{{ticker}}-{{strategy.market_position}}-{{strategy.position_size}}",
  "ticker": "{{ticker}}",
  "action": "{{strategy.market_position}}",
  "value": "100",
  "time": "{{timenow}}",
  "stopLossPercent": "2",
  "takeProfitPercent": "4"
}
```

Replace the secret and choose the fixed value for your position. TradingView fills `strategy.market_position` with `long`, `short` or `flat`, and fills `timenow` with the time the alert fired. See TradingView's [alert placeholder reference](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/) for the available substitutions.

Use a different ID prefix for each TradingView alert. Two fills within the same second produce the same ID if they leave the strategy in the same position; the receiver treats the second delivery as a duplicate.

When the strategy sends `flat`, the receiver ignores the two protective exit percentages, closes the position and cancels its existing exits. Remove those two fields for Spot strategies; Spot orders reject them.

For a plain price or indicator alert, set fixed values for `ticker` and `action`, and use an ID such as `btc-close-{{timenow}}`.

| Action | Hyperliquid behaviour |
| --- | --- |
| `long` | Set the perpetual position or Spot holding to the requested positive amount. |
| `short` | Set a negative perpetual position. Not available for Spot. |
| `flat` | Close the perpetual position with a reduce-only order, or sell the Spot holding. |
| `buy` | Buy an additional amount of a Spot token. |
| `sell` | Sell part of the existing Spot holding without going below zero. |
| `cancel` | Cancel open orders previously created by this receiver for that market, including its protective exits. |

For `long` and `short`, `value` is the target position value in USDC. Alternatively, send `size` as a quantity of the base asset. Send exactly one of these two fields, as decimal strings. For `buy` and `sell`, the amount is the size of that individual order. Omit both for `flat` and `cancel`.

If the current position already equals the calculated target, the receiver places no order. A fixed USD value can produce a different target quantity when the price changes. Use `size` to send a fixed quantity of the base asset. If the account is short, it closes the short with a reduce-only order, checks that the position is zero, and then opens the long. If either order only partially fills, the receiver stops that sequence and pauses further execution.

Use a dedicated Hyperliquid account for the receiver. Each target refers to the account's entire position in the mapped market, including any quantity opened manually.

## Map TradingView tickers to perpetuals, Spot and HIP-3 {#symbols}

The default mapping accepts `BTC`, `BTCUSDC` and `BTCUSD` for the BTC perpetual, corresponding names for ETH, and `SOL` and `SOLUSDC` for SOL. For Spot, it accepts `HYPE/USDC`, `HYPESPOT` and `PURR/USDC`. The receiver rejects any ticker that has no mapping.

Set `TRADINGVIEW_SYMBOLS` to a JSON object to replace the default mapping. This example allows one perpetual, one Spot pair and the HIP-3 market `xyz:TSLA` on Mainnet:

```sh
export TRADINGVIEW_SYMBOLS='{"BTCUSDC":"BTC","HYPESPOT":"HYPE/USDC","TSLA":"xyz:TSLA"}'
```

The entire alert ticker must match a key, including capitalisation. You can use `{{exchange}}:{{ticker}}` in the alert and configure keys such as `HYPERLIQUID:BTCUSDC` to distinguish charts from different exchanges. Check the spelling of the ticker on your TradingView chart before creating the alert.

To include a HIP-3 market, use its full `dex:coin` name from the [HIP-3 API guide](/guides/hyperliquid-hip3-api). The receiver reads prices, positions and open orders from that DEX. Spot names resolve to the current network's Spot pair, so use `HYPE/USDC` rather than a numeric pair identifier. Available markets differ between Mainnet and Testnet.

## Send and cancel Hyperliquid limit orders {#limit-orders}

This Spot alert buys one HYPE only at 50 USDC or less. Hyperliquid rejects it if it would immediately take liquidity:

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "id": "hype-limit-{{timenow}}",
  "ticker": "HYPESPOT",
  "action": "buy",
  "size": "1",
  "orderType": "post_only",
  "price": "50",
  "time": "{{timenow}}"
}
```

Set `orderType` to `limit` for a good-till-cancelled order. Prices must meet Hyperliquid's precision rules; if a price is invalid, the stored error gives the nearest valid price. A perpetual reversal requires a market order.

While a limit order created by the receiver remains open, wait for it to fill or cancel it before sending another alert for that market. To cancel it, send `cancel` for the same ticker. Cancellation, including replacement of protective exits, leaves orders created manually or by other applications untouched.

## Add Hyperliquid stop-loss and take-profit orders {#protective-exits}

`stopLossPercent` and `takeProfitPercent` are optional fields for perpetual market orders that set a long or short target. The receiver calculates trigger prices from the midpoint when it processes the alert. After the opening order fills, it submits reduce-only trigger orders on Hyperliquid.

For a long position with a midpoint of 50,000 USDC, a stop loss of 2% triggers at 49,000 USDC and a take profit of 4% triggers at 52,000 USDC. For a short position, the directions are reversed.

If a later alert increases or reduces a position in the same direction without specifying exits, the receiver retains the previous trigger prices and resizes the exits to the new position. Supplying new percentages replaces both previous exits with the newly specified ones. Closing the position removes the receiver's exits, and reversing the position replaces them with any exits included in the reversing alert.

Protective exits are sent separately after the entry fills, so the position has no new exits during that interval. If protection fails, inspect the account immediately. A trigger order can fill at a different price from its trigger when the market moves quickly.

## Enable orders on Hyperliquid Testnet {#testnet}

Stop the dry-run receiver. Create and approve a Testnet API wallet as described in [Hyperliquid API key setup](/guides/api-key), then start the receiver with:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYourTestnetAccount
export HYPERLIQUID_API_WALLET_KEY=0xYourTestnetApiWalletKey
WEBHOOK_DRY_RUN=false node hyperliquid-tradingview-webhook.mts
```

Replace the placeholder account and key values. `HYPERLIQUID_ACCOUNT_ADDRESS` is the master account whose positions you want to trade. Approve a separate API wallet for this receiver and keep permissions to the minimum needed for trading. Hyperliquid API wallets have no exchange-side IP whitelist, so restrict network access to the server with a strict firewall IP whitelist. Never use the master account's private key, which can authorise withdrawals.

Keep the API wallet key on the server. Anyone who knows the webhook secret can send alerts within the configured limits. Generate a separate webhook secret and rotate it if the alert message is exposed. TradingView advises against putting sensitive information in webhook bodies; never put the API wallet key there.

For Mainnet, stop the receiver and start it with `HYPERLIQUID_TESTNET=false`, `WEBHOOK_DRY_RUN=false`, and your Mainnet account and API wallet. Mainnet orders use real funds.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `WEBHOOK_SECRET` | Required | Random secret of at least 24 characters, also used as the bearer token for status requests. |
| `WEBHOOK_DRY_RUN` | `true` | Set to `false` to submit orders. |
| `HYPERLIQUID_TESTNET` | `true` | Set to `false` for Mainnet. |
| `MAX_NOTIONAL` | `1000` | Maximum value in USDC for an opening or increasing order and its resulting position. Closing and reducing orders remain possible above this limit. |
| `MAX_SLIPPAGE` | `0.005` | Slippage limit for market orders, expressed as a fraction. The maximum configurable value is `0.05`. |
| `MAX_ALERT_AGE_SECONDS` | `300` | Reject alerts older than this, both on receipt and before processing. |
| `WEBHOOK_JOURNAL` | Generated from network, mode and account | Path to the persistent JSON journal. Store it on persistent disk. |
| `PORT` | `3000` | Local HTTP port on `127.0.0.1`. |

The receiver previews market orders using the current midpoint. When it submits a market order, the SDK reads the midpoint again and applies `MAX_SLIPPAGE`, so the submitted price limit can differ slightly from the preview.

Except when fully closing a position, an order must be worth at least 10 USDC. The receiver rounds amounts calculated from `value` down to the market's size precision. If you send `size`, it must already match that precision.

## Publish the TradingView webhook endpoint {#publish}

According to [TradingView's webhook documentation](https://www.tradingview.com/support/solutions/43000529348-how-to-configure-webhook-alerts/), the endpoint must accept IPv4 requests over port 80 or 443. Put an HTTPS reverse proxy on port 443 in front of the local receiver and forward only `POST /webhook/tradingview`. Keep `/alerts` and `/resume` private, or access them through an SSH tunnel.

You can also restrict the public endpoint at the reverse proxy to the source IP addresses listed by TradingView. TradingView cannot send custom authentication headers, so the receiver reads the secret from the JSON message.

Run one receiver process per journal. A lock file prevents a second process from opening the same journal. The journal is tied to its network, account and operating mode.

## Check alert results and recover from a pause {#recovery}

Read recent alerts with:

```sh
curl -H "Authorization: Bearer $WEBHOOK_SECRET" http://127.0.0.1:3000/alerts
```

Append `/<key>` to `/alerts` to read one alert, using the key returned when the receiver accepted it. The journal does not store the webhook secret.

| State | Meaning |
| --- | --- |
| `queued`, `processing` | Saved and waiting, or currently being processed. |
| `dry-run` | Preview calculated without placing an order. |
| `completed` | Orders or cancellations completed. A completed limit-order alert can still have an order resting on Hyperliquid. |
| `no-change` | The account already matched the requested position and no exits needed changing. |
| `failed` | Processing failed before any live order was sent, for example because of a balance or size limit. |
| `review` | A live action failed or was interrupted, and its outcome needs checking. |
| `skipped` | An earlier live alert paused the receiver before this queued alert ran. |

A repeated alert with the same ID and content returns HTTP 200 with `duplicate`, even after a restart. TradingView can resend some webhooks after a 5xx response. Keep the original ID when redelivering an alert. Reusing an ID with different content returns HTTP 409.

If a live order is rejected, partially filled, or interrupted by a network error, the receiver pauses and refuses new alerts. It also pauses on startup if the previous live process stopped with unfinished alerts. It does not automatically resubmit those orders.

Check positions and open orders on Hyperliquid. If the response was lost, use the saved `clientOrderId` values with `getOrderStatus()`, described in the [Hyperliquid order history API guide](/guides/hyperliquid-order-history-api). After reconciling the account, resume with:

```sh
curl -X POST http://127.0.0.1:3000/resume \
  -H "Authorization: Bearer $WEBHOOK_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"reviewed":true}'
```

Send a new alert if another order is still needed.

## TradingView Hyperliquid questions {#faq}

### Can TradingView place orders on Hyperliquid automatically?

TradingView can send webhook alerts to your server. The server checks the alert and uses the Hyperliquid API to place the order. Configure the alert's webhook URL and message as shown in [Connect a Pine Script strategy to Hyperliquid](#pine-script).

### Why does my TradingView alert return HTTP 400?

The response contains the validation error. Common causes are an unmapped ticker, a numeric value sent without quotes, an unreplaced TradingView placeholder, or an expired timestamp. The timestamp must be within the configured age limit and no more than 60 seconds ahead of the server clock.

### Why did TradingView receive HTTP 202 but no order appear?

HTTP 202 confirms that the alert was saved. Read the alert through `/alerts/<key>` to see whether it was a dry run, made no change, or failed during processing.

### Does a stop-loss order remain active if the receiver stops?

Yes. Once Hyperliquid has accepted a stop-loss or take-profit order, the exchange stores that order independently of the receiver.

## Complete TradingView Hyperliquid program {#complete-program}

<<< @/../examples/hyperliquid-tradingview-webhook.ts

## Related TradingView and Hyperliquid guides {#related}

- [Route TradingView webhooks to 10 crypto exchanges](/guides/tradingview-webhook)
- [Build a TradingView datafeed from Hyperliquid and other exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-crypto-datafeed.html)
- [Analyse TradingView alerts with a crypto MCP server](/guides/tradingview-api)
- [Send Hyperliquid account events to webhooks](/guides/hyperliquid-webhooks)
- [Run Hyperliquid applications in Docker](/guides/hyperliquid-docker)
- [Explore Hyperliquid and other exchange SDKs from Siebly](https://siebly.com/)
