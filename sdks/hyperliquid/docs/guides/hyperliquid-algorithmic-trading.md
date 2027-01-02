---
title: "Hyperliquid algorithmic trading API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build Hyperliquid algorithmic trading in TypeScript with @siebly/hyperliquid-api. Compare RSI, Bollinger Bands and breakout rules, backtest perpetual markets, paper trade and send long or short orders."
faq:
  - q: "How do I automate trading with the Hyperliquid API?"
    a: "Download closed candles with `RestClient.getCandles()`, calculate an indicator, and submit orders through an approved API wallet with `RestClient.submitLimitOrder()`. The program on this page combines those steps for several perpetual markets."
  - q: "Can I compare several Hyperliquid trading rules?"
    a: "Yes. Run `backtest` without `--rule` to compare RSI, Bollinger Bands and breakouts over the same candles."
  - q: "Does Hyperliquid algorithmic trading support short positions?"
    a: "Yes. The program opens short perpetual positions when a rule produces a short signal. Use `--long-only` to open only long positions."
---

# Hyperliquid algorithmic trading API in TypeScript and Node.js {#hyperliquid-algorithmic-trading}

This Node.js program scans up to 10 Hyperliquid perpetual markets and trades long or short positions using RSI, Bollinger Bands or price breakouts. It uses the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to download candles, receive WebSocket updates and send orders.

## Scan Hyperliquid markets for signals {#install}

Use Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-algorithmic-trading.mts`.

```sh
node hyperliquid-algorithmic-trading.mts scan --coins BTC,ETH,SOL --interval 1h
node hyperliquid-algorithmic-trading.mts scan --testnet --coins BTC,ETH --interval 15m --rule breakout
```

Scanning prints the indicators from the latest closed candle for each rule and market. It reads public market data and needs no API wallet. Commands use Mainnet unless you add `--testnet`.

The program supports the default perpetual DEX. For markets deployed by other DEXs, see the [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api).

## Hyperliquid trading rules {#rules}

<<< @/../examples/hyperliquid-algorithmic-trading.ts#signals

| `--rule` | Open a long | Open a short | Close on an indicator |
| --- | --- | --- | --- |
| `rsi` | RSI crosses back above 30 | RSI crosses back below 70 | Long: RSI reaches 50 or more. Short: RSI reaches 50 or less |
| `bollinger` | Close is below the lower band | Close is above the upper band | Long: close reaches the middle band or higher. Short: close reaches the middle band or lower |
| `breakout` | Close is above the highest high of the previous period | Close is below the lowest low of the previous period | Long: close is below the moving average. Short: close is above the moving average |

The default rule is `bollinger`. Change the indicator length with `--period`; the default is 14 candles. Bollinger Bands are two population standard deviations above and below the simple moving average. The RSI calculation uses Wilder's smoothing over the latest four periods of candles. Add `--long-only` to disable short entries.

Before opening a position, the program needs more than four times the selected period in continuous closed candles.

## Backtest and compare Hyperliquid rules {#backtest}

```sh
node hyperliquid-algorithmic-trading.mts backtest --coins BTC,ETH --interval 1h --candles 720 --cost-bps 5 --out algorithmic-backtest.json
node hyperliquid-algorithmic-trading.mts backtest --coins BTC --rule rsi --interval 4h --candles 500
```

Without `--rule`, the backtest runs all three rules on the same candles. `--candles` accepts 20 to 5,000 candles per market; some of those candles are used to calculate the initial indicators.

An indicator signal from a closed candle is executed at the opening price of the next candle. If one candle reaches both the stop-loss and take-profit prices, the backtest records the stop loss. At the end, remaining positions are closed at the last recorded price.

For each backtest order, the simulation moves the price against the order by `--slippage`. `--cost-bps` deducts trading costs in basis points. The backtest does not include funding payments or liquidations. Use `--out` to save every simulated order.

## Paper trade Hyperliquid indicator rules {#paper}

```sh
node hyperliquid-algorithmic-trading.mts paper --coins BTC,ETH,SOL --rule bollinger --interval 5m --minutes 60 --state algorithmic-paper.json
node hyperliquid-algorithmic-trading.mts status --state algorithmic-paper.json
```

Paper trading simulates purchases at the best ask and sales at the best bid, using current order books. The program subscribes to the candle WebSocket and checks a market when a new candle starts. It also checks every `--poll` seconds, 30 by default, for stop-loss, take-profit and session loss limits. Add `--once` for a single check.

| Option | Default | Meaning |
| --- | --- | --- |
| `--order` | `50` | Approximate USDC value of a new position |
| `--capital` | `1000` | Starting USDC value for the session and limit on combined position value |
| `--max-positions` | `3` | Maximum number of open positions |
| `--stop` | `2` | Percentage price movement against a position that closes it |
| `--take` | `4` | Percentage price movement in favour of a position that closes it |
| `--max-loss` | `100` | Session loss in USDC that closes positions and stops new entries |
| `--slippage` | `0.2` | Percentage added to the ask or subtracted from the bid to set order limits |
| `--cost-bps` | `0` | Trading cost deducted from simulated orders, in basis points |

The session file stores these settings. To resume, run the same command without the configuration options. Use a new `--state` file to change them.

## Send Hyperliquid algorithmic trading orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give this program its own API wallet with only the permissions it needs. Restrict SSH and other access to the server storing the key with a strict IP whitelist. Do not store your main wallet's private key there.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node --env-file=.env hyperliquid-algorithmic-trading.mts trade --testnet --coins BTC,ETH --rule breakout --state algorithmic-testnet.json
node --env-file=.env hyperliquid-algorithmic-trading.mts trade --testnet --execute --coins BTC,ETH --rule breakout --state algorithmic-testnet.json
node --env-file=.env hyperliquid-algorithmic-trading.mts close --testnet --execute --state algorithmic-testnet.json
```

