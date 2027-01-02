---
title: "AI trading bot in TypeScript: build a crypto trading agent for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build an AI crypto trading bot in TypeScript. Give a language model market data tools for Hyperliquid and nine other exchanges with the Siebly SDKs, then check its proposed orders on Hyperliquid Testnet."
faq:
  - q: "What is an AI trading bot?"
    a: "An AI trading bot uses a machine learning model or a large language model to analyse market data and propose or place orders. In this guide, a language model calls tools built with the Siebly SDKs and can propose one order per run. The application checks that proposal before sending anything to Hyperliquid Testnet."
  - q: "How do I build an AI trading bot for crypto?"
    a: "Install the Siebly SDK for each exchange, expose market data to a language model as tools, and write a loop that returns tool results to the model. Start with a dry run. Add fixed order limits, test on a testnet and restrict the credentials that can place orders."
  - q: "Can ChatGPT or another LLM place crypto orders?"
    a: "A language model that supports tool calling can request actions from a program connected to an exchange. In this example, the model can only record an order proposal. Your program decides whether to submit it, and it never gives the model an exchange key."
  - q: "Do I need exchange API keys to run an AI trading bot?"
    a: "No exchange credentials are needed for the dry run in this guide, because the order books and candles are public. The model provider may require its own API key. Sending Testnet orders requires a dedicated Hyperliquid Testnet API wallet."
  - q: "Which crypto exchanges can the AI trading bot read?"
    a: "Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, through one Siebly SDK for each exchange."
---

# AI trading bot in TypeScript: build a crypto trading agent for 10 exchanges

