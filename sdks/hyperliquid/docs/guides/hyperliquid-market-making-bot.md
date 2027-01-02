---
title: "Hyperliquid market making bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid market making bot with @siebly/hyperliquid-api. Quote post-only bids and asks around the mid price, limit inventory, backtest candles, paper trade and send Testnet or Mainnet orders."
faq:
  - q: "What is the difference between a Hyperliquid market making bot and a grid bot?"
    a: "A market making bot moves its buy and sell quotes as the mid price changes and adjusts them for its current position. A grid bot places orders at fixed price levels within a chosen range."
  - q: "Can Hyperliquid market making quotes execute as taker orders?"
    a: "The bot sends add-liquidity-only (Alo) orders. Hyperliquid rejects an Alo order if it would immediately match an existing order."
  - q: "Does stopping the Hyperliquid market making bot close its position?"
    a: "No. Stopping cancels the bot's remaining quotes. The perpetual position stays open and is saved in the state file."
  - q: "Does the Hyperliquid market making bot support HIP-3?"
    a: "Yes. Pass a HIP-3 perpetual such as xyz:AAPL to --coin. Spot markets are not supported by this program."
  - q: "Do I need a private key to preview Hyperliquid market making quotes?"
    a: "No. Previewing, backtesting and paper trading use public market data."
---

# Hyperliquid market making bot in TypeScript {#hyperliquid-market-making-bot}

This Node.js program places buy and sell orders on both sides of a Hyperliquid perpetual market. It uses the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to read the order book, replace quotes when the price moves, and cancel its own orders when it stops.

The quotes follow the current mid price. For orders that stay at fixed price levels, see the [Hyperliquid grid trading bot](/guides/hyperliquid-grid-bot).

## Preview Hyperliquid market making quotes {#preview}

Use Node.js 24 or later:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-market-making-bot.mts`.

```sh
node hyperliquid-market-making-bot.mts preview --coin BTC --levels 3 --spread-bps 10
node hyperliquid-market-making-bot.mts preview --coin xyz:AAPL --value 30
node hyperliquid-market-making-bot.mts preview --coin ETH --testnet --inventory 0.05
```

The program supports the default perpetual DEX and [HIP-3 perpetuals](/guides/hyperliquid-hip3-api). Values passed to the size and inventory options are in the market's collateral currency. `--inventory` only affects the preview; paper and live sessions calculate inventory from their own fills.

| Option | Default | Meaning |
| --- | --- | --- |
| `--value` | `20` | Value of each quoted order |
| `--spread-bps` | `10` | Distance from the quote centre to the first bid and ask, in basis points |
| `--step-bps` | `10` | Additional distance between successive levels |
| `--levels` | `2` | Number of orders per side, from 1 to 5 |
| `--skew-bps` | `10` | Maximum shift of the quote centre caused by inventory |
| `--max-inventory` | `200` | Limit on the value of a long or short position, including outstanding quotes on that side |
| `--max-spread-bps` | `50` | Market spread above which the bot removes its quotes |
| `--refresh-bps` | `5` | Mid-price movement that causes the bot to replace its quotes |

One basis point is 0.01%.

## Calculate quotes from the Hyperliquid order book {#quotes}

<<< @/../examples/hyperliquid-market-making-bot.ts#quotes

When the bot is long, it moves both sides of its quotes down. When it is short, it moves them up. Set `--skew-bps 0` to centre the quotes on the mid price.

Bids are rounded down and asks are rounded up to Hyperliquid's price precision. Each order is rounded down to the market's `szDecimals`. If an order would put the position beyond `--max-inventory`, the bot reduces its size. Orders worth less than 10 units of collateral are omitted. Increase `--value` if rounding produces no quotes for a market with coarse size increments.

## Backtest Hyperliquid market making quotes {#backtest}

```sh
node hyperliquid-market-making-bot.mts backtest --coin BTC --days 3 --interval 15m --spread-bps 5 --step-bps 5 --cost-bps 1 --out maker-backtest.json
```

The backtest calculates a new set of quotes at the opening price of each closed candle. A simulated order fills completely if that candle trades through its price. Both sides can fill in the same candle. `--cost-bps` adds a trading cost in basis points to every simulated fill; the default is zero.

The output includes the number of fills, final inventory, turnover, maximum drawdown and the result with any remaining inventory valued at the last closing price. It excludes funding payments and does not model queue position. See the [Hyperliquid Historical Data API](/guides/hyperliquid-historical-data-api) to download the candles separately.

## Paper trade with Hyperliquid WebSocket data {#paper}

```sh
node hyperliquid-market-making-bot.mts paper --coin BTC --every 5 --minutes 10 --state maker-paper.json
node hyperliquid-market-making-bot.mts status --state maker-paper.json
```

The bot subscribes to the market's `l2Book` WebSocket stream. Every `--every` seconds, it checks the latest book, or requests a book over REST if the stream has become stale. A paper order fills when the opposite best price reaches its quote, up to the quantity available at that best price. The remaining portion stays open until the quotes are replaced.

Paper sessions stop after 10 minutes by default; change this with `--minutes`. Run the same command with the same state file to continue with the saved inventory. Saved quote settings are restored automatically.

## Send Hyperliquid market making orders {#live}

Create and approve an API wallet as described in [Hyperliquid API key setup](/guides/api-key). Give this bot a separate API wallet and keep only the permissions it needs. Restrict SSH and other access to the server storing the key with a strict IP whitelist. Do not store the main wallet's private key on that server.

Save these values in `.env` and add `.env` to `.gitignore`:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222
```

