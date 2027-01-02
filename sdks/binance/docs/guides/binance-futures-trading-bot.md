---
title: "Binance Futures trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Binance USD-M Futures trading bot with the binance TypeScript SDK. Backtest long and short positions with historical funding, paper trade and send orders in one-way or hedge mode."
faq:
  - q: "How do I create a Binance Futures trading bot in TypeScript?"
    a: "Install the binance npm package, create a USDMClient, download candles with getKlines(), and send orders with submitNewOrder(). The program on this page adds backtesting, paper trading and position tracking for several USD-M perpetual contracts."
  - q: "Can a Binance Futures trading bot short the market?"
    a: "Yes. This bot opens short positions on downward signals. Use --direction long to open only long positions or --direction short to open only short positions."
  - q: "Does this Binance Futures bot support hedge mode?"
    a: "Yes. It reads the account position mode and sets the corresponding positionSide on each order. It opens at most one direction per symbol."
  - q: "Can I test a Binance Futures trading bot without real money?"
    a: "Yes. Run a backtest or paper trade with public data, or send orders with --env demo and Binance Demo Trading credentials."
  - q: "Does this bot support Binance COIN-M futures?"
    a: "No. It trades USD-M perpetual contracts quoted and settled in USDT. The Binance Futures API guide covers both USD-M and COIN-M."
---

# Binance Futures trading bot in TypeScript and Node.js {#binance-futures-trading-bot}

This Node.js program trades long and short positions on up to 10 Binance USD-M perpetual contracts. It sizes each position from recent volatility using the average true range (ATR), and includes funding payments in its backtests. It uses the [`binance`](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/). For Binance Spot, use the [Binance Spot trading bot](/guides/binance-trading-bot).

## Scan Binance Futures for long and short signals {#install}

Use Node.js 24 or later:

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-futures-trading-bot.mts`.

```sh
node binance-futures-trading-bot.mts scan --symbols BTCUSDT,ETHUSDT,SOLUSDT --interval 1h
node binance-futures-trading-bot.mts scan --env demo --symbols BTCUSDT,ETHUSDT --rule breakout
```

Scanning prints the last closed-candle indicators, mark price and current funding rate. Scanning, backtesting and paper trading use public market data and need no API key. `--env` accepts `production` (the default), `demo` and `testnet`.

## Binance Futures entry rules and position sizing {#rules}

<<< @/../examples/binance-futures-trading-bot.ts#signals

| `--rule` | Open a long | Open a short | Close on an indicator |
| --- | --- | --- | --- |
| `trend` | Fast exponential moving average (EMA) crosses above the slow EMA | Fast EMA crosses below the slow EMA | EMAs reverse relative to the position |
| `breakout` | Close is above the highest high of the previous period | Close is below the lowest low of the previous period | Close moves through the slow EMA against the position, or an opposite breakout occurs |

The default rule is `trend`. The default EMA lengths are `--fast 12` and `--slow 26` candles. The breakout rule uses `--slow` as its lookback period. Add `--direction long` or `--direction short` to restrict entries to one direction. Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`.

The stop distance is the ATR multiplied by `--stop-atr`. The bot divides `--risk` by this distance to calculate the quantity, then caps the quantity by `--order` and the remaining exposure allowance. It rounds quantities down to the exchange's quantity step and skips orders below Binance's minimum size. The take-profit distance is the stop distance multiplied by `--reward`.

For example, with `--risk 5` and a stop distance of 50 USDT per unit, the calculated quantity is 0.1 units. After filling, the bot places its stored stop and target at the same distances from the actual entry price. Gaps and slippage can make the actual loss larger than `--risk`.

## Backtest Binance Futures with historical funding {#backtest}

```sh
node binance-futures-trading-bot.mts backtest --symbols BTCUSDT,ETHUSDT --interval 1h --candles 1500 --out binance-futures-backtest.json
node binance-futures-trading-bot.mts backtest --symbols SOLUSDT --rule breakout --direction short --interval 4h
```

Without `--rule`, the backtest compares both rules. `--candles` accepts 20 to 5,000 candles per symbol, including the candles needed to calculate initial indicators. All selected symbols share the same simulated capital and are evaluated over their overlapping time range.

Signals from a closed candle are executed at the next candle's open. If one candle reaches both the stop loss and take profit, the backtest applies the stop loss. At the end of the backtest, remaining positions are closed.

Historical funding rates come from `getFundingRateHistory()`. A positive funding rate means long positions pay and short positions receive funding. The simulation applies half of `--slippage` to each fill and deducts `--cost-bps` from each order. It does not model liquidations or limited liquidity.

## Paper trade Binance Futures {#paper}

```sh
node binance-futures-trading-bot.mts paper --symbols BTCUSDT,ETHUSDT,SOLUSDT --interval 15m --minutes 60 --state binance-futures-paper.json
node binance-futures-trading-bot.mts status --state binance-futures-paper.json
```

The bot subscribes to Binance candle updates with `WebsocketClient.subscribeKlines()`. A closed candle triggers a check. The bot also checks every `--poll` seconds, 30 by default, for stop-loss, take-profit and session loss limits. Add `--once` to run one check without opening a WebSocket.