This AI trading bot connects a language model to crypto exchanges through the open-source [Siebly SDKs](https://siebly.io/). The model calls tools to read order books from Hyperliquid and nine other exchanges, plus Hyperliquid candles. It can propose a single Hyperliquid order, which the program checks against fixed limits.

Each run is a dry run by default. Add `--testnet-order` to send an accepted proposal to Hyperliquid Testnet. The program has no Mainnet order mode. If you want to connect Claude or Cursor to exchange data without writing an agent loop, start with the [crypto MCP server guide](/guides/mcp-server).

## How the AI trading bot works

1. The program asks the model to analyse BTC, ETH or SOL and gives it four tool definitions.
2. The model calls tools for order books, a comparison across exchanges, or closed hourly candles.
3. The program runs each tool through the relevant Siebly SDK and returns the result to the model.
4. The model either finishes without a trade or records one order proposal.
5. After the model finishes, the program fetches a fresh Hyperliquid order book, applies its own price and size rules, and prints or submits the order.

The model never receives an exchange private key, and it cannot withdraw funds or cancel orders. It also receives no account data: positions and open orders are checked locally just before submission.

| Tool | What it returns |
| --- | --- |
| `get_order_book` | Best bid and ask, spread and five levels on each side for one exchange |
| `compare_exchanges` | Best bid and ask from all 10 exchanges, with an error entry for any exchange that fails |
| `get_hyperliquid_candles` | The latest 12 closed hourly candles |
| `propose_order` | Records a buy or sell proposal between 11 and 25 USDC |

## SDKs for an AI crypto trading bot

| Exchange | Siebly SDK | Tool exchange name | BTC market |
| --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/) | `hyperliquid` | `BTC` perpetual, USDC |
| Binance | [`binance`](https://docs.siebly.com/binance/) | `binance` | `BTCUSDT` Spot |
| Bybit | [`bybit-api`](https://docs.siebly.com/bybit/) | `bybit` | `BTCUSDT` Spot |
| OKX | [`okx-api`](https://docs.siebly.com/okx/) | `okx` | `BTC-USDT` Spot |
| Bitget | [`bitget-api`](https://docs.siebly.com/bitget/) | `bitget` | `BTCUSDT` Spot |
| KuCoin | [`kucoin-api`](https://docs.siebly.com/kucoin/) | `kucoin` | `BTC-USDT` Spot |
| Gate.io | [`gateio-api`](https://docs.siebly.com/gateio/) | `gateio` | `BTC_USDT` Spot |
| Coinbase | [`coinbase-api`](https://docs.siebly.com/coinbase/) | `coinbase` | `BTC-USD` Spot |
| Kraken | [`@siebly/kraken-api`](https://docs.siebly.com/kraken/) | `kraken` | `XBTUSD` Spot |
| HTX | [`@siebly/htx-api`](https://docs.siebly.com/htx/) | `htx` | `btcusdt` Spot |

Every comparison result includes its quote currency, since prices quoted in USDC, USDT and USD are not directly interchangeable. See [Siebly.com](https://siebly.com/) for an overview of the SDKs.

## Install and run a dry run

Use Node.js 24 or later.

```sh
mkdir ai-crypto-trading-bot
cd ai-crypto-trading-bot
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) below as `ai-crypto-trading-bot.mts`. To check the exchange connections before connecting a model, run:

```sh
node ai-crypto-trading-bot.mts BTC --inspect
```

The program uses an OpenAI-compatible Chat Completions API. Choose a model that supports function or tool calling. Create a `.env` file, add `.env` to `.gitignore`, and set the model name and the model provider's key:

```dotenv
LLM_MODEL=your-model-name
LLM_API_KEY=your-model-provider-key
```

```sh
node --env-file=.env ai-crypto-trading-bot.mts BTC
node --env-file=.env ai-crypto-trading-bot.mts ETH --testnet
```

Without `--testnet`, Hyperliquid market data comes from Mainnet. With `--testnet`, it comes from Hyperliquid Testnet. The other nine exchanges always provide Mainnet Spot data, which can differ from Testnet prices.

### Connect another model provider or a local model

Set `LLM_CHAT_COMPLETIONS_URL` to the full Chat Completions URL of another provider. For a local Ollama server, use a model that supports tools:

```dotenv
LLM_CHAT_COMPLETIONS_URL=http://localhost:11434/v1/chat/completions
LLM_MODEL=your-local-model-name
```

Local servers can run without `LLM_API_KEY`. Remote model endpoints must use HTTPS. Restrict your model provider key to the projects or models the bot needs, enable a strict IP whitelist on that key where the provider supports it, and grant only the minimum permissions required.

## Send a proposed order to Hyperliquid Testnet

Create a dedicated [Hyperliquid API wallet](/guides/api-key) with an expiry on [Hyperliquid Testnet](/guides/testing-environments). Give the bot only the permissions it needs to trade, and apply strict IP whitelists on your server or infrastructure wherever supported. Never put the main wallet's private key in this program.

Add these values to the same private `.env` file:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=your-testnet-account-address
HYPERLIQUID_API_WALLET_KEY=your-testnet-api-wallet-key
```

Replace both placeholders with your Testnet values, then run:

```sh
node --env-file=.env ai-crypto-trading-bot.mts BTC --testnet-order
```

## Checks applied to every proposed order

- The model must read Hyperliquid market data before it proposes an order. The program records at most one proposal per run.
- The proposal must be worth between 11 and 25 USDC. The model chooses the side and the value; the program takes the price from a fresh order book.
- A buy uses the current best bid and a sell uses the current best ask. The order is post-only, so the exchange rejects it if it would execute immediately.
- The program rounds the price and floors the size to the asset's precision. It stops if the spread is wider than 0.5%.
- The model has at most six turns and 12 tool calls. If either limit stops the run, no order is sent.
- Before submitting to Testnet, the program refuses to send an order if the account already has a position or an open order in that coin, or if the latest order book is more than 15 seconds old.
- A failed or timed-out submission is not retried automatically.

Run only one instance at a time for the same account, because two concurrent runs could both pass the account check. Stopping the program does not cancel a resting order or close a position. See [Hyperliquid order management](/guides/orders) to cancel orders and [account updates](/guides/private-streams) to follow fills.

## Complete AI trading bot program {#complete-program}

<<< @/../examples/ai-crypto-trading-bot.ts

## Use another exchange or run the bot repeatedly

To execute orders on another exchange, keep the same tool definitions and replace the Hyperliquid order section with that exchange's order method. The [crypto trading bot guide](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) lists the order method for all 10 SDKs. Read the balances first and use the exchange's testing environment where one is available. For those exchanges, create a dedicated API key with a strict IP whitelist and only the minimum required permissions, and leave withdrawals disabled.

To run the bot on a schedule, wait until one run has finished before starting the next. Keep a record of submitted orders so that a restart cannot place the same order twice. For continuous market data between runs, use a [crypto WebSocket API](/guides/crypto-websocket-api).

Language model output is variable, and text returned by any additional tool could contain instructions aimed at the model. Keep the validation in your own code even if you change the prompt. If you add news or web search tools, treat their content as untrusted input.

## Frequently asked questions

### What is an AI trading bot?

An AI trading bot uses a machine learning model or a large language model to analyse market data and propose or place orders. In this guide, a language model calls tools built with the Siebly SDKs and can propose one order per run. The application checks that proposal before sending anything to Hyperliquid Testnet.

### How do I build an AI trading bot for crypto?

Install the Siebly SDK for each exchange, expose market data to a language model as tools, and write a loop that returns tool results to the model. Start with a dry run. Add fixed order limits, test on a testnet and restrict the credentials that can place orders.

### Can ChatGPT or another LLM place crypto orders?

A language model that supports tool calling can request actions from a program connected to an exchange. In this example, the model can only record an order proposal. Your program decides whether to submit it, and it never gives the model an exchange key.

### Do I need exchange API keys to run an AI trading bot?

No exchange credentials are needed for the dry run in this guide, because the order books and candles are public. The model provider may require its own API key. Sending Testnet orders requires a dedicated Hyperliquid Testnet API wallet.

### Which crypto exchanges can the AI trading bot read?

Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, through one Siebly SDK for each exchange.

## Related Hyperliquid and AI agent guides

- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Build a Hyperliquid trading bot with fixed rules](/guides/trading-bot)
- [ChatGPT crypto trading bot](/guides/chatgpt-crypto-trading-bot)
- [Crypto MCP server for AI agents](/guides/mcp-server)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

## Claude Code crypto trading bot {#claude-code-crypto-trading-bot}

To set up a Claude Code project and run a paper trading bot on Hyperliquid and nine other exchanges, see the [Claude Code trading bot guide](/guides/claude-code-crypto-trading-bot).
