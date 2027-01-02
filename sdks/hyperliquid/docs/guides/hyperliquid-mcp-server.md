---
title: "Hyperliquid MCP server: connect Claude, Cursor and AI agents to Hyperliquid"
titleTemplate: ":title | Siebly Docs"
description: "Install a read-only Hyperliquid MCP server for Claude, Cursor, Codex and VS Code, or build your own in TypeScript with @siebly/hyperliquid-api. Read perpetuals, Spot, HIP-3 markets and public accounts."
faq:
  - q: "What is a Hyperliquid MCP server?"
    a: "A Hyperliquid MCP server connects AI assistants to the Hyperliquid API through the Model Context Protocol. The assistant can call tools to read Hyperliquid prices, order books, candles, funding rates and public account data."
  - q: "How do I connect Claude to Hyperliquid?"
    a: "Install Node.js, then add hyperliquid-api-mcp to Claude Desktop using npx -y hyperliquid-api-mcp. In Claude Code, run claude mcp add hyperliquid -- npx -y hyperliquid-api-mcp."
  - q: "Does a Hyperliquid MCP server need an API key?"
    a: "No. The ready-made server and the custom server in this guide read public Hyperliquid data. To read an account, provide its public wallet address."
  - q: "Can the Hyperliquid MCP server place orders?"
    a: "No. Both servers described here are read-only. They cannot place or cancel orders, transfer funds or sign transactions."
  - q: "Does the Hyperliquid MCP server support Spot, HIP-3 and Testnet?"
    a: "Yes. Use pairs such as HYPE/USDC for Spot markets and names such as xyz:NVDA for HIP-3 markets. Start either server with --testnet to read Hyperliquid Testnet data."
  - q: "Which Hyperliquid symbols should I use?"
    a: "Use the base coin for perpetual markets, such as BTC or ETH, rather than BTCUSDT. Use a pair such as HYPE/USDC for Spot and a DEX prefix such as xyz: for HIP-3."
---

# Hyperliquid MCP server for Claude, Cursor and other AI agents {#hyperliquid-mcp-server}

