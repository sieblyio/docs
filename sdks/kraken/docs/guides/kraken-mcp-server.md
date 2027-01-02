---
title: "Kraken MCP server: connect Claude, Cursor and AI agents to Kraken"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Kraken MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Kraken Spot and Futures data and optionally read balances, positions and orders with the Siebly @siebly/kraken-api SDK."
faq:
  - q: "What is a Kraken MCP server?"
    a: "An AI assistant uses a Kraken MCP server to read Kraken APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, asset information and system status."
  - q: "How do I connect Claude to Kraken?"
    a: "Build the read-only server in this guide with the Siebly @siebly/kraken-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add kraken -- node /absolute/path/kraken-mcp/kraken-mcp-server.mts in Claude Code."
  - q: "Does a Kraken MCP server need an API key?"
    a: "No. Public market data, funding rates, asset information and system status work without an API key. Optional account tools require a dedicated read-only Kraken Spot or Futures key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the Kraken MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Which Kraken symbol should I use for Bitcoin?"
    a: "Use BTC/USD, XBTUSD or XXBTZUSD with category SPOT. For the Bitcoin perpetual futures contract, use PF_XBTUSD with category FUTURES."
  - q: "Does the Kraken MCP server support testnet?"
    a: "No. Kraken Spot has no public testnet, and Kraken has retired its Futures demo environment. Run the server with --preview to test it with live public data without an API key."
---

# Kraken MCP server for Claude, Cursor and other AI agents {#kraken-mcp-server}

