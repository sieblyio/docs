---
title: "Gate.io MCP server: connect Claude, Cursor and AI agents to Gate.io"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Gate.io MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Gate.io Spot, futures and options data and optionally read balances, positions and orders with the Siebly gateio-api SDK."
faq:
  - q: "What is a Gate.io MCP server?"
    a: "An AI assistant uses a Gate.io MCP server to read Gate.io APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, liquidations, options chains and coin networks."
  - q: "How do I connect Claude to Gate.io?"
    a: "Build the read-only server in this guide with the Siebly gateio-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add gateio -- node /absolute/path/gateio-mcp/gateio-mcp-server.mts in Claude Code."
  - q: "Does a Gate.io MCP server need an API key?"
    a: "No. Public market data, funding rates, options and coin networks work without an API key. Optional account tools require a dedicated read-only Gate.io APIv4 key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the Gate.io MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "What is the difference between Gate.io perpetual and delivery futures?"
    a: "Perpetual futures, read with category FUTURES, have no expiry date and exchange funding between long and short positions. Delivery futures, read with category DELIVERY, expire on the date at the end of the contract symbol."
  - q: "Does the Gate.io MCP server support testnet?"
    a: "Yes. Start it with --testnet to read Gate.io TestNet Spot, USDT and USD1 perpetual futures and options. TestNet account access requires separate read-only TestNet credentials with minimum permissions and a strict IP whitelist."
---

# Gate.io MCP server for Claude, Cursor and other AI agents {#gateio-mcp-server}