A **Hyperliquid MCP server** gives an AI assistant live access to the [Hyperliquid API](https://docs.siebly.com/hyperliquid/) through the [Model Context Protocol](https://modelcontextprotocol.io/). To get started, run the open-source [hyperliquid-api-mcp](https://github.com/harbourlark/hyperliquid-api-mcp) package with `npx -y hyperliquid-api-mcp`. It needs no API key or wallet. If you want to choose the tools yourself, build a Hyperliquid MCP server in TypeScript with the [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript), using the complete program below.

Both options are read-only. This page covers Hyperliquid specifically: perpetuals, Spot pairs, HIP-3 markets, public accounts, resources and reusable prompts. For one server that reads several exchanges, see the [crypto MCP server guide](/guides/mcp-server).

| Option | Use it when | Requirements |
| --- | --- | --- |
| Ready-made `hyperliquid-api-mcp` | You want to ask an AI assistant about Hyperliquid straight away | Node.js 20 or later |
| Custom TypeScript server | You want to control the tools, cache responses or add resources and prompts | Node.js 24 or later and the [Hyperliquid TypeScript SDK](https://www.npmjs.com/package/@siebly/hyperliquid-api) |

## Install the Hyperliquid MCP server {#install}

Start the published package from npm to check that it downloads:

```sh
npx -y hyperliquid-api-mcp
```

The terminal appears to do nothing because the server waits for MCP messages on standard input. Press Ctrl+C to stop it, then add it to your AI client.

### Claude Desktop and Cursor {#claude-desktop-cursor}

Add the following to `claude_desktop_config.json` in Claude Desktop, or to `.cursor/mcp.json` in Cursor. If the file already has `mcpServers`, add the `hyperliquid` entry beside the existing servers. Restart the client afterwards.

```json
{
  "mcpServers": {
    "hyperliquid": {
      "command": "npx",
      "args": ["-y", "hyperliquid-api-mcp"]
    }
  }
}
```

### Claude Code and Codex CLI {#claude-code-codex}

```sh
claude mcp add hyperliquid -- npx -y hyperliquid-api-mcp
```

For OpenAI Codex CLI:

```sh
codex mcp add hyperliquid -- npx -y hyperliquid-api-mcp
```

### VS Code {#vscode}

VS Code uses `servers` instead of `mcpServers`. Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "hyperliquid": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "hyperliquid-api-mcp"]
    }
  }
}
```

## Hyperliquid MCP tools {#tools}

Version 1.1.0 of `hyperliquid-api-mcp` on npm provides these 13 tools. Newer versions may add more; ask your client to list the server's tools to see what your installed version provides.

| Data | Tools | Example question |
| --- | --- | --- |
| Prices | `get_all_mids` | What are the Hyperliquid mid prices for BTC, ETH and HYPE? |
| Market summaries | `get_perp_market_summary` | Which Hyperliquid perpetual markets have the highest 24-hour volume? |
| Order books | `get_order_book`, `get_order_book_imbalance` | Show the top 10 bid and ask levels for ETH. |
| Execution estimates | `estimate_order_slippage` | Estimate the average price for buying 0.1 BTC against the current order book. |
| Funding | `get_funding_history`, `get_predicted_fundings`, `get_top_funding_rates` | How has BTC funding changed over the last 48 hours? |
| Candles and trades | `get_candles`, `get_recent_trades` | Show four-hour HYPE candles and the latest HYPE trades. |
| Public accounts | `get_account_summary`, `get_open_orders`, `get_user_fills` | List the positions and open orders for this public address. |

## Hyperliquid market names for AI agents {#market-names}

| Market | Example | What to use |
| --- | --- | --- |
| Perpetual | `BTC` | The base coin, not `BTCUSDT` |
| Spot | `HYPE/USDC` | The readable Spot pair. The SDK resolves it to the identifier used by the API, such as an `@` index |
| HIP-3 perpetual | `xyz:NVDA` | The DEX name, a colon and the market name |

HIP-3 is the Hyperliquid framework for markets deployed by builders. To discover DEX names with the custom server, ask the assistant to call `list_hyperliquid_markets` with `listDexs` set to `true`. See the [HIP-3 API guide](/guides/hyperliquid-hip3-api) and [Spot API guide](/guides/hyperliquid-spot-api).

## Use the Hyperliquid MCP server with Testnet {#testnet}

Add `--testnet` to the arguments. You can configure both networks in the same client and give the Testnet server a separate name:

```json
{
  "mcpServers": {
    "hyperliquid": {
      "command": "npx",
      "args": ["-y", "hyperliquid-api-mcp"]
    },
    "hyperliquid-testnet": {
      "command": "npx",
      "args": ["-y", "hyperliquid-api-mcp", "--testnet"]
    }
  }
}
```

Every tool response names its network. Mainnet and Testnet have separate markets, accounts and balances. See [Hyperliquid Testnet](/guides/testing-environments).

## Build your own Hyperliquid MCP server in TypeScript {#build}

Create a project and install the SDK and MCP dependencies:

```sh
mkdir hyperliquid-mcp
cd hyperliquid-mcp
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api '@modelcontextprotocol/sdk@^1.32.3' 'zod@^3.25.76'
npm install --save-dev typescript @types/node
```

Copy the [complete program](#complete-program) into `hyperliquid-mcp-server.mts` and run its built-in demo:

```sh
node hyperliquid-mcp-server.mts --demo
node hyperliquid-mcp-server.mts --demo --testnet
```

The demo connects an MCP client to the server in the same process, lists the markets, reads BTC and HYPE/USDC, and retrieves ETH history. Add `--user` followed by a public wallet address to include an account.

The custom server exposes four tools:

| Tool | SDK methods | Result |
| --- | --- | --- |
| `list_hyperliquid_markets` | `getPerpAssetContexts()`, `getPerpDexs()` | Active perpetual markets sorted by 24-hour volume, or a list of HIP-3 DEXs |
| `get_hyperliquid_snapshot` | `resolveAsset()`, `getOrderBook()`, `getPerpAssetContexts()` | Best bid and ask, spread in basis points, order book depth and perpetual market data |
| `get_hyperliquid_history` | `getCandles()`, `getFundingHistory()` | Price range, percentage change, volume and average hourly funding |
| `get_hyperliquid_account` | `getPerpAccountSummary()`, `getSpotBalances()`, `getOpenOrders()` | Positions, Spot balances and open orders for a public address |

The history tool weights each candle's closing price by that candle's volume when calculating its average price. It is therefore different from a VWAP calculated from every individual trade.

### Connect the custom server {#connect-custom}

Run `pwd` in the project directory to get its absolute path. Use absolute paths so the client can start the server from any working directory:

```json
{
  "mcpServers": {
    "hyperliquid-custom": {
      "command": "node",
      "args": ["/absolute/path/hyperliquid-mcp/hyperliquid-mcp-server.mts"]
    }
  }
}
```

For Claude Code, replace the path and run:

```sh
claude mcp add hyperliquid-custom -- node /absolute/path/hyperliquid-mcp/hyperliquid-mcp-server.mts
```

### Add Hyperliquid resources and prompts to an MCP client {#resources-prompts}

Tools let the model request data. Resources let the user or client attach data to a conversation, and prompts provide reusable instructions. The custom server includes both, for clients that support them.

| Type | Name or URI | Contents |
| --- | --- | --- |
| Resource | `hyperliquid://markets/main` | The 25 main perpetual markets by 24-hour volume |
| Resource template | `hyperliquid://market/{market}` | A snapshot such as `hyperliquid://market/BTC` or `hyperliquid://market/HYPE%2FUSDC` |
| Prompt | `hyperliquid_market_report` | Instructions for a factual report on one market |

