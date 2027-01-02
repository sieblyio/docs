---
title: "Crypto Price Alerts API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Create crypto price alerts in TypeScript for Hyperliquid and nine other exchanges. Monitor price thresholds, percentage movements and differences between exchanges, save alert history and send signed webhooks."
faq:
  - q: "How do I create crypto price alerts in TypeScript?"
    a: "Define alert rules in a JSON file and run the program in this guide. It reads public prices with the Siebly SDKs and records an event when a rule triggers."
  - q: "Can one crypto alert monitor several exchanges?"
    a: "Yes. By default, each rule uses the median price from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Set the source field to monitor one exchange instead."
  - q: "Do crypto price alerts need exchange API keys?"
    a: "No. The example reads public market data only and never places orders."
  - q: "Will the same crypto price alert trigger on every check?"
    a: "No. A threshold alert triggers when its condition changes from false to true. It rearms after the price no longer meets the condition. The saved state preserves this behaviour between runs."
  - q: "How can I send crypto alerts to another application?"
    a: "Set ALERT_WEBHOOK_URL to send each alert as a JSON HTTP POST request. Add ALERT_WEBHOOK_SECRET to sign the request body with HMAC SHA-256."
---

# Crypto Price Alerts API in TypeScript for 10 Exchanges {#crypto-price-alerts-api}

