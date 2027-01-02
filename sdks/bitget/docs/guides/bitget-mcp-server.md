---
title: "Bitget MCP server: connect Claude, Cursor and AI agents to Bitget"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only Bitget MCP server in TypeScript for Claude, Cursor, Codex and VS Code. Read Bitget Spot and futures data and optionally read Unified Trading Account or Classic account data with the Siebly bitget-api SDK."
faq:
  - q: "What is a Bitget MCP server?"
    a: "An AI assistant uses a Bitget MCP server to read Bitget APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, coin networks and announcements."
  - q: "How do I connect Claude to Bitget?"
    a: "Build the read-only server in this guide with the Siebly bitget-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add bitget -- node /absolute/path/bitget-mcp/bitget-mcp-server.mts in Claude Code."
  - q: "Does a Bitget MCP server need an API key?"
    a: "No. Public market data, coin networks and announcements work without an API key. Optional account tools require a dedicated read-only Bitget API key, secret and passphrase. Apply a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can the Bitget MCP server place orders?"
    a: "No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals."
  - q: "Does the Bitget MCP server support UTA and Classic accounts?"
    a: "Yes. Public market data uses RestClientV3. Optional account tools use RestClientV3 for a Unified Trading Account by default, or RestClientV2 when BITGET_MCP_ACCOUNT_TYPE is classic."
  - q: "Can I use the Bitget MCP server with demo trading?"
    a: "Yes. Start the server with --demo-trading. Demo account access requires separate demo credentials with minimum permissions and a strict IP whitelist."
---

# Bitget MCP server for Claude, Cursor and other AI agents {#bitget-mcp-server}