A **Kraken MCP server** gives an AI assistant live access to the [Kraken API](https://docs.siebly.com/kraken/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Kraken TypeScript SDK](https://siebly.io/sdk/kraken/javascript). Without an API key, the assistant can discover Spot and Futures markets, read order books, candles, trades and funding rates, and estimate order fills. You can optionally let it read your Kraken Spot or Futures account using separate read-only API keys with minimum permissions and strict IP whitelists.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Kraken, including its internal asset names such as XXBT, its Spot markets quoted in USD, EUR and other currencies, and its perpetual and dated futures.

## Build the Kraken MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir kraken-mcp
cd kraken-mcp
npm init -y
npm pkg set type=module
npm install @siebly/kraken-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `kraken-mcp-server.mts` and preview it:

```sh
node kraken-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets quoted in USD, reads the BTC/USD order book and ETH perpetual futures candles, compares BTC markets, and reads Bitcoin funding rates. Preview always reads public data only, even if you have enabled account tools.

## Connect the Kraken MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `kraken` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "kraken": {
      "command": "node",
      "args": ["/absolute/path/kraken-mcp/kraken-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add kraken -- node /absolute/path/kraken-mcp/kraken-mcp-server.mts
codex mcp add kraken -- node /absolute/path/kraken-mcp/kraken-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "kraken": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/kraken-mcp/kraken-mcp-server.mts"]
    }
  }
}
```

## Kraken MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_kraken_markets` | `SpotClient.getAssetInfo()`, `SpotClient.getAssetPairs()`, `SpotClient.getTicker()`, `DerivativesClient.getInstruments()`, `DerivativesClient.getTickers()` | Active Spot, perpetual or dated futures markets, filtered by asset or quote currency and sorted by 24-hour turnover, price change or symbol |
| `get_kraken_snapshot` | `SpotClient.getTicker()`, `SpotClient.getOrderBook()`, `DerivativesClient.getTicker()`, `DerivativesClient.getOrderbook()` | Price, trading rules, order book, spread and imbalance; for futures, also mark and index prices, basis and open interest |
| `get_kraken_candles` | `SpotClient.getCandles()`, `DerivativesClient.getCandles()` | Up to 100 candles in a common format, a summary of closed candles and missing intervals |
| `get_kraken_trades` | `SpotClient.getRecentTrades()`, `DerivativesClient.getTradeHistory()` | Recent public trades with buy and sell totals; futures results can be limited to liquidations |
| `get_kraken_funding` | `DerivativesClient.getTicker()`, `DerivativesClient.getHistoricalFundingRates()` | Current and predicted hourly funding, funding history and open interest |
| `compare_kraken_markets` | The market and ticker methods used by `list_kraken_markets` | Spot, perpetual and dated futures prices for one asset, differences from Spot prices in the same quote currency, and futures basis |
| `estimate_kraken_order_fill` | `SpotClient.getOrderBook()`, `DerivativesClient.getOrderbook()` | Estimated average price and slippage without placing an order |
| `get_kraken_spreads` | `SpotClient.getRecentSpreads()` | Recent best bid and ask prices and a summary of the spread |
| `get_kraken_asset` | `SpotClient.getAssetInfo()`, `SpotClient.getAssetPairs()` | Internal and common asset names, status, precision, collateral value and Spot markets |
| `get_kraken_status` | `SpotClient.getSystemStatus()`, `SpotClient.getServerTime()`, `SpotClient.getMaintenanceSchedule()` | Kraken Spot system status, server time and scheduled maintenance |
| `get_kraken_balances` (optional) | `SpotClient.getExtendedBalance()`, `SpotClient.getTradeBalance()`, `DerivativesClient.getAccounts()` | Spot balances, optional Spot margin summary or Futures accounts |
| `get_kraken_positions` (optional) | `SpotClient.getOpenPositions()`, `DerivativesClient.getOpenPositions()` | Open Spot margin positions or Futures positions |
| `get_kraken_orders` (optional) | `SpotClient.getOpenOrders()`, `SpotClient.getClosedOrders()`, `DerivativesClient.getOpenOrders()` | Open orders or closed Spot orders |
| `get_kraken_fills` (optional) | `SpotClient.getTradesHistory()`, `DerivativesClient.getFills()` | Executed account trades |

Before each account read, the server checks the key with `SpotClient.getApiKeyInfo()` or `DerivativesClient.checkApiKeyV3()`. Both keys must have only read permissions and a strict IP whitelist.

Try asking your assistant:

- Which active Kraken Spot pairs quoted in EUR had the largest price increase since midnight UTC?
- Compare the price of ETH on Kraken across Spot, perpetual futures and dated futures.
- What are the current funding rate and open interest for Bitcoin on Kraken Futures?
- What does Kraken call XXBT, and which Spot markets trade it?
- How much slippage would a market buy of 0.5 BTC on Kraken Spot have against the current order book?

## Kraken categories, symbols and units {#products}

| Category | Bitcoin symbol | Order book quantity unit |
| --- | --- | --- |
| `SPOT` (default) | `BTC/USD`, also accepted as `XBTUSD` or `XXBTZUSD` | Base currency, such as BTC or ETH |
| `FUTURES`, perpetual | `PF_XBTUSD` | Contracts |
| `FUTURES`, dated | For example `FF_XBTUSD_270326` | Contracts |

The server uses Spot when no category is given. Kraken responses often use internal asset codes, such as `XXBT` for Bitcoin and `ZUSD` for US dollars. The server reads the asset directory and returns common names, including `BTC` for `XBT` and `DOGE` for `XDG`. If no market symbol is given, the server reads BTC/USD for Spot or PF_XBTUSD for Futures.

For Futures, a pair such as `BTC/USD` selects the perpetual contract. Set `contract` to `dated` in `list_kraken_markets` to find dated contracts, and pass the exact symbol, whose suffix is the expiry date. Use a slash to avoid ambiguity between assets: `DOGEUR` is Kraken's name for DOG/EUR, whereas `DOGE/EUR` selects Dogecoin against the euro. See the [Kraken trading pairs guide](/guides/kraken-trading-pairs-api).

Kraken Futures can return order book bids from the lowest price to the highest. The server sorts bids from highest to lowest and asks from lowest to highest for both products. For a linear futures contract, multiplying the number of contracts by the contract size gives the amount of the base currency. For an inverse contract, multiplying by the contract size gives the value in the quote currency. The server returns the original quantity together with `baseAmount` and `quoteValue`.

The Spot ticker measures its percentage change from the opening price at midnight UTC. The Futures ticker measures its percentage change over the last 24 hours. Each row identifies this period in `changePeriod`. Spot turnover is estimated by multiplying the 24-hour volume by the 24-hour volume-weighted average price. When sorting markets by turnover, the server groups them by quote currency, with USD first.

The comparison tool does not convert between USD, EUR, USDT and other currencies. Each price is a separate snapshot. Futures basis is the difference between the mark price and the index price, divided by the index price. If one group of markets cannot be read, the comparison returns the other group and names the missing group in `unavailable`.

To read newer Spot trades, pass the returned `nextSince` value as `since`. For earlier Futures trades, pass `nextBefore` as `before`. Kraken's Futures trade history covers up to seven days, or the shorter period since its trading engine last restarted.

A fill estimate walks through up to 100 order book levels on one side. Give the quantity in the base currency for Spot or in contracts for Futures. The estimate warns if the quantity appears not to meet the market's order rules. It excludes trading charges, and the actual fill can differ by the time an order reaches the exchange.

Kraken perpetual futures settle funding every hour. Kraken's `fundingRate` field is an absolute amount per contract, while `relativeFundingRate` is a ratio. The server uses the relative rate for `fundingRate` and `fundingPercent`: a funding rate of `0.0001` is 0.01%. It also returns the original absolute amount as `absoluteFundingRate`. The annualised funding rate assumes that the current rate remains unchanged over a year. Dated futures do not have funding rates. If `get_kraken_funding` returns `nextBefore`, pass it as `before` to read earlier funding periods. See the [Kraken funding rate API guide](/guides/kraken-funding-rate-api).

## Read historical Kraken candles through MCP {#candles}

`get_kraken_candles` supports intervals of one, five, 15 and 30 minutes, one and four hours, one day and seven days for Spot and Futures. Spot candles are arrays, while Futures candles are objects. The server converts both into the same fields and returns candles oldest first with UTC timestamps. Spot volume is in the base currency, and Futures volume is in contracts.

The default call normally includes the current open candle, which the summary excludes. For Spot, the last entry returned by Kraken is the current, uncommitted candle. Kraken records a Spot interval with no trades as a candle with zero volume; the server sets its volume-weighted average price to `null`. The tool lists missing intervals without inventing candles.

For Futures, set `priceType` to `mark` or `spot` to read those prices instead of traded prices. To read earlier data, pass the returned `nextBefore` value as `before`. Kraken Spot provides only the most recent 720 committed candles and the current candle for an interval; use a longer interval to reach further back. For longer downloads, see the [Kraken historical data API guide](/guides/kraken-historical-data-api).

## Read Kraken account balances with an MCP server {#account}

Account tools are disabled by default. Even if Kraken credentials are present in the environment, the server ignores them unless `KRAKEN_MCP_ENABLE_ACCOUNT` is `true`. Kraken Spot and Kraken Futures use different credentials. Use dedicated read-only keys with minimum permissions and strict IP whitelists.

For Spot, enable Query Funds to read balances, Query Open Orders & Trades to read open orders, margin positions and trades, and Query Closed Orders & Trades to read closed orders and trades. Enable only the permissions for the data the assistant needs. Leave trading, transfers and withdrawals disabled and apply a strict IP whitelist. For Futures, set general access to read-only, leave withdrawal and transfer access disabled, and apply a strict IP whitelist.

```json
{
  "mcpServers": {
    "kraken-account": {
      "command": "node",
      "args": ["/absolute/path/kraken-mcp/kraken-mcp-server.mts"],
      "env": {
        "KRAKEN_MCP_ENABLE_ACCOUNT": "true",
        "KRAKEN_API_KEY": "YOUR_READ_ONLY_SPOT_API_KEY",
        "KRAKEN_API_SECRET": "YOUR_SPOT_API_SECRET",
        "KRAKEN_FUTURES_API_KEY": "YOUR_READ_ONLY_FUTURES_API_KEY",
        "KRAKEN_FUTURES_API_SECRET": "YOUR_FUTURES_API_SECRET"
      }
    }
  }
}
```

Remove the pair of credential variables for any product you do not want to connect. Keep this configuration in a private local client settings file outside version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings. The same key requirements apply: minimum permissions and a strict IP whitelist.

Before every account read, the server reads the key's permissions and IP whitelist. It refuses to return account data unless the key has an IP whitelist and only the supported read permissions. A Spot key may also have permission to query ledger entries. Public market tools always use separate clients without credentials. The server runs private tool calls one at a time so that requests using the same key keep their nonces in order.

Account tools default to Spot when Spot credentials are configured, and otherwise to Futures. Set `category` to `SPOT` or `FUTURES` to choose explicitly.

- `get_kraken_balances` reads balances, with the amount held for orders on Spot. Pass `asset` to read one asset, or set `includeMargin` to `true` for the Spot margin summary in USD.
- `get_kraken_positions` reads Spot margin positions or Futures positions.
- `get_kraken_orders` reads open orders. Set `status` to `closed` for closed Spot orders.
- `get_kraken_fills` reads executed trades. Pass `since` to limit the time range.

If a response contains `nextOffset`, pass that value as `offset` and keep the other arguments the same. Filtering closed Spot orders by `symbol` happens after the server reads a page, so continue to the next page if a filtered page is empty and `nextOffset` is present. Futures order and fill reads use the recent records that Kraken returns. Account data is never cached.

## Test the Kraken MCP server without placing orders {#testing}

Kraken Spot has no public testnet, and Kraken has retired its public Futures demo environment. This server reads live data. Use `--preview` or the fill estimation tool to check the server without credentials and without placing an order. See [Kraken testing environments](/guides/testing-environments).

## Add Kraken resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `kraken://market/{category}/{symbol}` | A snapshot such as `kraken://market/SPOT/XBTUSD` or `kraken://market/FUTURES/PF_XBTUSD` |
| Prompt | `kraken_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Kraken API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds, and keeps the list of assets and markets for 60 seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createKrakenMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [Kraken WebSocket streams](/guides/websockets).

## Security for Kraken MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key for each product with minimum read permissions and a strict IP whitelist, and disable trading and withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. Keep the key restricted to minimum permissions and a strict IP whitelist. To stop account access, remove `KRAKEN_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the keys. See [Kraken authentication](/guides/authentication).

## Troubleshoot the Kraken MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown market or unexpected result | Use `list_kraken_markets` with the intended `category`. Use `BTC/USD` with `SPOT` and `PF_XBTUSD` with `FUTURES`. Kraken often writes Bitcoin as `XBT`. |
| Account tools are missing | Set `KRAKEN_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| Account access refused | The server refused a key because it has no strict IP whitelist, has expired, or has permissions beyond the supported read permissions. Create a dedicated key with minimum read permissions and a strict IP whitelist. |
| API credentials rejected | Use the Spot key for Spot and the Futures key for Futures, each with minimum read permissions and a strict IP whitelist that includes your current IP address. Use a separate key for this server to avoid nonce errors from another application. See [Kraken API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |


## Kraken MCP server questions {#faq}

### What is a Kraken MCP server?

An AI assistant uses a Kraken MCP server to read Kraken APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, asset information and system status.

### How do I connect Claude to Kraken?

Build the read-only server in this guide with the Siebly @siebly/kraken-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add kraken -- node /absolute/path/kraken-mcp/kraken-mcp-server.mts in Claude Code.

### Does a Kraken MCP server need an API key?

No. Public market data, funding rates, asset information and system status work without an API key. Optional account tools require a dedicated read-only Kraken Spot or Futures key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the Kraken MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Which Kraken symbol should I use for Bitcoin?

Use BTC/USD, XBTUSD or XXBTZUSD with category SPOT. For the Bitcoin perpetual futures contract, use PF_XBTUSD with category FUTURES.

### Does the Kraken MCP server support testnet?

No. Kraken Spot has no public testnet, and Kraken has retired its Futures demo environment. Run the server with --preview to test it with live public data without an API key.

## Complete Kraken MCP server program {#complete-program}

<<< @/../examples/kraken-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), the [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

| SDK | Documentation | Siebly.io | GitHub |
| --- | --- | --- | --- |
| `@siebly/hyperliquid-api` | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) | [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| `binance` | [Binance docs](https://docs.siebly.com/binance/) | [Binance JavaScript SDK](https://siebly.io/sdk/binance/javascript) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| `bybit-api` | [Bybit docs](https://docs.siebly.com/bybit/) | [Bybit JavaScript SDK](https://siebly.io/sdk/bybit/javascript) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| `okx-api` | [OKX docs](https://docs.siebly.com/okx/) | [OKX JavaScript SDK](https://siebly.io/sdk/okx/javascript) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| `bitget-api` | [Bitget docs](https://docs.siebly.com/bitget/) | [Bitget JavaScript SDK](https://siebly.io/sdk/bitget/javascript) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |
| `kucoin-api` | [KuCoin docs](https://docs.siebly.com/kucoin/) | [KuCoin JavaScript SDK](https://siebly.io/sdk/kucoin/javascript) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| `gateio-api` | [Gate.io docs](https://docs.siebly.com/gateio/) | [Gate.io JavaScript SDK](https://siebly.io/sdk/gateio/javascript) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| `coinbase-api` | [Coinbase docs](https://docs.siebly.com/coinbase/) | [Coinbase JavaScript SDK](https://siebly.io/sdk/coinbase/javascript) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| `@siebly/kraken-api` | [Kraken docs](https://docs.siebly.com/kraken/) | [Kraken JavaScript SDK](https://siebly.io/sdk/kraken/javascript) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| `@siebly/htx-api` | [HTX docs](https://docs.siebly.com/htx/) | [HTX JavaScript SDK](https://siebly.io/sdk/htx/javascript) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |

## Related Kraken API guides {#related}

- [Kraken API in Node.js and TypeScript](/guides/kraken-api-nodejs)
- [Kraken price API](/guides/kraken-price-api)
- [Kraken order book API](/guides/kraken-order-book-api)
- [Kraken futures API](/guides/kraken-futures-api)
- [Kraken authentication](/guides/authentication)
