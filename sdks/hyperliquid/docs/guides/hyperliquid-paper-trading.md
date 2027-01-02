---
title: "Hyperliquid paper trading in TypeScript: simulate leveraged long and short positions"
titleTemplate: ":title | Siebly Docs"
description: "Paper trade Hyperliquid and HIP-3 perpetual futures in TypeScript with virtual USDC. Simulate leverage, limit orders, funding, trailing stops and liquidations without an API wallet."
faq:
  - q: "Can I paper trade Hyperliquid without a wallet?"
    a: "Yes. The program reads public order books, mark prices and funding history and saves a virtual account to a local JSON file. It does not read private keys or send orders to Hyperliquid."
  - q: "What is the difference between Hyperliquid paper trading and Testnet?"
    a: "Paper trading fills orders locally against a snapshot of the order book. Hyperliquid Testnet sends signed orders to a separate exchange environment and requires a Testnet API wallet."
  - q: "Does Hyperliquid paper trading include funding?"
    a: "This program applies published funding settlements to open simulated positions whenever it synchronises the account, including settlements missed while the program was stopped."
---

# Hyperliquid paper trading in TypeScript and Node.js

This paper trading program simulates Hyperliquid perpetual futures with virtual USDC. It uses [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) to read market data for the main perpetual DEX and HIP-3 DEXs. You can open leveraged long and short positions, leave limit orders open, and attach stop-loss, take-profit and trailing-stop exits.

The [cross-exchange paper trading guide](/guides/crypto-paper-trading-api) simulates unleveraged purchases on 10 exchanges. This program adds Hyperliquid perpetual features: each position has isolated margin, pays or receives funding, and can be liquidated.

## Install and run a Hyperliquid paper trade {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-paper-trading.mts`. The demo opens a long and a short position worth about 100 USDC each at 3x leverage, then closes both. It does not save an account.

```sh
node hyperliquid-paper-trading.mts demo
```

Create a persistent account to keep positions between commands:

```sh
node hyperliquid-paper-trading.mts init --state paper/main.json --cash 10000
```

If you omit `--state`, the program uses `hyperliquid-paper.json` in the current directory. `init` refuses to overwrite an existing file.

## Open long and short Hyperliquid paper positions {#open}

```sh
node hyperliquid-paper-trading.mts open --state paper/main.json --coin BTC --side long --value 1000 --leverage 5
node hyperliquid-paper-trading.mts open --state paper/main.json --coin ETH --side short --size 0.2 --leverage 3
node hyperliquid-paper-trading.mts open --state paper/main.json --coin xyz:TSLA --side long --value 100 --leverage 2
```

Set either `--value`, the position value in USDC, or `--size`, the quantity of the underlying asset. The program rounds the size down to the market's `szDecimals` and checks leverage against the market metadata returned by `getPerpAssetContexts()`. A new order must be worth at least 10 USDC.

Long positions buy from the asks and short positions sell into the bids. The program walks successive levels of `getOrderBook()` and records the average fill price. Any unfilled part of a market order is cancelled. Within one command, each unit of displayed liquidity is used only once.

Initial margin is the filled position value divided by leverage. You can add to an existing position in the same direction and at the same leverage. Close the position before opening the opposite direction.

The account supports USDC-collateral markets only, including USDC-collateral HIP-3 markets. Some HIP-3 DEXs use a different collateral token; the program rejects those markets.

## Place and cancel paper limit orders {#limit}

```sh
node hyperliquid-paper-trading.mts open --state paper/main.json --coin SOL --side long --value 100 --leverage 2 --price 50
node hyperliquid-paper-trading.mts sync --state paper/main.json
node hyperliquid-paper-trading.mts cancel --state paper/main.json --id 4
```

Replace the example price and order ID with your own values. `status` lists pending orders and their IDs.

A limit order fills immediately up to the quantity available at or better than its limit price. The remainder reserves virtual USDC until it fills or you cancel it. `sync` checks pending orders against a new order book. Other commands that change positions also synchronise the account first, except `cancel`, which cancels the selected order directly.

## Add stop-loss, take-profit and trailing stops {#protect}

```sh
node hyperliquid-paper-trading.mts protect --state paper/main.json --coin BTC --stop 45000 --take 70000 --trailing 3
```

Replace the example prices with values relative to the current market price. For a long position, the stop-loss must be below the current price and the take-profit above it; the reverse applies to a short position. You can also pass `--stop`, `--take` and `--trailing` to `open`.

