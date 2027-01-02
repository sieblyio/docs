---
title: "Crypto order book API in TypeScript: market depth from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto order book data from Hyperliquid, Binance and eight other exchanges in TypeScript and Node.js. Calculate bid-ask spreads, market depth, order book imbalance and estimated slippage without an API key."
faq:
  - q: "How do I get a crypto order book in TypeScript?"
    a: "Install the Siebly SDK for the exchange and call its public order book method. On Hyperliquid, RestClient.getOrderBook({ coin: 'BTC' }) returns bids and asks in book.levels. The cross-exchange program returns bids and asks from 10 exchanges as price and size pairs."
  - q: "Is there a crypto order book API without an API key?"
    a: "Yes. The L2 order book requests in this guide are public on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX."
  - q: "What is the difference between L2 and L3 order book data?"
    a: "An L2 order book combines the orders at each price into one level. An L3 order book lists the individual orders. The programs in this guide read L2 data."
  - q: "How can I download historical crypto order book data?"
    a: "The public requests used here return current snapshots. Run the program with --record books.jsonl to append successive snapshots to a file. Each line records the retained bids and asks and the time they were received."
  - q: "Should I use REST or WebSocket for live crypto order books?"
    a: "Use REST for an occasional snapshot. Use WebSocket when an application needs continuous updates. Hyperliquid's l2Book stream sends a complete replacement book in each message."
  - q: "How do I estimate slippage from an order book?"
    a: "Walk through the asks for a buy or the bids for a sell until the requested quantity is filled, then calculate the average price weighted by the quantity taken at each level. Set --quantity to estimate a different order size."
---

# Crypto order book API in TypeScript: market depth from 10 exchanges

