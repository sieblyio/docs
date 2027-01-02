---
title: "HTX MCP server: connect Claude, Cursor and AI agents to HTX"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only HTX MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read HTX Spot and Futures data and optionally read balances, positions and orders with the Siebly @siebly/htx-api SDK."
faq:
  - q: "What is an HTX MCP server?"
    a: "An AI assistant uses an HTX MCP server to read HTX APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, open interest and market status."
  - q: "How do I connect Claude to HTX?"
    a: "Build the read-only server in this guide with the Siebly @siebly/htx-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add htx -- node /absolute/path/htx-mcp/htx-mcp-server.mts in Claude Code."
  - q: "Does an HTX MCP server need an API key?"
    a: "No. Public market data, funding rates, open interest and market status work without an API key. Optional account tools require a dedicated read-only HTX key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the HTX MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Which HTX symbol should I use for Bitcoin?"
    a: "Use btcusdt or BTC/USDT with category SPOT. For the Bitcoin perpetual futures contract, use BTC-USDT with category FUTURES."
  - q: "Does the HTX MCP server support testnet?"
    a: "No. The released @siebly/htx-api clients use production services. Run the server with --preview to test it with live public data without an API key."
---

# HTX MCP server for Claude, Cursor and other AI agents {#htx-mcp-server}