`--trailing 3` closes the position when the mark price moves 3% away from the best price recorded by the simulator. Remove all exits with:

```sh
node hyperliquid-paper-trading.mts protect --state paper/main.json --coin BTC --clear
```

Exits are evaluated against the mark price during synchronisation and close through the available order book. If the book only fills part of an exit, the exits remain active for the remaining position. Once an exit triggers, the program cancels pending orders for the same market.

## Watch Hyperliquid prices and apply funding {#watch}

```sh
node hyperliquid-paper-trading.mts watch --state paper/main.json --seconds 300
```

`watch` subscribes to the `l2Book` WebSocket channel for every market with an open position or pending order. It synchronises after receiving an update, with at least two seconds between synchronisations, and every ten seconds if no update arrives.

Stop watching with Ctrl+C. The watch command holds the account lock while it runs, so stop it before sending another command to the same account.

Each synchronisation calls `getFundingHistory()` for settlements after the position's last recorded funding time. When the funding rate is positive, long positions pay and short positions receive; a negative rate reverses those payments. Funding is added to or deducted from the position's isolated margin.

Hyperliquid calculates funding from the oracle price. The funding history response contains the rate and premium, so this program estimates the payment using the opening price of the corresponding candle, or the current mark price if that candle is unavailable.

## Check margin and liquidations {#margin}

```sh
node hyperliquid-paper-trading.mts status --state paper/main.json
node hyperliquid-paper-trading.mts margin --state paper/main.json --coin BTC --amount 50
```

`status` shows saved positions at current mark prices without applying funding or changing the file. It also estimates each position's liquidation price.

Maintenance margin is half the initial margin required at the maximum leverage of the applicable tier. If the position's margin plus unrealised profit or loss falls to the maintenance margin, the next synchronisation closes the entire position at the mark price. This liquidation is simpler than Hyperliquid's: it does not model partial liquidation or backstop liquidators.

A negative `--amount` removes margin. You can remove only margin above the position's initial margin.

## Close positions and export paper trading history {#close}

```sh
node hyperliquid-paper-trading.mts close --state paper/main.json --coin BTC --size 0.001
node hyperliquid-paper-trading.mts close --state paper/main.json --coin all
node hyperliquid-paper-trading.mts history --state paper/main.json --format csv --out exports/hyperliquid-paper.csv
```

Closing returns the released margin and the realised profit or loss to the free balance. A full close also cancels pending orders for that market. `--coin all` closes all open positions; cancel any remaining limit orders separately. History is JSON by default. Exporting to an existing file fails rather than overwriting it.

## Use Hyperliquid Testnet market data {#testnet}

```sh
node hyperliquid-paper-trading.mts init --state paper/testnet.json --testnet
node hyperliquid-paper-trading.mts open --state paper/testnet.json --testnet --coin BTC --side short --value 100 --leverage 2
```

Each account stores its network. Include `--testnet` whenever you use a Testnet account. To send signed orders on Testnet afterwards, follow the [Hyperliquid Testnet API guide](/guides/testing-environments).

## Simulation limits {#limits}

- The simulation excludes trading commissions and does not model queue position for limit orders.
- The simulator checks prices only during synchronisation and cannot detect price movements between checks.
- Closing losses are capped at the isolated margin allocated to the position.
- If a market is delisted, synchronisation closes its position at the reported mark price.
- Account changes are written to a temporary file and renamed into place. If the process is forcibly stopped, delete the `.lock` file only after confirming that the process has ended.

## Frequently asked questions {#faq}

### Can I paper trade Hyperliquid without a wallet?

Yes. All market data used by this program is public, and the program has no code for sending orders.

### What is the difference between Hyperliquid paper trading and Testnet?

Paper trading fills orders locally against an order book snapshot. Hyperliquid Testnet sends signed orders to a separate exchange environment and requires a Testnet API wallet.

### Does Hyperliquid paper trading include funding?

Yes. The program applies published funding settlements during synchronisation, including settlements that occurred while it was stopped.

## Complete Hyperliquid paper trading program {#complete-program}

<<< @/../examples/hyperliquid-paper-trading.ts

## Related Hyperliquid trading guides {#next-steps}

- [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api)
- [Hyperliquid margin and leverage API](/guides/hyperliquid-margin-api)
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api)
- [Paper trading across 10 exchanges](/guides/crypto-paper-trading-api)
- [Hyperliquid SDK on Siebly.io](https://siebly.io/)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)
