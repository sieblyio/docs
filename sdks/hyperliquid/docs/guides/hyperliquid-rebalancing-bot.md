---
title: "Hyperliquid Spot trading bot: portfolio rebalancing in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid Spot trading bot that rebalances a portfolio to target percentages with @siebly/hyperliquid-api. Backtest allocations, paper trade with live prices and send Testnet or Mainnet orders."
faq:
  - q: "How do I rebalance a Hyperliquid Spot portfolio automatically?"
    a: "Set target percentages with the TypeScript program on this page and run it continuously or on a schedule. The program compares the account's Spot balances with those percentages and sends orders when the difference reaches the threshold."
  - q: "Can the Hyperliquid rebalancing bot trade perpetual futures?"
    a: "This program trades Spot tokens against USDC. For perpetual markets, see the [Hyperliquid trading bot](/guides/trading-bot)."
  - q: "Does the bot rebalance on every check?"
    a: "No. It sends orders only when a token or the USDC balance differs from its target by at least --threshold percentage points."
  - q: "Do I need an API wallet to backtest a rebalancing portfolio?"
    a: "No. Previewing without an account address, backtesting and paper trading use public market data."
---

# Hyperliquid Spot trading bot for portfolio rebalancing {#hyperliquid-rebalancing-bot}

This Node.js program keeps a Hyperliquid Spot portfolio near the percentages you assign to each token and to USDC. It uses the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to read balances and order books, sell tokens above their target and buy tokens below it.

For recurring purchases of a fixed USDC amount, see the [Hyperliquid DCA bot](/guides/hyperliquid-dca-bot).

## Preview a Hyperliquid portfolio rebalance {#preview}

Use Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-rebalancing-bot.mts`.

```sh
node hyperliquid-rebalancing-bot.mts preview --targets HYPE/USDC:40,PURR/USDC:30 --capital 1000
node hyperliquid-rebalancing-bot.mts preview --testnet --targets PURR/USDC:50 --max-spread 3
```

Each `--targets` entry is a Spot pair and its percentage of the portfolio. The first command assigns 40% to HYPE, 30% to PURR and leaves the remaining 30% in USDC. The bot supports up to 10 different tokens, each traded against USDC. To find other pairs and their `@` identifiers, see the [Hyperliquid Spot API](/guides/hyperliquid-spot-api).

Without an account address, the preview starts with the USDC amount given by `--capital`. To preview changes to an existing account, set `HYPERLIQUID_ACCOUNT_ADDRESS` to its public address. Reading balances does not require a private key.

| Option | Default | Meaning |
| --- | --- | --- |
| `--threshold` | `5` | Difference between a current and target allocation, in percentage points, that starts a rebalance |
| `--slippage` | `0.3` | Percentage added to the ask for buys or subtracted from the bid for sells to set the limit price |
| `--max-spread` | `1` | Bid-ask spread percentage above which the bot skips an order in that market |
| `--max-order` | `1000` | Maximum approximate USDC value of one order; a larger difference is carried over to later checks |
| `--cost-bps` | `0` | Trading cost deducted from each simulated fill, in basis points |

The saved settings are restored when you resume a paper or live session. Start with a new `--state` file to change them.

## Calculate Hyperliquid rebalancing orders {#allocation}

<<< @/../examples/hyperliquid-rebalancing-bot.ts#allocation

The bot values each token at the midpoint between its best bid and ask. It compares every token and the USDC balance with their targets. If any difference reaches `--threshold`, it plans orders for the whole portfolio.

Sales are sent before purchases so that the proceeds can fund the purchases. Prices are rounded to Hyperliquid's Spot precision, and quantities are rounded down to the token's `szDecimals`. Orders worth less than 10 USDC are skipped.

## Backtest Hyperliquid portfolio allocations {#backtest}

```sh
node hyperliquid-rebalancing-bot.mts backtest --targets HYPE/USDC:40,PURR/USDC:30 --days 30 --interval 4h --threshold 2 --cost-bps 10 --out rebalance-backtest.json
```


The backtest starts with USDC and establishes the initial allocation at the opening price of the first common candle. It checks the allocation again at the opening price of subsequent candles. Use `--check 6` with `--interval 4h` to check once every six candles, or once a day. Supported intervals are `15m`, `1h`, `4h` and `1d`.

The result reports the final portfolio value, number of rebalancing cycles, turnover, trading costs and maximum drawdown. `buyAndHoldValue` is the value of buying the same initial allocation and making no further trades. Both calculations deduct the trading cost set by `--cost-bps`. The backtest fills orders at candle opening prices without modelling the order book spread. Use `--out` to save every simulated order.

## Paper trade Hyperliquid Spot rebalancing {#paper}

```sh
node hyperliquid-rebalancing-bot.mts paper --targets HYPE/USDC:40,PURR/USDC:30 --capital 1000 --check 15 --minutes 60 --state rebalance-paper.json
node hyperliquid-rebalancing-bot.mts status --state rebalance-paper.json
```

Paper trading uses current Hyperliquid order books and saves simulated balances. Buys fill at the best ask and sells at the best bid. The bot checks the portfolio every `--check` minutes and stops after `--minutes`. Run the same command to resume. Add `--once` to perform a single check.

## Send Hyperliquid rebalancing orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give this bot a separate API wallet and keep only the permissions it needs. Restrict SSH and other access to the server storing the key with a strict IP whitelist. Do not store the main wallet's private key on that server.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node --env-file=.env hyperliquid-rebalancing-bot.mts trade --testnet --targets PURR/USDC:50 --max-spread 3
node --env-file=.env hyperliquid-rebalancing-bot.mts trade --testnet --execute --targets PURR/USDC:50 --max-spread 3 --once --state rebalance-testnet.json
```

