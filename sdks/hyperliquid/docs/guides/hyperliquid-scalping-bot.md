---
title: "Hyperliquid scalping bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid scalping bot with @siebly/hyperliquid-api. Stream order books and trades over WebSocket, record and replay market data, paper trade and send long or short perpetual orders."
faq:
  - q: "How do I build a Hyperliquid scalping bot?"
    a: "Subscribe to Hyperliquid order books and trades with the @siebly/hyperliquid-api WebSocket client. Calculate order book and trade imbalances, then send orders with RestClient.submitLimitOrder(). The program on this page combines these steps and includes paper trading."
  - q: "Can I backtest a Hyperliquid scalping bot?"
    a: "Yes. Record order book and trade snapshots with the watch command and --record, then replay that file with backtest --input. The replay uses the same entry and exit rules as paper trading."
  - q: "Does a Hyperliquid scalping bot need private keys for market data?"
    a: "No. Scanning, watching, recording and paper trading use public market data. An approved API wallet is required only to send orders."
  - q: "What happens to open positions when the Hyperliquid scalping bot stops?"
    a: "Positions remain open. Restart the bot with the same session file to resume monitoring, or run close --execute to close them."
---

# Hyperliquid scalping bot in TypeScript and Node.js {#hyperliquid-scalping-bot}

