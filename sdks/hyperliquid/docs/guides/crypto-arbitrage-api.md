---
title: "Crypto Arbitrage API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only crypto arbitrage scanner in TypeScript. Compare order book prices across Hyperliquid, Binance, Bybit, OKX and six other exchanges for a given quantity."
---

# Crypto Arbitrage API in TypeScript for 10 Exchanges

A crypto arbitrage API supplies the prices needed to compare the same asset on different exchanges. This program uses the [Siebly SDKs](https://siebly.io/) to read public order books from 10 exchanges and calculate the difference between buying on one exchange and selling on another. It places no orders.

## Install the crypto arbitrage scanner {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-arbitrage-api.mts`.

```sh
node crypto-arbitrage-api.mts --asset BTC --quantity 0.01
```

`--quantity` is the amount of the base asset. The default is 0.01, so change it when scanning another asset:

```sh
node crypto-arbitrage-api.mts --asset ETH --quantity 0.5 --format json
```

## Crypto exchange APIs and default markets {#exchanges}

| Exchange | SDK | Default BTC market |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | `@siebly/hyperliquid-api` | `BTC` perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | `binance` | `BTCUSDT` Spot |
| [Bybit](https://docs.siebly.com/bybit/) | `bybit-api` | `BTCUSDT` Spot |
| [OKX](https://docs.siebly.com/okx/) | `okx-api` | `BTC-USDT` Spot |
| [Bitget](https://docs.siebly.com/bitget/) | `bitget-api` | `BTCUSDT` Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | `kucoin-api` | `BTC-USDT` Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | `gateio-api` | `BTC_USDT` Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | `coinbase-api` | `BTC-USD` Spot |
| [Kraken](https://docs.siebly.com/kraken/) | `@siebly/kraken-api` | `XBTUSD` Spot |
| [HTX](https://docs.siebly.com/htx/) | `@siebly/htx-api` | `btcusdt` Spot |

The other nine exchanges use Spot markets by default. To compare Hyperliquid Spot data, pass its Spot market name:

```sh
node crypto-arbitrage-api.mts --asset HYPE --hyperliquid-market HYPE/USDC --quantity 10
```

The scanner does not verify that two symbols represent the same underlying token on different exchanges. Check the asset before comparing less common tokens.

USD, USDC and USDT amounts are treated as equal by default. To compare markets with the same quote currency, use `--quote`:

```sh
node crypto-arbitrage-api.mts --quote USDT --quantity 0.01
node crypto-arbitrage-api.mts --quote USD --exchanges coinbase,kraken --quantity 0.01
```

## Calculate crypto arbitrage differences from order book depth {#calculation}

```sh
node crypto-arbitrage-api.mts --quantity 1 --depth 20 --allowance-bps 10 --min-bps 0 --format json
```

For every directed pair of exchanges, the scanner walks through the buying exchange's asks and the selling exchange's bids until it reaches the requested quantity. Ten exchanges produce up to 90 directed comparisons.

| Field | Meaning |
| --- | --- |
| `topDifferenceBps` | Difference between the best bid on the selling exchange and the best ask on the buying exchange, divided by that ask, in basis points |
| `buyPrice`, `sellPrice` | Average prices obtained by walking through each order book |
| `difference` | Selling total minus buying total for the requested quantity |
| `allowance` | The value of `--allowance-bps` applied separately to the buying total and the selling total |
| `differenceAfterAllowance` | Difference after subtracting the allowance |
| `availableQuantity` | Quantity across successive book levels where the selling bid exceeds the buying ask after applying the allowance, capped at the requested quantity |
| `complete` | Whether both returned order books contain enough size for the requested quantity |

One basis point is 0.01%. The allowance defaults to zero. The scanner does not add a separate amount for transferring funds between exchanges.

If a book has insufficient depth, the route's difference is null and it appears after the complete routes. `--depth` accepts 5, 10 or 20 levels per side. `--min-bps` filters routes by their difference after the allowance, expressed relative to the buying total. The output shows 20 routes by default; change this with `--limit`.

## Exclude order books received at different times {#timing}

The scanner requests the selected order books concurrently. When two responses are more than 5000 milliseconds apart, it excludes comparisons between them. Change the threshold with `--max-skew-ms`.

This check uses the time each response arrived at your program. It does not guarantee that the exchanges generated both snapshots at the same moment. Prices can change after either response arrives.

## Save and record crypto arbitrage scans {#record}

```sh
node crypto-arbitrage-api.mts --quantity 0.01 --save btc-books.json
node crypto-arbitrage-api.mts --input btc-books.json --quantity 0.1 --allowance-bps 10 --format csv
node crypto-arbitrage-api.mts --watch 6 --interval 10 --record btc-scans.jsonl --format json > scans.jsonl
```

`--save` stores the order books themselves. Reopen that file with `--input` to calculate differences for another quantity without sending requests.

`--watch` sets the number of scans, and `--interval` sets the delay in seconds between them, with a minimum of 5 seconds. `--record` writes one JSON Lines entry per scan. Stop with Ctrl+C. Both `--save` and `--record` refuse to overwrite an existing file.

## Crypto arbitrage API questions {#faq}

### Do I need exchange API keys to scan for crypto arbitrage?

No. All 10 SDKs read public order books in this program.

### Why does the output include negative differences?

A negative value means the selling total is lower than the buying total for that direction. By default the scanner lists these routes too. Add `--min-bps 0` to show only routes whose difference after the allowance is zero or greater.

### What if one exchange fails?

The scanner prints the failed exchange to standard error, continues with the other order books and exits with status 1. If the asset is unavailable on an exchange, select a smaller set with `--exchanges hyperliquid,binance,okx`.

## Complete crypto arbitrage API program {#complete-program}

<<< @/../examples/crypto-arbitrage-api.ts

## Related crypto arbitrage data guides {#next-steps}

- [Read crypto order books and estimate slippage](/guides/crypto-order-book-api)
- [Compare crypto funding rates](/guides/crypto-funding-rate-api)
- [Stream crypto prices over WebSockets](/guides/crypto-websocket-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
- [Build a Hyperliquid arbitrage bot](/guides/hyperliquid-arbitrage-bot)
