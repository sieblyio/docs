---
title: "Bybit MCP server: connect Claude, Cursor and AI agents to Bybit"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Bybit MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Bybit V5 Spot, perpetuals, futures and options, with optional Unified Trading Account data, using the Siebly bybit-api SDK."
faq:
  - q: "What is a Bybit MCP server?"
    a: "An AI assistant uses a Bybit MCP server to read the Bybit V5 API through the Model Context Protocol. Its tools return Bybit Spot, perpetual, futures and options prices, order books, candles and derivatives data."
  - q: "How do I connect Claude to Bybit?"
    a: "Build the read-only server in this guide with the Siebly bybit-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add bybit -- node /absolute/path/bybit-mcp/bybit-mcp-server.mts in Claude Code."
  - q: "Does a Bybit MCP server need an API key?"
    a: "No. Public market data works without an API key. Unified Trading Account balances, positions and open orders are optional and require an API key and secret with BYBIT_MCP_ENABLE_ACCOUNT set to true."
  - q: "Can the Bybit MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Does the Bybit MCP server support Testnet and Demo Trading?"
    a: "Yes. Start it with --testnet for Bybit Testnet or --demo-trading for Bybit Demo Trading. Each environment uses separate API credentials."
  - q: "How do I distinguish Bybit Spot and futures with the same symbol?"
    a: "Set the category. BTCUSDT exists in both spot and linear markets. The linear and inverse categories include both perpetual contracts and expiry futures."
---

# Bybit MCP server for Claude, Cursor and other AI agents {#bybit-mcp-server}

