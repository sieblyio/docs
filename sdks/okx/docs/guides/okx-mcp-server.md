---
title: "OKX MCP server: connect Claude, Cursor and AI agents to OKX"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only OKX MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read OKX Spot, perpetual swaps, futures and options, with optional account balances, using the Siebly okx-api SDK."
faq:
  - q: "What is an OKX MCP server?"
    a: "An OKX MCP server connects AI assistants to the OKX API through the Model Context Protocol. The assistant calls tools to read OKX Spot, perpetual swap, futures and options prices, order books and candles."
  - q: "How do I connect Claude to OKX?"
    a: "Build the read-only server in this guide with the Siebly okx-api SDK, then add its absolute path to Claude Desktop or Cursor, or run claude mcp add okx -- node /absolute/path/okx-mcp/okx-mcp-server.mts in Claude Code."
  - q: "Does an OKX MCP server need an API key?"
    a: "No. Public market data works without an API key. Balances, positions and open orders are optional and require an API key, secret and passphrase with OKX_MCP_ENABLE_ACCOUNT set to true."
  - q: "Can the OKX MCP server place orders?"
    a: "No. The server in this guide is read-only. It can estimate how an order would fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Does the OKX MCP server support options and demo trading?"
    a: "Yes. The option chain tool returns expiries, strikes, implied volatility and Greeks. Start the server with --demo-trading to use OKX Demo Trading."
  - q: "Which OKX instrument IDs should I use?"
    a: "Use the full OKX instrument ID. Examples are BTC-USDT for Spot, BTC-USDT-SWAP for a perpetual swap, BTC-USD-270129 for expiry futures and BTC-USD-270122-60000-C for a call option. Use the listing tools to find instruments that are currently live."
---

# OKX MCP server for Claude, Cursor and other AI agents {#okx-mcp-server}

