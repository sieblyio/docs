---
title: "Claude Code trading bot: build a crypto trading bot in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a Claude Code crypto trading bot for Hyperliquid, Binance and eight other exchanges. Set up CLAUDE.md, give Claude live market data from the Siebly SDKs and run a paper trading bot with fixed limits."
faq:
  - q: "Can Claude Code build a crypto trading bot?"
    a: "Yes. Claude Code can read and edit a TypeScript project that uses the Siebly exchange SDKs. This guide adds project instructions, a read-only review agent and a paper trading program for 10 crypto exchanges."
  - q: "Can Claude Code run a trading bot automatically?"
    a: "A program can call Claude Code in non-interactive mode with claude -p and request structured JSON output. In this guide, the program sends Claude market summaries, checks its proposed decisions and records simulated trades."
  - q: "Does this Claude Code trading bot need exchange API keys?"
    a: "No. It reads public market data and only simulates trades. You need access to Claude Code, and calls to Claude use your Claude account or API allowance."
  - q: "Which exchanges does the Claude Code trading bot support?"
    a: "Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, through one Siebly TypeScript SDK for each exchange."
---

# Claude Code trading bot for Hyperliquid and 9 other exchanges {#claude-code-crypto-trading-bot}

Build a **Claude Code trading bot** that uses Claude in two ways. First, Claude Code helps you read and extend a TypeScript project with instructions tailored to the [Siebly](https://siebly.io/) SDKs. Then the program itself calls Claude Code to propose buy, sell or hold decisions from crypto market data.

The bot starts with Hyperliquid and supports nine other exchanges. It records simulated trades only and has no command that sends orders to an exchange.

## How the Claude Code crypto trading bot works

1. The `init` command creates project instructions in `CLAUDE.md`, a review agent and settings that block Claude's file tools from reading environment files.
2. The program downloads completed candles through the Siebly SDKs.
3. It sends a summary of the markets and the paper accounts to `claude -p`.
4. Claude returns structured JSON decisions.
5. The program applies fixed order and position limits, updates the paper accounts and prints a report.

If you want an interactive assistant that can request order books while you chat, see the [crypto MCP server guide](/guides/mcp-server). To connect a language model through a Chat Completions API instead, see the [AI crypto trading bot guide](/guides/ai-crypto-trading-bot).

## Claude Code trading bot SDKs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Bitcoin market | Candle method |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | `getCandles()` |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | `getKlines()` |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | `getKline()` |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | `getHistoricCandles()` |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | `getSpotCandles()` |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | `getKlines()` |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | `getSpotCandles()` |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | `getPublicProductCandles()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | `getCandles()` |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` |

All candle requests are public and need no API key. The program excludes the current unfinished interval. Coinbase four-hour candles are built from hourly candles, and HTX daily candles are built from four-hour candles. Each exchange has its own paper account in its quote currency: USDC for Hyperliquid, USD for Coinbase and Kraken, and USDT for the other exchanges.

## Install the trading bot project {#install}

Use Node.js 24 or later on Linux or macOS, or on Windows through Windows Subsystem for Linux. Install [Claude Code](https://code.claude.com/docs/en/overview) and sign in by running `claude`.

```sh
mkdir claude-crypto-bot
cd claude-crypto-bot
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `claude-code-crypto-trading-bot.mts`, then initialise the project:

```sh
node claude-code-crypto-trading-bot.mts init
npx tsc -p tsconfig.bot.json
```

The initialisation command stops without writing anything if one of its destination files already exists.

| File | Purpose |
| --- | --- |
| `CLAUDE.md` | Tells Claude Code which SDKs the project uses, how to run the bot and how to handle credentials. |
| `.claude/agents/bot-reviewer.md` | Defines a subagent that can read and search project files but cannot edit them. |
| `.claude/settings.json` | Denies Claude's file tools access to `.env` and `.env.*` files. |
| `.gitignore` | Excludes credentials, dependencies and saved bot data from source control. |
| `tsconfig.bot.json` | Enables strict TypeScript checking for the bot. |

## Build and extend the bot with Claude Code

Start an interactive session in the project directory:

```sh
claude
```

For example, ask:

```text
Read claude-code-crypto-trading-bot.mts and explain how it downloads Hyperliquid candles and applies paper trading limits. Do not change any files.
```

Then ask for a specific change:

```text
Add the percentage of each paper account held in cash to the account summary. Keep all existing order limits and keep the bot in simulation mode. Run npx tsc -p tsconfig.bot.json when you finish.
```

Ask the review agent to check the result:

```text
Use the bot-reviewer agent to review the current trading bot and report any problems.
```

`CLAUDE.md` provides context to Claude. The limits enforced by the TypeScript program are what prevent a proposed trade from exceeding your settings. Review generated changes before running them.

## Read live market data without calling Claude {#snapshot}

```sh
node claude-code-crypto-trading-bot.mts snapshot --exchanges hyperliquid --assets BTC,ETH
node claude-code-crypto-trading-bot.mts snapshot --save market-data.json
node claude-code-crypto-trading-bot.mts snapshot --testnet
```

The default snapshot downloads 48 closed hourly candles for Bitcoin from all 10 exchanges. Each market summary contains the latest close, percentage change, high, low, six-candle and 24-candle closing averages, and the latest 24 closes. If an exchange fails or returns incomplete data, its market is marked as unavailable.

The `--testnet` option reads public Hyperliquid Testnet data only. Use a separate paper account file for Testnet because the program rejects a saved account from a different network.

## Run the Claude Code paper trading bot {#run}

```sh
node claude-code-crypto-trading-bot.mts run --claude --exchanges hyperliquid,binance --assets BTC,ETH --state paper-account.json
```

Claude receives a JSON Schema describing the expected response. Each decision names an exchange and an asset, selects `buy`, `sell` or `hold`, and gives a short reason. A buy specifies the amount to spend in the quote currency. A sell closes the entire paper position.

The request runs in a temporary directory. The program disables Claude's built-in tools and blocks MCP tools, and it passes only selected environment variables to the Claude process. If Claude fails, times out after 120 seconds or returns invalid data, the program exits and leaves the previous paper account unchanged.

Each new candle can be processed once per market when you save the paper account. Running the same saved data again does not call Claude for markets that have already been processed.

Repeat the run five times, waiting five minutes between runs:

```sh
node claude-code-crypto-trading-bot.mts run --claude --exchanges hyperliquid --interval 1h --state paper-account.json --samples 5 --every 300
```

With hourly candles, most of these checks find no new candle and do not call Claude.

## Set paper trading limits {#limits}

```sh
node claude-code-crypto-trading-bot.mts run --claude --exchanges hyperliquid --capital 2000 --max-order 40 --max-position 150 --slippage 5 --state paper-limited.json
```

| Option | Default | Description |
| --- | --- | --- |
| `--assets` | `BTC` | Up to six unique asset symbols. |
| `--exchanges` | All ten | Comma-separated exchange values from the table above. |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d`. |
| `--lookback` | `48` | Number of closed candles, from 24 to 300. |
| `--capital` | `1000` | Starting cash for each exchange's paper account. |
| `--max-order` | `50` | Maximum value of one simulated buy. |
| `--max-position` | `200` | Maximum position value after a buy, using the latest close before slippage. |
| `--slippage` | `5` | Difference between the closing price and simulated fill price, in basis points. |
| `--state` | None | File that preserves paper accounts between runs. Without it, each run starts with new accounts. |

The bot rejects purchases that exceed cash, the order limit or the position limit. It rejects sales when there is no holding, so it does not open short positions. Live runs and runs that call Claude also skip data whose latest completed interval ended more than two intervals ago.

Simulated fills use the latest closed candle price adjusted for slippage. The simulation does not include exchange trading costs, funding payments or liquidations. Hyperliquid and HTX candles come from perpetual markets, but the simulation treats every position as a fully paid long holding.

## Apply your own decisions and export paper trades {#replay}

To check the trading rules without calling Claude, save this as `decisions-buy.json`:

```json
{
  "decisions": [
    {
      "exchange": "hyperliquid",
      "asset": "BTC",
      "action": "buy",
      "amount": 25,
      "reason": "Manual paper trading example"
    }
  ]
}
```

Apply it to the market data saved earlier, then export the trades:

```sh
node claude-code-crypto-trading-bot.mts run --input market-data.json --decisions decisions-buy.json --state paper-manual.json
node claude-code-crypto-trading-bot.mts export --state paper-manual.json --out paper-trades.csv
```

The export also works while the market data is unavailable because it reads only the paper account file. The program writes a new output file and does not overwrite an existing one.

The paper account itself is replaced atomically. A lock file prevents two runs from changing the same account at once. If the process is forcibly stopped, check that it is no longer running before deleting the remaining `.lock` file.

## Serve market summaries to Claude Code or another application {#serve}

```sh
node claude-code-crypto-trading-bot.mts serve --exchanges hyperliquid,binance --port 8787
```

In another terminal:

```sh
curl http://127.0.0.1:8787/markets
```

The server listens only on the local computer. `GET /markets` returns market summaries cached for up to 30 seconds, and `GET /health` returns the server status. The server does not call Claude or change paper accounts.

## Secure your API keys

Keep Claude credentials and exchange credentials outside source control. If you add exchange API keys or a signing wallet, use strict IP whitelists wherever supported and grant only the minimum permissions required. Disable withdrawals. Apply the same minimum permissions and IP restrictions, where available, to any model provider API key.

Claude Code's deny rules restrict its own file tools; they are not a replacement for operating system permissions. Store secrets in environment variables or a secrets manager, and do not paste them into prompts.

## Frequently asked questions

### Can Claude Code build a crypto trading bot?

Yes. Claude Code can read and edit a TypeScript project that uses the Siebly exchange SDKs. This guide adds project instructions, a read-only review agent and a paper trading program for 10 crypto exchanges.

### Can Claude Code run a trading bot automatically?

A program can call Claude Code in non-interactive mode with `claude -p` and request structured JSON output. The program sends Claude market summaries, checks its proposed decisions and records simulated trades.

### Does this Claude Code trading bot need exchange API keys?

No. It reads public market data and only simulates trades. You need access to Claude Code, and calls to Claude use your Claude account or API allowance.

### Which exchanges does the Claude Code trading bot support?

Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, through one Siebly TypeScript SDK for each exchange.

## Complete Claude Code trading bot program {#complete-program}

<<< @/../examples/claude-code-crypto-trading-bot.ts

## Related Claude Code and crypto trading bot guides {#related}

- [AI crypto trading bot](/guides/ai-crypto-trading-bot): connect a language model to exchange tools.
- [Crypto MCP server](/guides/mcp-server): give interactive AI clients access to order books.
- [Crypto paper trading API](/guides/crypto-paper-trading-api): simulate orders across exchanges.
- [Hyperliquid trading bot](/guides/trading-bot): backtest and build a Hyperliquid bot.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
- [Hyperliquid documentation](https://docs.siebly.com/hyperliquid/): explore the Hyperliquid TypeScript SDK.
