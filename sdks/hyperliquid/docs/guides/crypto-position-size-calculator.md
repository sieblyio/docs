---
title: "Crypto Position Size Calculator in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto position size calculator in TypeScript. Calculate long and short order quantities from your balance and stop price on Hyperliquid and nine other exchanges, with leverage, exchange rounding and a REST API."
faq:
  - q: "How do you calculate crypto position size?"
    a: "Divide the amount you are prepared to lose by the difference between your entry price and stop price. For example, a loss budget of 100 with an entry at 50,000 and a stop at 49,000 gives 0.1 BTC."
  - q: "Does leverage change the crypto position size?"
    a: "Leverage changes the maximum order value allowed by the capital limit. The position can still be smaller because of the loss budget, the available order book or quantity rounding."
  - q: "Can I calculate a futures position size with this program?"
    a: "Yes. The Hyperliquid calculation uses perpetual futures and supports long and short positions. The other nine exchanges use Spot market data."
  - q: "Do I need an API key to use this position size calculator?"
    a: "No. The program reads public instrument rules and order books. It only calculates quantities and cannot place orders."
  - q: "Why does the position size differ between exchanges?"
    a: "Each exchange has its own order book, quantity step and price rules. The program rounds down to the quantity step of each market and reduces the order if the returned order book lacks liquidity."
---
# Crypto position size calculator in TypeScript {#crypto-position-size-calculator}