| Option | Default | Meaning |
| --- | --- | --- |
| `--atr-period` | `14` | Candles used for ATR |
| `--stop-atr` | `2` | Stop distance as a multiple of ATR |
| `--reward` | `2` | Take-profit distance as a multiple of stop distance |
| `--risk` | `5` | USDT loss used to size a position at its stop |
| `--order` | `250` | Maximum USDT value of a new position |
| `--capital` | `1000` | Starting USDT value for the session |
| `--max-exposure` | `1` | Maximum combined position value as a multiple of session value, up to 5 |
| `--max-positions` | `2` | Maximum number of open positions; the bot holds one direction per symbol |
| `--max-loss` | `30` | Session loss in USDT that closes positions and stops new entries |
| `--max-funding` | `5` | Maximum adverse funding rate for a new entry, in basis points |
| `--slippage` | `0.1` | Percentage added to the ask or subtracted from the bid to set order limits |
| `--cost-bps` | `5` | Estimated trading cost in basis points per order |

The session file stores these settings. Repeat the command without configuration options to resume, and pass the same `--state` and `--env`. Use a new `--state` file to change settings.

## Send Binance Futures orders in one-way or hedge mode {#live}

Use a dedicated Binance account or subaccount. Create an API key with the minimum permissions: enable reading and USD-M Futures trading, and disable withdrawals. Apply a strict IP whitelist containing only the addresses of the server running the bot. Store the credentials in a private `.env` file listed in `.gitignore`.

```dotenv
BINANCE_API_KEY=your_demo_key
BINANCE_API_SECRET=your_demo_secret
```

```sh
node --env-file=.env binance-futures-trading-bot.mts trade --env demo --symbols BTCUSDT,ETHUSDT --state binance-futures-demo.json
node --env-file=.env binance-futures-trading-bot.mts trade --env demo --symbols BTCUSDT,ETHUSDT --state binance-futures-demo.json --execute
node --env-file=.env binance-futures-trading-bot.mts close --env demo --state binance-futures-demo.json
node --env-file=.env binance-futures-trading-bot.mts close --env demo --state binance-futures-demo.json --execute
```

Without `--execute`, `trade` and `close` preview orders without sending them. Sending orders requires `--execute` and an explicit `--env`. Use demo credentials with `--env demo`, and production credentials with `--env production`. See [Binance testing environments](/guides/testing-environments). The live `status` command also uses credentials to verify the session and read orders.

<<< @/../examples/binance-futures-trading-bot.ts#orders

The bot detects the account's position mode with `getCurrentPositionMode()`. In one-way mode, it sends `positionSide` `BOTH` and marks closing orders as reduce-only. In hedge mode, it sends `LONG` or `SHORT`. To open a short in hedge mode, it sends `SELL` with `SHORT`; to close that short, it sends `BUY` with `SHORT`. The bot stops if you change the position mode during a session.

All orders are immediate-or-cancel limit orders. Start with no positions or open orders in the selected symbols, and leave those symbols unmanaged elsewhere while the bot runs. The session stores a hash of the API key to detect a different key when resuming.

The program does not change leverage or margin settings. Check those settings in your Binance account. `--max-exposure` limits the value of new positions relative to the session value; it does not set the leverage recorded on Binance.

## Stop and recover a Binance Futures session {#recovery}

Press Ctrl+C to stop the program. Stopping leaves positions open. The bot checks stops, targets and session losses only while it is running; it does not place conditional orders on Binance. Run `close --execute` with the same session file to close its positions and prevent new entries.

The bot saves a client order ID before submitting each order. If the result is unknown, recover it with:

```sh
node --env-file=.env binance-futures-trading-bot.mts status --env demo --state binance-futures-demo.json --recover
```

Recovery queries the order and never resends it. The bot also leaves an order pending after a submission error. If Binance rejects an order without creating it, inspect your Binance account before resolving that pending order.

Live trading costs and funding in the session report are estimates. The bot calculates live and paper funding from public funding history, so compare them with your Binance account statement. A lock file prevents two processes from using the same session. Remove a leftover `.lock` file only after confirming that its process has stopped.

## Binance Futures trading bot questions {#faq}

### How do I create a Binance Futures trading bot in TypeScript?

Install the binance npm package, create a USDMClient, download candles with getKlines(), and send orders with submitNewOrder(). The program on this page adds backtesting, paper trading and position tracking for several USD-M perpetual contracts.

### Can a Binance Futures trading bot short the market?

Yes. This bot opens short positions on downward signals. Use --direction long to open only long positions or --direction short to open only short positions.

### Does this Binance Futures bot support hedge mode?

Yes. It reads the account position mode and sets the corresponding positionSide on each order. It opens at most one direction per symbol.

### Can I test a Binance Futures trading bot without real money?

Yes. Run a backtest or paper trade with public data, or send orders with --env demo and Binance Demo Trading credentials.

### Does this bot support Binance COIN-M futures?

No. It trades USD-M perpetual contracts quoted and settled in USDT. The Binance Futures API guide covers both USD-M and COIN-M.

## Related Binance Futures guides {#related}

- [Connect TradingView to the Binance API](/guides/binance-tradingview-webhook)
- [Binance Futures API](/guides/futures-api)
- [Binance Futures USD-M orders](/guides/usdm-orders)
- [Binance funding rate API](/guides/binance-funding-rate-api)
- [Hyperliquid scalping bot](https://docs.siebly.com/hyperliquid/guides/hyperliquid-scalping-bot.html)
- [Binance SDK on Siebly.com](https://siebly.com/sdk/binance/)

## Complete Binance Futures trading bot program {#complete-program}

<<< @/../examples/binance-futures-trading-bot.ts
