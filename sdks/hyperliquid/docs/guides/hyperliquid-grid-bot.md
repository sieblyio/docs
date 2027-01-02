---
title: "Hyperliquid grid trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid grid trading bot with @siebly/hyperliquid-api. Backtest arithmetic and geometric grids, paper trade, and place post-only orders on Hyperliquid Testnet or Mainnet."
faq:
  - q: "How do I build a Hyperliquid grid trading bot?"
    a: "Install @siebly/hyperliquid-api, divide a price range into grid levels and submit post-only limit orders with RestClient.submitOrder(). When an order fills completely, place an opposite order one grid interval away."
  - q: "Can a Hyperliquid grid bot trade both long and short?"
    a: "Yes. This bot starts with no position and places buys below the mid price and sells above it on perpetual and HIP-3 perpetual markets. It can therefore hold either a long or a short position."
  - q: "Does a Hyperliquid grid bot need a private key for backtesting?"
    a: "No. Preview, backtesting and paper trading use public market data. Only sending and cancelling exchange orders requires an approved API wallet."
  - q: "What happens when the Hyperliquid price leaves the grid range?"
    a: "The bot stops and cancels its remaining grid orders. Any open position stays in the account until you close it yourself."
  - q: "Is Hyperliquid Spot supported by this grid bot?"
    a: "No. The example uses perpetual and HIP-3 perpetual markets because its initial sell orders can open short positions."
---

# Hyperliquid grid trading bot in TypeScript {#hyperliquid-grid-bot}