A crypto position size calculator divides the amount you are prepared to lose by the distance between the entry price and the stop price. This TypeScript program runs that calculation for Hyperliquid and nine other exchanges using the [Siebly SDKs](https://siebly.io/). It rounds the quantity down to each market's size step and checks the exchange's minimum order size and value.

## Install and calculate a crypto position size {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-position-size-calculator
cd crypto-position-size-calculator
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-position-size-calculator.mts` and run:

```sh
node crypto-position-size-calculator.mts --asset BTC --balance 10000 --risk-percent 1 --stop-percent 2
```

This calculates a long BTC position with a balance of 10,000, a loss budget of 100 and a stop 2% below the estimated entry. The terminal prints one row per exchange. The program reads public market data and does not place orders.

## Position size calculation for long and short positions {#calculation}

```text
loss budget       = balance * risk percent / 100
loss per unit     = absolute difference between entry and stop + cost allowance per unit
quantity by risk  = loss budget / loss per unit
quantity by capital = balance * leverage / entry price
quantity          = the smaller of the two quantities, rounded down to the market's size step
```

With a long entry at 50,000 and a stop at 49,000, each BTC loses 1,000 at the stop. A loss budget of 100 gives a quantity of 0.1 BTC, worth 5,000. For a short position, the stop is above the entry price.

By default, the program uses the best ask for a long position and the best bid for a short position, then walks through the order book to estimate the average fill. If the fill would exceed the loss budget or available capital, or the returned order book does not contain enough liquidity, it reduces the quantity. The `limitedBy` field is `risk`, `capital` or `order book`, depending on which constraint determined the final quantity.

Enter `--balance` in the quote currency of the market. The program applies the same number to each exchange without converting between USDC, USDT and USD.

## Supported exchanges and market rules {#exchanges}

| Exchange | SDK package | Market used |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot |

Hyperliquid has no fixed price tick. Its perpetual prices allow up to five significant figures, with decimal places determined by the market's size precision. The program rounds long stop prices up and short stop prices down, so rounding does not increase the distance to the stop.

If a calculated order is below the minimum size or value, `valid` is `false` and `problems` explains why. The program does not increase the quantity to meet the minimum. A null value in `rules` means no fixed value was recorded for that rule.

## Calculate short positions and limit entries {#short}

```sh
node crypto-position-size-calculator.mts --asset ETH --side short --balance 10000 --risk-percent 0.5 --stop-percent 3 --exchanges hyperliquid

node crypto-position-size-calculator.mts --asset ETH --side long --balance 10000 --risk-amount 75 --entry 1500 --stop 1450 --exchanges hyperliquid,binance,kraken --format json
```

With `--entry`, the calculation assumes a limit order fills at that price after rounding to the market's price rules. Omit it to estimate a market order from the live order book. Use either `--stop` for an absolute price or `--stop-percent` for a percentage.

The nine Spot markets in this program do not provide short selling by themselves. A short calculation on one of those markets estimates a sale of the asset; opening a borrowed short position requires a margin or derivatives account.

## Set leverage and include trading costs {#leverage}

```sh
node crypto-position-size-calculator.mts --asset BTC --balance 2000 --risk-percent 1 --stop-percent 0.5 --leverage 3 --allowance-bps 10 --exchanges hyperliquid --csv btc-position.csv --json btc-position.json
```

The default leverage is 1, which caps the order value at the balance. Increasing `--leverage` raises that cap. It does not increase the loss budget. The `requiredCapital` field divides the order value by the leverage you supplied.

`--allowance-bps 10` adds 0.10% of the order value to the estimated loss at the stop. Set this value to cover the costs your calculation should include. The estimate excludes funding payments and assumes the exit fills at the stop price. It does not calculate a liquidation price.

## Split a position into several orders {#split}

```sh
node crypto-position-size-calculator.mts --asset SOL --balance 10000 --risk-amount 50 --stop-percent 2 --parts 4 --target-ratio 2 --format json --json sol-position.json
```

The JSON `parts` array divides the rounded quantity into up to 50 orders. Each part is a multiple of the market's size step, and the parts add up to the full quantity. `partsValid` indicates whether every part meets the market's minimum requirements. `targetPrice` is placed at a multiple of the distance between the entry and stop, controlled by `--target-ratio`.

## Calculate several positions from a JSON file {#batch}

Save this array as `positions.json`:

```json
[
  {"asset": "BTC", "balance": 10000, "riskPercent": 1, "stopPercent": 2},
  {"asset": "ETH", "side": "short", "balance": 10000, "riskAmount": 50, "stopPercent": 3, "leverage": 2, "exchanges": ["hyperliquid"]},
  {"asset": "SOL", "balance": 10000, "riskPercent": 0.5, "stopPercent": 4, "exchanges": ["hyperliquid", "binance"]}
]
```

```sh
node crypto-position-size-calculator.mts --batch positions.json --csv positions.csv --json positions-result.json
```

A batch accepts 1 to 20 calculations. The program validates every item before requesting market data, then processes the items one at a time.

## Run the browser calculator and REST API {#serve}

```sh
node crypto-position-size-calculator.mts --serve --port 8080
```

Open http://127.0.0.1:8080 to use the calculator in a browser. The same server returns JSON or CSV:

```sh
curl "http://127.0.0.1:8080/position-size?asset=BTC&balance=10000&risk-percent=1&stop-percent=2"
curl "http://127.0.0.1:8080/position-size?asset=ETH&side=short&balance=5000&risk-amount=25&exchanges=hyperliquid&format=csv"
```

The server listens on `127.0.0.1` and handles two calculations at a time. Additional simultaneous calculations receive HTTP 429. Invalid parameters return HTTP 400. If some exchanges fail, the response contains the successful calculations in `positions` and the failures in `errors`.

## Use the calculator from another TypeScript file {#library}

```ts
import { calculatePositions } from "./crypto-position-size-calculator.mts";

const report = await calculatePositions({
  asset: "BTC",
  side: "long",
  balance: 10000,
  riskPercent: 1,
  stopPercent: 2,
  exchanges: ["hyperliquid", "binance"],
});

for (const position of report.positions) {
  console.log(position.exchange, position.quantity, position.valid);
}
```

If an exchange fails during a command-line calculation, the program still prints and saves the other results and exits with status 1. Run with `--help` to list every option.

## Frequently asked questions {#faq}

### How do you calculate crypto position size?

Divide the amount you are prepared to lose by the difference between your entry price and stop price. For example, a loss budget of 100 with an entry at 50,000 and a stop at 49,000 gives 0.1 BTC.

### Does leverage change the crypto position size?

Leverage changes the maximum order value allowed by the capital limit. The position can still be smaller because of the loss budget, the available order book or quantity rounding.

### Can I calculate a futures position size with this program?

Yes. The Hyperliquid calculation uses perpetual futures and supports long and short positions. The other nine exchanges use Spot market data.

### Do I need an API key to use this position size calculator?

No. The program reads public instrument rules and order books. It only calculates quantities and cannot place orders.

### Why does the position size differ between exchanges?

Each exchange has its own order book, quantity step and price rules. The program rounds down to the quantity step of each market and reduces the order if the returned order book lacks liquidity.

## Complete crypto position size calculator program {#complete-program}

<<< @/../examples/crypto-position-size-calculator.ts

## Related order and risk guides {#related}

- [Crypto trading pairs API](/guides/crypto-trading-pairs-api): read tick sizes, quantity steps and minimum orders.
- [Crypto order book API](/guides/crypto-order-book-api): measure market depth and estimate order slippage.
- [Crypto stop-loss and take-profit API](/guides/crypto-stop-loss-take-profit-api): prepare and submit exit orders.
- [Crypto trading API](/guides/crypto-trading-api): preview and place orders on 10 exchanges.
- [Hyperliquid margin and leverage API](/guides/hyperliquid-margin-api): read and change margin settings on Hyperliquid.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
