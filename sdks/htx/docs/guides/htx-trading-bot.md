---
title: "HTX trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build an HTX Spot trading bot with the @siebly/htx-api TypeScript SDK. Backtest moving averages, paper trade with live prices, send Spot orders and monitor the bot locally."
faq:
  - q: "How do I build an HTX trading bot in TypeScript?"
    a: "Install @siebly/htx-api and use SpotClient to read candles and prices, check your Spot balance and submit orders. The complete program in this guide supports up to five USDT pairs."
  - q: "Can I test an HTX trading bot without real money?"
    a: "Yes. Run a backtest on historical candles, preview the current signal, or use --paper to keep a simulated account based on live HTX prices."
  - q: "Which HTX trading pairs does this bot support?"
    a: "It supports HTX Spot pairs quoted in USDT, such as btcusdt and ethusdt. It does not use margin or futures accounts."
  - q: "Does stopping the HTX trading bot sell its assets?"
    a: "No. Stopping the program leaves existing assets in the account. The saved state file records the bot's holdings so it can continue when restarted."
---

# HTX trading bot in TypeScript and Node.js {#htx-trading-bot}

Build an HTX Spot trading bot with [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api), the HTX SDK from [Siebly](https://siebly.io/). The bot buys when a short moving average crosses above a longer moving average and sells its holding when the averages cross in the opposite direction. It also checks each position against a stop loss and a take profit.

## Install and backtest the HTX trading bot {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-trading-bot.mts`. Backtesting and previews do not require an API key.

```sh
node htx-trading-bot.mts backtest --symbols btcusdt,ethusdt
node htx-trading-bot.mts backtest --symbols btcusdt --interval 4h --fast 8 --slow 30
```

The backtest reads up to 500 closed candles for each pair. Each pair starts with simulated cash equal to `--value`. Signals and exits calculated from a closed candle are applied at the next candle's open. The backtest includes the cost set by `--cost-bps`, but does not simulate spread or round orders to HTX increments.

<<< @/../examples/htx-trading-bot.ts#backtest

## HTX trading bot settings {#settings}

<<< @/../examples/htx-trading-bot.ts#signals

| Option | Default | Description |
| --- | --- | --- |
| `--symbols` | `btcusdt` | One to five Spot pairs quoted in USDT |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `30m`, `1h`, `4h` or `1d` |
| `--fast`, `--slow` | `5`, `20` | Moving average lengths |
| `--value` | `20` | Target buy value in USDT |
| `--stop` | `3` | Sell when the current bid is this percentage below the average entry price; 0 disables it |
| `--target` | `6` | Sell when the current bid is this percentage above the average entry price; 0 disables it |
| `--deviation` | `0.1` | Percentage added to the ask for buys or subtracted from the bid for sells, up to 2 |
| `--max-orders` | `20` | Maximum saved buy and sell orders for this state file |
| `--cash` | `1000` | Initial simulated USDT for a new paper account |
| `--cost-bps` | `20` | Simulated trading cost per side for backtests and paper trading, in basis points |
| `--poll` | `30` | Seconds between checks in continuous mode |

The order limit includes sells. Leave room below it for the bot to close open positions.

## Preview signals and paper trade on HTX {#paper}

```sh
node htx-trading-bot.mts once --symbols btcusdt,ethusdt
node htx-trading-bot.mts run --symbols btcusdt,ethusdt --paper --serve
```

`once` checks each pair and exits. `run` repeats until you press Ctrl+C. The default preview prints proposed orders without saving them. If a live state file exists, the preview uses its holdings and processed candles.

With `--paper`, the program simulates fills at the current HTX bid or ask and saves the account in `htx-bot-paper.json`. The HTX SDK does not provide a testnet or demo trading switch; see [HTX testing environments](/guides/testing-environments).

Add `--serve` to open a read-only dashboard at `http://127.0.0.1:8791`. The dashboard listens on localhost and shows the latest signals, holdings and orders. Use `--port` to change the port.

## Create an HTX API key for the trading bot {#api-key}

Create an HTX API key with a strict IP whitelist and only the minimum permissions needed: read and Spot trading. Do not enable withdrawals. Store the key in a private `.env` file excluded from version control.

```dotenv
HTX_API_KEY=your_api_key
HTX_API_SECRET=your_api_secret
```

## Run the HTX trading bot with real orders {#live}

```sh
node --env-file=.env htx-trading-bot.mts run --symbols btcusdt,ethusdt --value 20 --live --serve
```

The bot uses your active HTX Spot account. Before sending an order, it reads the pair's trading rules, rounds the price and quantity, and checks minimum sizes and available balances. Buys reserve an extra amount for trading costs.

Orders are immediate-or-cancel limit orders. HTX cancels any quantity that cannot fill at the limit price or better. The bot sells only the quantity recorded from its own purchases, limited by the account's available balance. For buys, it reads the fill details and subtracts any trading cost deducted in the purchased asset. When a completed sale leaves a remainder smaller than one quantity increment, the bot clears that remainder from its saved holdings.

<<< @/../examples/htx-trading-bot.ts#orders

## Restart the HTX bot and check saved orders {#recovery}

The bot saves each client order ID before sending the order. Live orders are stored in `htx-bot-live.json`. It processes each closed candle once, while checking stop losses and take profits on every poll.

```sh
node --env-file=.env htx-trading-bot.mts status --symbols btcusdt,ethusdt
node --env-file=.env htx-trading-bot.mts cancel --symbols btcusdt,ethusdt
node --env-file=.env htx-trading-bot.mts cancel --symbols btcusdt,ethusdt --execute
```

Stop the running bot before using these commands. Use the same symbols, interval and moving average settings as the original run, or specify a separate `--state` file to start another bot. Add `--paper` to `status` to read paper trading state.

<<< @/../examples/htx-trading-bot.ts#recovery

If an order request times out, the bot stops and keeps the saved order. On the next start, it queries HTX by the client order ID and does not send a replacement. If HTX cannot find that order, check the client order ID on HTX before changing the state file.

A lock file prevents two processes from updating the same state. If the process was killed without shutting down, confirm that it has stopped before deleting the `.lock` file. Keep the state file while the bot holds assets.

## HTX trading bot questions {#faq}

### How do I build an HTX trading bot in TypeScript?

Install `@siebly/htx-api` and use `SpotClient` to read candles and prices, check your Spot balance and submit orders. The complete program in this guide supports up to five USDT pairs.

### Can I test an HTX trading bot without real money?

Yes. Run a backtest on historical candles, preview the current signal, or use `--paper` to keep a simulated account based on live HTX prices.

### Which HTX trading pairs does this bot support?

It supports HTX Spot pairs quoted in USDT, such as `btcusdt` and `ethusdt`. It does not use margin or futures accounts.

### Does stopping the HTX trading bot sell its assets?

No. Stopping the program leaves existing assets in the account. The saved state file records the bot's holdings so it can continue when restarted.

## Complete HTX trading bot program {#complete-program}

<<< @/../examples/htx-trading-bot.ts

## Related HTX trading guides {#next-steps}

- [HTX Spot API](/guides/htx-spot-api)
- [HTX Futures API](/guides/htx-futures-api)
- [HTX WebSocket API](/guides/websockets)
- [Backtest with Hyperliquid data](https://docs.siebly.com/hyperliquid/guides/hyperliquid-backtesting-api.html)
- [HTX SDK on Siebly.com](https://siebly.com/sdk/htx/)