A Hyperliquid grid trading bot places buy and sell limit orders at fixed prices within a range. After a buy fills, the bot sells at the next level above; after a sell fills, it buys at the next level below. This guide builds one with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK from [Siebly](https://siebly.io/).

## Preview a Hyperliquid grid {#preview}

Use Node.js 24 or later and install the SDK:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-grid-bot.mts`. The default command reads the current price and prints the orders without sending them:

```sh
node hyperliquid-grid-bot.mts preview --coin BTC
node hyperliquid-grid-bot.mts preview --coin ETH --lower 1500 --upper 1800 --intervals 8 --spacing geometric
node hyperliquid-grid-bot.mts preview --coin xyz:AAPL
```

The default range extends 5% below and above the current mid price, divided into six intervals. Arithmetic spacing uses the same price difference between neighbouring levels. Geometric spacing uses the same percentage difference.

All levels use the same quantity. With the default `--value 20`, the program rounds the quantity up until an order at the lowest level is worth at least 20 in the market's quote currency. Use `--size` to choose the quantity yourself. `--max-value` defaults to 500 and limits the number of intervals multiplied by the order quantity and the highest grid price.

## Calculate Hyperliquid grid levels {#levels}

<<< @/../examples/hyperliquid-grid-bot.ts#levels

Each pair of neighbouring levels is one slot. The program starts with buy orders in slots whose midpoint is at or below the current price, and sell orders in the other slots. With six intervals there are seven price levels, so one level, usually the nearest to the current price, initially has no order. The grid stays fixed for the rest of the session.

Every order is post-only (`Alo`). Prices follow Hyperliquid's five significant figures rule and the market's decimal precision; quantities follow `szDecimals`. See [Hyperliquid order management](/guides/orders#canonical-decimal-strings) for the pricing rules.

## Backtest a Hyperliquid grid strategy {#backtest}

```sh
node hyperliquid-grid-bot.mts backtest --coin BTC --days 7 --interval 1h --out btc-grid.json
node hyperliquid-grid-bot.mts backtest --coin ETH --days 3 --interval 15m --spacing geometric --cost-bps 2
```

`--interval` accepts `15m`, `1h`, `4h` and `1d`, for up to 4900 candles. The backtest uses only closed candles and builds the grid from the first candle's opening price. `--out` saves the summary and simulated fills as JSON.

<<< @/../examples/hyperliquid-grid-bot.ts#simulation

Candles do not record the order of intrabar price movements. For a rising candle, the simulation moves from open to low, then high, then close. For a falling candle, it moves from open to high, then low, then close. It deducts the trading cost specified by `--cost-bps` (default 1.5) on each fill. Funding payments are excluded. When the simulated price leaves the range, the simulation stops and values the remaining inventory at that price.

## Paper trade with live Hyperliquid prices {#paper}

```sh
node hyperliquid-grid-bot.mts paper --coin SOL --poll 15 --minutes 30 --state sol-paper.json
```

Paper trading samples the mid price and saves simulated fills to the state file. Run the same command again to continue that paper grid. Moves that reverse between two samples are not recorded.

## Send Hyperliquid grid orders on Testnet {#testnet}

Create and approve an API wallet for your Testnet account as described in [Hyperliquid API key setup](/guides/api-key). Use a separate API wallet for each application, grant only the minimum permissions needed, and restrict access to the server holding the key with a strict IP whitelist. Keep the account's main wallet key off the server.

Put these values in a private `.env` file and add that file to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node hyperliquid-grid-bot.mts trade --coin BTC --testnet
node --env-file=.env hyperliquid-grid-bot.mts trade --coin BTC --testnet --execute --minutes 60 --state btc-testnet.json
```

The first command previews the Testnet grid. The second sends real orders using Testnet funds. For Mainnet, replace `--testnet` with `--mainnet` and use credentials for Mainnet.

Start with no position and no open orders in the selected market. The bot checks the account on every cycle and stops if it finds another order in that market or a position that differs from its saved inventory. A separate [Hyperliquid subaccount](/guides/hyperliquid-subaccounts-api) can keep other trading separate.

## Track fills and cancel Hyperliquid grid orders {#shutdown}

The program saves client order IDs before submitting a batch. It records partial fills but replaces an order only after that order fills completely. If a replacement would cross the current mid price, it waits for the price to return. A post-only rejection leaves that slot for a later cycle.

The default polling interval is 30 seconds. Each cycle reads the status of every active order, so use fewer intervals or a longer `--poll` to reduce requests; see [Hyperliquid rate limits](/guides/rate-limits).

On Ctrl+C, an error, the end of `--minutes` or `--cycles`, or a price outside the range, the bot cancels only the orders saved in its state file. It then reads those orders again to record fills that happened during cancellation. It does not close the remaining position.

```sh
node hyperliquid-grid-bot.mts status --state btc-testnet.json
node --env-file=.env hyperliquid-grid-bot.mts cancel --testnet --execute --state btc-testnet.json
```

If the process is killed before it can cancel orders, check that it is no longer running and remove the corresponding `.lock` file. Then run `cancel`, or repeat the original `trade` command to resume the unfinished grid. If Hyperliquid cannot find a saved order, the bot will not resend it; inspect the account and the state file before taking further action. Use a new `--state` path after a grid has closed.

## Hyperliquid grid bot questions {#faq}

### How do I build a Hyperliquid grid trading bot?

Install @siebly/hyperliquid-api, divide a price range into grid levels and submit post-only limit orders with RestClient.submitOrder(). When an order fills completely, place an opposite order one grid interval away.

### Can a Hyperliquid grid bot trade both long and short?

Yes. This bot starts with no position and places buys below the mid price and sells above it on perpetual and HIP-3 perpetual markets. It can therefore hold either a long or a short position.

### Does a Hyperliquid grid bot need a private key for backtesting?

No. Preview, backtesting and paper trading use public market data. Only sending and cancelling exchange orders requires an approved API wallet.

### What happens when the Hyperliquid price leaves the grid range?

The bot stops and cancels its remaining grid orders. Any open position stays in the account until you close it yourself.

### Is Hyperliquid Spot supported by this grid bot?

No. The example uses perpetual and HIP-3 perpetual markets because its initial sell orders can open short positions.

## Related Hyperliquid trading bot guides {#related}

- [Build a Hyperliquid trading bot](/guides/trading-bot)
- [Backtest Hyperliquid strategies with funding](/guides/hyperliquid-backtesting-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Binance trading bot](https://docs.siebly.com/binance/guides/binance-trading-bot.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Build a Hyperliquid market making bot](/guides/hyperliquid-market-making-bot)

## Complete Hyperliquid grid bot program {#complete-program}

<<< @/../examples/hyperliquid-grid-bot.ts

## Crypto grid trading bot for 10 exchanges {#crypto-grid-bot}

To backtest or paper trade arithmetic and geometric grids on Hyperliquid and nine other exchanges, see the [crypto grid trading bot guide](/guides/crypto-grid-bot).
