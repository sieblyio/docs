---
title: "Coinbase MCP server: connect Claude, Cursor and AI agents to Coinbase"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Coinbase MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Coinbase Advanced Trade Spot and futures, convert currencies and optionally read account data with the Siebly coinbase-api SDK."
faq:
  - q: "What is a Coinbase MCP server?"
    a: "An AI assistant uses a Coinbase MCP server to read Coinbase APIs through the Model Context Protocol. Its tools return Advanced Trade Spot and futures prices, order books, candles and trades, and convert amounts between currencies."
  - q: "How do I connect Claude to Coinbase?"
    a: "Build the read-only server in this guide with the Siebly coinbase-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add coinbase -- node /absolute/path/coinbase-mcp/coinbase-mcp-server.mts in Claude Code."
  - q: "Does a Coinbase MCP server need an API key?"
    a: "No. Public market data and currency conversions work without an API key. Optional account tools require a dedicated Coinbase Developer Platform (CDP) API key with View permission only. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the Coinbase MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, convert funds, transfer funds or make withdrawals."
  - q: "Which Coinbase API key does the MCP server use?"
    a: "Account tools use a Coinbase Developer Platform ECDSA API key for Advanced Trade, with minimum permissions and a strict IP whitelist. Coinbase Exchange API keys and passphrases are different credentials and are not used by this server."
  - q: "Why do BTC-USD and BTC-USDC show the same data?"
    a: "Coinbase lists BTC-USDC as an alias of BTC-USD, and the two products share an order book. The server reports this relationship so that the assistant does not count the same volume twice."
---

# Coinbase MCP server for Claude, Cursor and other AI agents {#coinbase-mcp-server}

