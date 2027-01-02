---
title: "KuCoin MCP server: connect Claude, Cursor and AI agents to KuCoin"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only KuCoin MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read KuCoin Spot and futures data and optionally read balances, margin, positions and orders with the Siebly kucoin-api SDK."
faq:
  - q: "What is a KuCoin MCP server?"
    a: "An AI assistant uses a KuCoin MCP server to read KuCoin APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, coin networks and announcements."
  - q: "How do I connect Claude to KuCoin?"
    a: "Build the read-only server in this guide with the Siebly kucoin-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add kucoin -- node /absolute/path/kucoin-mcp/kucoin-mcp-server.mts in Claude Code."
  - q: "Does a KuCoin MCP server need an API key?"
    a: "No. Public market data, funding rates, coin networks and announcements work without an API key. Optional account tools require a dedicated KuCoin API key with only General permission, its secret and its passphrase. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the KuCoin MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Why does Bitcoin appear as XBT on KuCoin futures?"
    a: "KuCoin uses XBT for Bitcoin in its futures contracts, such as XBTUSDTM, and BTC in its Spot pairs, such as BTC-USDT. The server recognises both names and displays the asset as BTC."
  - q: "Does the KuCoin MCP server support testnet?"
    a: "No. The server reads live KuCoin data. The Siebly KuCoin SDK supports global, EU and AU routing, but it does not provide a testnet or demo trading setting."
---

# KuCoin MCP server for Claude, Cursor and other AI agents {#kucoin-mcp-server}