A `trade` or `close` command without `--execute` only previews orders. Sending orders requires either `--testnet` or `--mainnet`. Start a Mainnet session with a separate state file.

<<< @/../examples/hyperliquid-algorithmic-trading.ts#live

The bot sends immediate-or-cancel limit orders. Closing orders are reduce-only. Before opening a session, make sure the account has no positions or open orders in the selected markets, because the bot stops if the exchange position differs from its saved position. Use a separate account if you also trade these markets manually.

The program does not change the account's leverage. Check your [margin and leverage settings](/guides/hyperliquid-margin-api) before sending orders. Stop-loss, take-profit and session loss limits are checked only while this program is running; they are not stored as trigger orders on Hyperliquid.

## Stop and recover a Hyperliquid session {#recovery}

Press Ctrl+C to stop the program. Stopping leaves any live positions open. Resume the same state file to continue monitoring them, or run `close` to close them. If a closing order fills only partially, the next check sends another order for the remainder. Running `close --execute` also prevents the session from opening new positions.

The bot saves each client order ID before submitting an order. If the connection fails before it records the result, recover the order with:

```sh
node hyperliquid-algorithmic-trading.mts status --state algorithmic-testnet.json --recover
```

Recovery reads Hyperliquid data and never resends the order. If the order cannot be found, check the account before editing the state file.

A lock file prevents two processes from using the same state file. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file.

## Hyperliquid algorithmic trading questions {#faq}

### How do I automate trading with the Hyperliquid API?

Download closed candles with `RestClient.getCandles()`, calculate an indicator, and submit orders through an approved API wallet with `RestClient.submitLimitOrder()`. The program on this page combines those steps for several perpetual markets.

### Can I compare several Hyperliquid trading rules?

Yes. Run `backtest` without `--rule` to compare RSI, Bollinger Bands and breakouts over the same candles.

### Does Hyperliquid algorithmic trading support short positions?

Yes. The program opens short perpetual positions when a rule produces a short signal. Use `--long-only` to open only long positions.

## Related Hyperliquid trading guides {#related}

- [Crypto algorithmic trading for 10 exchanges](/guides/crypto-algorithmic-trading)
- [Hyperliquid trading bot](/guides/trading-bot)
- [Crypto technical indicators API](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html)
- [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid algorithmic trading program {#complete-program}

<<< @/../examples/hyperliquid-algorithmic-trading.ts
