---
title: "Binance MCP server: connect Claude, Cursor and AI agents to Binance"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Binance MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Binance Spot and Futures prices, order books and candles, with optional account balances, using the Siebly binance SDK."
faq:
  - q: "What is a Binance MCP server?"
    a: "A Binance MCP server connects AI assistants to the Binance API through the Model Context Protocol. The assistant calls tools to read Binance Spot and USD-M Futures prices, order books, candles, trades and funding rates."
  - q: "How do I connect Claude to Binance?"
    a: "Build the read-only server in this guide with the Siebly binance SDK, then add its absolute path to Claude Desktop or Cursor, or run claude mcp add binance -- node /absolute/path/binance-mcp/binance-mcp-server.mts in Claude Code."
  - q: "Does a Binance MCP server need an API key?"
    a: "No. Public market data works without an API key. Balances, positions and open orders are optional and require an API key and secret with BINANCE_MCP_ENABLE_ACCOUNT set to true."
  - q: "Can the Binance MCP server place orders?"
    a: "No. The server in this guide is read-only. It can estimate how an order would fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Does the Binance MCP server support Futures and demo trading?"
    a: "Yes. Tools use Spot by default, and most accept market set to usdm for USD-M Futures. Start the server with --demo-trading to use Binance Demo Trading for both products. COIN-M Futures and Margin accounts are not included."
  - q: "Which Binance symbols should I use?"
    a: "Use the full pair, such as BTCUSDT or ETHUSDT. The server also accepts forms such as btc/usdt and converts them to BTCUSDT."
---

# Binance MCP server for Claude, Cursor and other AI agents {#binance-mcp-server}