An **HTX MCP server** gives an AI assistant live access to the [HTX API](https://docs.siebly.com/htx/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly HTX TypeScript SDK](https://siebly.io/sdk/htx/javascript). Without an API key, the assistant can discover Spot and futures markets, read order books, candles, trades and funding rates, and estimate order fills. You can optionally let it read your HTX account using a dedicated read-only API key with minimum permissions and a strict IP whitelist.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to HTX (formerly Huobi), including its lowercase Spot symbols and its USDT-margined perpetual and dated futures.

## Build the HTX MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir htx-mcp
cd htx-mcp
npm init -y
npm pkg set type=module
npm install @siebly/htx-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `htx-mcp-server.mts` and preview it:

```sh
node htx-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets quoted in USDT, reads the btcusdt order book and ETH perpetual futures candles, compares BTC markets, and reads Bitcoin funding rates and open interest. Preview always reads public data only, even if you have enabled account tools.

## Connect the HTX MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `htx` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "htx": {
      "command": "node",
      "args": ["/absolute/path/htx-mcp/htx-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add htx -- node /absolute/path/htx-mcp/htx-mcp-server.mts
codex mcp add htx -- node /absolute/path/htx-mcp/htx-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "htx": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/htx-mcp/htx-mcp-server.mts"]
    }
  }
}
```

## HTX MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_htx_markets` | `SpotClient.getTradingSymbols()`, `SpotClient.getTickers()`, `FuturesClient.getLinearSwapContractInfo()`, `FuturesClient.getLinearSwapTickers()` | Active markets, contract specifications and 24-hour prices, sorted by turnover or price change |
| `get_htx_snapshot` | `SpotClient.getTicker()`, `SpotClient.getMarketDepth()`, `SpotClient.getMarketSymbolsSettings()`, `FuturesClient.getLinearSwapTicker()`, `FuturesClient.getLinearSwapMarketDepth()` | Price, trading rules, spread and unaggregated order book |
| `get_htx_candles` | `SpotClient.getKlines()`, `FuturesClient.getLinearSwapKlines()` | Up to 100 candles in chronological order and a summary of completed candles |
| `get_htx_trades` | `SpotClient.getHistoryTrades()`, `FuturesClient.getLinearSwapTradeHistory()` | Recent public trades, newest first |
| `get_htx_derivatives` | `FuturesClient.getLinearSwapFundingRate()`, `FuturesClient.getLinearSwapHistoricalFundingRate()`, `FuturesClient.getLinearSwapOpenInterest()`, `FuturesClient.getLinearSwapIndexPrice()` | Perpetual funding, funding history, open interest and index price |
| `compare_htx_markets` | The market and ticker methods used by `list_htx_markets` | Spot, perpetual and dated futures prices for one asset in the same quote currency |
| `estimate_htx_order_fill` | `SpotClient.getMarketDepth()`, `FuturesClient.getLinearSwapMarketDepth()` | Estimated average price and slippage against the current order book |
| `get_htx_status` | `SpotClient.getMarketStatus()`, `SpotClient.getTimestamp()` | HTX Spot market status and server time |
| `get_htx_balances` (optional) | `SpotClient.getAccounts()`, `SpotClient.getAccountBalance()`, `FuturesClient.getLinearSwapAccountType()`, `FuturesClient.getLinearSwapCrossAccountInfo()`, `FuturesClient.getLinearSwapIsolatedAccountInfo()`, `FuturesClient.getLinearSwapUnifiedAssets()` | Spot balances or futures balances for cross, isolated or unified accounts |
| `get_htx_positions` (optional) | `FuturesClient.getLinearSwapCrossPositions()`, `FuturesClient.getLinearSwapIsolatedPositions()` | Open futures positions |
| `get_htx_orders` (optional) | `SpotClient.getOpenOrders()`, `FuturesClient.getLinearSwapCrossOpenOrders()`, `FuturesClient.getLinearSwapIsolatedOpenOrders()` | Open orders |
| `get_htx_fills` (optional) | `SpotClient.getMatchResults()`, `FuturesClient.getLinearSwapCrossFills()`, `FuturesClient.getLinearSwapIsolatedFills()` | Executed account trades from the last 1 to 48 hours |

Try asking your assistant:

- Which active HTX Spot pairs quoted in USDT have the highest 24-hour turnover?
- Compare the price of ETH on HTX across Spot, perpetual futures and dated futures.
- What are the current funding rate and open interest for Bitcoin on HTX Futures?
- How much slippage would a market buy of 0.5 BTC on HTX Spot have against the current order book?

## HTX categories, symbols and units {#products}

| Category | Bitcoin symbol | Order book quantity unit |
| --- | --- | --- |
| `SPOT` (default) | `btcusdt`, also accepted as `BTC/USDT` or `BTC-USDT` | Base currency, such as BTC or ETH |
| `FUTURES`, perpetual | `BTC-USDT`, also accepted as `BTC/USDT` | Contracts |
| `FUTURES`, dated | For example `BTC-USDT-270108`, the contract with delivery on 8 January 2027 | Contracts |

The server uses Spot when no category is given. `list_htx_markets` returns only active markets unless `includeInactive` is `true`. For Futures, set `contract` to `perpetual` or `dated` to list only that type. Futures tools cover linear contracts; this server does not include coin-margined contracts.

Every order book level includes `size` in the market's own unit and `baseSize` in the base currency. For futures, `baseSize` multiplies the number of contracts by the contract size reported by HTX. The bids are sorted from the highest price to the lowest, and the asks from the lowest to the highest.

Spot responses use `vol` for turnover in the quote currency, whereas individual futures tickers and futures candles use `vol` for the number of contracts and `trade_turnover` for turnover in the quote currency. The server returns separate turnover fields for both products. Batch futures tickers report quote turnover in `vol`.

The comparison tool does not convert between currencies. Each price is a separate snapshot, and the prices are not taken at exactly the same moment.

## Read historical HTX candles through MCP {#candles}

`get_htx_candles` supports intervals of one, five, 15 and 30 minutes, one and four hours, one day and seven days. HTX can return the newest candle first, so the server sorts the result into chronological order.

The newest candle may still be open. Its `closed` field is `false`, and the summary excludes it. For longer histories, see the [HTX historical data API guide](/guides/htx-historical-data-api).

## Read HTX funding and estimate order fills {#derivatives}

`get_htx_derivatives` returns the funding rate as both a decimal and a percentage, together with the funding interval of the contract. A rate of `0.0001` is 0.01%. Open interest is returned in contracts, in the base currency and as the value reported by HTX. If the funding history returns `nextPage`, pass that number as `page` to read older records. Dated futures do not have funding payments.

`estimate_htx_order_fill` walks through the current order book. Give the quantity in the base currency for Spot, or as a whole number of contracts for Futures. If the returned order book does not contain enough liquidity, the result reports the remaining quantity as `unfilledQuantity`. The estimate excludes trading costs and does not submit an order.

## Read HTX account data with an MCP server {#account}

Account tools are disabled by default. Even if HTX credentials are present in the environment, the server ignores them unless `HTX_MCP_ENABLE_ACCOUNT` is `true`. Create a dedicated key for this server, grant only the minimum read permissions it needs for Spot, futures or both, keep trading and withdrawals disabled, and apply a strict IP whitelist.

```json
{
  "mcpServers": {
    "htx-account": {
      "command": "node",
      "args": [
        "/absolute/path/htx-mcp/htx-mcp-server.mts"
      ],
      "env": {
        "HTX_MCP_ENABLE_ACCOUNT": "true",
        "HTX_API_KEY": "YOUR_READ_ONLY_API_KEY",
        "HTX_API_SECRET": "YOUR_API_SECRET"
      }
    }
  }
}
```

Keep this configuration in a private local client settings file outside version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings. The same key requirements apply: minimum permissions and a strict IP whitelist.

Account tools default to Spot, except `get_htx_positions`, which reads futures positions. Set `category` to `FUTURES` for futures balances, orders or fills. Futures tools use cross margin by default; set `margin` to `isolated` for isolated margin. For futures balances, the server first checks the account type and reads unified account assets automatically when the account is unified. Public market tools always use separate clients without credentials.

- `get_htx_balances` and `get_htx_positions` return `nextOffset` when more rows are available.
- `get_htx_orders` returns open orders. For Spot, it reads up to 500 open orders and divides them into pages. For futures, it requests the selected page from HTX.
- `get_htx_fills` reads one market over the last 24 hours by default. Set `hours` to change the window, up to 48 hours. For Spot, it returns at most 500 fills from that window; narrow the window or use the [HTX trade history guide](/guides/htx-trade-history-api) if `requestLimitReached` is `true`.

## Test the HTX MCP server without placing orders {#testing}

The released `@siebly/htx-api` clients use production services and do not expose a testnet or demo trading switch. Run `node htx-mcp-server.mts --preview` to test the server with live public data without an API key. The preview and the rest of this server are read-only. See [HTX integration testing without orders](/guides/testing-environments).

## Add HTX resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `htx://market/{category}/{symbol}` | A snapshot such as `htx://market/SPOT/btcusdt` or `htx://market/FUTURES/BTC-USDT` |
| Prompt | `htx_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated HTX API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data, including market lists, for five seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again. Account data is never cached.

To disable caching when reusing the module, call `createHtxMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [HTX WebSocket streams](/guides/websockets).

## Security for HTX MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable trading and withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. Keep the key restricted to minimum permissions and a strict IP whitelist. To stop account access, remove `HTX_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [HTX authentication](/guides/authentication).

## Troubleshoot the HTX MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown market or unexpected result | Use `list_htx_markets` with the intended `category`. Use `btcusdt` with `SPOT` and `BTC-USDT` with `FUTURES`. |
| Account tools are missing | Set `HTX_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| API credentials rejected | Use a dedicated key with minimum read permissions and a strict IP whitelist that includes your current IP address. Check that the key can read the selected product and that your system clock is correct. See [HTX API errors](/guides/errors). |
| A futures account request fails | Select the margin mode used by your positions or orders with `margin`. |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## HTX MCP server questions {#faq}

### What is an HTX MCP server?

An AI assistant uses an HTX MCP server to read HTX APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, open interest and market status.

### How do I connect Claude to HTX?

Build the read-only server in this guide with the Siebly @siebly/htx-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add htx -- node /absolute/path/htx-mcp/htx-mcp-server.mts in Claude Code.

### Does an HTX MCP server need an API key?

No. Public market data, funding rates, open interest and market status work without an API key. Optional account tools require a dedicated read-only HTX key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the HTX MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Which HTX symbol should I use for Bitcoin?

Use btcusdt or BTC/USDT with category SPOT. For the Bitcoin perpetual futures contract, use BTC-USDT with category FUTURES.

### Does the HTX MCP server support testnet?

No. The released @siebly/htx-api clients use production services. Run the server with --preview to test it with live public data without an API key.

## Complete HTX MCP server program {#complete-program}

<<< @/../examples/htx-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), the [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html) and the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html).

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

## Related HTX API guides {#related}

- [HTX API in Node.js and TypeScript](/guides/htx-api-nodejs)
- [HTX price API](/guides/htx-price-api)
- [HTX order book API](/guides/htx-order-book-api)
- [HTX futures API](/guides/htx-futures-api)
- [HTX authentication](/guides/authentication)