A **Bitget MCP server** gives an AI assistant live access to the [Bitget API](https://docs.siebly.com/bitget/) through the [Model Context Protocol](https://modelcontextprotocol.io/). This guide builds one with the [Siebly Bitget TypeScript SDK](https://siebly.io/sdk/bitget/javascript). Without an API key, the assistant can discover Spot and futures markets, read order books, candles, funding rates and announcements, and estimate order fills. You can optionally let it read your Unified Trading Account or Classic account.

The [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) covers several exchanges in one server. This page is specific to Bitget, including USDT, USDC and coin-margined futures, demo trading, and accounts on both V3 and V2.

## Build the Bitget MCP server in TypeScript {#build}

Use Node.js 24 or later. Create a project and install the SDK and MCP dependencies:

```sh
mkdir bitget-mcp
cd bitget-mcp
npm init -y
npm pkg set type=module
npm install bitget-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `bitget-mcp-server.mts` and preview it:

```sh
node bitget-mcp-server.mts --preview
```

The preview connects an MCP client to the server in the same process. It lists three Spot markets, reads the BTCUSDT order book and ETHUSDT futures candles, compares BTC markets and reads funding rates. Preview always reads public data only, even if you have enabled account tools.

## Connect the Bitget MCP server to Claude, Cursor and other clients {#connect}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `bitget` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "bitget": {
      "command": "node",
      "args": ["/absolute/path/bitget-mcp/bitget-mcp-server.mts"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add bitget -- node /absolute/path/bitget-mcp/bitget-mcp-server.mts
codex mcp add bitget -- node /absolute/path/bitget-mcp/bitget-mcp-server.mts
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "bitget": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/bitget-mcp/bitget-mcp-server.mts"]
    }
  }
}
```

## Bitget MCP tools {#tools}

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_bitget_markets` | `getInstruments()`, `getTickers()` | Online Spot or futures markets, filtered by asset or quote currency and sorted by 24-hour turnover, 24-hour change or symbol |
| `get_bitget_snapshot` | `getInstruments()`, `getTickers()`, `getOrderBook()` | Price, trading rules, order book, spread and imbalance; for futures, also mark and index prices, funding and open interest |
| `get_bitget_candles` | `getCandles()`, `getHistoryCandles()` | Up to 100 candles, a summary of closed candles and missing intervals; futures also support mark and index price candles |
| `get_bitget_trades` | `getFills()` | Recent public trades with buy and sell totals |
| `get_bitget_funding` | `getCurrentFundingRate()`, `getHistoryFundingRate()`, `getOpenInterest()` | Current funding, next funding time, funding history and open interest |
| `compare_bitget_markets` | `getInstruments()`, `getTickers()` | Spot and perpetual futures prices for one asset across all four categories |
| `estimate_bitget_order_fill` | `getInstruments()`, `getOrderBook()` | Estimated average price and slippage without placing an order |
| `get_bitget_coin_networks` | `getCoins()` | Networks for a coin, deposit and withdrawal availability, contract addresses and memo requirements |
| `get_bitget_announcements` | `getAnnouncements()` | Recent announcements, filtered by type, such as listings, delistings or maintenance |
| `get_bitget_balances` (optional) | UTA: `RestClientV3.getBalances()`, `RestClientV3.getFundingAssets()`; Classic: `RestClientV2.getSpotAccountAssets()`, `RestClientV2.getFuturesAccountAssets()` | Account balances |
| `get_bitget_positions` (optional) | UTA: `RestClientV3.getCurrentPosition()`; Classic: `RestClientV2.getFuturesPositions()` | Open futures positions |
| `get_bitget_orders` (optional) | UTA: `RestClientV3.getUnfilledOrders()`, `RestClientV3.getHistoryOrders()`; Classic: `RestClientV2.getSpotOpenOrders()`, `RestClientV2.getSpotHistoricOrders()`, `RestClientV2.getFuturesOpenOrders()`, `RestClientV2.getFuturesHistoricOrders()` | Open orders or order history, one page at a time |
| `get_bitget_fills` (optional) | UTA: `RestClientV3.getTradeFills()`; Classic: `RestClientV2.getSpotFills()`, `RestClientV2.getFuturesFills()` | Account trade history, one page at a time |

Methods without a client name belong to `RestClientV3`. Before each account read, the server checks key permissions with `RestClientV3.getAccountInfo()` for UTA or `RestClientV2.getSpotAccount()` for Classic.

Try asking your assistant:

- Which active Bitget Spot pairs quoted in USDC had the largest 24-hour price increase?
- Compare the price of ETH on Bitget across Spot and all three futures categories.
- What are the current funding rate and open interest for BTCUSDT on Bitget?
- Which networks can I use to deposit USDT to Bitget, and which require a memo?
- How much slippage would a market buy of 0.5 BTC on Bitget Spot have against the current order book?

## Bitget categories, symbols and units {#products}

| Category | Bitcoin symbol | Order book quantity unit |
| --- | --- | --- |
| `SPOT` (default) | `BTCUSDT` | Base currency, such as BTC or ETH |
| `USDT-FUTURES` | `BTCUSDT` | Base currency |
| `USDC-FUTURES` | `BTCPERP` | Base currency |
| `COIN-FUTURES` | `BTCUSD_CM` | US dollars |

Always tell the assistant which category you mean. `BTCUSDT` is both a Spot pair and a USDT futures contract, and the server uses Spot when no category is given. The server converts inputs such as `btc/usdt` to `BTCUSDT` and preserves the `_CM` suffix of coin-margined contracts. If you omit the symbol, it uses the Bitcoin market for that category. See the [Bitget trading pairs guide](/guides/bitget-trading-pairs-api).

When sorting markets by turnover, the server groups them by quote currency, with the category's usual quote currency first. It does not compare turnover denominated in different currencies.

The comparison tool reads Spot in the chosen quote currency, USDT by default, and finds the corresponding perpetual futures contracts. It does not convert between USDT, USDC and USD. Each price is a separate snapshot, and the tool returns the available markets if one is missing.

A fill estimate walks through up to 100 order book levels on one side. For Spot, USDT futures and USDC futures, the value is the quantity multiplied by the price. For coin-margined futures, the quantity is in US dollars, so the server divides it by the price to calculate the amount of the base currency. The estimate warns if the quantity appears not to meet the market's minimum order rules. It excludes trading charges, and the actual fill can differ by the time an order reaches the exchange.

Funding rates are returned both as ratios and as percentages: a funding rate of `0.0001` is 0.01%. The annualised funding rate assumes that the current rate remains unchanged over a year. The coin networks tool only reads public information; it cannot create deposit addresses or move funds. Not every Bitget market is available in every region.

## Read historical Bitget candles through MCP {#candles}

`get_bitget_candles` supports intervals of one, three, five, 15 and 30 minutes, one, four, six and 12 hours, and one day. It returns candles oldest first with UTC timestamps. Bitget daily candles start at 16:00 UTC, which is midnight in UTC+8. Six-hour and twelve-hour candles also follow that alignment.

The default call includes the current open candle, which the summary excludes. For futures, set `priceType` to `mark` or `index` to read those prices instead of traded prices. The tool lists missing intervals without inventing candles. To read earlier data, pass the returned `nextBefore` value as `before`. For longer downloads into a database, see the [Bitget historical data API guide](/guides/bitget-historical-data-api).

## Read Bitget account balances with an MCP server {#account}

Account tools are disabled by default. Even if Bitget credentials are present in the environment, the server ignores them unless `BITGET_MCP_ENABLE_ACCOUNT` is `true`.

Create a dedicated API key for the assistant. Choose read-only access, grant only the minimum permissions needed, leave withdrawals disabled and apply a strict IP whitelist. Set the account type to match your Bitget account: `uta` is the default, and `classic` uses the V2 API. See [Bitget SDK clients](/clients) for the difference between the two.

```json
{
  "mcpServers": {
    "bitget-account": {
      "command": "node",
      "args": ["/absolute/path/bitget-mcp/bitget-mcp-server.mts"],
      "env": {
        "BITGET_MCP_ENABLE_ACCOUNT": "true",
        "BITGET_MCP_ACCOUNT_TYPE": "uta",
        "BITGET_API_KEY": "YOUR_READ_ONLY_API_KEY",
        "BITGET_API_SECRET": "YOUR_API_SECRET",
        "BITGET_API_PASSPHRASE": "YOUR_API_PASSPHRASE"
      }
    }
  }
}
```

The passphrase is the one you set when creating the API key, not your Bitget account password. Keep this configuration in a private local client settings file outside version control. Do not paste credentials into a conversation with the assistant. For Claude Code or Codex CLI, start the client from a shell that contains the required environment variables, and check that the server receives them. If the client does not pass them on, configure the variables in its private local server settings. The same key requirements apply: minimum permissions and a strict IP whitelist.

Before every account read, the server checks the key and refuses to return account data unless the key is read-only. For Classic accounts, every permission on the key must be a recognised read-only permission. Public market tools always use a separate client without credentials. The server does not switch between UTA and Classic automatically.

- For UTA, `get_bitget_balances` reads the unified trading account. Set `fundingAccount` to `true` to read the separate funding account.
- For Classic, `get_bitget_balances` reads Spot by default. Set `category` to a futures category to read that futures account. Classic Spot fills require a `symbol`.
- Classic open futures orders return live orders by default. Set `classicOpenStatus` to `partially_filled` to read partially filled orders.

If an order or fill response contains `nextCursor`, pass that value as `cursor` to read the next page. For Classic accounts, the server returns a cursor when a page is full, so the following page can be empty. Account data is never cached.

## Use the Bitget MCP server with demo trading {#demo-trading}

Add `--demo-trading` to the server arguments, or set `BITGET_MCP_ENVIRONMENT` to `demo`. The command-line argument takes precedence. Both public and private clients then use the SDK's `demoTrading: true` setting.

```sh
node bitget-mcp-server.mts --preview --demo-trading
```

The environment is fixed when the server starts, and the assistant cannot change it through a tool call. To read a demo account, set `BITGET_MCP_ENABLE_ACCOUNT` to `true` and provide `BITGET_DEMO_API_KEY`, `BITGET_DEMO_API_SECRET` and `BITGET_DEMO_API_PASSPHRASE` from a separate read-only demo key. Apply a strict IP whitelist and grant only the minimum permissions needed. Demo mode never falls back to production credentials or production data.

Some public endpoints, including coin networks and announcements, are not available in demo trading and return an error there. See [Bitget demo trading](/guides/testing-environments).

## Add Bitget resources and prompts {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource template | `bitget://market/{category}/{symbol}` | A snapshot such as `bitget://market/SPOT/BTCUSDT` |
| Prompt | `bitget_market_report` | Instructions for a factual public market report, without account data |

## Reduce repeated Bitget API requests {#caching}

AI assistants often call the same tool several times in one conversation. The server keeps successful public market data for five seconds. Identical simultaneous calls share one pending request. The cache holds at most 200 entries, and failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createBitgetMcpServer({ cacheMs: 0 })`. The startup code runs only when the file is executed directly, so importing the module does not start a server. For continuous updates, use [Bitget WebSocket streams](/guides/websockets).

## Security for Bitget MCP servers {#security}

The default server is read-only and has no credentials. All signed tools use read-only SDK methods. When you enable account access, use a dedicated key with minimum read permissions and a strict IP whitelist, and disable trading and withdrawals. Account data returned to an AI client may be sent to that client's model provider.

If a private request fails, the server returns a short error message without the underlying signed request, which could contain an API key or signature. To stop account access, remove `BITGET_MCP_ENABLE_ACCOUNT` or set it to `false`, restart the client and delete or revoke the key. See [Bitget authentication](/guides/authentication).

## Troubleshoot the Bitget MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. If you add diagnostics, write them with `console.error`, which uses standard error. Bitget tracing is enabled by `BITGETTRACE`; leave that variable unset. |
| Unknown market or unexpected result | Use `list_bitget_markets` with the intended `category`. USDC futures perpetual symbols end in `PERP`, and coin-margined perpetual symbols end in `_CM`. |
| Account tools are missing | Set `BITGET_MCP_ENABLE_ACCOUNT` to `true` in the environment of the server itself and restart the client. |
| Account access refused | The server refused a key because it is not confirmed as read-only. Create a dedicated key with minimum read permissions and a strict IP whitelist. |
| API credentials rejected | Use a dedicated read-only key with minimum permissions and a strict IP whitelist that includes your current IP address. Check the passphrase, whether the account is UTA or Classic, whether the key belongs to production or demo trading, and the system clock. See [Bitget API errors](/guides/errors). |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Bitget MCP server questions {#faq}

### What is a Bitget MCP server?

An AI assistant uses a Bitget MCP server to read Bitget APIs through the Model Context Protocol. Its tools return Spot and futures prices, order books, candles, trades, funding rates, coin networks and announcements.

### How do I connect Claude to Bitget?

Build the read-only server in this guide with the Siebly bitget-api SDK. Add its absolute path to Claude Desktop or Cursor, or run claude mcp add bitget -- node /absolute/path/bitget-mcp/bitget-mcp-server.mts in Claude Code.

### Does a Bitget MCP server need an API key?

No. Public market data, coin networks and announcements work without an API key. Optional account tools require a dedicated read-only Bitget API key, secret and passphrase. Apply a strict IP whitelist and grant only the minimum permissions needed.

### Can the Bitget MCP server place orders?

No. This server is read-only. It can estimate a fill against the current order book, but it cannot place or cancel orders, transfer funds or make withdrawals.

### Does the Bitget MCP server support UTA and Classic accounts?

Yes. Public market data uses RestClientV3. Optional account tools use RestClientV3 for a Unified Trading Account by default, or RestClientV2 when BITGET_MCP_ACCOUNT_TYPE is classic.

### Can I use the Bitget MCP server with demo trading?

Yes. Start the server with --demo-trading. Demo account access requires separate demo credentials with minimum permissions and a strict IP whitelist.

## Complete Bitget MCP server program {#complete-program}

<<< @/../examples/bitget-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). For exchange-specific servers, see the [Hyperliquid MCP server guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-mcp-server.html), the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html), the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html), the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html), [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html), the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html), [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html), the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html) and the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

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

## Related Bitget API guides {#related}

- [Bitget API in Node.js and TypeScript](/guides/bitget-api-nodejs)
- [Bitget price API](/guides/bitget-price-api)
- [Bitget order book API](/guides/bitget-order-book-api)
- [Bitget futures API](/guides/bitget-futures-api)
- [Bitget authentication](/guides/authentication)