### Reduce repeated Hyperliquid API requests {#caching}

AI assistants often call the same tool several times in one conversation. The custom server keeps successful responses for five seconds and shares a pending request when identical calls arrive together. The cache holds at most 200 entries. Failed requests are removed so the next call can try again.

To disable caching when reusing the module, call `createHyperliquidMcpServer({ cacheMs: 0 })`. The response's `retrievedAt` field is the time the server assembled the response; the order book's `bookTime` is the exchange timestamp. For continuous updates, use [Hyperliquid WebSocket streams](/guides/websockets). See also [Hyperliquid API rate limits](/guides/rate-limits).

## Security for Hyperliquid MCP servers {#security}

Neither server loads a private key. For account queries, give the assistant only the public address of the main account or subaccount. Keep in mind that the data returned to an AI client may be sent to that client's model provider.

If you extend the server to submit signed orders, keep the signer on a server you control. Use a dedicated Hyperliquid API wallet with an expiry and the minimum permissions needed, disable withdrawals, and apply strict IP whitelists wherever supported. Preview orders on Testnet and require user confirmation before sending them. See [Hyperliquid API wallets](/guides/api-key).

## Troubleshoot the Hyperliquid MCP server {#troubleshooting}

| Problem | Solution |
| --- | --- |
| The client cannot start the server | Check `node -v` and `npx -v`. A desktop client may not inherit your terminal's PATH; set `command` to the absolute path printed by `which node` or `which npx`. |
| The client reports invalid JSON | A stdio MCP server must write only protocol messages to standard output. Write diagnostics with `console.error`, which uses standard error. |
| Unknown market or empty results | Use `BTC`, `HYPE/USDC` or `xyz:NVDA`. Check that the market is listed on the selected network. |
| Account appears empty | Use the main account address rather than an API wallet address. For HIP-3 positions in the custom server, pass the HIP-3 DEX name in `dex`. |
| Rate limit error | Wait before retrying, reduce the number of calls and keep caching enabled. |

## Hyperliquid MCP server questions {#faq}

### What is a Hyperliquid MCP server?

A Hyperliquid MCP server connects AI assistants to the Hyperliquid API through the Model Context Protocol. The assistant can call tools to read Hyperliquid prices, order books, candles, funding rates and public account data.

### How do I connect Claude to Hyperliquid?

Install Node.js, then add hyperliquid-api-mcp to Claude Desktop using npx -y hyperliquid-api-mcp. In Claude Code, run claude mcp add hyperliquid -- npx -y hyperliquid-api-mcp.

### Does a Hyperliquid MCP server need an API key?

No. The ready-made server and the custom server in this guide read public Hyperliquid data. To read an account, provide its public wallet address.

### Can the Hyperliquid MCP server place orders?

No. Both servers described here are read-only. They cannot place or cancel orders, transfer funds or sign transactions.

### Does the Hyperliquid MCP server support Spot, HIP-3 and Testnet?

Yes. Use pairs such as HYPE/USDC for Spot markets and names such as xyz:NVDA for HIP-3 markets. Start either server with --testnet to read Hyperliquid Testnet data.

### Which Hyperliquid symbols should I use?

Use the base coin for perpetual markets, such as BTC or ETH, rather than BTCUSDT. Use a pair such as HYPE/USDC for Spot and a DEX prefix such as xyz: for HIP-3.

## Complete Hyperliquid MCP server program {#complete-program}

<<< @/../examples/hyperliquid-mcp-server.ts

## Use an MCP server with other crypto exchanges {#other-exchanges}

The open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server) reads data from Hyperliquid and nine other exchanges through the SDKs from [Siebly](https://siebly.com/). To build a multi-exchange server yourself, follow the [crypto MCP server guide](https://docs.siebly.com/hyperliquid/guides/mcp-server.html).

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

## Related Hyperliquid API guides {#related}

- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid order book API](/guides/hyperliquid-order-book-api)
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api)
- [Claude Code crypto trading bot](/guides/claude-code-crypto-trading-bot)
- [AI crypto trading bot](/guides/ai-crypto-trading-bot)
- [Binance MCP server](https://docs.siebly.com/binance/guides/binance-mcp-server.html)
- [OKX MCP server](https://docs.siebly.com/okx/guides/okx-mcp-server.html)
- [Bybit MCP server](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html)
- [Coinbase MCP server](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html)
- [Bitget MCP server](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html)
- [KuCoin MCP server](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html)
- [Gate.io MCP server](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html)
- [Kraken MCP server](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html)
- [HTX MCP server](https://docs.siebly.com/htx/guides/htx-mcp-server.html)
