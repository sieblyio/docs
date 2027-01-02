---
title: "Build a Hyperliquid trading bot in TypeScript: live orders and backtesting"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid trading bot in TypeScript with @siebly/hyperliquid-api. Backtest a strategy, run several perpetual markets over one WebSocket, monitor a dashboard and send Testnet or Mainnet orders."
faq:
  - q: "How do I build a Hyperliquid trading bot in TypeScript?"
    a: "Install @siebly/hyperliquid-api, load recent candles with RestClient.getCandles(), subscribe to the candle stream with WebsocketClient, calculate your signal when a candle closes, and send orders with RestClient.submitLimitOrder() signed by an approved API wallet. Start in dry run mode, then on Testnet."
  - q: "Can I test a Hyperliquid trading bot without real funds?"
    a: "Yes. The example bot runs as a dry run by default and only prints the orders it would send. Set HYPERLIQUID_BOT_LIVE=true to place orders on Testnet, which uses separate test funds and a separate Testnet API wallet."
  - q: "Does a Hyperliquid trading bot need an API key?"
    a: "Reading candles and streaming updates needs no credentials. Placing or cancelling orders needs an API wallet (agent wallet) approved by your main account, passed as privateKey together with the main accountAddress."
---

# Build a Hyperliquid trading bot in TypeScript

A Hyperliquid trading bot is a Node.js process that reads market data, decides when to trade, and sends signed orders through the Hyperliquid API. With the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK, the bot calls typed methods for candles, streams, positions and orders, and the SDK handles request signing, nonces, asset IDs and WebSocket reconnects.

The example on this page is a moving average crossover bot for BTC perpetuals. It loads recent 5 minute candles, follows the candle stream, and acts when a candle closes and the 9 period average crosses the 21 period average. It runs as a dry run by default, so it prints the orders it would send without signing anything. The crossover is a simple, readable signal for showing the structure of a bot. Replace it with your own rules.

## What the bot does

1. **Load history:** `RestClient.getCandles()` returns recent BTC candles, so the averages are ready before the first live update.
2. **Stream candles:** `WebsocketClient` subscribes to `{ type: 'candle', coin: 'BTC', interval: '5m' }`. Hyperliquid sends updates for the open candle, so the bot treats a candle as closed when a candle with a later open time arrives.
3. **Calculate the signal:** when a candle closes, the bot compares the fast and slow simple moving averages of the closes on this candle and the previous one.
4. **Check the position:** `getPerpAccountSummary()` returns the signed BTC position size, so the bot knows whether it is long, short or flat.
5. **Place orders:** `submitLimitOrder()` sends an IOC limit order priced 1% through the latest close. An opposite position is closed first with a reduce-only order.
6. **Clear stale orders:** before acting, `getOpenOrders()` and `cancelOrders()` remove any open BTC orders left by the bot.

## Run the bot

Use Node.js 24, which runs TypeScript files directly.

```sh
npm install @siebly/hyperliquid-api
```

Save the example below as `trading-bot.mts` and start it:

```sh
node trading-bot.mts
```

Without extra settings, the bot connects to Testnet and runs as a dry run. It prints the candles it loaded, then each signal and the order it would send:

```text
Loaded 51 closed 5m BTC candles. Network: Testnet. Mode: dry run.
```

After that, the bot prints each signal and the order it would send when a crossover happens. Stop the bot with Ctrl+C.

## Place Testnet orders

