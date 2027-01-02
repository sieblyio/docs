---
title: "Hyperliquid DCA bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid dollar-cost averaging (DCA) bot with @siebly/hyperliquid-api. Schedule recurring Spot and perpetual purchases, backtest historical candles, paper trade and send orders with price limits."
faq:
  - q: "Does Hyperliquid have a DCA bot API?"
    a: "Hyperliquid supports native TWAP orders for splitting an order over a set duration. For dollar-cost averaging over hours, days or weeks, an application can schedule its own orders with @siebly/hyperliquid-api. This example sends an immediate-or-cancel buy order for each selected market on every cycle."
  - q: "Can a Hyperliquid DCA bot buy Spot tokens?"
    a: "Yes. Pass Spot pairs such as HYPE/USDC or PURR/USDC to --markets. Perpetual markets such as BTC and ETH are also supported. Each perpetual purchase opens or adds to a long position."
  - q: "What happens if the Hyperliquid DCA bot misses a scheduled purchase?"
    a: "The bot runs one cycle when it restarts and sets the next cycle one interval later. It does not send separate orders for every missed interval."
  - q: "Does the Hyperliquid DCA bot sell its holdings?"
    a: "No. It only buys. Spot tokens and perpetual positions remain in the account after the last purchase."
  - q: "Do I need a private key to backtest Hyperliquid DCA purchases?"
    a: "No. Preview, backtesting and paper trading read public market data without credentials."
---

# Hyperliquid DCA bot in TypeScript {#hyperliquid-dca-bot}

A Hyperliquid dollar-cost averaging (DCA) bot buys a fixed value of one or more assets at regular intervals. This Node.js program uses the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to schedule purchases across up to ten markets.

For an order that Hyperliquid itself splits into smaller orders, see the [Hyperliquid TWAP API](/guides/hyperliquid-twap-api). The program here keeps its own schedule, including daily and weekly purchases.

## Preview scheduled Hyperliquid purchases {#preview}

