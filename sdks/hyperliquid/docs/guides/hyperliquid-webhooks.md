---
title: "Hyperliquid Webhooks API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Send Hyperliquid trades, price alerts, candles, account fills, orders and transfers to webhooks in TypeScript. Sign each request, verify it and retry failed deliveries."
faq:
  - q: "Can I receive Hyperliquid webhooks without an API key?"
    a: "Yes. The TypeScript program below converts Hyperliquid WebSocket messages into signed HTTP requests. Market subscriptions and account subscriptions need no private key. For account events, supply the public account address."
  - q: "How do I verify a Hyperliquid webhook sent by this program?"
    a: "Calculate an HMAC-SHA256 of the X-Hyperliquid-Timestamp header, a full stop and the raw request body, using the shared webhook secret. Compare it with X-Hyperliquid-Signature and reject timestamps more than five minutes old."
  - q: "What happens if my webhook receiver is unavailable?"
    a: "The sender stores events in a local SQLite database and retries network errors, HTTP 408, HTTP 429 and server errors, up to five attempts. Pending events remain when the process restarts."
---

# Hyperliquid Webhooks API in TypeScript and Node.js

This program subscribes to the Hyperliquid WebSocket API with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) and sends selected events as HTTP POST requests to your own service. You can use those requests to update a database, notify users or trigger a workflow. The sender signs each request with a shared secret and saves undelivered events in SQLite.

