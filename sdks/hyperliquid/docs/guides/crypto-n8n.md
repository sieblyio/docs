---
title: "Crypto n8n integration in TypeScript: market data and alerts for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Connect n8n to Hyperliquid, Binance and eight other crypto exchanges. Build automated crypto price alerts, scheduled market reports and candlestick data workflows with TypeScript and the Siebly SDKs."
faq:
  - q: "How do I connect n8n to a crypto exchange API?"
    a: "Run the TypeScript service in this guide and call it from the n8n HTTP Request node. The service reads public market data through the Siebly SDKs and returns a consistent JSON response for all ten exchanges."
  - q: "Do I need crypto exchange API keys for n8n?"
    a: "No. Market snapshots, candles and alerts use public data. The local service has its own access token, which you store as an n8n Header Auth credential."
  - q: "How can I prevent duplicate crypto alerts in n8n?"
    a: "Request alerts with pendingOnly set to true, then send the event IDs to /v1/ack after your notification or other action succeeds. Acknowledged events remain suppressed after a restart."
  - q: "Can I use n8n Cloud with this crypto service?"
    a: "Only if the service is reachable by n8n Cloud. The default server listens on localhost and is intended for a self-hosted n8n instance. For remote access, put it behind an HTTPS reverse proxy."
  - q: "Does this n8n integration place trades?"
    a: "No. It reads public market data and returns reports, candles and alerts without placing orders."
---

# Crypto n8n integration for 10 exchanges {#crypto-n8n}