Use a Hyperliquid account or [subaccount](/guides/hyperliquid-subaccounts-api) with no existing position or open orders in the selected market.

```sh
node --env-file=.env hyperliquid-market-making-bot.mts trade --testnet --coin BTC --value 20 --max-inventory 100
node --env-file=.env hyperliquid-market-making-bot.mts trade --testnet --execute --coin BTC --value 20 --max-inventory 100 --state maker-testnet.json
```

Without `--execute`, `trade` previews the quotes. Executing orders requires either `--testnet` or `--mainnet`.

The bot saves every client order ID before submitting a batch. It keeps existing quotes while the mid price stays within `--refresh-bps`. After a fill, or when the price moves further, it cancels the previous quotes, checks for fills that occurred during cancellation and reads the order book again before sending new ones. It compares its recorded inventory with the account position and stops if another open order appears in the same market.

Live fills are recorded at the quoted limit price. The live summary excludes trading costs and funding; use the [Hyperliquid PnL API](/guides/hyperliquid-pnl-api) for an account report.

## Cancel Hyperliquid quotes and resume {#cancel}

Press Ctrl+C to stop the bot and cancel its quotes. The program leaves any remaining position open. To resume, run the same `trade` command with the same `--state` file. On restart, it first cancels any quotes left by the previous process.

If the process was killed, confirm that it has stopped and delete the corresponding `.lock` file. Then cancel its remaining quotes:

```sh
node --env-file=.env hyperliquid-market-making-bot.mts cancel --testnet --state maker-testnet.json
node hyperliquid-market-making-bot.mts status --state maker-testnet.json
```

If Hyperliquid cannot find a saved order, or a cancellation does not finish, the bot keeps the client order ID in its state file and raises an error. Check that order on Hyperliquid before changing the file. The bot does not resend an order whose submission result is unknown.

## Hyperliquid market making bot questions {#faq}

### What is the difference between a Hyperliquid market making bot and a grid bot?

A market making bot moves its buy and sell quotes as the mid price changes and adjusts them for its current position. A grid bot places orders at fixed price levels within a chosen range.

### Can Hyperliquid market making quotes execute as taker orders?

The bot sends add-liquidity-only (Alo) orders. Hyperliquid rejects an Alo order if it would immediately match an existing order.

### Does stopping the Hyperliquid market making bot close its position?

No. Stopping cancels the bot's remaining quotes. The perpetual position stays open and is saved in the state file.

### Does the Hyperliquid market making bot support HIP-3?

Yes. Pass a HIP-3 perpetual such as xyz:AAPL to --coin. Spot markets are not supported by this program.

### Do I need a private key to preview Hyperliquid market making quotes?

No. Previewing, backtesting and paper trading use public market data.

## Related Hyperliquid trading guides {#related}

- [Build a Hyperliquid trading bot](/guides/trading-bot)
- [Read the Hyperliquid order book](https://docs.siebly.com/hyperliquid/guides/hyperliquid-order-book-api.html)
- [Hyperliquid API rate limits](/guides/rate-limits)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Complete Hyperliquid market making bot program {#complete-program}

<<< @/../examples/hyperliquid-market-making-bot.ts