Use Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-dca-bot.mts`.

```sh
node hyperliquid-dca-bot.mts preview --markets HYPE/USDC,UBTC/USDC --weights 70,30 --amount 60 --purchases 8 --every 1w
node hyperliquid-dca-bot.mts preview --markets BTC,ETH --amount 50 --caps BTC:80000,ETH:5000
```

`--amount` is the total USDC allocation for one cycle. Without `--weights`, the bot divides it equally between the markets. The defaults are seven daily cycles of 50 USDC, buying HYPE/USDC on Mainnet or PURR/USDC on Testnet. `--every` accepts seconds, minutes, hours, days or weeks, such as `30s`, `15m`, `4h`, `1d` and `1w`.

The program accepts Spot pairs quoted in USDC, perpetual markets, and [HIP-3 perpetuals](/guides/hyperliquid-hip3-api) with USDC collateral. Name a Spot pair explicitly, for example `HYPE/USDC`; `HYPE` alone selects the perpetual market. On a perpetual market, each purchase opens or increases a long position.

`--caps` sets an optional maximum ask price for a market. If the current ask is above that price, the bot skips that market for the cycle. A skipped allocation is not added to later purchases. Allocations whose rounded order is worth less than 10 USDC are also skipped.

## Calculate Hyperliquid DCA order sizes {#orders}

<<< @/../examples/hyperliquid-dca-bot.ts#orders

The bot reads the best ask from `RestClient.getOrderBook()`. Its buy limit is that ask plus the slippage allowance, which defaults to 0.5% and can be changed with `--slippage`. Quantity is rounded down using the market's `szDecimals` and calculated from the limit price, so the order itself cannot exceed its allocation. Hyperliquid trading costs are charged separately.

Live orders use `Ioc`: any available quantity fills immediately at or below the limit, and the remainder is cancelled.

## Backtest a Hyperliquid DCA schedule {#backtest}

```sh
node hyperliquid-dca-bot.mts backtest --markets BTC,HYPE/USDC --amount 60 --purchases 8 --every 1w --cost-bps 2 --out dca-backtest.json
node hyperliquid-dca-bot.mts backtest --markets ETH --amount 20 --purchases 12 --every 4h
```

The backtest reads closed candles and simulates a purchase at the opening price of each scheduled candle, adding the `--slippage` allowance and applying the same rounding as live orders. The requested interval must be a multiple of one minute.

For each market, the summary compares these purchases with a single purchase at the first candle using the same number of scheduled allocations. Both holdings are valued at the close of the latest candle shared by all selected markets. `--cost-bps` adds a trading cost in basis points to both calculations; its default is zero and the cost is reported separately. Funding payments on perpetual positions are excluded. The output reports how many cycles were simulated if the history starts later than requested. Use the [Hyperliquid Historical Data API](/guides/hyperliquid-historical-data-api) to inspect the underlying candles.

## Paper trade Hyperliquid DCA purchases {#paper}

```sh
node hyperliquid-dca-bot.mts paper --markets HYPE/USDC,BTC --amount 60 --purchases 3 --every 30s --state dca-paper.json
node hyperliquid-dca-bot.mts status --state dca-paper.json
```

The first cycle runs immediately. Paper purchases fill at the calculated limit price, and the program values the accumulated quantity at the best bid when it stops. Run the same `paper --state dca-paper.json` command to resume; saved settings are reused.

## Send recurring Hyperliquid buy orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give each application a separate API wallet and keep only the permissions it needs. Restrict SSH and other access to the server storing the key with a strict IP whitelist. Do not put the main wallet's private key on that server.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

```sh
node --env-file=.env hyperliquid-dca-bot.mts trade --testnet --execute --markets PURR/USDC,BTC --amount 60 --purchases 3 --every 1h --state dca-testnet.json
```

Without `--execute`, `trade` only previews the next cycle. Sending orders also requires an explicit `--testnet` or `--mainnet`. Spot purchases use Spot USDC. Before each order, the bot checks the available Spot USDC balance or, for a perpetual, the withdrawable perpetual balance. For accounts with unified balances, check the [Hyperliquid wallet data](/guides/hyperliquid-wallet-api) if the bot reports insufficient funds.

Each time the bot sends an order, it first saves a client order ID to the state file:

<<< @/../examples/hyperliquid-dca-bot.ts#live

## Run the Hyperliquid DCA bot from cron {#schedule}

Use `--once` to perform at most one cycle per invocation:

```sh
node --env-file=.env hyperliquid-dca-bot.mts paper --markets BTC --amount 20 --purchases 30 --every 1d --once --state btc-paper.json
```

If the next purchase is not due, the command exits without buying. For a continuous process, omit `--once`; `--minutes` limits how long that invocation runs. The interval is elapsed time, so a daily interval is 24 hours.

When several intervals pass while the bot is stopped, restarting it performs one purchase cycle and starts the next interval from there. A cycle interrupted halfway through continues with the markets that were not yet processed.

## Recover an interrupted Hyperliquid purchase {#recovery}

```sh
node hyperliquid-dca-bot.mts status --state dca-testnet.json --recover
```

Recovery reads pending orders by their client IDs and matches their fills, including partial fills. It only needs the public account address saved in the state file. If Hyperliquid cannot find an order, check the account before editing the state; the bot stops and does not resend it.

Ctrl+C waits for an in-flight submission to finish and saves its result. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file. Keep a separate state file for each schedule. To start a new schedule, choose a new `--state` path.

## Hyperliquid DCA bot questions {#faq}

### Does Hyperliquid have a DCA bot API?

Hyperliquid supports native TWAP orders for splitting an order over a set duration. For dollar-cost averaging over hours, days or weeks, an application can schedule its own orders with @siebly/hyperliquid-api. This example sends an immediate-or-cancel buy order for each selected market on every cycle.

### Can a Hyperliquid DCA bot buy Spot tokens?

Yes. Pass Spot pairs such as HYPE/USDC or PURR/USDC to --markets. Perpetual markets such as BTC and ETH are also supported. Each perpetual purchase opens or adds to a long position.

### What happens if the Hyperliquid DCA bot misses a scheduled purchase?

The bot runs one cycle when it restarts and sets the next cycle one interval later. It does not send separate orders for every missed interval.

### Does the Hyperliquid DCA bot sell its holdings?

No. It only buys. Spot tokens and perpetual positions remain in the account after the last purchase.

### Do I need a private key to backtest Hyperliquid DCA purchases?

No. Preview, backtesting and paper trading read public market data without credentials.

## Related Hyperliquid trading guides {#related}

- [Build a Hyperliquid trading bot](/guides/trading-bot)
- [Trade on Hyperliquid Spot](/guides/hyperliquid-spot-api)
- [Calculate Hyperliquid PnL](https://docs.siebly.com/hyperliquid/guides/hyperliquid-pnl-api.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid DCA bot program {#complete-program}

<<< @/../examples/hyperliquid-dca-bot.ts

## Crypto DCA bot for 10 exchanges {#crypto-dca-bot}

To schedule recurring purchases, simulate historical dollar-cost averaging and run a paper account on Hyperliquid and nine other exchanges, see the [crypto DCA bot guide](/guides/crypto-dca-bot).