A **Bybit MCP server** gives an AI assistant live access to the [Bybit API](https://docs.siebly.com/bybit/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Bybit TypeScript SDK](https://siebly.io/sdk/bybit/javascript). Without an API key, the assistant can discover markets, read order books and candles, check funding and open interest, inspect options and estimate order fills. You can optionally let it read your Unified Trading Account.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Bybit V5, including the difference between linear and inverse contracts, and between Testnet and Demo Trading.

## Build the Bybit MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir bybit-mcp
cd bybit-mcp
npm init -y
npm pkg set type=module
npm install bybit-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `bybit-mcp-server.mts` and preview it:

```sh
node bybit-mcp-server.mts --preview
node bybit-mcp-server.mts --preview --testnet
node bybit-mcp-server.mts --preview --demo-trading
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTCUSD inverse order book and ETHUSDT candles, and retrieves perpetual and options data. Preview always reads public data only, even if you have enabled account tools.

## Connect the Bybit MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `bybit` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "bybit": {
      "command": "node",
      "args": ["/absolute/path/bybit-mcp/bybit-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add bybit -- node /absolute/path/bybit-mcp/bybit-mcp-server.mts
codex mcp add bybit -- node /absolute/path/bybit-mcp/bybit-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "bybit": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/bybit-mcp/bybit-mcp-server.mts"]
    }
  }
}
```

## Bybit MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_bybit_markets` | `getInstrumentsInfo()`, `getTickers()` | Live Spot pairs, perpetuals or expiry futures, sorted by 24-hour turnover, 24-hour change or symbol |
| `get_bybit_snapshot` | `getInstrumentsInfo()`, `getTickers()`, `getOrderbook()` | Price, 24-hour statistics, trading rules, order book, spread and imbalance |
| `get_bybit_candles` | `getKline()`, `getMarkPriceKline()`, `getIndexPriceKline()` | Up to 1000 traded-price, mark-price or index-price candles and a summary of closed candles |
| `get_bybit_trades` | `getPublicTradingHistory()` | Recent public trades, with buyer-initiated and seller-initiated volume |
| `get_bybit_derivatives_data` | `getTickers()`, `getFundingRateHistory()`, `getOpenInterest()`, `getLongShortRatio()` | Funding, futures basis, open interest history and long/short account ratios |
| `compare_bybit_markets` | `getInstrumentsInfo()`, `getTickers()` | Spot, linear and inverse markets for one asset, with price differences in basis points |
| `list_bybit_option_assets` | `getOptionBaseCoins()` | Underlying assets and settlement currencies for options |
| `get_bybit_option_chain` | `getInstrumentsInfo()`, `getTickers()` | Calls and puts by strike, implied volatility, Greeks and open interest |
| `estimate_bybit_order_fill` | `getOrderbook()` | Estimated average price and slippage without placing an order |
| `get_bybit_balances` (optional) | `getWalletBalance()` | Unified Trading Account equity, margin and non-zero coin balances |
| `get_bybit_positions` (optional) | `getPositionInfo()` | Open linear, inverse or options positions, one page at a time |
| `get_bybit_open_orders` (optional) | `getActiveOrders()` | Open orders for one category, one page at a time |

Try asking your assistant:

- Which Bybit Spot pairs quoted in USDC had the largest 24-hour price increase?
- Compare BTC Spot, perpetual contracts and expiry futures on Bybit.
- Show the last ten funding rates and the open interest history for the BTCUSD inverse perpetual.
- Show the ETH options for the nearest expiry with strikes closest to the underlying price.

## Bybit categories, symbols and quantity units {#categories}

| `category` value | Markets | Example symbols | Default symbol |
| --- | --- | --- | --- |
| `spot` (default) | Spot | `BTCUSDT`, `ETHUSDC` | `BTCUSDT` |
| `linear` | Perpetuals and expiry futures, usually settled in USDT or USDC | `BTCUSDT`, `BTCPERP`, `BTCUSDT-26MAR27` | `BTCUSDT` |
| `inverse` | Perpetuals and expiry futures settled in the base currency | `BTCUSD`, `BTCUSDH27` | `BTCUSD` |
| `option` | Call and put options | A symbol returned by `get_bybit_option_chain` | None |

Always specify the category because Spot and linear markets can share a symbol. The server converts inputs such as `btc/usdt` to `BTCUSDT`. Expiry futures and options change as contracts expire, so discover them when you need them. See the [Bybit trading pairs guide](/guides/bybit-trading-pairs-api).

Spot quantities and linear contract quantities are in the base currency. Inverse contract quantities are usually in USD. The fill estimate converts inverse quantities to the base currency at each price level:

- For Spot, linear contracts and options, the quote currency amount is the quantity multiplied by the price.
- For inverse contracts, the quote currency amount is the quantity itself, and the base currency amount is the quantity divided by the price.

Every response names its environment. Its `respondedAt` field is the time the server assembled the response. Market prices are not converted between quote currencies in comparisons; differences between USD, USDT and USDC prices therefore also include any difference between those currencies.

Funding rates and option implied volatilities are returned as ratios: a funding rate of `0.0001` means 0.01%. Changes over 24 hours are returned as percentages. Open interest is returned as reported by Bybit; some responses include a separate `singleOpenInterest` value.

The candle summary excludes the candle that is still open. For options, the candle tool returns mark-price candles. Fill estimates use the top 25 order book levels on one side and exclude trading charges; the actual fill can differ by the time an order reaches the exchange.

## Read Bybit account balances with an MCP server {#account}

Account tools are disabled by default. Even if Bybit credentials are present in the environment, the server ignores them unless `BYBIT_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated key for the assistant. Choose Read-Only access, grant only the permissions needed to read the account, leave trading and withdrawals disabled, and apply a strict IP whitelist. Set the following environment variables in the local client configuration or start the client from a shell that contains them:

```json
{
  "mcpServers": {
    "bybit-testnet": {
      "command": "node",
      "args": [
        "/absolute/path/bybit-mcp/bybit-mcp-server.mts",
        "--testnet"
      ],
      "env": {
        "BYBIT_MCP_ENABLE_ACCOUNT": "true",
        "BYBIT_TESTNET_API_KEY": "YOUR_TESTNET_API_KEY",
        "BYBIT_TESTNET_API_SECRET": "YOUR_TESTNET_API_SECRET"
      }
    }
  }
}
```

| Environment | API key | API secret |
| --- | --- | --- |
| Mainnet | `BYBIT_API_KEY` | `BYBIT_API_SECRET` |
| Testnet | `BYBIT_TESTNET_API_KEY` | `BYBIT_TESTNET_API_SECRET` |
| Demo Trading | `BYBIT_DEMO_API_KEY` | `BYBIT_DEMO_API_SECRET` |

Keep configuration files containing credentials on your computer and out of version control. Do not paste credentials into a conversation with the assistant. For Claude Code, load the variables in your shell and pass the environment variable names, or use a private local configuration.

The server reads the Bybit Unified Trading Account, not the funding account. It returns selected account fields and omits zero balances and closed positions. When you request linear positions without a symbol, the server defaults to USDT settlement; set `settlementCurrency` to `USDC` to read USDC positions. If a positions or orders response contains `nextCursor`, pass that value as `cursor` to read the next page. Account responses are never cached.

## Use the Bybit MCP server with Testnet or Demo Trading {#environments}

| Launch setting | Environment | SDK configuration |
| --- | --- | --- |
| Default | Mainnet | `testnet: false`, `demoTrading: false` |
| `--testnet` or `BYBIT_ENVIRONMENT=testnet` | Testnet | `testnet: true`, `demoTrading: false` |
| `--demo-trading` or `BYBIT_ENVIRONMENT=demo` | Demo Trading | `testnet: false`, `demoTrading: true` |

Testnet is a separate service with its own market data. Demo Trading uses a demo account associated with your mainnet account. The command-line argument takes precedence over the environment variable, and the server refuses to start if you pass both arguments.

The environment is fixed when the server starts, and the assistant cannot change it through a tool call. If Bybit refuses a request, the server returns an error instead of switching environments. Use credentials created for the same environment, with minimum read-only permissions and a strict IP whitelist. See [Bybit testing environments](/guides/testing-environments).

## Add Bybit resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `bybit://market/{category}/{symbol}` | A snapshot such as `bybit://market/linear/BTCUSDT` |
| Prompt | `bybit_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Bybit API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds and instrument definitions for five minutes. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

The market listing tool follows Bybit's pagination for up to five pages. If more instruments remain, `catalogueComplete` is `false`. The option chain similarly reports `chainComplete`.

To disable caching when reusing the module, call `createBybitMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [Bybit WebSocket streams](/guides/websockets).

## Security for Bybit MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `BYBIT_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [Bybit authentication](/guides/authentication).

## Troubleshoot the Bybit MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown instrument | Use `list_bybit_markets` to find the symbol and pass the matching `category`. For options, use `get_bybit_option_chain`. Expired contracts are no longer listed as live. |
| No positions returned | For linear contracts, check both USDT and USDC settlement currencies. Follow `nextCursor` if there are more pages. |
| Account tools are missing | Set `BYBIT_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| API credentials rejected | Use a read-only key with minimum permissions and a strict IP whitelist. Check that the key belongs to the selected environment: mainnet, Testnet or Demo Trading. See [Bybit API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Bybit MCP server questions {#faq}

### What is a Bybit MCP server?

An AI assistant uses a Bybit MCP server to read the Bybit V5 API through the Model Context Protocol. Its tools return Bybit Spot, perpetual, futures and options prices, order books, candles and derivatives data.

### How do I connect Claude to Bybit?

Build the read-only server in this guide with the Siebly bybit-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add bybit -- node /absolute/path/bybit-mcp/bybit-mcp-server.mts in Claude Code.

### Does a Bybit MCP server need an API key?

No. Public market data works without an API key. Unified Trading Account balances, positions and open orders are optional and require an API key and secret with BYBIT_MCP_ENABLE_ACCOUNT set to true.

### Can the Bybit MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Does the Bybit MCP server support Testnet and Demo Trading?

Yes. Start it with --testnet for Bybit Testnet or --demo-trading for Bybit Demo Trading. Each environment uses separate API credentials.

### How do I distinguish Bybit Spot and futures with the same symbol?

Set the category. BTCUSDT exists in both spot and linear markets. The linear and inverse categories include both perpetual contracts and expiry futures.

## Complete Bybit MCP server program {#complete-program}

<<< @/../examples/bybit-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related Bybit API guides {#related}

- [Bybit API in Node.js and TypeScript](/guides/bybit-api-nodejs)
- [Bybit price API](/guides/bybit-price-api)
- [Bybit order book API](/guides/bybit-order-book-api)
- [Bybit futures API](/guides/bybit-futures-api)
- [Bybit options API](/guides/bybit-options-api)
- [Bybit authentication](/guides/authentication)