A **Gate.io MCP server** gives an AI assistant live access to the [Gate.io API](https://docs.siebly.com/gateio/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Gate.io TypeScript SDK](https://siebly.io/sdk/gate/javascript). Without an API key, the assistant can discover Spot, futures and options markets, read order books, candles, funding rates and liquidations, and estimate order fills. You can optionally let it read your Gate.io account, including Spot, margin, futures, options and unified account balances, using a read-only API key with minimum permissions and a strict IP whitelist.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Gate.io, including its perpetual and delivery futures, inverse Bitcoin contract, options chains and TestNet.

## Build the Gate.io MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir gateio-mcp
cd gateio-mcp
npm init -y
npm pkg set type=module
npm install gateio-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `gateio-mcp-server.mts` and preview it:

```sh
node gateio-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTC_USDT order book and ETH_USDT futures candles, compares BTC markets, and reads funding rates and part of the BTC options chain. Preview always reads public data only, even if you have enabled account tools.

## Connect the Gate.io MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `gateio` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "gateio": {
      "command": "node",
      "args": ["/absolute/path/gateio-mcp/gateio-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add gateio -- node /absolute/path/gateio-mcp/gateio-mcp-server.mts
codex mcp add gateio -- node /absolute/path/gateio-mcp/gateio-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "gateio": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/gateio-mcp/gateio-mcp-server.mts"]
    }
  }
}
```

## Gate.io MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_gateio_markets` | `getSpotCurrencyPairs()`, `getSpotTicker()`, `getFuturesContracts()`, `getFuturesTickers()`, `getAllDeliveryContracts()`, `getDeliveryTickers()` | Active Spot, perpetual or delivery futures markets, filtered by asset or quote currency and sorted by 24-hour turnover, 24-hour change or symbol |
| `get_gateio_snapshot` | `getSpotTicker()`, `getSpotOrderBook()`, `getFuturesContract()`, `getFuturesTickers()`, `getFuturesOrderBook()`, `getDeliveryContract()`, `getDeliveryTickers()`, `getDeliveryOrderBook()` | Price, trading rules, order book, spread and imbalance; for futures, also contract size, mark and index prices and open interest |
| `get_gateio_candles` | `getSpotCandles()`, `getFuturesCandles()`, `getDeliveryCandles()` | Up to 100 candles in a common format, a summary of closed candles and missing intervals |
| `get_gateio_trades` | `getSpotTrades()`, `getFuturesTrades()`, `getDeliveryTrades()` | Recent public trades with buy and sell totals |
| `get_gateio_funding` | `getFuturesContract()`, `getFundingRates()` | Current funding, next funding time, funding history and open interest |
| `get_gateio_futures_statistics` | `getFuturesStats()`, `getLiquidationHistory()` | Historical open interest, long and short ratios and recent public liquidations |
| `compare_gateio_markets` | The market and ticker methods used by `list_gateio_markets` | Spot and futures prices for one asset and the difference between each futures contract and the Spot pair with the same quote currency |
| `estimate_gateio_order_fill` | `getSpotOrderBook()`, `getFuturesOrderBook()`, `getDeliveryOrderBook()` | Estimated average price and slippage without placing an order |
| `get_gateio_options_chain` | `getOptionsUnderlyings()`, `getOptionsExpirationTimes()`, `getOptionsContracts()`, `getOptionsTickers()` | Calls and puts for one expiry, with quotes, implied volatility and Greeks |
| `get_gateio_option` | `getOptionsContract()`, `getOptionsTickers()`, `getOptionsOrderBook()` | One option contract and its order book |
| `get_gateio_coin_networks` | `getSpotCurrency()`, `getCurrencyChains()` | Networks for a coin, deposit and withdrawal availability and contract addresses |
| `get_gateio_balances` (optional) | `getSpotAccounts()`, `getMarginAccounts()`, `getFuturesAccount()`, `getDeliveryAccount()`, `getOptionsAccount()`, `getUnifiedAccountInfo()` | Spot, isolated margin, futures, options or unified account balances |
| `get_gateio_positions` (optional) | `getFuturesPositions()`, `getDeliveryPositions()`, `getOptionsPositionsUnderlying()` | Open futures or options positions |
| `get_gateio_orders` (optional) | `getSpotOpenOrders()`, `getSpotOrders()`, `getFuturesOrders()`, `getDeliveryOrders()`, `getOptionsOrders()` | Open orders or order history, one page at a time |
| `get_gateio_fills` (optional) | `getSpotTradingHistory()`, `getFuturesTradingHistory()`, `getDeliveryTradingHistory()`, `getOptionsPersonalHistory()` | Account trade history, one page at a time |

All methods in this table belong to the SDK's `RestClient`. Before each account read, the server checks the key's IP whitelist with `getAccountDetail()`.

Try asking your assistant:

- Which active Gate.io Spot pairs quoted in USDC had the largest 24-hour price increase?
- Compare the price of ETH on Gate.io across Spot, perpetual futures and delivery futures.
- What are the current funding rate and open interest for Bitcoin on Gate.io futures?
- Show the Gate.io BTC options chain for the nearest expiry, including implied volatility.
- How much slippage would a market buy of 0.5 BTC on Gate.io Spot have against the current order book?

## Gate.io categories, symbols and units {#products}

| Category | Bitcoin symbol | Order book quantity unit |
| --- | --- | --- |
| `SPOT` (default) | `BTC_USDT` | Base currency, such as BTC or ETH |
| `FUTURES`, direct perpetual | `BTC_USDT` or `BTC_USD1` | Contracts |
| `FUTURES`, inverse perpetual | `BTC_USD` | Contracts |
| `DELIVERY`, expiry futures | For example `BTC_USDT_20270625` | Contracts |

The server uses Spot when no category is given. It accepts an underscore, hyphen or slash between the assets and converts letters to upper case, so `btc/usdt` becomes `BTC_USDT`. For a single perpetual contract, the server infers the settlement currency from the symbol. The `BTC_USD` inverse contract is settled in BTC. To list USD1 or inverse perpetual markets with `list_gateio_markets`, set `category` to `FUTURES` and `settlement` to `usd1` or `btc`; otherwise, the list contains USDT contracts.

For `DELIVERY`, passing `BTC_USDT` or omitting the symbol selects the nearest unexpired Bitcoin contract. To read a particular expiry, use the exact symbol returned by `list_gateio_markets`. See the [Gate.io trading pairs guide](/guides/gateio-trading-pairs-api).

Gate.io expresses futures quantities in contracts. For a direct contract, multiplying the number of contracts by `quanto_multiplier` gives the amount of the base currency. One inverse `BTC_USD` contract represents 1 USD and is settled in BTC; Gate.io reports its multiplier as zero, and the server applies the fixed value of 1 USD. The server returns the original quantity together with `baseAmount` and `quoteValue`. In Gate.io's futures trade data, a positive size is a buy and a negative size is a sell; the server returns an absolute size and a separate `side`.

When sorting markets by turnover, the server groups them by quote currency, with USDT first. The server does not compare turnover denominated in different currencies.

The comparison tool does not convert between USDT, USD1, USD and other currencies. Each price is a separate snapshot. If one group of markets cannot be read, the comparison returns the other groups and names the missing group in `unavailable`.

A fill estimate walks through up to 100 order book levels on one side. Give the quantity in the base currency for Spot or in contracts for futures. The estimate warns if the quantity appears not to meet the market's order rules. It excludes trading charges, and the actual fill can differ by the time an order reaches the exchange.

Funding rates are returned both as ratios and as percentages: a funding rate of `0.0001` is 0.01%. The annualised funding rate assumes that the current rate remains unchanged over a year. Delivery futures do not have funding rates. If `get_gateio_funding` returns `nextBefore`, pass it as `before` to read earlier funding settlements. Each earlier funding query covers the preceding 30 days. The coin networks tool only reads public information; it cannot create deposit addresses or move funds.

## Read Gate.io options chains through MCP {#options}

Call `get_gateio_options_chain` with an `underlying` such as `BTC_USDT` or `ETH_USDT`. The server uses the nearest future expiry unless you pass one of the returned `availableExpiries` as `expiry`. It selects the strikes closest to the underlying price and returns them in ascending order, with the call and put at each strike.

Option prices are per unit of the underlying asset. The contract `multiplier` is the amount of the underlying represented by one option contract. Pass an option symbol from the chain to `get_gateio_option` to read its order book, implied volatility and delta, gamma, vega, theta and rho. The options tool multiplies each order book level by the contract multiplier to calculate the underlying amount and the premium in the quote currency.

## Read historical Gate.io candles through MCP {#candles}

`get_gateio_candles` supports intervals of one, five, 15 and 30 minutes, one, four and eight hours, one day and seven days for Spot, perpetual futures and delivery futures. Gate.io Spot candles are arrays, while futures candles are objects. The server converts both into the same fields and returns candles oldest first with UTC timestamps. Spot volume is in the base currency, and futures volume is in contracts. Weekly Spot and futures candles can start on different days.

The default call normally includes the current open candle, which the summary excludes. For Spot, the server uses the closed flag returned by Gate.io. The tool lists missing intervals without inventing candles. To read earlier data, pass the returned `nextBefore` value as `before`. Gate.io provides only the most recent 10,000 candles for an interval; use a longer interval to reach further back. For longer downloads, see the [Gate.io historical data API guide](/guides/gateio-historical-data-api).

## Read Gate.io account balances with an MCP server {#account}

Account tools are disabled by default. Even if Gate.io credentials are present in the environment, the server ignores them unless `GATEIO_MCP_ENABLE_ACCOUNT` is `true`. Use a read-only key with minimum permissions and a strict IP whitelist.

Create a dedicated APIv4 key for the assistant. Enable read-only access only for the account types the assistant needs, which grants the minimum permissions needed to read that data. Leave trading, transfers and withdrawals disabled and apply a strict IP whitelist.

```json
{
  "mcpServers": {
    "gateio-account": {
      "command": "node",
      "args": ["/absolute/path/gateio-mcp/gateio-mcp-server.mts"],
      "env": {
        "GATEIO_MCP_ENABLE_ACCOUNT": "true",
        "GATEIO_API_KEY": "YOUR_READ_ONLY_API_KEY",
        "GATEIO_API_SECRET": "YOUR_API_SECRET"
      }
    }
  }
}
```

Keep this configuration in a private local client settings file outside version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings. The same key requirements apply: minimum permissions and a strict IP whitelist.

Before every account read, the server reads the key's account details and refuses to return account data unless the key has an IP whitelist. This response does not list the key's permissions, so check in Gate.io API management that the key is read-only and has only the minimum permissions needed. Public market tools always use a separate client without credentials.

- `get_gateio_balances` reads Spot balances by default. Set `accountType` to `margin`, `futures`, `delivery`, `options` or `unified` for those accounts. Futures balances use USDT unless you set `settlement` to `btc` or `usd1`.
- `get_gateio_positions` reads USDT perpetual futures by default. Set `category` to `DELIVERY` or `OPTIONS` for those products, or give a symbol. Options positions also include Greeks.
- `get_gateio_orders` reads open Spot orders across all pairs by default. Give a `symbol` to read open or finished Spot orders for one pair.
- `get_gateio_fills` reads Spot fills across all pairs by default. For `OPTIONS`, it uses the underlying of the given contract, the given `underlying`, or `BTC_USDT`.

If a response contains `nextOffset`, pass that value as `offset` and keep the same `limit`. Account data is read one page at a time, and the last page can be empty. Filtering futures positions by `symbol` happens after the server reads a page, so continue to the next page if a filtered page is empty and `nextOffset` is present. Account data is never cached.

## Use the Gate.io MCP server with TestNet {#testnet}

The server uses production data by default. Add `--testnet` to the server arguments, or set `GATEIO_USE_TESTNET` to `true`, to use Gate.io TestNet.

```sh
node gateio-mcp-server.mts --preview --testnet
```

The environment is fixed when the server starts, and the assistant cannot change it through a tool call. Both public and private clients use the SDK's `useTestnet` setting. On TestNet, this server reads Spot, USDT and USD1 perpetual futures, options and coin networks. It disables delivery futures and inverse BTC perpetual futures on TestNet. Some TestNet order books and statistics can be empty or out of date.

TestNet account access uses separate `GATEIO_TESTNET_API_KEY` and `GATEIO_TESTNET_API_SECRET` variables together with `GATEIO_MCP_ENABLE_ACCOUNT=true`. The server never sends production credentials to TestNet. Use a dedicated read-only TestNet key with minimum permissions and a strict IP whitelist. See [Gate.io TestNet](/guides/testing-environments).

## Add Gate.io resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `gateio://market/{category}/{symbol}` | A snapshot such as `gateio://market/SPOT/BTC_USDT` |
| Prompt | `gateio_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Gate.io API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createGateioMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [Gate.io WebSocket streams](/guides/websockets).

## Security for Gate.io MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable trading and withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. Keep the key restricted to minimum permissions and a strict IP whitelist. To stop account access, remove `GATEIO_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [Gate.io authentication](/guides/authentication).

## Troubleshoot the Gate.io MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. |
| Unknown market or unexpected result | Use `list_gateio_markets` with the intended `category`. Gate.io Spot and perpetual contracts share names such as `BTC_USDT`, so the category determines which market is read. |
| Account tools are missing | Set `GATEIO_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| Account access refused | The server refused a key because it has no IP whitelist or its whitelist allows every address. Create a dedicated key with minimum read permissions and a strict IP whitelist. |
| API credentials rejected | Use a dedicated read-only key for the selected environment, with minimum permissions and a strict IP whitelist that includes your current IP address. Check that the key can read the requested account type and that the system clock is correct. See [Gate.io API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Gate.io MCP server questions {#faq}

### What is a Gate.io MCP server?

An AI assistant uses a Gate.io MCP server to read Gate.io APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, liquidations, options chains and coin networks.

### How do I connect Claude to Gate.io?

Build the read-only server in this guide with the Siebly gateio-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add gateio -- node /absolute/path/gateio-mcp/gateio-mcp-server.mts in Claude Code.

### Does a Gate.io MCP server need an API key?

No. Public market data, funding rates, options and coin networks work without an API key. Optional account tools require a dedicated read-only Gate.io APIv4 key and its secret. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the Gate.io MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### What is the difference between Gate.io perpetual and delivery futures?

Perpetual futures, read with category FUTURES, have no expiry date and exchange funding between long and short positions. Delivery futures, read with category DELIVERY, expire on the date at the end of the contract symbol.

### Does the Gate.io MCP server support testnet?

Yes. Start it with --testnet to read Gate.io TestNet Spot, USDT and USD1 perpetual futures and options. TestNet account access requires separate read-only TestNet credentials with minimum permissions and a strict IP whitelist.

## Complete Gate.io MCP server program {#complete-program}

<<< @/../examples/gateio-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html), [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related Gate.io API guides {#related}

- [Gate.io API in Node.js and TypeScript](/guides/gateio-api-nodejs)
- [Gate.io price API](/guides/gateio-price-api)
- [Gate.io order book API](/guides/gateio-order-book-api)
- [Gate.io futures API](/guides/gateio-futures-api)
- [Gate.io authentication](/guides/authentication)