A **Coinbase MCP server** gives an AI assistant live access to the [Coinbase API](https://docs.siebly.com/coinbase/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Coinbase TypeScript SDK](https://siebly.io/sdk/coinbase/javascript). Without an API key, the assistant can discover Advanced Trade Spot and futures markets, read order books and candles, compare prices across currencies and estimate order fills. You can optionally let it read your Coinbase account.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Coinbase, including products that share an order book, futures contract sizes, Coinbase App reference prices and Coinbase Developer Platform (CDP) credentials.

## Build the Coinbase MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir coinbase-mcp
cd coinbase-mcp
npm init -y
npm pkg set type=module
npm install coinbase-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `coinbase-mcp-server.mts` and preview it:

```sh
node coinbase-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTC-USD order book and ETH-EUR candles, compares BTC markets and converts BTC to GBP. Preview always reads public data only, even if you have enabled account tools.

## Connect the Coinbase MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `coinbase` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "coinbase": {
      "command": "node",
      "args": ["/absolute/path/coinbase-mcp/coinbase-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add coinbase -- node /absolute/path/coinbase-mcp/coinbase-mcp-server.mts
codex mcp add coinbase -- node /absolute/path/coinbase-mcp/coinbase-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "coinbase": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/coinbase-mcp/coinbase-mcp-server.mts"]
    }
  }
}
```

## Coinbase MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_coinbase_markets` | `getPublicProducts()` | Active Spot pairs or futures, filtered by asset or quote currency and sorted by 24-hour volume, 24-hour change or product ID |
| `get_coinbase_snapshot` | `getPublicProduct()`, `getPublicProductBook()` | Price, trading rules, order book, spread and imbalance; for futures, also funding, open interest and trading session |
| `get_coinbase_candles` | `getPublicProduct()`, `getPublicProductCandles()` | Up to 300 candles, a summary of closed candles and missing intervals |
| `get_coinbase_trades` | `getPublicProduct()`, `getPublicMarketTrades()` | Recent public trades, with buyer-initiated and seller-initiated volume |
| `compare_coinbase_markets` | `getPublicProducts()`, `CBAppClient.getExchangeRates()` | Spot and futures prices for one asset, converted to a common currency |
| `convert_coinbase_currency` | `CBAppClient.getSpotPrice()` | Current or historical reference conversion between two currencies |
| `estimate_coinbase_order_fill` | `getPublicProduct()`, `getPublicProductBook()` | Estimated average price and slippage without placing an order |
| `get_coinbase_balances` (optional) | `getAccounts()` | Available and held balances, one page at a time |
| `get_coinbase_portfolios` (optional) | `getPortfolios()`, `getPortfolioBreakdown()` | List of portfolios or the breakdown of one portfolio |
| `get_coinbase_futures_positions` (optional) | `getFuturesPositions()` | Open Coinbase Financial Markets futures positions |
| `get_coinbase_orders` (optional) | `getOrders()` | Open, filled or cancelled orders, one page at a time |
| `get_coinbase_fills` (optional) | `getFills()` | Account trade history, one page at a time |

Methods without a client name belong to `CBAdvancedTradeClient`. Each optional account tool also calls `getApiKeyPermissions()`.

Try asking your assistant:

- Which active Coinbase Spot pairs quoted in EUR had the largest 24-hour price increase?
- Compare the price of ETH on Coinbase across Spot currencies and futures.
- What was the Coinbase reference price of one bitcoin in GBP on 1 January 2026?
- How much slippage would a market buy of 0.5 BTC on BTC-USD have against the current order book?

## Coinbase product IDs, shared order books and units {#products}

| Market | Product ID examples | Quantity unit |
| --- | --- | --- |
| Spot | `BTC-USD`, `BTC-EUR`, `ETH-GBP`, `BTC-USDC` | Base currency, such as BTC or ETH |
| Futures | Use `list_coinbase_markets` with `productType` set to `FUTURE` | Contracts |

The server converts inputs such as `btc/usd` to `BTC-USD`. Discover futures when you need them, because contracts expire. See the [Coinbase trading pairs guide](/guides/coinbase-trading-pairs-api).

Some Coinbase products share an order book. For example, `BTC-USDC` is an alias of `BTC-USD`. The result identifies the original product in `sharedBookWith`, and the original product lists its aliases in `sharedBookAliases`. `list_coinbase_markets` hides aliases by default. It includes matching aliases when you filter by a quote currency other than USD, such as USDC, or when you set `includeSharedBookAliases` to `true`. Do not add together the volumes of an original product and its aliases.

When sorting markets by volume, the server groups them by quote currency, with USD first unless you choose another currency. It does not compare turnover denominated in different currencies.

The comparison tool converts prices using Coinbase App exchange rates. These are reference rates, and the individual market prices are separate snapshots, so a small difference does not necessarily represent an achievable trading price. The conversion tool only calculates a value; it does not exchange any funds.

Futures quantities are in contracts. A fill estimate multiplies the number of contracts by the contract size and price. Spot fill estimates multiply the quantity by the price. Both use the top 100 order book levels on one side and exclude trading charges; the actual fill can differ by the time an order reaches the exchange.

Coinbase public trades report the maker's side. The trades tool returns this as `makerSide` and the opposite side as `takerSide`. Funding rates are ratios: a funding rate of `0.0001` means 0.01%. Changes over 24 hours are percentages. Not every Coinbase market is available in every region.

## Read historical Coinbase candles through MCP {#candles}

`get_coinbase_candles` supports intervals of one, five, 15 and 30 minutes, one, two, four and six hours, and one day. It returns candles oldest first with UTC timestamps. The default call includes the current open candle, which the summary excludes.

Coinbase can omit intervals in which no trades occurred. The tool lists these in `missingIntervals` without inventing candles. To read earlier data, pass the returned `nextBefore` value as `before`. For longer downloads into a database, see the [Coinbase historical data API guide](/guides/coinbase-historical-data-api).

## Read Coinbase account balances with an MCP server {#account}

Account tools are disabled by default. Even if Coinbase credentials are present in the environment, the server ignores them unless `COINBASE_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated ECDSA API key in Coinbase Developer Platform for the assistant. Enable only **View**, leave **Trade** and **Transfer** disabled, and apply a strict IP whitelist. Use the downloaded CDP JSON file containing `name` and `privateKey`, and restrict its file permissions, for example with `chmod 600 /absolute/path/cdp_api_key.json` on Linux or macOS.

```json
{
  "mcpServers": {
    "coinbase-account": {
      "command": "node",
      "args": ["/absolute/path/coinbase-mcp/coinbase-mcp-server.mts"],
      "env": {
        "COINBASE_MCP_ENABLE_ACCOUNT": "true",
        "COINBASE_CDP_API_KEY_FILE": "/absolute/path/cdp_api_key.json"
      }
    }
  }
}
```

Alternatively, set `COINBASE_API_KEY` to the CDP key name and `COINBASE_API_SECRET` to its private key, preserving the PEM header, footer and newlines. Use only one of these methods. Whichever method you use, grant the key minimum permissions and apply a strict IP whitelist.

Before every account read, the server checks the key with `getApiKeyPermissions()`. It refuses to return account data unless the key can view the account and has both trading and transfers disabled. Public market tools always use separate clients without credentials.

Keep credential files outside the project and out of version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings.

If a balance, order or fill response contains `nextCursor`, pass that value as `cursor` to read the next page. A balance page can be empty after zero balances are removed while still having another page. To read a portfolio, first call `get_coinbase_portfolios` without arguments, then pass a returned `portfolioId`. Account data is never cached.

This server reads live Coinbase production data. For testing the connection without exposing your account, use `--preview`. See [Coinbase sandboxes](/guides/testing-environments) for the separate Coinbase testing services.

## Add Coinbase resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `coinbase://market/{productId}` | A snapshot such as `coinbase://market/BTC-USD` |
| Prompt | `coinbase_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Coinbase API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createCoinbaseMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [Coinbase WebSocket streams](/guides/websockets).

## Security for Coinbase MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable trading and transfers. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `COINBASE_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [Coinbase authentication](/guides/authentication).

## Troubleshoot the Coinbase MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. Coinbase tracing is enabled by `CBTRACE`; leave that variable unset. |
| Unknown product | Use `list_coinbase_markets` to find the product ID. Coinbase IDs separate the currencies with a hyphen, as in `BTC-USD`. |
| A USDC pair is missing from a list | Set `quoteCurrency` to `USDC` or set `includeSharedBookAliases` to `true`. |
| Account tools are missing | Set `COINBASE_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| API credentials rejected | Use a dedicated CDP ECDSA key with View permission only, grant minimum permissions and apply a strict IP whitelist that includes your current IP address. Check the private key format and system clock. See [Coinbase API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Coinbase MCP server questions {#faq}

### What is a Coinbase MCP server?

An AI assistant uses a Coinbase MCP server to read Coinbase APIs through the Model Context Protocol. Its tools return Advanced Trade Spot and futures prices, order books, candles and trades, and convert amounts between currencies.

### How do I connect Claude to Coinbase?

Build the read-only server in this guide with the Siebly coinbase-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add coinbase -- node /absolute/path/coinbase-mcp/coinbase-mcp-server.mts in Claude Code.

### Does a Coinbase MCP server need an API key?

No. Public market data and currency conversions work without an API key. Optional account tools require a dedicated Coinbase Developer Platform (CDP) API key with View permission only. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the Coinbase MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, convert funds, transfer funds or make withdrawals.

### Which Coinbase API key does the MCP server use?

Account tools use a Coinbase Developer Platform ECDSA API key for Advanced Trade, with minimum permissions and a strict IP whitelist. Coinbase Exchange API keys and passphrases are different credentials and are not used by this server.

### Why do BTC-USD and BTC-USDC show the same data?

Coinbase lists BTC-USDC as an alias of BTC-USD, and the two products share an order book. The server reports this relationship so that the assistant does not count the same volume twice.

## Complete Coinbase MCP server program {#complete-program}

<<< @/../examples/coinbase-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related Coinbase API guides {#related}

- [Coinbase API in Node.js and TypeScript](/guides/coinbase-api-nodejs)
- [Coinbase price API](/guides/coinbase-price-api)
- [Coinbase order book API](/guides/coinbase-order-book-api)
- [Coinbase futures API](/guides/coinbase-futures-api)
- [Coinbase authentication](/guides/authentication)