Without `--execute`, `trade` previews orders for the account. Executing orders requires either `--testnet` or `--mainnet`. Testnet and Mainnet have different Spot markets; check the pair names on the network you select.

Each live cycle reads the account's current Spot balances. It includes all available USDC and all holdings of the selected tokens, ignoring tokens that are not in `--targets`. Use a separate [subaccount](/guides/hyperliquid-subaccounts-api) if you want the bot to manage only part of your holdings. The bot stops if a selected balance is held or if there is an open order in a selected market.

The bot sends immediate-or-cancel limit orders. Any quantity that does not fill within the limit price is cancelled by Hyperliquid. When calculating a purchase, the bot reserves at least 1% for trading costs. It also limits purchases to preserve the USDC target if an earlier sale only partially filled.

## Schedule rebalancing and recover orders {#recovery}

Create a Mainnet session by running the program once with your target allocations, for example `node --env-file=.env hyperliquid-rebalancing-bot.mts trade --mainnet --execute --once --targets HYPE/USDC:40,PURR/USDC:30 --state rebalance-live.json`. Schedule further checks from cron:

```sh
node --env-file=.env hyperliquid-rebalancing-bot.mts trade --mainnet --execute --once --state rebalance-live.json
```

Use absolute paths for the program, environment file and state file in the crontab entry.

The bot saves each client order ID before submitting an order. After submission, it reads the order status and fills. If the connection fails before it records the result, the order remains pending and no further order is sent. Recover it with:

```sh
node hyperliquid-rebalancing-bot.mts status --state rebalance-live.json --recover
```

Recovery only reads Hyperliquid data. If the saved order cannot be found, check the account before editing the state file. The bot never resends an unresolved order.

Press Ctrl+C to stop a continuous session. A lock file prevents two processes from using the same state file. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file.

## Hyperliquid Spot rebalancing questions {#faq}

### How do I rebalance a Hyperliquid Spot portfolio automatically?

Set target percentages with the TypeScript program on this page and run it continuously or on a schedule. The program compares the account's Spot balances with those percentages and sends orders when the difference reaches the threshold.

### Can the Hyperliquid rebalancing bot trade perpetual futures?

This program trades Spot tokens against USDC. For perpetual markets, see the [Hyperliquid trading bot](/guides/trading-bot).

### Does the bot rebalance on every check?

No. It sends orders only when a token or the USDC balance differs from its target by at least `--threshold` percentage points.

### Do I need an API wallet to backtest a rebalancing portfolio?

No. Previewing without an account address, backtesting and paper trading use public market data.

## Related Hyperliquid trading guides {#related}

- [Hyperliquid Spot API](/guides/hyperliquid-spot-api)
- [Hyperliquid wallet API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-wallet-api.html)
- [Hyperliquid API rate limits](/guides/rate-limits)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid rebalancing bot program {#complete-program}

<<< @/../examples/hyperliquid-rebalancing-bot.ts