This Node.js program watches Hyperliquid order books and trades for up to 10 perpetual markets. It opens a short-lived long or short position when both the order book and recent trades lean in the same direction. The program uses the [Siebly](https://siebly.io/) [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK.

## Install and scan Hyperliquid order flow {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-scalping-bot.mts`.

```sh
node hyperliquid-scalping-bot.mts scan --coins BTC,ETH,SOL
node hyperliquid-scalping-bot.mts scan --testnet --coins BTC,ETH
node hyperliquid-scalping-bot.mts watch --coins BTC,ETH --minutes 10 --record scalping-recording.jsonl
```

`scan` takes one snapshot through REST. `watch` subscribes to the `l2Book` and `trades` WebSocket channels and evaluates them every two seconds. Change this interval with `--poll`, from 1 to 60 seconds. Both commands read public data and need no API wallet. Commands use Mainnet unless you add `--testnet`.

## Calculate Hyperliquid order book and trade imbalances {#signals}

<<< @/../examples/hyperliquid-scalping-bot.ts#signals

The book imbalance compares the USDC value of the top bid levels with the top ask levels. The trade imbalance compares aggressive buying with aggressive selling during the latest time window. In Hyperliquid trade data, `B` marks a buyer-initiated trade and `A` marks a seller-initiated trade. Both measurements range from -1 to 1.

The bot opens a long position when both measurements are at least their positive thresholds and the midpoint is at or above the volume-weighted average price (VWAP) of trades in that window. It opens a short when both measurements are at or below the negative thresholds and the midpoint is at or below VWAP. It skips entries when the spread is too wide or traded volume is too low.

| Option | Default | Meaning |
| --- | --- | --- |
| `--depth` | `5` | Number of order book levels used on each side, from 1 to 20 |
| `--window` | `15` | Seconds of trades used for trade imbalance and VWAP |
| `--imbalance` | `0.2` | Minimum absolute order book imbalance |
| `--flow` | `0.2` | Minimum absolute trade imbalance |
| `--min-volume` | `100` | Minimum traded value in USDC during the window |
| `--max-spread` | `5` | Maximum spread between the best bid and ask, in basis points |

Thresholds of 0 still require trades in the window. Testnet markets can have wider spreads than Mainnet markets.

## Record and backtest a Hyperliquid scalping session {#backtest}

Add `--record` to `watch`, `paper` or `trade` to create a JSON Lines file. Each line after the header contains a snapshot of one market's order book and recent trades. The program refuses to overwrite an existing recording.

```sh
node hyperliquid-scalping-bot.mts backtest --input scalping-recording.jsonl --coins BTC,ETH --out scalping-backtest.json
node hyperliquid-scalping-bot.mts backtest --input scalping-recording.jsonl --coins BTC --imbalance 0.4 --flow 0.3
```

The backtest replays the recorded snapshots in order. It simulates immediate-or-cancel orders by consuming the recorded order book levels within the order's price limit. Run the same recording with different options to compare thresholds. The default backtest selects BTC, ETH and SOL; specify `--coins` to match your recording.

At the end of a backtest, any open position remains open and is valued at its last recorded midpoint. Backtests and paper trading exclude funding payments and liquidations.

## Paper trade with trailing stops and time limits {#paper}

```sh
node hyperliquid-scalping-bot.mts paper --coins BTC,ETH,SOL --minutes 30 --state scalping-paper.json
node hyperliquid-scalping-bot.mts status --state scalping-paper.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--order` | `50` | Approximate maximum USDC value of a new position |
| `--capital` | `1000` | Starting USDC value for the session and limit on combined position value |
| `--max-positions` | `2` | Maximum number of open positions |
| `--stop` | `0.3` | Percentage price movement against a position that closes it |
| `--take` | `0.5` | Percentage price movement in favour of a position that closes it |
| `--trailing` | `0.2` | Percentage retracement from the best price, after moving at least this far in favour of the position |
| `--hold` | `120` | Maximum holding time in seconds |
| `--cooldown` | `30` | Seconds to wait after an order before opening another position in the same market |
| `--max-loss` | `20` | Session loss in USDC that closes positions and stops new entries |
| `--slippage` | `0.1` | Percentage added to the ask or subtracted from the bid to set order limits |
| `--cost-bps` | `4.5` | Trading cost deducted from simulated orders, in basis points per order |

The bot also closes a position when it detects a signal in the opposite direction. After a partial exit, later checks continue closing the remainder.

If the WebSocket order book is missing or more than 10 seconds old, the program requests a new book through REST. It skips books that are still more than 15 seconds old.

The session file stores the settings. Resume by repeating the command without configuration options. Use a new `--state` file to change them.

## Send Hyperliquid scalping orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give this program its own API wallet with minimum permissions, and keep your main wallet's private key elsewhere. Restrict SSH and other access to the server storing the key with a strict IP whitelist.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node --env-file=.env hyperliquid-scalping-bot.mts trade --testnet --coins BTC --state scalping-testnet.json
node --env-file=.env hyperliquid-scalping-bot.mts trade --testnet --execute --coins BTC --minutes 30 --state scalping-testnet.json
node --env-file=.env hyperliquid-scalping-bot.mts close --testnet --state scalping-testnet.json
node --env-file=.env hyperliquid-scalping-bot.mts close --testnet --execute --state scalping-testnet.json
```

Without `--execute`, `trade` and `close` preview orders from a REST snapshot. A new preview does not create a session file. Sending orders requires either `--testnet` or `--mainnet` and `--execute`.

The bot sends immediate-or-cancel limit orders and uses reduce-only orders to close positions. It compares the account with its saved positions before each order. Use a separate account or avoid manually trading the same markets while the bot runs. The program leaves your [margin and leverage settings](/guides/hyperliquid-margin-api) unchanged.

## Stop and recover the Hyperliquid scalping bot {#recovery}

Press Ctrl+C to stop the program. Stopping leaves positions open. Exit conditions are checked only while the program is running and are not stored as trigger orders on Hyperliquid.

Run `close --execute` with the same `--state` file to close paper or live positions. This also prevents that session from opening new positions.

The bot saves each client order ID before submitting an order. If a request times out, recover the result with:

```sh
node hyperliquid-scalping-bot.mts status --state scalping-testnet.json --recover
```

Recovery reads Hyperliquid data and never resends the order. If the order cannot be found, inspect the account before changing the session file. A lock file prevents two processes from using the same session. Remove a leftover `.lock` file only after confirming that its process has stopped.

## Hyperliquid scalping bot questions {#faq}

### How do I build a Hyperliquid scalping bot?

Subscribe to Hyperliquid order books and trades with the @siebly/hyperliquid-api WebSocket client. Calculate order book and trade imbalances, then send orders with RestClient.submitLimitOrder(). The program on this page combines these steps and includes paper trading.

### Can I backtest a Hyperliquid scalping bot?

Yes. Record order book and trade snapshots with the watch command and --record, then replay that file with backtest --input. The replay uses the same entry and exit rules as paper trading.

### Does a Hyperliquid scalping bot need private keys for market data?

No. Scanning, watching, recording and paper trading use public market data. An approved API wallet is required only to send orders.

### What happens to open positions when the Hyperliquid scalping bot stops?

Positions remain open. Restart the bot with the same session file to resume monitoring, or run close --execute to close them.

## Related Hyperliquid trading guides {#related}

- [Hyperliquid order book API](/guides/hyperliquid-order-book-api)
- [Hyperliquid trades API](/guides/hyperliquid-trades-api)
- [Hyperliquid market making bot](/guides/hyperliquid-market-making-bot)
- [Binance Spot trading bot](https://docs.siebly.com/binance/guides/binance-trading-bot.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid scalping bot program {#complete-program}

<<< @/../examples/hyperliquid-scalping-bot.ts