A **Binance MCP server** gives an AI assistant live access to the [Binance API](https://docs.siebly.com/binance/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Binance SDK](https://siebly.io/sdk/binance/javascript). The assistant can list trading pairs, read order books and candles, inspect Futures funding and estimate order fills without an API key. You can optionally let it read your Spot and Futures balances, positions and open orders.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Binance Spot and Binance USD-M Futures, including Binance Demo Trading and private account data.

## Build the Binance MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir binance-mcp
cd binance-mcp
npm init -y
npm pkg set type=module
npm install binance '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `binance-mcp-server.mts` and preview it:

```sh
node binance-mcp-server.mts --preview
node binance-mcp-server.mts --preview --demo-trading
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTCUSDT order book and ETHUSDT candles, and retrieves BTCUSDT Futures data. Preview always reads public data only, even if you have enabled account tools.

## Connect the Binance MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `binance` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "binance": {
      "command": "node",
      "args": ["/absolute/path/binance-mcp/binance-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add binance -- node /absolute/path/binance-mcp/binance-mcp-server.mts
codex mcp add binance -- node /absolute/path/binance-mcp/binance-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "binance": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/binance-mcp/binance-mcp-server.mts"]
    }
  }
}
```

## Binance MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_binance_markets` | `getExchangeInfo()`, `get24hrChangeStatistics()` | Active markets for one quote asset, sorted by 24-hour quote volume |
| `get_binance_snapshot` | `getOrderBook()`, `get24hrChangeStatistics()` | Last price, 24-hour statistics, best bid and ask, spread in basis points and order book depth |
| `get_binance_symbol_rules` | `getExchangeInfo()` | Price tick size, quantity step, minimum quantity and minimum order value |
| `get_binance_candles` | `getKlines()` | Up to 500 OHLCV candles, optional time range and a summary of closed candles |
| `get_binance_trades` | `getRecentTrades()` | Recent public trades, with buyer-initiated and seller-initiated volume |
| `get_binance_futures_data` | `getMarkPrice()`, `getOpenInterest()` | USD-M mark price, index price, funding rate and open interest |
| `compare_binance_spot_futures` | `getSymbolPriceTicker()` | Difference between Spot and USD-M Futures prices in basis points |
| `estimate_binance_order_fill` | `getOrderBook()` | Estimated average price and slippage against the top 50 order book levels |
| `get_binance_balances` (optional) | `getAccountInformation()`, `getAccountInformationV3()` | Non-zero Spot or USD-M Futures balances |
| `get_binance_positions` (optional) | `getPositionsV3()` | Open USD-M Futures positions |
| `get_binance_open_orders` (optional) | `getOpenOrders()`, `getAllOpenOrders()` | Open orders for one pair |

Try asking your assistant:

- Which Binance Spot pairs quoted in USDC have the highest 24-hour volume?
- Show the ETHUSDT four-hour candles and tell me the range of the closed candles.
- Compare BTCUSDT on Binance Spot and USD-M Futures and show the current funding rate.
- How much would selling 0.5 ETH move the price against the current order book?

## Binance Spot and Futures symbols for AI agents {#symbols}

| Market value | Product | SDK client | Example symbol |
| --- | --- | --- | --- |
| `spot` (default) | Binance Spot | `MainClient` | `BTCUSDT` |
| `usdm` | Binance USD-M Futures | `USDMClient` | `BTCUSDT` |

The server converts inputs such as `btc/usdt` to `BTCUSDT` and checks that the pair exists in the selected market. The listing tool defaults to USDT because volume measured in different quote assets cannot be compared directly. See the [Binance trading pairs guide](/guides/binance-trading-pairs-api).

Every response names its environment. The Spot and Futures comparison uses two separate requests, so the prices may have slightly different timestamps. It refuses to compare pairs whose base or quote assets differ. Futures-only tools do not expose COIN-M contracts.

The candle summary excludes the candle that is still open. Its volume-weighted average price divides the sum of quote-asset volumes by the sum of base-asset volumes. Order fill estimates use a snapshot of the order book and exclude trading charges; the actual fill can differ by the time an order reaches the exchange.

## Read Binance account balances with an MCP server {#account}

Account tools are disabled by default. Even if `BINANCE_API_KEY` and `BINANCE_API_SECRET` are present in the environment, the server ignores them unless `BINANCE_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated key for the assistant. Enable reading only, leave trading and withdrawals disabled, and apply a strict IP whitelist. Set the following environment variables in the local client configuration or start the client from a shell that contains them:

```json
{
  "mcpServers": {
    "binance-demo": {
      "command": "node",
      "args": [
        "/absolute/path/binance-mcp/binance-mcp-server.mts",
        "--demo-trading"
      ],
      "env": {
        "BINANCE_MCP_ENABLE_ACCOUNT": "true",
        "BINANCE_API_KEY": "YOUR_DEMO_API_KEY",
        "BINANCE_API_SECRET": "YOUR_DEMO_API_SECRET"
      }
    }
  }
}
```

Keep configuration files containing credentials on your computer and out of version control. Do not paste credentials into a conversation with the assistant. For Claude Code, load the variables in your shell and pass the environment variable names, or use a private local configuration.

Spot balances are divided into free and locked amounts. The server returns only selected account fields and omits identifiers such as the account user ID. The open orders tool requires a symbol, which keeps the Binance API request weight lower than requesting every open order. It returns at most 50 orders and reports the total count. Account responses are never cached.

## Use the Binance MCP server with Demo Trading {#demo-trading}

Add `--demo-trading` to the server arguments, or set `BINANCE_ENVIRONMENT` to `demo`. The command-line argument takes precedence. Both Spot and USD-M Futures then use the SDK's `demoTrading: true` setting.

The environment is fixed when the server starts, and the assistant cannot change it through a tool call. If Binance refuses a request, the server returns an error instead of switching environments. Use credentials created for the same environment: mainnet keys do not work with Demo Trading. Binance Demo Trading differs from Spot Testnet; see [Binance testing environments](/guides/testing-environments).

## Add Binance resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `binance://market/{market}/{symbol}` | A snapshot such as `binance://market/spot/BTCUSDT` or `binance://market/usdm/ETHUSDT` |
| Prompt | `binance_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Binance API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds and market definitions for five minutes. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createBinanceMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. The response's `respondedAt` field is the time the server assembled the response. For continuous updates, use [Binance WebSocket streams](/guides/websockets). See also [Binance API rate limits](/guides/rate-limits).

## Security for Binance MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `BINANCE_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [Binance API key setup](/guides/api-key).

## Troubleshoot the Binance MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown symbol | Use `list_binance_markets` to find the pair. Spot and Futures do not list identical markets. |
| Account tools are missing | Set `BINANCE_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| API credentials rejected | Check reading permissions, the IP whitelist and whether the key belongs to mainnet or Demo Trading. See [Binance error -2015](/faq/why-does-binance-return-error-2015). |
| Request refused from the current network | Binance can restrict API access for some networks. Check whether the Binance API is available to your application. |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Binance MCP server questions {#faq}

### What is a Binance MCP server?

A Binance MCP server connects AI assistants to the Binance API through the Model Context Protocol. The assistant calls tools to read Binance Spot and USD-M Futures prices, order books, candles, trades and funding rates.

### How do I connect Claude to Binance?

Build the read-only server in this guide with the Siebly binance SDK, then add its absolute path to Claude Desktop or Cursor, or run claude mcp add binance -- node /absolute/path/binance-mcp/binance-mcp-server.mts in Claude Code.

### Does a Binance MCP server need an API key?

No. Public market data works without an API key. Balances, positions and open orders are optional and require an API key and secret with BINANCE_MCP_ENABLE_ACCOUNT set to true.

### Can the Binance MCP server place orders?

No. The server in this guide is read-only. It can estimate how an order would fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Does the Binance MCP server support Futures and demo trading?

Yes. Tools use Spot by default, and most accept market set to usdm for USD-M Futures. Start the server with --demo-trading to use Binance Demo Trading for both products. COIN-M Futures and Margin accounts are not included.

### Which Binance symbols should I use?

Use the full pair, such as BTCUSDT or ETHUSDT. The server also accepts forms such as btc/usdt and converts them to BTCUSDT.

## Complete Binance MCP server program {#complete-program}

<<< @/../examples/binance-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), the [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related Binance API guides {#related}

- [Binance API in Node.js and TypeScript](/guides/binance-api-nodejs)
- [Binance price API](/guides/binance-price-api)
- [Binance order book API](/guides/binance-order-book-api)
- [Binance Futures API](/guides/futures-api)
- [Binance authentication](/guides/authentication)
