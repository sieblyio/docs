---
title: "TradingView API in TypeScript: build a TradingView MCP server for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto data for TradingView symbols and receive TradingView alerts with a TypeScript MCP server. Connect Claude, Cursor or your own application to Hyperliquid, Binance, Bybit, OKX and six other exchanges."
faq:
  - q: "Does TradingView have an API?"
    a: "TradingView offers charting libraries, alert webhooks and a REST interface for broker integrations. Its help centre states that it does not provide an API for accessing its market data. This guide retrieves crypto candles directly from exchanges with the Siebly TypeScript SDKs."
  - q: "Do I need a TradingView API key?"
    a: "No TradingView API key is needed for the server in this guide. It reads public exchange data without exchange credentials. The webhook receiver uses a separate secret that you generate yourself."
  - q: "Can an AI assistant use the official TradingView MCP server?"
    a: "Yes. TradingView's official MCP server is a public beta for Essential and higher plans. It connects an assistant to the user's TradingView account for personal, interactive use."
  - q: "Does this TradingView MCP server place orders?"
    a: "No. It reads exchange candles, calculates indicators and reads alerts saved by its companion webhook receiver."
---

# TradingView API and TradingView MCP server in TypeScript {#tradingview-api}

TradingView symbols such as `BINANCE:BTCUSDT` identify both an exchange and a market. The TypeScript program below uses that prefix to retrieve candles and calculate indicators through the [Siebly SDKs](https://siebly.io/). It exposes the results to AI assistants over the Model Context Protocol (MCP), and a companion HTTP receiver saves TradingView webhook alerts for later analysis.

## Which TradingView integrations are available? {#options}

| Integration | What it does |
| --- | --- |
| [Official TradingView MCP server](https://www.tradingview.com/support/solutions/43000795699-mcp-server-connect-your-ai-assistant-to-tradingview/) | Connects an AI assistant to a TradingView account to read market data and manage watchlists and alerts |
| [TradingView alert webhooks](https://www.tradingview.com/support/solutions/43000529348-about-webhooks/) | Send an HTTP POST to your server when an alert triggers |
| [TradingView UDF datafeed](/guides/tradingview-crypto-datafeed) | Supplies your own market data to TradingView Advanced Charts in your application |
| Siebly MCP server in this guide | Reads crypto market data from 10 exchanges and analyses saved TradingView alerts |

The [official TradingView MCP server](https://www.tradingview.com/mcp/docs/) is included in Essential and higher plans during its public beta. Sign in with OAuth to connect it. TradingView limits that service to personal, interactive use.

The server built here is independent of TradingView. It does not sign in to a TradingView account, read TradingView watchlists or retrieve TradingView's proprietary indicators. Use it when your application or AI agent needs exchange data for the crypto symbols shown on your charts.

## Crypto exchanges and TradingView symbols {#exchanges}

| Exchange | SDK | Example symbol | Market requested |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `HYPERLIQUID:BTC` | BTC perpetual |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `BINANCE:BTCUSDT` | BTCUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BYBIT:BTCUSDT` | BTCUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `OKX:BTCUSDT` | BTC-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BITGET:BTCUSDT` | BTCUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `KUCOIN:BTCUSDT` | BTC-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `GATEIO:BTC_USDT` | BTC_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `COINBASE:BTCUSD` | BTC-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `KRAKEN:BTCUSD` | BTCUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `HTX:BTCUSDT` | BTC-USDT perpetual |

You can also pass a base asset after the exchange, such as `BINANCE:BTC`. The parser accepts `GATE` as an alias for `GATEIO` and `HUOBI` as an alias for `HTX`. For a Hyperliquid HIP-3 market, use the DEX and coin names from Hyperliquid, for example `HYPERLIQUID:xyz:NVDA`.

Coinbase and Kraken return USD markets; the other Spot markets are quoted in USDT. A symbol with a different quote currency is rejected. Each asset must be listed on the requested exchange.

Supported intervals are `1`, `5`, `15`, `60` and `240` minutes, plus `D` for daily UTC candles. Every request returns completed candles and lists any missing intervals. The program builds Coinbase four-hour candles from hourly candles and HTX daily candles from four-hour candles.

## Install the TradingView MCP server {#install}

Use Node.js 24 or later. Create a project and install the 10 SDKs, the MCP SDK and Zod:

```sh
mkdir tradingview-mcp
cd tradingview-mcp
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
npm install @modelcontextprotocol/sdk@1 zod@3
```

Copy the [complete program](#complete-program) into `tradingview-mcp-server.mts`, then run:

```sh
node tradingview-mcp-server.mts demo
```

The demo connects an MCP client within the same process and calculates hourly BTC indicators from Hyperliquid. MCP communication uses standard output, so the server writes its own status messages to standard error.

## Connect TradingView crypto data to Claude or Cursor {#connect}

For Claude Code, replace the paths with absolute paths on your computer:

```sh
claude mcp add tradingview-crypto -- node /absolute/path/tradingview-mcp/tradingview-mcp-server.mts mcp --file /absolute/path/tradingview-mcp/tradingview-alerts.json
```

For Cursor, add the following to `.cursor/mcp.json`. Claude Desktop uses the same `mcpServers` structure:

```json
{
  "mcpServers": {
    "tradingview-crypto": {
      "command": "node",
      "args": [
        "/absolute/path/tradingview-mcp/tradingview-mcp-server.mts",
        "mcp",
        "--file",
        "/absolute/path/tradingview-mcp/tradingview-alerts.json"
      ]
    }
  }
}
```

## TradingView MCP tools, resources and prompts {#tools}

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_tradingview_exchanges` | None | Exchanges, example symbols, market types and quote currencies |
| `resolve_tradingview_symbol` | `symbol` | The exchange and the market name used by its SDK |
| `get_tradingview_candles` | `symbol`, optional `interval` and `limit` | Up to 200 completed OHLCV candles, 50 by default |
| `get_tradingview_indicators` | `symbol`, optional `interval` and `period` | SMA, EMA, RSI, ATR, MACD and Bollinger Bands |
| `compare_tradingview_markets` | `asset`, optional `interval` and `limit` | The same completed time range from all 10 exchanges |
| `list_tradingview_alerts` | Optional `symbol` and `limit` | Saved alerts, newest first |
| `analyse_tradingview_alert` | `id` | The saved alert, its closed exchange candle and indicators at that time |
| `create_tradingview_alert_template` | Optional `fast` and `slow` periods | A JSON alert message and a Pine Script moving-average indicator |

The interval defaults to `60`. For example, call `get_tradingview_candles` with:

```json
{
  "symbol": "KRAKEN:ETHUSD",
  "interval": "D",
  "limit": 30
}
```

Indicators use up to 200 completed candles. RSI and ATR use Wilder's smoothing, and the default period is 14. MACD uses 12-period and 26-period exponential moving averages with a nine-period signal line. Bollinger Bands are two population standard deviations above and below the 20-period simple moving average. If a candle is missing, the calculation starts again after the last gap. Indicator values are `null` when there are too few candles to calculate them.

Download responses are cached for 10 seconds. When comparing markets, the server returns each exchange separately, including an error for any exchange that fails. Prices and volumes are not converted between quote currencies.

The `tradingview://exchanges` resource contains the exchange list. Two prompts are available: `review_tradingview_symbol`, which takes an `asset`, and `review_tradingview_alerts`, which reviews the five newest saved alerts.

## Save TradingView webhook alerts for AI analysis {#webhooks}

Generate a webhook secret and start the receiver from the project directory:

```sh
export TRADINGVIEW_WEBHOOK_SECRET=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
node tradingview-mcp-server.mts webhooks --port 8787 --file /absolute/path/tradingview-mcp/tradingview-alerts.json
```

Keep the generated value in your secret manager if you need to retain it across restarts. The receiver requires at least 24 characters.

Paste this JSON into the **Message** field of a TradingView alert and replace the secret placeholder with your generated value. TradingView fills in the [alert placeholders](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/) when the alert triggers.

```json
{
  "secret": "REPLACE_WITH_WEBHOOK_SECRET",
  "exchange": "{{exchange}}",
  "ticker": "{{ticker}}",
  "interval": "{{interval}}",
  "time": "{{time}}",
  "close": "{{close}}"
}
```

`create_tradingview_alert_template` also generates a Pine Script v6 indicator that sends this message when a fast simple moving average crosses a slow one. Set that indicator's alert to trigger once per bar close to receive closed-candle data.

To test the receiver locally, run the following in the shell where you exported the secret:

```sh
node --input-type=module -e '
const time = new Date(Math.floor(Date.now() / 3600000) * 3600000 - 3600000).toISOString();
const response = await fetch("http://127.0.0.1:8787/tradingview", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    secret: process.env.TRADINGVIEW_WEBHOOK_SECRET,
    exchange: "BINANCE",
    ticker: "BTCUSDT",
    interval: "60",
    time,
    close: "90000"
  })
});
console.log(response.status, await response.json());
'
```

The response contains an alert `id`. Pass it to `analyse_tradingview_alert`, or call `list_tradingview_alerts` to see recent alerts. An analysis requested before the alert's candle closes returns `status: "open"`.

The receiver responds with HTTP 202 after saving an alert. An identical repeated alert returns HTTP 200 with the original ID. An incorrect secret returns 401, and invalid alert data returns 400. The receiver saves alerts without calling the exchange, which keeps the webhook response independent of exchange latency.

Alerts are stored in a JSON file with owner-only permissions. The file keeps the newest 1,000 alerts and does not contain the webhook secret. Run one receiver per file, and give the MCP server the same absolute file path.

### Publish the TradingView webhook endpoint {#publish}

The receiver listens on `127.0.0.1`. Publish only `/tradingview` through an HTTPS reverse proxy on port 443, with request rate limits. Add that public URL as the webhook URL in the TradingView alert. TradingView requires two-factor authentication for webhook alerts and cancels requests that take longer than three seconds.

The secret belongs in the JSON body because TradingView webhooks cannot add custom headers. Keep the MCP server on local standard input and output; the HTTP receiver has no endpoint for reading alerts. If you extend the program with exchange API keys, grant only the minimum permissions required and use a strict IP whitelist.

## Read and export TradingView crypto candles from TypeScript {#typescript}

Export candles directly from the command line:

```sh
node tradingview-mcp-server.mts candles --symbol HYPERLIQUID:HYPE --interval 15 --limit 20
node tradingview-mcp-server.mts export --symbol OKX:ETHUSDT --interval D --limit 30 --out exports/eth-daily.csv
```

To read candles in your own Node.js application, save this beside the program as `read-tradingview-candles.mts`:

```ts
import { getCandles, resolveSymbol } from './tradingview-mcp-server.mts';

const market = resolveSymbol('COINBASE:ETHUSD');
console.log(market.exchange, market.nativeSymbol, market.quote);

const history = await getCandles(market.symbol, '60', 24);
for (const candle of history.candles) {
  console.log(candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume);
}
```

The exchange adapters use each SDK's exported request types, such as `GetCandlesRequest` from `@siebly/hyperliquid-api` and `KlinesParams` from `binance`.

## Troubleshoot the TradingView MCP server {#troubleshooting}

| Problem | What to check |
| --- | --- |
| `Unsupported exchange` | Include one of the exchange prefixes in the table. Symbol prefixes ending in `_DL` or `_DLY` indicate delayed TradingView data; replace them with the undelayed exchange prefix. |
| A quote currency error | Use USD for Coinbase and Kraken, and USDT for the other centralised exchanges. |
| `Unsupported interval` | Choose 1, 5, 15, 60 or 240 minutes, or a daily chart. |
| No saved alerts in the AI assistant | Check that both processes use the same absolute `--file` path. |
| Missing historical candles | Exchange history is limited. Hyperliquid returns its most recent 5,000 candles per coin and interval; Kraken Spot returns approximately its most recent 720. |
| The AI client cannot start the server | Use absolute paths and run the `demo` command with the same Node.js executable. |

## Frequently asked questions {#faq}

### Does TradingView have an API?

TradingView offers charting libraries, alert webhooks and a REST interface for broker integrations. Its [help centre](https://www.tradingview.com/support/solutions/43000474413-i-need-access-to-your-api-in-order-to-get-data-or-indicator-values/) states that it does not provide an API for accessing its market data. This guide retrieves crypto candles directly from exchanges with the Siebly TypeScript SDKs.

### Do I need a TradingView API key?

No TradingView API key is needed for the server in this guide. It reads public exchange data without exchange credentials. The webhook receiver uses a separate secret that you generate yourself.

### Can an AI assistant use the official TradingView MCP server?

Yes. TradingView's official MCP server is a public beta for Essential and higher plans. It connects an assistant to the user's TradingView account for personal, interactive use.

### Does this TradingView MCP server place orders?

No. It reads exchange candles, calculates indicators and reads alerts saved by its companion webhook receiver.

## Complete TradingView API and MCP server program {#complete-program}

<<< @/../examples/tradingview-mcp-server.ts

## Related TradingView and crypto API guides {#related}

- [Send TradingView webhook alerts to crypto exchanges as orders](/guides/tradingview-webhook)
- [Build a TradingView UDF crypto datafeed](/guides/tradingview-crypto-datafeed)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Build a crypto MCP server for 10 exchanges](/guides/mcp-server)
- [Explore the Siebly crypto exchange SDKs](https://siebly.com/)