Create crypto price alerts that monitor Hyperliquid and nine other exchanges with one TypeScript program. Use the [Siebly](https://siebly.io/) SDKs to track the median price across exchanges or the price on a single exchange. The monitor saves its state between runs, writes an alert history and can send signed webhooks.

## Install the crypto price alerts SDKs {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-alerts
cd crypto-alerts
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-price-alerts-api.mts`.

## Create crypto price alert rules {#rules}

Create `alerts.json` and adjust the values to the prices you want to monitor:

```json
[
  { "id": "btc-above", "asset": "BTC", "condition": "above", "value": 100000, "cooldownSeconds": 300 },
  { "id": "btc-below", "asset": "BTC", "condition": "below", "value": 30000 },
  { "id": "eth-move", "asset": "ETH", "condition": "move", "value": 2, "source": "hyperliquid" },
  { "id": "sol-spread", "asset": "SOL", "condition": "spread", "value": 1 }
]
```

| Condition | Meaning of `value` |
| --- | --- |
| `above` | Trigger when the price is greater than or equal to this value. |
| `below` | Trigger when the price is less than or equal to this value. |
| `move` | Trigger when the absolute percentage change from the baseline reaches this value. |
| `spread` | Trigger when the difference between the highest and lowest exchange prices, divided by the median and multiplied by 100, reaches this percentage. |

The first valid price becomes the baseline for a `move` rule. After that rule triggers, its price becomes the new baseline. A `spread` rule needs prices from at least two exchanges and always uses all selected exchanges. Each file supports up to 30 rules and 10 different assets. Every rule needs a unique `id`.

## Run the crypto price alerts monitor {#run}

```sh
node crypto-price-alerts-api.mts
node crypto-price-alerts-api.mts --count 20 --interval 30
node crypto-price-alerts-api.mts --count 0 --interval 60
```

The first command checks prices once, which is suitable for a scheduled job. The second checks 20 times, waiting 30 seconds between checks. `--count 0` runs until you press Ctrl+C. The monitoring interval must be at least 10 seconds.

| Option | Default | Description |
| --- | --- | --- |
| `--rules` | `alerts.json` | JSON file containing alert rules. |
| `--state` | `alerts-state.json` | Saved alert states and movement baselines. |
| `--events` | `alert-events.jsonl` | Triggered events, with one JSON object per line. |
| `--exchanges` | All 10 | Comma-separated exchange names. |
| `--interval` | `30` | Seconds between checks. |
| `--count` | `1` | Number of checks. Use `0` for continuous monitoring. |
| `--reset` | Off | Discard saved alert state at startup. Existing event history is retained. |

## Monitor one exchange or a selection of exchanges {#exchanges}

| Exchange | SDK | Market | Public price method |
| --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals | `getPerpAssetContexts()` |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot | `get24hrChangeStatistics()` |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot | `getTickers()` |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot | `getTickers()` |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot | `getSpotTicker()` |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot | `getTickers()` |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot | `getSpotTicker()` |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot | `getPublicProducts()` |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot | `getAssetPairs()`, `getTicker()` |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot | `getTickers()`, `get24hMarketSummary()` |

```sh
node crypto-price-alerts-api.mts --exchanges hyperliquid,binance,kraken --rules alerts.json
```

Every source named in a rule must be included in `--exchanges`. Hyperliquid uses perpetual market prices. The other nine sources use Spot prices, quoted in USD on Coinbase and Kraken and in USDT elsewhere. The median treats these dollar-denominated quotes as comparable.

## Avoid repeated crypto alerts {#repetition}

An alert triggers when its condition changes from false to true. While the condition remains true, subsequent checks do not create another event. When the condition becomes false, the alert rearms.

The optional `cooldownSeconds` delays a new trigger until that many seconds have passed since the previous trigger. If the condition is still active when the cooldown ends, the pending alert triggers on the next check. If the condition has cleared, the pending alert is discarded.

State is saved atomically in `alerts-state.json`. Restarting with the same rules preserves that state. If you change the rules or selected exchanges, start with `--reset` or specify a different `--state` file. Run only one process per state file.

## Send signed crypto price alert webhooks {#webhooks}

```sh
export ALERT_WEBHOOK_URL='https://example.com/crypto-alerts'
export ALERT_WEBHOOK_SECRET='replace-with-a-long-random-secret'
node crypto-price-alerts-api.mts --count 0
```

Replace the example URL and secret with your own values. Use HTTPS, or HTTP only for a webhook receiver on your local machine. The signing secret must contain at least 16 characters. Every triggered event is written to `alert-events.jsonl` before the program sends the webhook.

The receiver gets the original JSON event as the request body, an `X-Alert-Id` header and, when a secret is configured, an `X-Alert-Signature` header containing `sha256=` followed by the HMAC SHA-256 digest. Verify the signature against the raw request body before parsing it. Use the event id to avoid processing the same event twice.

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyAlert(rawBody: string, signature: string, secret: string): boolean {
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex'));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
```

Webhook delivery has a 10-second timeout and does not follow redirects. If delivery fails, the program logs the failure and sets exit status 2. The event remains in the JSONL file for manual delivery. The program does not retry webhooks automatically.

## Handle missing exchange prices {#errors}

Each exchange has a 15-second timeout. If one exchange fails, the monitor reports the error and calculates the median from the remaining exchanges. Check `exchangeCount` in each event because a missing exchange can change both the median and the difference between exchanges. If a rule has insufficient data, its saved state remains unchanged. If every exchange fails, the check sets exit status 1 and leaves the saved state unchanged.

Prices are read at polling intervals, so a short price movement between two checks can be missed. For notifications based on individual WebSocket updates, use the [Hyperliquid WebSocket price alerts guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-price-alerts-api.html). If you add exchange account data, use API keys with minimum permissions and strict IP whitelists wherever supported.

## Frequently asked questions {#faq}

### How do I create crypto price alerts in TypeScript?

Define alert rules in a JSON file and run the program in this guide. It reads public prices with the Siebly SDKs and records an event when a rule triggers.

### Can one crypto alert monitor several exchanges?

Yes. By default, each rule uses the median price from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Set the source field to monitor one exchange instead.

### Do crypto price alerts need exchange API keys?

No. The example reads public market data only and never places orders.

### Will the same crypto price alert trigger on every check?

No. A threshold alert triggers when its condition changes from false to true. It rearms after the price no longer meets the condition. The saved state preserves this behaviour between runs.

### How can I send crypto alerts to another application?

Set ALERT_WEBHOOK_URL to send each alert as a JSON HTTP POST request. Add ALERT_WEBHOOK_SECRET to sign the request body with HMAC SHA-256.

## Complete crypto price alerts API program {#complete-program}

<<< @/../examples/crypto-price-alerts-api.ts

## Related guides {#related}

- [Hyperliquid price alerts API](/guides/hyperliquid-price-alerts-api): monitor Hyperliquid WebSocket prices.
- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Crypto Discord bot](/guides/crypto-discord-bot): send crypto market updates to Discord.
- [Crypto Telegram bot](https://docs.siebly.com/hyperliquid/guides/hyperliquid-telegram-bot.html): build Telegram notifications for Hyperliquid.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.

## Crypto n8n integration for 10 exchanges {#crypto-n8n}

To connect n8n workflows to market data and price alerts on Hyperliquid and nine other exchanges, see the [crypto n8n integration guide](/guides/crypto-n8n).

## Crypto webhooks for multiple subscribers {#crypto-webhooks-api}

Use the [crypto webhooks guide](/guides/crypto-webhooks-api) to deliver different event types to several applications, with persistent retries and duplicate detection.