Connect **n8n to crypto exchange APIs** to send price alerts, prepare scheduled market reports and collect candlestick data. This guide builds a small TypeScript service with the [Siebly](https://siebly.io/) SDKs and generates workflows that you can import into n8n. Start with the [Hyperliquid API](https://siebly.io/sdk/hyperliquid/javascript), or select any combination of the supported exchanges.

The service reads public data only, so you do not need to add exchange API keys to n8n.

## Supported crypto exchanges and SDKs {#exchanges}

| Exchange | SDK package | Value for exchanges | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | USDC |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | USDT |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | USDT |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | USDT |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | USDT |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | USDT |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | USDT |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | USD |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | USDT |

## Install and run the crypto n8n service {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-n8n.mts`. Check the market data from the command line:

```sh
node crypto-n8n.mts snapshot --assets BTC,ETH
node crypto-n8n.mts alerts --assets BTC --exchanges hyperliquid,binance --condition move --threshold 1
node crypto-n8n.mts candles --assets BTC --exchanges hyperliquid --interval 1d --lookback 7 --out bitcoin.json
```

Without `--exchanges`, the program reads all ten exchanges. You can choose up to six assets. Add `--testnet` to read Hyperliquid Testnet data.

Generate a token for the local service and start it:

```sh
export CRYPTO_N8N_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
node crypto-n8n.mts serve --port 8787
```

The server listens on `127.0.0.1`. If you start it without setting `CRYPTO_N8N_TOKEN`, it prints a new random token, which changes when the process restarts. A configured token must contain at least 24 characters.

Run `printf '%s\n' "$CRYPTO_N8N_TOKEN"` in that terminal before starting the server to display the token for n8n. Keep the token private. If you later adapt the program to use exchange API keys, use strict IP whitelists and the minimum permissions required, and leave withdrawals disabled.

## Create importable n8n crypto workflows {#workflows}

In a separate terminal, generate a report workflow and an alert workflow:

```sh
node crypto-n8n.mts workflow --workflow report --assets BTC,ETH --out crypto-report.json
node crypto-n8n.mts workflow --workflow alerts --assets BTC,ETH --condition move --threshold 2 --out crypto-alerts.json
```

The report workflow runs every hour. The alert workflow runs every 15 minutes. Both are saved as inactive workflows.

1. In n8n, create a workflow and import the JSON file using **Import from File**.
2. Open the **HTTP Request** node.
3. Create a **Header Auth** credential. Set **Name** to `Authorization` and **Value** to `Bearer` followed by a space and your `CRYPTO_N8N_TOKEN`.
4. Select that credential and execute the workflow to inspect the results.
5. Connect the last node to the action your workflow needs, such as a spreadsheet, database or notification, then activate the workflow after testing it.

Both workflows contain a Schedule Trigger, an HTTP Request node and a Split Out node. Split Out turns each entry in the response's `items` array into a separate n8n item. If you are configuring the HTTP Request node yourself, send a POST request with a JSON body to one of the endpoints below.

### Connect n8n running in Docker {#docker}

When n8n runs in Docker, its `localhost` refers to the n8n container. On Linux, you can run n8n with Docker's `--network host` option to use the same localhost as the service.

Another option is to use `host.docker.internal`. Start the service with a configured token and `--host 0.0.0.0`, and restrict access to port 8787 with your firewall. On Linux Docker Engine, add `--add-host=host.docker.internal:host-gateway` to the n8n container. Generate the workflow for that address:

```sh
node crypto-n8n.mts serve --host 0.0.0.0 --port 8787
```

```sh
node crypto-n8n.mts workflow --workflow alerts --url http://host.docker.internal:8787 --out crypto-alerts-docker.json
```

For n8n Cloud, use an HTTPS reverse proxy to expose the service and pass the public HTTPS address to `--url`.

## Crypto API endpoints for n8n {#endpoints}

| Endpoint | Method | Result |
| --- | --- | --- |
| `/health` | GET | Service health, without authentication |
| `/v1/exchanges` | GET | Supported exchanges and their quote currencies |
| `/v1/snapshot` | GET or POST | Market summary for each exchange and asset |
| `/v1/candles` | GET or POST | Completed OHLCV candles |
| `/v1/alerts` | GET or POST | Alerts for conditions that match |
| `/v1/batch` | POST | Results for up to five queries |
| `/v1/ack` | POST | Save alert IDs as acknowledged |

All endpoints except `/health` require the `Authorization: Bearer <token>` header. Set `CRYPTO_N8N_TOKEN` in your client terminal to the same value used by the server, then run:

```sh
curl 'http://127.0.0.1:8787/v1/snapshot?assets=BTC,ETH&exchanges=hyperliquid,binance,coinbase' \
  -H "Authorization: Bearer $CRYPTO_N8N_TOKEN"

curl http://127.0.0.1:8787/v1/alerts \
  -H "Authorization: Bearer $CRYPTO_N8N_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"assets":["BTC","ETH"],"interval":"4h","lookback":30,"condition":"volume","threshold":2}'
```

| Option | Default | Description |
| --- | --- | --- |
| `assets` | `BTC`, `ETH` | Up to six asset symbols |
| `exchanges` | All ten | Exchange values from the table above |
| `interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `lookback` | `24` | Number of completed candles, from 2 to 100 |
| `condition` | `move` | Alert condition |
| `threshold` | Depends on condition | Value used by the alert condition |
| `pendingOnly` | `false` | Exclude alerts that have already been acknowledged |

GET requests accept comma-separated lists. POST requests can use JSON arrays.

Each snapshot includes the latest closed candle's closing price, the percentage change from the opening price of the first returned candle, the highest and lowest prices, and base asset volume. It also includes the latest candle's volume relative to the average of the preceding returned candles and the 14-period relative strength index (RSI). RSI is `null` when there are fewer than 15 candles or the window has gaps.

Hyperliquid and HTX use perpetual markets. The other exchanges use Spot markets. Quote currencies differ between exchanges, so the service keeps each market separate.

Successful responses are cached for 30 seconds. Exchanges are queried concurrently. If an exchange fails or returns incomplete data, `complete` is `false` and `errors` lists the affected markets. Data from the other exchanges is still returned. The original HTTP Request response contains these errors, which you can inspect before splitting the items.

## Configure crypto price alerts in n8n {#alerts}

| Condition | Alert matches when | Default threshold |
| --- | --- | --- |
| `move` | The absolute percentage change over the selected window is at least the threshold | `1` |
| `above` | The latest closing price is at least the threshold | `100000` |
| `below` | The latest closing price is at or below the threshold | `50000` |
| `volume` | The latest candle's volume is at least the threshold multiplied by the average volume of preceding candles | `2` |
| `rsi` | RSI is at least the threshold, from 0 to 100 | `70` |

Choose assets with comparable prices, or create a separate workflow for each asset, when using the absolute `above` and `below` conditions. Markets with missing or delayed candles do not generate alerts.

Every alert has an `id` and a readable `message`. The ID identifies the exchange, asset, interval, lookback, condition, threshold and candle. Repeated requests for the same completed candle return the same ID.

The generated alert workflow sets `pendingOnly` to `true`. An alert remains pending until n8n acknowledges it. After your notification node succeeds, collect the IDs from the original alert results and send them to `/v1/ack`:

```sh
curl http://127.0.0.1:8787/v1/ack \
  -H "Authorization: Bearer $CRYPTO_N8N_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"ids":[]}'
```

Replace the empty array with one or more IDs, up to 100 per request. For example, an HTTP Request node that acknowledges the whole workflow execution once can use this JSON body:

```text
{{ JSON.stringify({ ids: $('Split into items').all().map(item => item.json.id) }) }}
```

Use this JSON body only when every notification has succeeded. Connect the acknowledgement request after all notification requests finish, enable **Execute Once** in its settings and use the same header credential.

Acknowledgements persist in `n8n-state.json`; change the location with `--state`, including when running command-line alert queries against the same state. Entries older than 30 days are removed when new acknowledgements are written. Run only one service process per state file. If a notification succeeds but the acknowledgement fails, a later run can return the same alert, so store the alert ID in the destination when it must reject duplicates.

## Send several crypto queries in one request {#batch}

Use `/v1/batch` to retrieve a market report and candlestick data together:

```sh
curl http://127.0.0.1:8787/v1/batch \
  -H "Authorization: Bearer $CRYPTO_N8N_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"requests":[{"operation":"snapshot","query":{"assets":["BTC"]}},{"operation":"candles","query":{"assets":["BTC"],"exchanges":["hyperliquid"],"lookback":6}}]}'
```

The response contains a `results` array in the same order as the requests. The service checks every query before downloading data. It accepts up to four concurrent data requests and returns HTTP 429 when that limit is reached.

## Frequently asked questions {#faq}

### How do I connect n8n to a crypto exchange API?

Run the TypeScript service in this guide and call it from the n8n HTTP Request node. The service reads public market data through the Siebly SDKs and returns a consistent JSON response for all ten exchanges.

### Do I need crypto exchange API keys for n8n?

No. Market snapshots, candles and alerts use public data. The local service has its own access token, which you store as an n8n Header Auth credential.

### How can I prevent duplicate crypto alerts in n8n?

Request alerts with pendingOnly set to true, then send the event IDs to /v1/ack after your notification or other action succeeds. Acknowledged events remain suppressed after a restart.

### Can I use n8n Cloud with this crypto service?

Only if the service is reachable by n8n Cloud. The default server listens on localhost and is intended for a self-hosted n8n instance. For remote access, put it behind an HTTPS reverse proxy.

### Does this n8n integration place trades?

No. It reads public market data and returns reports, candles and alerts without placing orders.

## Complete crypto n8n program {#complete-program}

<<< @/../examples/crypto-n8n.ts

## Related crypto automation guides {#related}

- [Crypto price alerts API](/guides/crypto-price-alerts-api): monitor prices and trigger alerts across exchanges.
- [TradingView webhooks](/guides/tradingview-webhook): receive TradingView alerts in TypeScript.
- [Hyperliquid webhooks](/guides/hyperliquid-webhooks): build webhook notifications for Hyperliquid.
- [Google Sheets and Excel crypto data](/guides/crypto-google-sheets-excel): export market data to spreadsheets.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