No Hyperliquid private key is needed. Copy the [complete program](#complete-program) into a project and run it with Node.js 24 or later.

## Install and send a local Hyperliquid webhook {#install}

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-webhooks.mts`. The `demo` command streams live data for 15 seconds to a receiver inside the same process, which verifies every signature:

```sh
node hyperliquid-webhooks.mts demo --coins BTC --min-notional 1000
```

Use `preview` to inspect recent data before connecting your service:

```sh
node hyperliquid-webhooks.mts preview --coins BTC,ETH --min-notional 50000
node hyperliquid-webhooks.mts preview --events prices,trades --alert BTC:above:100000
```

`preview` calls `getRecentTrades()` for each coin. For accounts, it reads the last 24 hours of fills and transfers. It prints matching events without sending webhooks and prints the current price for each alert.

## Choose Hyperliquid webhook events {#events}

| `--events` value | Subscription | Sent when |
| --- | --- | --- |
| `trades` | `trades` for each `--coins` market | A public trade reaches `--min-notional`, which defaults to 10000 in the market's quote or collateral currency. |
| `prices` | `allMids` | A mid price crosses an `--alert` threshold. |
| `candles` | `candle` for each market | A candle interval ends or the stream reports a newer candle. The default interval is `1m`. |
| `fills` | `userFills` | One of the selected accounts trades. |
| `orders` | `userHistoricalOrders` | An account order changes status or remaining size. |
| `transfers` | `userNonFundingLedgerUpdates` | An account has a deposit, withdrawal, transfer or another non-funding ledger entry. |
| `funding` | `userFundings` | An account receives or pays funding. |

Without `--events`, the program sends trades. It also sends price alerts if you add `--alert`, and fills, orders and transfers if you add `--accounts`. Use `--events` to replace these defaults.

Name perpetuals as `BTC`, Spot pairs as `HYPE/USDC` and HIP-3 perpetuals with a DEX prefix, such as `xyz:AAPL`. The `--coins` filter applies to trades and candles. Account subscriptions are independent of `--coins`.

Candle events contain the latest update received for that candle. If the process stops before a candle closes, that candle is not sent. [Historical candle data](/guides/hyperliquid-historical-data-api) can fill such gaps.

## Send signed webhooks to your service {#send}

Generate a webhook secret and keep it in your server's secret manager or a protected environment. This secret is separate from any Hyperliquid trading key.

```bash
export HYPERLIQUID_WEBHOOK_SECRET="$(openssl rand -hex 32)"
export HYPERLIQUID_WEBHOOK_URL=http://127.0.0.1:8787/webhook

node hyperliquid-webhooks.mts receiver &
receiver_pid=$!
node hyperliquid-webhooks.mts watch --seconds 60 --coins BTC,ETH --events trades,prices,candles --min-notional 5000 --alert BTC:above:100000
kill "$receiver_pid"
```

For your own service, set `HYPERLIQUID_WEBHOOK_URL` to its HTTPS endpoint. HTTP is accepted only for localhost. The sender does not follow redirects. Press Ctrl+C to stop a process that has no `--seconds` limit.

Each event has an `id`, `network`, `type`, `time` in Unix milliseconds and a `data` object. Market events include `coin`; account events include `account`. For example:

```json
{
  "id": "4231c371dc9bf8d01d3bdf016be1af1510cabcf4571efac0e2fddc05e34a97b1",
  "network": "mainnet",
  "type": "prices",
  "time": 1798683681624,
  "data": {
    "direction": "above",
    "threshold": 51000,
    "previous": 50998.5,
    "price": 51000.5
  },
  "coin": "BTC"
}
```

## Send Hyperliquid price alerts and candles {#prices}

Repeat `--alert` to add several price thresholds:

```sh
node hyperliquid-webhooks.mts watch --events prices,candles --coins BTC,ETH --interval 5m --alert BTC:above:100000 --alert BTC:below:40000 --alert ETH:below:1000
```

The first price received for a market sets its baseline. An alert is sent only when a later price crosses the threshold. It can trigger again after the price moves back across the threshold and crosses it again. Restarting the process sets a new baseline.

## Send account fill, order and transfer webhooks {#accounts}

```sh
node hyperliquid-webhooks.mts watch --accounts YOUR_PUBLIC_ACCOUNT_ADDRESS --events fills,orders,transfers,funding --db account-webhooks.sqlite
```

Replace `YOUR_PUBLIC_ACCOUNT_ADDRESS` with the public master account, subaccount or vault address. Separate several addresses with commas.

On the first start, the program ignores events timestamped before that start, including the historical snapshots sent when a subscription begins. Add `--initial` to send those snapshots too. With a restarted process, the original start time remains stored in the database, and events already saved there are not queued again.

At startup and after each WebSocket reconnection, the program calls `getUserFillsByTime()` and `getUserNonFundingLedgerUpdates()` to recover fills and transfers. Hyperliquid returns a limited amount of history, so reconnect promptly after an interruption. Funding events come from the funding stream. Keep receiver logs and the SQLite database private because they contain account activity.

## Verify Hyperliquid webhook signatures {#verify}

The sender adds three headers:

| Header | Value |
| --- | --- |
| `X-Hyperliquid-Event-Id` | The event `id`, unchanged across retries. |
| `X-Hyperliquid-Timestamp` | Unix time in seconds when this delivery attempt was sent. |
| `X-Hyperliquid-Signature` | `sha256=` followed by the hexadecimal HMAC-SHA256 signature. |

<<< @/../examples/hyperliquid-webhooks.ts#signatures

Verify the raw body before parsing JSON, because parsing and serialising it again can change the signed bytes. The included receiver binds only to `127.0.0.1`:

<<< @/../examples/hyperliquid-webhooks.ts#receiver

This receiver remembers the 10000 most recent event IDs in memory. In a production service, store each event ID under a unique constraint in persistent storage, in the same transaction as any work triggered by the event. If your service is public, also apply strict IP restrictions where supported. When the same integration also uses exchange API keys, grant those keys only the minimum required permissions and restrict them to your server's IP addresses.

## Retry failed Hyperliquid webhooks {#retries}

The sender delivers pending events from oldest to newest. It treats any 2xx response as successful. Network errors and HTTP 408, 429 and 500 to 599 responses are retried after 1, 2, 4 and 8 seconds, with up to five attempts in total. A `Retry-After` header can extend that delay to 60 seconds. Other error responses move the event to `failed` immediately.

<<< @/../examples/hyperliquid-webhooks.ts#delivery

Delivery is at least once: if the receiver saves an event but the sender stops before recording the response, the sender sends the same event again.

Stop the watcher before checking or retrying its queue:

```sh
node hyperliquid-webhooks.mts status
node hyperliquid-webhooks.mts retry
```

`status` shows delivery counts and failed event IDs. `retry` moves failed events back to pending. Start `watch` again with the same database to send them.

Run one watcher per database. The database is tied to the network, destination URL and account list; use a different `--db` when changing any of these. The database retains event IDs to suppress duplicates, so archive it and create a new database if its size becomes a problem.

Add `--testnet` and use a separate database to read Hyperliquid Testnet:

```sh
node hyperliquid-webhooks.mts demo --testnet --coins BTC --min-notional 0 --seconds 10
```

## Complete Hyperliquid webhooks program {#complete-program}

<<< @/../examples/hyperliquid-webhooks.ts

## Related Hyperliquid webhook guides {#next-steps}

- [Receive TradingView webhooks and place Hyperliquid orders](/guides/tradingview-webhook)
- [Build a Hyperliquid Telegram bot](/guides/hyperliquid-telegram-bot)
- [Hyperliquid WebSocket streams](/guides/websockets)
- [Read Hyperliquid account updates](https://docs.siebly.com/hyperliquid/guides/private-streams.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Crypto n8n integration for 10 exchanges {#crypto-n8n}

To connect n8n workflows to market data and price alerts on Hyperliquid and nine other exchanges, see the [crypto n8n integration guide](/guides/crypto-n8n).

## Crypto webhooks from 10 exchanges {#crypto-webhooks-api}

The [crypto webhooks guide](/guides/crypto-webhooks-api) sends signed market, availability and Hyperliquid account events to multiple subscribers across 10 exchanges.