An **OKX MCP server** gives an AI assistant live access to the [OKX API](https://docs.siebly.com/okx/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly OKX TypeScript SDK](https://siebly.io/sdk/okx/javascript). Without an API key, the assistant can discover instruments, read order books and candles, check perpetual funding, inspect option chains and estimate order fills. You can optionally let it read your trading account balances, positions and open orders.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to OKX, including its contract units, options and Demo Trading.

## Build the OKX MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir okx-mcp
cd okx-mcp
npm init -y
npm pkg set type=module
npm install okx-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `okx-mcp-server.mts` and preview it:

```sh
node okx-mcp-server.mts --preview
node okx-mcp-server.mts --preview --demo-trading
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTC-USDT order book and ETH-USDT candles, and retrieves perpetual and options data. Preview always reads public data only, even if you have enabled account tools.

## Connect the OKX MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `okx` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "okx": {
      "command": "node",
      "args": ["/absolute/path/okx-mcp/okx-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add okx -- node /absolute/path/okx-mcp/okx-mcp-server.mts
codex mcp add okx -- node /absolute/path/okx-mcp/okx-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "okx": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/okx-mcp/okx-mcp-server.mts"]
    }
  }
}
```

## OKX MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_okx_instruments` | `getInstruments()`, `getTickers()` | Live Spot pairs, perpetual swaps or expiry futures, sorted by name or 24-hour change |
| `get_okx_snapshot` | `getTicker()`, `getOrderBook()` | Last price, 24-hour statistics, order book, spread in basis points and imbalance |
| `get_okx_instrument` | `getInstruments()` | Tick size, lot size, minimum size, contract value, settlement currency and expiry |
| `get_okx_candles` | `getCandles()`, `getHistoricCandles()` | Up to 500 candles, an optional end time and a summary of closed candles |
| `get_okx_trades` | `getTrades()` | Recent public trades, with buyer-initiated and seller-initiated volume |
| `get_okx_derivatives_data` | `getMarkPrice()`, `getIndexTickers()`, `getOpenInterest()`, `getFundingRate()`, `getFundingRateHistory()` | Mark and index prices, open interest and perpetual funding |
| `compare_okx_prices` | `getTicker()`, `getIndexTickers()` | Difference between a derivative and its Spot pair or index, in basis points |
| `get_okx_option_chain` | `getInstruments()`, `getOptionMarketData()`, `getTickers()` | Option expiries, strikes, prices, implied volatility and Greeks |
| `estimate_okx_order_fill` | `getOrderBook()` | Estimated average price and slippage for Spot, linear contracts and inverse contracts |
| `get_okx_balances` (optional) | `getBalance()` | Non-zero trading account balances |
| `get_okx_positions` (optional) | `getPositions()` | Open positions |
| `get_okx_open_orders` (optional) | `getOrderList()` | Open orders for one product, optionally filtered by instrument |

Try asking your assistant:

- Which OKX Spot pairs quoted in USDC had the largest 24-hour price increase?
- Show the ETH-USDT four-hour candles and tell me the range of the closed candles.
- Compare BTC-USDT Spot and the BTC-USDT perpetual swap, and show the current funding rate.
- Show the BTC options for the nearest expiry with strikes closest to the forward price.

## OKX instrument IDs and contract units {#instruments}

| `product` value | Product | Example instrument ID |
| --- | --- | --- |
| `SPOT` (default) | Spot | `BTC-USDT` |
| `SWAP` | Perpetual swaps | `BTC-USDT-SWAP` |
| `FUTURES` | Expiry futures | `BTC-USD-270129` |
| `OPTION` | Options | `BTC-USD-270122-60000-C` |

The server converts inputs such as `btc/usdt` to `BTC-USDT` and checks that the instrument exists for the selected product. Expiry futures and options change as contracts expire, so discover them when you need them. See the [OKX trading pairs guide](/guides/okx-trading-pairs-api).

Spot quantities are in the base currency. Derivatives order books, trades and orders use contracts. The instrument tool returns the contract value and multiplier, which the fill estimate uses:

- For a linear contract, multiplying the number of contracts by the contract value and multiplier gives the base currency amount.
- For an inverse contract, the same multiplication gives the quote currency amount. The fill estimate converts this to the base currency at each price level.

Every response names its environment. Price comparisons combine separate requests and return the difference between their timestamps. A Spot comparison requires the same base and quote currencies as the derivative's underlying index; otherwise, compare with the index.

The candle summary excludes the candle that is still open. Fill estimates use a snapshot of the order book and exclude trading charges; the actual fill can differ by the time an order reaches the exchange.

## Read OKX account balances with an MCP server {#account}

Account tools are disabled by default. Even if OKX credentials are present in the environment, the server ignores them unless `OKX_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated key for the assistant. Enable reading only, leave trading and withdrawals disabled, and apply a strict IP whitelist. Set the following environment variables in the local client configuration or start the client from a shell that contains them:

```json
{
  "mcpServers": {
    "okx-demo": {
      "command": "node",
      "args": [
        "/absolute/path/okx-mcp/okx-mcp-server.mts",
        "--demo-trading"
      ],
      "env": {
        "OKX_MCP_ENABLE_ACCOUNT": "true",
        "OKX_DEMO_API_KEY": "YOUR_DEMO_API_KEY",
        "OKX_DEMO_API_SECRET": "YOUR_DEMO_API_SECRET",
        "OKX_DEMO_API_PASSPHRASE": "YOUR_DEMO_API_PASSPHRASE"
      }
    }
  }
}
```

Mainnet uses `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE`. Demo Trading uses the separate `OKX_DEMO_API_KEY`, `OKX_DEMO_API_SECRET` and `OKX_DEMO_API_PASSPHRASE` variables.

Keep configuration files containing credentials on your computer and out of version control. Do not paste credentials into a conversation with the assistant. For Claude Code, load the variables in your shell and pass the environment variable names, or use a private local configuration.

The server reads the OKX trading account, not the funding account. It returns selected account fields and omits zero balances and closed positions. The open orders tool reads standard orders for one product and returns at most 100 orders; it does not list algorithmic orders. Account responses are never cached.

## Use the OKX MCP server with Demo Trading {#demo-trading}

Add `--demo-trading` to the server arguments, or set `OKX_ENVIRONMENT` to `demo`. The command-line argument takes precedence. Public and private clients then use the SDK's `demoTrading: true` setting.

The environment is fixed when the server starts, and the assistant cannot change it through a tool call. If OKX refuses a request, the server returns an error instead of switching environments. Use credentials created for the same environment: mainnet keys do not work with Demo Trading. See [OKX testing environments](/guides/testing-environments).

## Add OKX resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `okx://market/{product}/{instId}` | A snapshot such as `okx://market/SWAP/BTC-USDT-SWAP` |
| Prompt | `okx_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated OKX API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds and instrument definitions for five minutes. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createOkxMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. The response's `respondedAt` field is the time the server assembled the response. For continuous updates, use [OKX WebSocket API streams](/guides/websocket-api).

## Security for OKX MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `OKX_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [OKX authentication](/guides/authentication).

## Troubleshoot the OKX MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown instrument | Use `list_okx_instruments` to find the instrument and pass the matching `product`. For options, use `get_okx_option_chain`. Expired contracts are no longer listed as live. |
| No matching Spot pair | Compare the derivative with its index by setting `reference` to `index` in `compare_okx_prices`. |
| Account tools are missing | Set `OKX_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| API credentials rejected | Check reading permissions, the passphrase, the IP whitelist and whether the key belongs to mainnet or Demo Trading. See [OKX API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## OKX MCP server questions {#faq}

### What is an OKX MCP server?

An OKX MCP server connects AI assistants to the OKX API through the Model Context Protocol. The assistant calls tools to read OKX Spot, perpetual swap, futures and options prices, order books and candles.

### How do I connect Claude to OKX?

Build the read-only server in this guide with the Siebly okx-api SDK, then add its absolute path to Claude Desktop or Cursor, or run claude mcp add okx -- node /absolute/path/okx-mcp/okx-mcp-server.mts in Claude Code.

### Does an OKX MCP server need an API key?

No. Public market data works without an API key. Balances, positions and open orders are optional and require an API key, secret and passphrase with OKX_MCP_ENABLE_ACCOUNT set to true.

### Can the OKX MCP server place orders?

No. The server in this guide is read-only. It can estimate how an order would fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Does the OKX MCP server support options and demo trading?

Yes. The option chain tool returns expiries, strikes, implied volatility and Greeks. Start the server with --demo-trading to use OKX Demo Trading.

### Which OKX instrument IDs should I use?

Use the full OKX instrument ID. Examples are BTC-USDT for Spot, BTC-USDT-SWAP for a perpetual swap, BTC-USD-270129 for expiry futures and BTC-USD-270122-60000-C for a call option. Use the listing tools to find instruments that are currently live.

## Complete OKX MCP server program {#complete-program}

<<< @/../examples/okx-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related OKX API guides {#related}

- [OKX API in Node.js and TypeScript](/guides/okx-api-nodejs)
- [OKX price API](/guides/okx-price-api)
- [OKX order book API](/guides/okx-order-book-api)
- [OKX futures API](/guides/okx-futures-api)
- [OKX options API](/guides/okx-options-api)
- [OKX authentication](/guides/authentication)