A crypto order book lists the buy orders (bids) and sell orders (asks) waiting at each price. The open-source [Siebly SDKs](https://siebly.io/) return these levels from 10 exchanges without an API key. The program below converts all 10 responses into one format, calculates the bid-ask spread and market depth, and estimates the average price of buying or selling a given quantity.

## Get the Hyperliquid order book {#hyperliquid}

Install `@siebly/hyperliquid-api` with `npm install @siebly/hyperliquid-api`. This request reads the BTC perpetual order book:

<<< @/../examples/order-book.ts

`book.levels` contains two arrays: bids first, then asks. Each level has a price `px`, a size `sz` and a number of orders `n`. Hyperliquid returns up to 20 levels per side. Set `nSigFigs` on `getOrderBook()` to group neighbouring prices and see further from the midpoint.

[getOrderBook reference](/api/classes/RestClient#getorderbook) · [Request parameters](/api/interfaces/GetOrderBookRequest) · [Response fields](/api/interfaces/OrderBookResponse)

## Order book APIs for 10 crypto exchanges

Most exchanges return each level as an array beginning with price and size. Hyperliquid and Coinbase return objects with named fields. The cross-exchange program reads all of these formats and sorts bids from highest to lowest and asks from lowest to highest.

| Exchange and market data docs | SDK | BTC market | SDK method | Level format |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getOrderBook()` | `{ px, sz, n }` |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getOrderBook()` | `[price, size]` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getOrderbook()` | `[price, size]` |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getOrderBook()` | `[price, size, ...]` |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotOrderBookDepth()` | `[price, size]` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getOrderBookLevel100()` | `[price, size]` |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotOrderBook()` | `[price, size]` |
| [Coinbase](https://docs.siebly.com/coinbase/guides/market-data.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductBook()` | `{ price, size }` |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `XBTUSD` (Spot) | `getOrderBook()` | `[price, size, timestamp]` |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `btcusdt` (Spot) | `getMarketDepth()` | `[price, size]` |

Prices are in USDC on Hyperliquid, USD on Coinbase and Kraken, and USDT on the other exchanges. The program keeps each market's quote currency and does not convert between them.

## Install the SDKs

Use Node.js 24 or later to run TypeScript files directly.

```sh
mkdir crypto-orderbook
cd crypto-orderbook
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

## Fetch crypto order books and calculate market depth {#depth}

Save the following program as `crypto-order-book.mts`.

<<< @/../examples/crypto-order-book.ts

```sh
node crypto-order-book.mts
node crypto-order-book.mts --asset ETH --quantity 2 --exchanges hyperliquid,binance,kraken --json books.json --csv books.csv
```

With no arguments, the program requests 100 levels per side from each exchange. Hyperliquid still returns up to 20. Each retained level is sorted before the program trims the book to the requested depth.

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Asset ticker used by every selected exchange, or a Hyperliquid identifier |
| `--depth` | `100` | `5`, `10`, `20`, `50` or `100` levels per side |
| `--band` | `2` | Distance on either side of the midpoint, in basis points |
| `--quantity` | `0.1` | Quantity of the base asset for the buy and sell estimates |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx`, separated by commas |
| `--json`, `--csv` | No file | Output file paths |

For Hyperliquid Spot or HIP-3 markets, pass the market identifier:

```sh
node crypto-order-book.mts --asset @107
node crypto-order-book.mts --asset xyz:TSLA
```

`@107` is Hyperliquid Spot HYPE/USDC. `xyz:TSLA` is a HIP-3 perpetual. These identifiers select Hyperliquid automatically. The program labels Hyperliquid quotes as USDC, so use it with USDC-quoted Hyperliquid markets. Find other identifiers in [Hyperliquid market data](/guides/market-data).

## How the bid-ask spread and order book imbalance are calculated

The first table uses the highest bid and the lowest ask:

- **Midpoint** is the average of the best bid and best ask.
- **`spreadBps`** is the difference between the best ask and best bid, divided by the midpoint and multiplied by 10,000. One basis point is 0.01%.
- **`bidDepth` and `askDepth`** add up price multiplied by size for levels within `--band` of the midpoint. Values are in the market's quote currency.
- **`imbalance`** is `(bidDepth - askDepth) / (bidDepth + askDepth)`. It ranges from -1, when all measured depth is on the ask side, to 1, when all is on the bid side. It is `null` if the band contains no orders.

`bandCovered` is `false` when the retained levels on either side end before the edge of the band. In that case, the calculated depth may be less than the exchange's actual depth in that range. Increase `--depth` or narrow `--band` before comparing those figures.

## Estimate market order slippage from the order book {#slippage}

For the second table, the program walks through the asks for a buy and through the bids for a sell. It takes as much as each level contains before moving to the next price, then calculates the volume-weighted average price.

`buyFromMidBps` and `sellFromMidBps` give the difference between that average and the midpoint. Both are positive when the estimated price is worse than the midpoint, so they include half of the bid-ask spread as well as the movement through deeper levels.

If the retained levels cannot fill the whole quantity, `buyUnfilled` or `sellUnfilled` shows the remainder. The average price then applies only to the filled part. These estimates use only the prices and sizes in the snapshot. The book can change before an order reaches the exchange.

## Export and record order book history {#record}

`--json` saves the levels, summaries and any exchange errors. `--csv` saves one row per price level:

```csv
exchange,symbol,quote,market,received_at,side,level,price,size
```

Both files are overwritten on the next write. To build a history, append snapshots to a JSON Lines file:

```sh
node crypto-order-book.mts --record books.jsonl --count 60 --interval 10
node crypto-order-book.mts --asset ETH --exchanges hyperliquid,okx --record eth-books.jsonl
```

Each line is a complete snapshot. The first command saves 60 snapshots with at least 10 seconds between them. `--count` defaults to 10 and `--interval` defaults to 10 seconds, with a minimum of 2 seconds. Ctrl+C stops the recording after any request already in progress. Raise the interval if the exchanges return rate limit errors; see [rate limits](/guides/rate-limits).

Every book includes `receivedAt`, the local time when the response arrived, and `exchangeTime`. Binance Spot and Kraken Spot return no single timestamp for these snapshots, so their `exchangeTime` is `null`.

The program requests all selected exchanges in parallel and waits up to 15 seconds for each response. A failed exchange appears in `errors`, while successful books are still saved. The exit status is 0 when every exchange succeeds, 2 when some fail, and 1 when all fail or the command is invalid.

## Serve order books from your own JSON API {#serve}

```sh
node crypto-order-book.mts --serve --asset BTC --port 8080
```

From another terminal:

```sh
curl http://127.0.0.1:8080/summary
curl http://127.0.0.1:8080/orderbook
```

`/summary` returns the calculated figures, and `/orderbook` also includes the price levels. The server binds to `127.0.0.1`, shares concurrent requests and caches each snapshot for two seconds. It returns HTTP 502 if no exchange returns a book. Add authentication and rate limiting before exposing the server to other machines.

## Stream the Hyperliquid order book over WebSocket {#stream}

For a chart or an application that follows every change, subscribe to WebSocket updates. Save this as `crypto-order-book-stream.mts`:

<<< @/../examples/crypto-order-book-stream.ts

```sh
node crypto-order-book-stream.mts --coin ETH
node crypto-order-book-stream.mts --coin BTC --aggregated
```

Each `l2Book` message replaces the previous book. The program prints cumulative size and value for the first 10 levels on each side, at most once every two seconds, and disconnects after 15 seconds. With `--aggregated`, Hyperliquid groups prices to four significant figures, and the program omits the spread because grouped prices do not show the exact best bid and ask.

Some other exchanges send incremental order book updates over WebSocket. Apply those updates to an initial snapshot and remove a level when its new size is zero. See the [WebSocket guides](https://docs.siebly.com/binance/guides/websockets.html) for each exchange, and [Hyperliquid WebSockets](/guides/websockets) for Hyperliquid subscriptions.

## Frequently asked questions

### How do I get a crypto order book in TypeScript?

Install the Siebly SDK for the exchange and call its public order book method. On Hyperliquid, RestClient.getOrderBook({ coin: 'BTC' }) returns bids and asks in book.levels. The cross-exchange program returns bids and asks from 10 exchanges as price and size pairs.

### Is there a crypto order book API without an API key?

Yes. The L2 order book requests in this guide are public on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX.

### What is the difference between L2 and L3 order book data?

An L2 order book combines the orders at each price into one level. An L3 order book lists the individual orders. The programs in this guide read L2 data.

### How can I download historical crypto order book data?

The public requests used here return current snapshots. Run the program with --record books.jsonl to append successive snapshots to a file. Each line records the retained bids and asks and the time they were received.

### Should I use REST or WebSocket for live crypto order books?

Use REST for an occasional snapshot. Use WebSocket when an application needs continuous updates. Hyperliquid's l2Book stream sends a complete replacement book in each message.

### How do I estimate slippage from an order book?

Walk through the asks for a buy or the bids for a sell until the requested quantity is filled, then calculate the average price weighted by the quantity taken at each level. Set --quantity to estimate a different order size.

## Related crypto market data and order guides

- [Stream live crypto prices from 10 exchanges](/guides/crypto-websocket-api)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Place and cancel Hyperliquid orders](/guides/orders)
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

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
