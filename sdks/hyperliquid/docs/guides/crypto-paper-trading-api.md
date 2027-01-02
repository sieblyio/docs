---
title: "Crypto paper trading API in TypeScript: simulate orders on 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto paper trading API in TypeScript. Simulate market and limit orders against live order books from Hyperliquid, Binance, Bybit, OKX and six other exchanges without API keys."
---

# Crypto paper trading API in TypeScript {#crypto-paper-trading-api}

Simulate cryptocurrency orders with virtual funds and live order books from the [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) saves a paper trading account to a local JSON file, records fills and calculates profit and loss. It only reads public market data and has no code for sending orders to an exchange.

## Crypto paper trading data sources {#exchanges}

| Exchange | SDK | BTC market | Order book method |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getOrderBook()` |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getOrderBook()` |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getOrderBook()` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getOrderBook()` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotOrderBookDepth()` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getOrderBookLevel100()` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotOrderBook()` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductBook()` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `XBTUSD` (Spot) | `getOrderBook()` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `btcusdt` (Spot) | `getMarketDepth()` |

## Install and try a simulated crypto trade {#install}

Use Node.js 22 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-paper-trading-api.mts` and run:

```sh
node crypto-paper-trading-api.mts demo --exchanges hyperliquid --asset BTC --value 100
node crypto-paper-trading-api.mts demo --asset ETH --value 100
```

The demo simulates a purchase and an immediate sale against one order book snapshot on each selected exchange. Without `--exchanges`, it runs on all 10. It prints a table and saves nothing, and the difference between the purchase and sale comes from the bid-ask spread and available depth.

## Create a paper trading account and place market orders {#market-orders}

```sh
node crypto-paper-trading-api.mts init --exchange hyperliquid --cash 10000 --state paper/hyperliquid.json
node crypto-paper-trading-api.mts order --state paper/hyperliquid.json --side buy --asset BTC --value 1000
node crypto-paper-trading-api.mts order --state paper/hyperliquid.json --side sell --asset BTC --quantity 0.001
node crypto-paper-trading-api.mts status --state paper/hyperliquid.json
```

`--exchange` defaults to `hyperliquid`, `--cash` to 10,000 and `--state` to `paper-account.json`. Each account keeps the quote currency and market type of its exchange. Use a separate state file for each exchange, such as `--exchange coinbase --state paper/coinbase.json` during initialisation. `init` refuses to overwrite an existing account.

Pass either `--quantity`, in units of the coin, or `--value`, in the quote currency. A market order given by value divides that value by the best available price to determine the quantity. The fill can still cost slightly more if it consumes several price levels.

The simulation is long-only: you can sell only the quantity held in the paper account. On Hyperliquid, the program uses perpetual order books but deducts the full purchase value, with no leverage, funding payments or liquidations. No account simulates trading commissions, exchange tick sizes or minimum order sizes.

## Place and cancel paper limit orders {#limit-orders}

```sh
node crypto-paper-trading-api.mts quote --exchange hyperliquid --asset ETH
node crypto-paper-trading-api.mts order --state paper/hyperliquid.json --side buy --asset ETH --quantity 0.5 --price 1000
node crypto-paper-trading-api.mts match --state paper/hyperliquid.json
node crypto-paper-trading-api.mts watch --state paper/hyperliquid.json --polls 20 --interval 5
node crypto-paper-trading-api.mts cancel --state paper/hyperliquid.json --id 3
```

Replace the example price with your own limit price and the example order ID with the ID returned when you placed the order.

| Order | Fill behaviour |
| --- | --- |
| Market buy | Takes asks from the lowest price upwards, limited by available cash and the first 20 price levels |
| Market sell | Takes bids from the highest price downwards, limited by available holdings and the first 20 price levels |
| Limit buy | Fills at ask prices equal to or below the limit; any remainder stays open |
| Limit sell | Fills at bid prices equal to or above the limit; any remainder stays open |

The unfilled part of a market order is cancelled. An open limit order reserves cash or holdings until it fills or is cancelled. Limit orders are checked when you run `order`, `match` or `watch`; placing a new order first checks existing open orders. Within one order book snapshot, each unit of displayed liquidity is used once.

A later command downloads a fresh snapshot. The simulation does not model queue position, and it cannot detect price changes between two snapshots.

## Export paper trades and view the dashboard {#dashboard}

```sh
node crypto-paper-trading-api.mts history --state paper/hyperliquid.json
node crypto-paper-trading-api.mts history --state paper/hyperliquid.json --out paper/fills.csv
node crypto-paper-trading-api.mts serve --state paper/hyperliquid.json --port 3000
```

Open `http://127.0.0.1:3000` to view cash, positions, open orders and recent fills. The read-only server also provides `http://127.0.0.1:3000/api/account` and `http://127.0.0.1:3000/fills.csv`.

Buys update the average purchase price. Realised PnL uses that average when you sell, and unrealised PnL values remaining holdings at the current best bid. The program writes account changes atomically and uses a lock file to prevent two commands from changing the same account at once. If a process is forcibly stopped, remove the remaining `.lock` file only after confirming that the process has ended.

## Frequently asked questions {#faq}

### Can I paper trade crypto without an API key?

Yes. This program uses public order books and stores virtual balances locally. If you later adapt your application to trade real funds, grant API keys the minimum permissions required and use a strict IP whitelist. On Hyperliquid, use a dedicated API wallet.

### What is the difference between paper trading and an exchange testnet?

This paper account fills simulated orders locally using public prices. An exchange testnet or sandbox runs the exchange's own order system with test funds. See the [Hyperliquid Testnet guide](/guides/testing-environments) to test signed order requests.

### Does the paper trading API place real orders?

No. To submit orders through an exchange, use the [crypto trading API guide](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html).

## Complete crypto paper trading API program {#complete-program}

<<< @/../examples/crypto-paper-trading-api.ts

## Related crypto paper trading guides {#next-steps}

- [Calculate crypto order book depth and slippage](/guides/crypto-order-book-api)
- [Read Hyperliquid PnL history](/guides/hyperliquid-pnl-api)
- [Build a crypto trading bot in TypeScript](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Explore crypto exchange SDKs](https://siebly.com/)

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

## Crypto DCA bot for 10 exchanges {#crypto-dca-bot}

To schedule recurring purchases, simulate historical dollar-cost averaging and run a paper account on Hyperliquid and nine other exchanges, see the [crypto DCA bot guide](/guides/crypto-dca-bot).