To let the bot place orders, create a Testnet account, fund it with test USDC and approve a Testnet API wallet on the [Testnet API page](https://app.hyperliquid-testnet.xyz/API). Put the Testnet API wallet key and the account address in a private `.env` file and add that file to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111 # Your Testnet account
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222 # Your Testnet API wallet key
HYPERLIQUID_BOT_LIVE=true # Send orders instead of printing them
```

```sh
node --env-file=.env trading-bot.mts
```

The bot stays on Testnet unless `HYPERLIQUID_TESTNET=false` is set. Mainnet and Testnet have separate balances and separate API wallet approvals, so move to Mainnet only after the bot behaves as you expect on Testnet, and use a Mainnet account and API wallet.

## Example bot

<<< @/../examples/trading-bot.ts

## Order prices and sizes

Hyperliquid rejects prices that break its precision rules, and the SDK checks them before signing. Integer prices are always accepted. Other perpetual prices can have at most 5 significant figures and at most `6 - szDecimals` decimal places. The bot reads `szDecimals` from `resolveAsset('BTC')` and rounds its IOC price towards the market within those limits. It also floors the order size to `szDecimals` and writes prices and sizes without trailing zeros.

Hyperliquid rejects orders worth less than 10 USDC (price times size), so keep `ORDER_SIZE` large enough for the current BTC price. Reduce-only closing orders use the open position size.

## Order results

A fulfilled `submitLimitOrder()` call does not mean the order was accepted. The bot reads `response.data.statuses[0]` and reports `filled`, `resting` or `error`. An IOC order does not rest, so a partial fill leaves the rest unfilled. For longer running bots, follow [account order updates and fills](/guides/private-streams) over WebSocket instead of polling, and see [order results](/guides/errors#order-results) for the status shapes.

## Running a bot safely

- Use a dedicated API wallet for the bot, and give it an expiry.
- Keep the API wallet key on a server you control, never in browser code or a public repository.
- Apply strict IP whitelists on your servers and infrastructure wherever supported, and grant only the minimum required permissions.
- Keep a dry run or Testnet step in your workflow whenever you change the signal or the order logic.
- Handle shutdown: the example closes its WebSocket on Ctrl+C. Stopping the bot does not cancel open orders or close positions.

See [rate limits](/guides/rate-limits) before you run several bots or markets from one address, and [production usage](/guides/production) for timeouts and recovery.

## Run a Hyperliquid trading bot on several markets {#multi-market-bot}

The [multi-market bot](#complete-multi-market-program) uses one WebSocket connection for up to 10 Hyperliquid perpetual markets. It can replay historical candles, simulate trades on live data and send signed orders. It saves its progress to a JSON file so that a restart does not act twice on the same candle. All modes default to Testnet. Add `--mainnet` to use Mainnet.

Save the multi-market program as `hyperliquid-multi-market-bot.mts`. It uses Node.js 24 or later and needs only `@siebly/hyperliquid-api`.

### Backtest a Hyperliquid trading bot {#backtest}

```sh
node hyperliquid-multi-market-bot.mts backtest --mainnet --coins BTC,ETH,SOL --interval 1h --bars 500 --csv backtest.csv --json backtest.json
node hyperliquid-multi-market-bot.mts backtest --coins BTC --interval 15m --fast 5 --slow 20 --stop 0.02
```

The backtest reads closed candles with `getCandles()`. At the close of each candle, it calculates the moving averages used by the live bot. A crossover or stop calculated on one candle is simulated at the opening price of the next candle, with the `--slippage` allowance added to buys or subtracted from sells. Any position still open at the end is closed at the final candle's closing price.

<<< @/../examples/hyperliquid-multi-market-bot.ts#signals

| Report field | Meaning |
| --- | --- |
| `fills` | Number of simulated opening and closing fills |
| `skipped` | Entries omitted because the order value was below 10 USDC or above `--max-exposure` |
| `gaps` | Places where consecutive candles are more than one interval apart |
| `turnover` | Sum of the values of all simulated fills, in USDC |
| `closedPnl` | Change in value from simulated closed positions, in USDC |
| `maxDrawdown` | Largest fall, in USDC, from a previous peak in simulated PnL, measured at candle closes and at the final close |

Each market is backtested independently, so the historical report does not apply `--max-exposure` to the sum of all markets. The live run does. Historical results do not include funding payments or changes in liquidity. Write output files to new paths; the program refuses to overwrite an existing CSV or JSON file.

### Start a multi-market dry run and dashboard {#multi-market-run}

```sh
node hyperliquid-multi-market-bot.mts run --coins BTC,ETH,SOL --interval 5m --notional 25 --max-exposure 75 --serve
```

Open `http://127.0.0.1:8787` to see the latest prices, the last processed candle, simulated positions and recent events. `/api/status` returns the same information as JSON. The dashboard listens on localhost and accepts only read requests. Use `--port` to change its port. This dry run needs no API wallet.

On its first start, the bot downloads closed candles and records the latest one without trading on historical signals. When a candle closes, the WebSocket stream causes the bot to download recent candles again. A polling timer checks for missing closed candles up to three times per interval, and reconnection also refreshes the data.

| Option | Default | Purpose |
| --- | --- | --- |
| `--coins` | `BTC,ETH,SOL` | Main Hyperliquid perpetual markets, up to 10 |
| `--interval` | `5m` | Candle interval, from `1m` to `1d` |
| `--fast`, `--slow` | `9`, `21` | Moving average periods |
| `--notional` | `25` | Maximum value in USDC for a new position, before rounding the size down |
| `--max-exposure` | `100` | Maximum combined value of positions allowed when opening a new one |
| `--stop` | `0.03` | Close a position if a closed candle is 3% against its entry price; `0` disables this check |
| `--slippage` | `0.005` | Price allowance for IOC orders, as a fraction |
| `--state` | Based on network and mode | Path to the saved bot state |
| `--seconds` | Runs until stopped | Stop automatically after this many seconds |

Stops are checked only when a candle closes. They are not resting stop orders on Hyperliquid. For exchange-held protective orders, see [Hyperliquid stop-loss and take-profit orders](/guides/orders#hyperliquid-order-manager).

### Send orders from the multi-market bot {#multi-market-orders}

Create a separate API wallet for each bot and use an account or subaccount dedicated to that bot. The bot manages the positions it finds in the selected markets, including positions opened manually. Store the credentials in a private `.env` file, then run:

```sh
node --env-file=.env hyperliquid-multi-market-bot.mts run --coins BTC,ETH --interval 5m --notional 25 --max-exposure 50 --execute
```

`--execute` requires `HYPERLIQUID_ACCOUNT_ADDRESS` and `HYPERLIQUID_API_WALLET_KEY`. Sending orders on Mainnet requires both `--execute` and `--mainnet`. Keep signing keys on a protected server and give the API wallet an expiry. Use strict IP whitelists on servers and infrastructure wherever supported, and grant only the minimum permissions needed.

The bot sizes each order from the IOC limit price and floors the quantity to the market's `szDecimals`. Before reversing a position, it sends a reduce-only order. If that order is rejected or only partly filled, the bot stops without opening the opposite position. When checking `--max-exposure` in order-sending mode, the bot includes all positions and the value of open orders on the main perpetual DEX. This multi-market program does not cancel existing orders.

### Restart the bot and check interrupted orders {#multi-market-restart}

The bot writes the processed candle and the client order ID to disk before submitting an order. If a request times out, the order remains in the state file as unresolved. Stop the bot and check that order with the same market, network and interval settings:

```sh
node --env-file=.env hyperliquid-multi-market-bot.mts check --coins BTC,ETH --interval 5m
```

Add `--mainnet` only if the original bot was sending Mainnet orders. The `check` command reads `HYPERLIQUID_ACCOUNT_ADDRESS` and looks up unresolved orders without needing the API wallet key. It never sends a replacement order. If Hyperliquid cannot find the order, inspect the account's open orders and trade history before changing the state file.

On restart, the bot checks the latest closed candle only if it has not already processed it. It skips a candle that closed more than two intervals ago. Use a different `--state` path when changing markets, intervals, moving average periods or stop settings. A lock file prevents two processes from using the same state file. After a forced termination, confirm that the process has stopped before deleting a remaining `.lock` file.

Dry-run positions are also saved. To start a new simulation, choose another state file or delete the old dry-run state while the bot is stopped.

## Frequently asked questions

### How do I build a Hyperliquid trading bot in TypeScript?

Install `@siebly/hyperliquid-api`, load recent candles with `RestClient.getCandles()`, subscribe to the candle stream with `WebsocketClient`, calculate your signal when a candle closes, and send orders with `RestClient.submitLimitOrder()` signed by an approved API wallet. Start in dry run mode, then on Testnet.

### Can I test a Hyperliquid trading bot without real funds?

Yes. The example runs as a dry run by default and only prints the orders it would send. Set `HYPERLIQUID_BOT_LIVE=true` to place orders on Testnet, which uses separate test funds and a separate Testnet API wallet.

### Does a Hyperliquid trading bot need an API key?

Reading candles and streaming updates needs no credentials. Placing or cancelling orders needs an API wallet (agent wallet) approved by your main account, passed as `privateKey` together with the main `accountAddress`. See [API wallet setup](/guides/api-key).

## Where to go next

- [Hyperliquid API SDK quickstart](/getting-started)
- [Build a Hyperliquid grid trading bot](/guides/hyperliquid-grid-bot)
- [Place and cancel Hyperliquid orders](/guides/orders)
- [Generate and rotate Hyperliquid API wallets](/guides/api-key#rotate-api-wallet)
- [WebSocket streams](/guides/websockets)
- [Is there a Hyperliquid TypeScript SDK?](/faq/is-there-a-hyperliquid-typescript-sdk)
- [How do I use the Hyperliquid API in Node.js?](/faq/how-do-i-use-the-hyperliquid-api-in-nodejs)
- [Use the Siebly SDKs from an MCP server or AI agent](/guides/mcp-server)
- [TradingView webhook alerts to crypto exchange orders](/guides/tradingview-webhook)
- [Crypto trading bot in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Build a Hyperliquid Telegram bot](/guides/hyperliquid-telegram-bot)
- [Hyperliquid API and SDK overview on Siebly](https://siebly.io/)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## More Hyperliquid and cross-exchange documentation

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

## Complete multi-market Hyperliquid trading bot program {#complete-multi-market-program}

<<< @/../examples/hyperliquid-multi-market-bot.ts

## Claude Code crypto trading bot {#claude-code-crypto-trading-bot}

To set up a Claude Code project and run a paper trading bot on Hyperliquid and nine other exchanges, see the [Claude Code trading bot guide](/guides/claude-code-crypto-trading-bot).
