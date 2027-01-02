---
title: "Crypto Stop-Loss and Take-Profit API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Place stop-loss and take-profit orders with the Hyperliquid, Binance, Bybit, OKX and six other crypto exchange APIs in TypeScript. Preview requests, split take-profit levels and submit reduce-only exits."
faq:
  - q: "How do I place a stop-loss order with a crypto exchange API?"
    a: "Send a conditional order on the opposite side of your position with a trigger price. For a long position, the stop-loss is below the current price and sells when triggered. For a short position, it is above the current price and buys when triggered."
  - q: "What is the difference between stop-loss and take-profit orders?"
    a: "A stop-loss exits a position after the price moves against it. A take-profit exits after the price reaches a target in the position's favour. Both rest on the exchange until their trigger conditions are met."
  - q: "Does a stop-loss order guarantee the exit price?"
    a: "No. A triggered market order fills at the available prices, which can differ from the trigger price. A triggered limit order may remain unfilled if the market moves past its limit price."
  - q: "Can I preview stop-loss and take-profit orders without API keys?"
    a: "Yes. The program on this page prints the SDK requests without sending them. Only the place command combined with --submit sends orders."
---

# Crypto stop-loss and take-profit API in TypeScript {#crypto-stop-loss-take-profit-api}

Use the open-source [Siebly SDKs](https://siebly.io/) to add stop-loss (SL) and take-profit (TP) orders to existing crypto positions on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The [complete program](#complete-program) accepts the same command-line options for each exchange and builds the request that exchange expects.

## Supported stop-loss and take-profit APIs {#exchanges}

| Exchange | SDK | SDK method | Market covered |
| --- | --- | --- | --- |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `submitOrder()` | Perpetuals, including HIP-3 |
| Binance | [binance](https://www.npmjs.com/package/binance) | `submitNewAlgoOrder()` | USDⓈ-M futures |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | `setTradingStop()` | Linear futures |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | `placeAlgoOrder()` | Cross-margin swaps |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | `futuresSubmitTPSLOrder()` | Classic account USDT futures |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | `submitOrder()` | Futures |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | `submitFuturesPriceTriggeredOrder()` | USDT-settled futures |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | `submitOrder()` | Advanced Trade Spot holdings |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | `submitOrder()` | Kraken Futures |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | `submitLinearSwapCrossTpslOrder()` | Linear cross-margin swaps |

## Install and preview exit orders {#install}

Use Node.js 24 or later and install the SDKs you need.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-stop-loss-take-profit-api.mts`. The following commands preview exits for a long position. Replace the example prices with values around the current market price.

```sh
node crypto-stop-loss-take-profit-api.mts preview --exchange binance --symbol BTCUSDT --position long --quantity 0.001 --price 65000 --stop-loss 63000 --take-profit 68000

node crypto-stop-loss-take-profit-api.mts preview --exchange okx --symbol BTC-USDT-SWAP --position short --quantity 1 --price 65000 --stop-loss 67000 --take-profit 62000

node crypto-stop-loss-take-profit-api.mts all --quantity 1 --price 65000 --stop-loss 63000 --take-profit 68000 --out exits.json
```

The `all` command previews requests for every exchange and never submits them. The program rejects a trigger price on the wrong side of the current price. For a long position, the stop-loss must be below the current price and the take-profit above it. For a short position, these directions reverse.

## Set exits from a Hyperliquid position {#hyperliquid}

Pass a public wallet address to read the position, its side and size, and the current mid price:

```sh
node crypto-stop-loss-take-profit-api.mts preview --exchange hyperliquid --test --symbol BTC --address 0xYOUR_PUBLIC_WALLET --stop-pct 3 --take-pct 5
```

Each percentage is a distance from the current price. The program rounds Hyperliquid prices to the perpetual market's precision. It lists existing reduce-only trigger orders and stops a submission if any already exist for that market, so you can review those orders first. Remove `--test` to read Hyperliquid mainnet.

To attach exits when opening a Hyperliquid position, see [Hyperliquid bracket orders](/guides/orders).

## Split a position across several take-profit prices {#scaled}

Pass up to five comma-separated take-profit prices or percentages:

```sh
node crypto-stop-loss-take-profit-api.mts preview --exchange binance --quantity 0.003 --price 65000 --tick 0.1 --step 0.001 --stop-pct 3 --take-pct 4,7,10
```

The program divides the quantity into equal parts using `--step` and gives any remainder to the last part. When you also set a stop-loss, each part receives its own stop-loss for the same quantity.

## Price and quantity rules {#precision}

- Hyperliquid, Binance, Bybit and Bitget quantities are in the base asset. Coinbase uses the base asset of the Spot pair. OKX swap quantities and KuCoin, Gate.io and HTX quantities are contract counts. Check the contract specification when changing the Kraken instrument.
- Use `--tick` to round prices to the market increment. On exchanges other than Hyperliquid, `--tick` is required when you use `--stop-pct` or `--take-pct`.
- Use `--step` to check the quantity increment. KuCoin, Gate.io and HTX default to whole contracts in this program.
- The default market is BTC on each exchange. Set `--symbol` when choosing another market.

## Submit exit orders {#submit}

Store credentials in a server-side `.env` file.

| Exchange | Environment variables |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS`, `HYPERLIQUID_API_WALLET_KEY` |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| Kraken | `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET` |

Give each API key only the read and trading permissions it needs, disable withdrawals, and apply a strict IP whitelist. On Hyperliquid, use a dedicated API wallet with an expiry. See [crypto positions API](/guides/crypto-positions-api) to check your position size before submitting.

```sh
node --env-file=.env crypto-stop-loss-take-profit-api.mts place --exchange hyperliquid --test --symbol BTC --stop-pct 3 --take-pct 5 --submit
```

`place` remains a preview until you add `--submit`. This program supports `--test` for Hyperliquid only. A submission to any exchange without `--test` uses the production account. Each submitted command acts on one exchange.

The default is one-way position mode. Add `--hedge` for hedge mode on Binance, Bybit, OKX, Bitget or KuCoin.

## Check remaining orders after an exit {#linked}

OKX sends a combined stop-loss and take-profit as one OCO order, where triggering one exit cancels the other. Coinbase sends a combined bracket for a long Spot holding.

Other integrations in this program send separate orders or separate exchange settings. After one exit fills, check the remaining orders and cancel any that are no longer needed. Review existing Bybit partial TP/SL settings before adding more. Most futures requests mark the order as reduce-only. Hedge-mode requests identify the position side instead, because some exchanges do not accept the reduce-only flag in that mode. Coinbase Spot sells the holding itself and does not use a reduce-only flag.

Coinbase also differs in execution: a stop-loss alone becomes a stop-limit order, placed 0.5% below the trigger by default. Change this with `--limit-offset-pct`. A take-profit alone becomes a resting limit sell order. A stop-limit order may not fill during a rapid price move.

If a request fails, the program stops and does not retry automatically. Check open orders on the exchange before sending the command again, because an earlier request or a timed-out request may already have reached the exchange.

## Frequently asked questions {#faq}

### How do I place a stop-loss order with a crypto exchange API?

Send a conditional order on the opposite side of your position with a trigger price. For a long position, the stop-loss is below the current price and sells when triggered. For a short position, it is above the current price and buys when triggered.

### What is the difference between stop-loss and take-profit orders?

A stop-loss exits a position after the price moves against it. A take-profit exits after the price reaches a target in the position's favour. Both rest on the exchange until their trigger conditions are met.

### Does a stop-loss order guarantee the exit price?

No. A triggered market order fills at the available prices, which can differ from the trigger price. A triggered limit order may remain unfilled if the market moves past its limit price.

### Can I preview stop-loss and take-profit orders without API keys?

Yes. The program on this page prints the SDK requests without sending them. Only the `place` command combined with `--submit` sends orders.

## Complete stop-loss and take-profit API program {#complete-program}

<<< @/../examples/crypto-stop-loss-take-profit-api.ts

## Where to go next {#next-steps}

- [Place orders with the crypto trading API](/guides/crypto-trading-api)
- [Read positions across exchanges](/guides/crypto-positions-api)
- [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs)
- [Explore Siebly SDKs](https://siebly.com/)
- [Calculate crypto position size](/guides/crypto-position-size-calculator)