A **KuCoin MCP server** gives an AI assistant live access to the [KuCoin API](https://docs.siebly.com/kucoin/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly KuCoin TypeScript SDK](https://siebly.io/sdk/kucoin/javascript). Without an API key, the assistant can discover Spot and futures markets, read order books, candles, funding rates and announcements, and estimate order fills. You can optionally let it read your KuCoin Classic account, including funding, trading, margin and futures balances.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to KuCoin, including its different Bitcoin symbols on Spot and futures, linear and inverse contracts, and regional API routing.

## Build the KuCoin MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir kucoin-mcp
cd kucoin-mcp
npm init -y
npm pkg set type=module
npm install kucoin-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `kucoin-mcp-server.mts` and preview it:

```sh
node kucoin-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTC-USDT order book and ETHUSDTM futures candles, compares BTC markets and reads funding rates. Preview always reads public data only, even if you have enabled account tools.

## Connect the KuCoin MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `kucoin` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "kucoin": {
      "command": "node",
      "args": ["/absolute/path/kucoin-mcp/kucoin-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add kucoin -- node /absolute/path/kucoin-mcp/kucoin-mcp-server.mts
codex mcp add kucoin -- node /absolute/path/kucoin-mcp/kucoin-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "kucoin": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/kucoin-mcp/kucoin-mcp-server.mts"]
    }
  }
}
```

## KuCoin MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_kucoin_markets` | `SpotClient.getSymbols()`, `SpotClient.getTickers()`, `FuturesClient.getSymbols()` | Active Spot or futures markets, filtered by asset, quote currency or contract type and sorted by 24-hour turnover, 24-hour change or symbol |
| `get_kucoin_snapshot` | `getTicker()`, `getTickers()`, `getOrderBookLevel20()`, `getOrderBookLevel100()`, `FuturesClient.getSymbol()`, `FuturesClient.getPartOrderBookLevel2Depth20()`, `FuturesClient.getPartOrderBookLevel2Depth100()`, `SpotClient.getCallAuctionInfo()` | Price, trading rules, order book, spread and imbalance; for futures, also contract size, mark and index prices and open interest |
| `get_kucoin_candles` | `SpotClient.getKlines()`, `FuturesClient.getKlines()` | Up to 100 candles in a common format, a summary of closed candles and missing intervals |
| `get_kucoin_trades` | `SpotClient.getTradeHistories()`, `FuturesClient.getMarketTrades()` | Recent public trades with buy and sell totals |
| `get_kucoin_funding` | `FuturesClient.getFundingRate()`, `FuturesClient.getFundingRates()`, `FuturesClient.getSymbol()` | Current funding, next funding time, funding history and open interest |
| `compare_kucoin_markets` | `SpotClient.getSymbols()`, `SpotClient.getTickers()`, `FuturesClient.getSymbols()` | Spot and futures prices for one asset and the difference between each futures contract and the Spot pair with the same quote currency |
| `estimate_kucoin_order_fill` | `SpotClient.getOrderBookLevel100()`, `FuturesClient.getPartOrderBookLevel2Depth100()` | Estimated average price and slippage without placing an order |
| `get_kucoin_coin_networks` | `SpotClient.getCurrency()` | Networks for a coin, deposit and withdrawal availability, contract addresses and memo requirements |
| `get_kucoin_announcements` | `SpotClient.getAnnouncements()` | Recent announcements, filtered by type, such as new listings, delistings or futures announcements |
| `get_kucoin_balances` (optional) | `SpotClient.getBalances()`, `SpotClient.getMarginBalance()`, `SpotClient.getIsolatedMarginBalance()`, `FuturesClient.getBalance()` | Funding and trading balances, cross and isolated margin balances, or a futures balance |
| `get_kucoin_positions` (optional) | `FuturesClient.getPositions()` | Open futures positions |
| `get_kucoin_symbols_with_open_orders` (optional) | `SpotClient.getHFActiveSymbols()` | Spot markets with open orders |
| `get_kucoin_orders` (optional) | `SpotClient.getHFActiveOrdersPaginated()`, `SpotClient.getHFCompletedOrders()`, `FuturesClient.getOrders()` | Open orders or order history, one page at a time |
| `get_kucoin_fills` (optional) | `SpotClient.getHFFilledOrders()`, `FuturesClient.getFills()` | Account trade history, one page at a time |

Before each account read, the server checks key permissions with `SpotClient.getApikeyInfo()`.

Try asking your assistant:

- Which active KuCoin Spot pairs quoted in USDC had the largest 24-hour price increase?
- Compare the price of ETH on KuCoin across Spot and futures.
- What are the current funding rate and open interest for Bitcoin on KuCoin futures?
- Which networks can I use to deposit USDT to KuCoin, and which require a memo?
- How much slippage would a market buy of 0.5 BTC on KuCoin Spot have against the current order book?

## KuCoin categories, symbols and units {#products}

| Category | Bitcoin symbol | Order book quantity unit |
| --- | --- | --- |
| `SPOT` (default) | `BTC-USDT` | Base currency, such as BTC or ETH |
| `FUTURES`, linear perpetual | `XBTUSDTM` or `XBTUSDCM` | Contracts |
| `FUTURES`, inverse perpetual | `XBTUSDM` | Contracts |

The server uses Spot when no category is given. `FUTURES` includes USDT-settled, USDC-settled and coin-settled contracts, both perpetual and with an expiry date. The server converts Spot inputs such as `btc/usdt` to `BTC-USDT`. For futures, `BTC-USDT` refers to the USDT perpetual contract `XBTUSDTM`; use the exact symbol returned by `list_kucoin_markets` for other contracts. If you omit the symbol, it uses `BTC-USDT` for Spot or `XBTUSDTM` for futures. See the [KuCoin trading pairs guide](/guides/kucoin-trading-pairs-api).

KuCoin futures contracts have a multiplier that converts the number of contracts into an amount. For a linear contract, multiplying the number of contracts by the multiplier gives the amount of the base currency. One `XBTUSDTM` contract represents 0.001 BTC. For an inverse contract, the multiplier can be negative; its absolute value is the US dollar amount represented by one contract. One `XBTUSDM` contract represents 1 USD. The server returns the original quantity together with `baseAmount` and `quoteValue`.

When sorting markets by turnover, the server groups them by currency, with USDT first. Spot turnover is in the quote currency, and futures turnover is in the settlement currency. The server does not compare turnover denominated in different currencies.

The comparison tool does not convert between USDT, USDC, USD and other currencies. Each price is a separate snapshot. If a Spot pair is in a call auction before continuous trading starts, the snapshot tool returns the auction's estimated price and price ranges.

A fill estimate walks through up to 100 order book levels on one side. Give the quantity in the base currency for Spot or in contracts for futures. The estimate warns if the quantity appears not to meet the market's order rules. It excludes trading charges, and the actual fill can differ by the time an order reaches the exchange.

Funding rates are returned both as ratios and as percentages: a funding rate of `0.0001` is 0.01%. The annualised funding rate assumes that the current rate remains unchanged over a year. Expiry futures do not have funding rates. If `get_kucoin_funding` returns `nextBefore`, pass it as `before` to read earlier funding settlements. The coin networks tool only reads public information; it cannot create deposit addresses or move funds. Not every KuCoin market is available in every region.

## Read historical KuCoin candles through MCP {#candles}

`get_kucoin_candles` supports intervals of one, three, five, 15 and 30 minutes, one, two, four, eight and 12 hours, one day and one week. Spot also supports six-hour candles. KuCoin Spot candles use seconds and return the close before the high and low. Futures candles use milliseconds and return the high and low before the close. The server converts both into the same fields and returns candles oldest first with UTC timestamps.

The default call normally includes the current open candle, which the summary excludes. The tool lists missing intervals without inventing candles. To read earlier data, pass the returned `nextBefore` value as `before`. For longer downloads into a database, see the [KuCoin historical data API guide](/guides/kucoin-historical-data-api).

## Read KuCoin account balances with an MCP server {#account}

Account tools are disabled by default. Even if KuCoin credentials are present in the environment, the server ignores them unless `KUCOIN_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated API key for the assistant. Enable only **General** permission, which grants the minimum permissions needed to read account data, leave trading, transfers and withdrawals disabled and apply a strict IP whitelist. The account tools use the Classic API. See [KuCoin SDK clients](/clients) for the difference between Classic and unified trading accounts.

```json
{
  "mcpServers": {
    "kucoin-account": {
      "command": "node",
      "args": ["/absolute/path/kucoin-mcp/kucoin-mcp-server.mts"],
      "env": {
        "KUCOIN_MCP_ENABLE_ACCOUNT": "true",
        "KUCOIN_API_KEY": "YOUR_READ_ONLY_API_KEY",
        "KUCOIN_API_SECRET": "YOUR_API_SECRET",
        "KUCOIN_API_PASSPHRASE": "YOUR_API_PASSPHRASE"
      }
    }
  }
}
```

The passphrase is the one you set when creating the API key, not your KuCoin account password. The server uses API key version 2 by default. If API management shows that your key is version 3, set `KUCOIN_API_KEY_VERSION` to `3`. The same key requirements apply: minimum permissions and a strict IP whitelist. Keep this configuration in a private local client settings file outside version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings.

Before every account read, the server checks the key and refuses to return account data unless the only permission is General and the key has an IP whitelist. It also refuses expired keys and keys belonging to a different API region. Public market tools always use separate clients without credentials.

- `get_kucoin_balances` reads funding and trading balances by default. Set `accountType` to `futures`, `cross_margin` or `isolated_margin` for those accounts. Futures balances use USDT unless you give another settlement `currency`.
- `get_kucoin_positions` returns signed quantities in contracts and the absolute position in the base currency and quote value.
- Spot orders and fills require a `symbol`. Use `get_kucoin_symbols_with_open_orders` to find Spot markets with open orders.
- Futures orders require `side` and `futuresType`, for example `buy` and `limit`.

If a response contains `nextPage`, pass that value as `page`. If it contains `nextLastId`, pass that value as `lastId`. The last page can be empty. Account data is never cached.

## Use the KuCoin MCP server with regional accounts {#regions}

The server uses the global KuCoin API by default. Set `KUCOIN_API_REGION` to `global`, `EU` or `AU`, or add `--region EU` to the server arguments. The command-line argument takes precedence.

```sh
node kucoin-mcp-server.mts --preview --region EU
```

Choose the API region that owns your account. The region is fixed when the server starts, and the assistant cannot change it through a tool call. Both public and private clients use the SDK's `apiRegion` setting. KuCoin futures are not available in the EU region, so the EU server exposes data for Spot only. Use a dedicated read-only key from the same region, with minimum permissions and a strict IP whitelist.

A region is not a testing environment. All regions return live data, and this server does not support demo trading. See [KuCoin testing environments](/guides/testing-environments).

## Add KuCoin resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `kucoin://market/{category}/{symbol}` | A snapshot such as `kucoin://market/SPOT/BTC-USDT` |
| Prompt | `kucoin_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated KuCoin API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createKuCoinMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [KuCoin WebSocket streams](/guides/websockets).

## Security for KuCoin MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable trading and withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `KUCOIN_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [KuCoin authentication](/guides/authentication).

## Troubleshoot the KuCoin MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. KuCoin tracing is enabled by `KUCOINTRACE`; leave that variable unset. |
| Unknown market or unexpected result | Use `list_kucoin_markets` with the intended `category`. Spot pairs have a hyphen, such as `BTC-USDT`, while KuCoin futures use names such as `XBTUSDTM`. |
| Account tools are missing | Set `KUCOIN_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| Account access refused | The server refused a key because it is not restricted to General permission or has no IP whitelist. Create a dedicated key with minimum read permissions and a strict IP whitelist. |
| API credentials rejected | Use a dedicated read-only key with minimum permissions and a strict IP whitelist that includes your current IP address. Check the passphrase, key version, API region and system clock. See [KuCoin API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## KuCoin MCP server questions {#faq}

### What is a KuCoin MCP server?

An AI assistant uses a KuCoin MCP server to read KuCoin APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, coin networks and announcements.

### How do I connect Claude to KuCoin?

Build the read-only server in this guide with the Siebly kucoin-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add kucoin -- node /absolute/path/kucoin-mcp/kucoin-mcp-server.mts in Claude Code.

### Does a KuCoin MCP server need an API key?

No. Public market data, funding rates, coin networks and announcements work without an API key. Optional account tools require a dedicated KuCoin API key with only General permission, its secret and its passphrase. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the KuCoin MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Why does Bitcoin appear as XBT on KuCoin futures?

KuCoin uses XBT for Bitcoin in its futures contracts, such as XBTUSDTM, and BTC in its Spot pairs, such as BTC-USDT. The server recognises both names and displays the asset as BTC.

### Does the KuCoin MCP server support testnet?

No. The server reads live KuCoin data. The Siebly KuCoin SDK supports global, EU and AU routing, but it does not provide a testnet or demo trading setting.

## Complete KuCoin MCP server program {#complete-program}

<<< @/../examples/kucoin-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related KuCoin API guides {#related}

- [KuCoin API in Node.js and TypeScript](/guides/kucoin-api-nodejs)
- [KuCoin price API](/guides/kucoin-price-api)
- [KuCoin order book API](/guides/kucoin-order-book-api)
- [KuCoin futures API](/guides/kucoin-futures-api)
- [KuCoin authentication](/guides/authentication)
