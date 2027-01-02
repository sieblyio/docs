---
title: "Crypto Spot API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto spot API in TypeScript and Node.js. Read Spot prices, order books and historical candles from Hyperliquid, Binance and eight other exchanges, estimate buy and sell prices, and export CSV."
faq:
  - q: "What is a crypto spot API?"
    a: "A crypto spot API gives applications access to markets where one cryptocurrency is exchanged directly for another asset. This guide reads public Spot order books and candles from Hyperliquid and nine other exchanges with the Siebly TypeScript SDKs."
  - q: "Is there a crypto spot API without an API key?"
    a: "Yes. Every request in this guide uses public market data. You do not need an API key or a wallet to read Spot order books, candles or the list of Hyperliquid Spot markets."
  - q: "What is the difference between a crypto spot API and a futures API?"
    a: "A Spot market trades the asset itself, while a perpetual futures market trades a contract that tracks its price. This program reads Spot markets on all ten exchanges and, when Hyperliquid is selected, separately reports the corresponding Hyperliquid perpetual price for comparison."
  - q: "How do I get Bitcoin spot data from Hyperliquid?"
    a: "On Hyperliquid Mainnet, the program reads the UBTC/USDC Spot market when you request BTC. UBTC is the Unit representation of Bitcoin. It maps ETH to UETH/USDC and SOL to USOL/USDC in the same way."
  - q: "Can I compare crypto spot prices across exchanges?"
    a: "Yes. The API groups exchanges by quote currency and returns the median midpoint, lowest ask and highest bid separately for USD, USDC and USDT."
---

# Crypto Spot API in TypeScript for 10 Exchanges {#crypto-spot-api}

Use this **crypto spot API** to read Spot markets from ten cryptocurrency exchanges through one TypeScript program. Built with the [Siebly](https://siebly.io/) SDKs, it combines current bids and asks with completed candles, estimates the average price of buying or selling a given quantity, and returns the result as JSON or CSV. The same program runs a local REST API.

## Crypto spot APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Quote | Example Bitcoin market | Dedicated guide |
| --- | --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | USDC | `UBTC/USDC` | [Hyperliquid Spot API](/guides/hyperliquid-spot-api) |
| Binance | `binance` | `binance` | USDT | `BTCUSDT` | [Binance Spot API](https://docs.siebly.com/binance/guides/binance-spot-api.html) |
| Bybit | `bybit-api` | `bybit` | USDT | `BTCUSDT` | [Bybit Spot API](https://docs.siebly.com/bybit/guides/bybit-spot-api.html) |
| OKX | `okx-api` | `okx` | USDT | `BTC-USDT` | [OKX Spot API](https://docs.siebly.com/okx/guides/okx-spot-api.html) |
| Bitget | `bitget-api` | `bitget` | USDT | `BTCUSDT` | [Bitget Spot API](https://docs.siebly.com/bitget/guides/bitget-spot-api.html) |
| KuCoin | `kucoin-api` | `kucoin` | USDT | `BTC-USDT` | [KuCoin Spot API](https://docs.siebly.com/kucoin/guides/kucoin-spot-api.html) |
| Gate.io | `gateio-api` | `gateio` | USDT | `BTC_USDT` | [Gate.io Spot API](https://docs.siebly.com/gateio/guides/gateio-spot-api.html) |
| Coinbase | `coinbase-api` | `coinbase` | USD | `BTC-USD` | [Coinbase Spot API](https://docs.siebly.com/coinbase/guides/coinbase-spot-api.html) |
| Kraken | `@siebly/kraken-api` | `kraken` | USD | `XBTUSD` | [Kraken Spot API](https://docs.siebly.com/kraken/guides/kraken-spot-api.html) |
| HTX | `@siebly/htx-api` | `htx` | USDT | `btcusdt` | [HTX Spot API](https://docs.siebly.com/htx/guides/htx-spot-api.html) |

The program never substitutes a perpetual market for a Spot market. If an exchange does not list the requested asset on Spot, that exchange returns an error while the other exchanges still return their data.

## Install and read crypto spot prices {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-spot
cd crypto-spot
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-spot-api.mts` and run it:

```sh
node crypto-spot-api.mts snapshot --asset BTC
```

The default snapshot reads all ten exchanges and includes the last 24 completed hourly candles. Each exchange entry contains:

- `book`: the best bid and ask, their midpoint, the spread in basis points, and the value of the visible bids and asks within 0.5% of the midpoint.
- `history`: the opening and closing prices, high, low, percentage change, volume and completed candles for the selected period.
- `quote` and `market`: the quote currency and `spot`.
- `errors`: a message for the order book or candle request if either one fails.

One basis point is 0.01%. The depth calculation uses up to 20 levels on each side of the order book, so it describes only the visible portion of each book.

## List Hyperliquid spot markets {#hyperliquid}

```sh
node crypto-spot-api.mts markets
```

This command lists Hyperliquid Spot pairs, sorted by trading volume over the last 24 hours. Each entry includes the readable pair name, the coin identifier used by Hyperliquid, the token ID, size precision, midpoint and volume. For example, Hyperliquid identifies its Mainnet UBTC/USDC Spot pair as `@142`, whereas `BTC` on its own refers to the perpetual market. The program discovers these identifiers from Spot metadata instead of relying on fixed identifiers.

Request an asset by its Hyperliquid token name to read a market such as HYPE:

```sh
node crypto-spot-api.mts snapshot --asset HYPE --exchanges hyperliquid --interval 1d --candles 7
```

When Hyperliquid is selected and has both a Spot market and a perpetual market for the asset, the JSON response also contains a `hyperliquid` comparison. It reports the Spot midpoint, perpetual mark price, percentage difference, funding rate and open interest. If the asset has no comparable perpetual market, this section records an error without affecting the Spot data.

On Mainnet, BTC, ETH and SOL resolve to the Unit markets UBTC/USDC, UETH/USDC and USOL/USDC. Other assets must match exactly one Hyperliquid Spot market quoted in USDC.

## Estimate crypto spot buy and sell prices {#estimates}

Pass a quantity in the base asset to calculate how a buy or sell would consume the current order book:

```sh
node crypto-spot-api.mts snapshot --asset BTC --quantity 0.1 --exchanges hyperliquid,binance,bybit,okx,coinbase
```

The estimated buy starts at the lowest ask, and the estimated sell starts at the highest bid. For each side, the result includes the filled quantity, unfilled quantity, average price, total value in the quote currency and difference from the midpoint. If the 20 visible levels cannot fill the whole quantity, `complete` is `false` and the average applies only to the filled portion.

These estimates use a single snapshot. Order books can change before an order reaches an exchange, and the calculation excludes exchange trading costs and exchange-specific order size rules. The program does not place orders.

## Compare spot markets and export CSV {#csv}

```sh
node crypto-spot-api.mts snapshot --asset ETH --interval 1d --candles 30 --quantity 1 --format csv --out eth-spot.csv
```

The CSV file contains one row per exchange. The JSON response also includes `summaries`, with the median midpoint, lowest ask and highest bid for each quote currency. USD, USDC and USDT are reported separately rather than being treated as interchangeable.

Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. Set `--candles` to between 2 and 200. Hyperliquid Testnet may have fewer candles for some markets, and intervals with no trades can also be absent on other exchanges.

The historical `approximateVwap` is calculated from candles: each candle's high, low and close are averaged and weighted by its volume. Use individual trades from the [crypto trades API](/guides/crypto-trades-api) when you need a trade-level volume-weighted price. The program records missing candles without inventing replacements and sets `partial` to `true` if an exchange or part of its data is missing. HTX and Coinbase daily or four-hour data are built from shorter candles where needed to keep every interval aligned to UTC.

The `--out` option refuses to overwrite an existing file.

## Start the crypto spot REST API {#api}

```sh
node crypto-spot-api.mts serve --port 4200
```

In another terminal:

```sh
curl "http://127.0.0.1:4200/health"
curl "http://127.0.0.1:4200/hyperliquid/spot-markets"
curl "http://127.0.0.1:4200/spot?asset=BTC&interval=1h&candles=24&quantity=0.01"
curl -fo spot.csv "http://127.0.0.1:4200/spot?asset=SOL&exchanges=hyperliquid,binance,kraken&format=csv"
```

Call the API from JavaScript:

```js
const url = new URL("http://127.0.0.1:4200/spot");
url.search = new URLSearchParams({
  asset: "BTC",
  exchanges: "hyperliquid,binance,okx",
  quantity: "0.01",
}).toString();

const response = await fetch(url);
if (!response.ok) throw new Error(await response.text());
const report = await response.json();

for (const entry of report.exchanges) {
  console.log(entry.exchange, entry.quote, entry.book?.bestBid, entry.book?.bestAsk);
}
```

| HTTP status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter |
| 404 | An unknown endpoint |
| 405 | A request method other than GET or HEAD |
| 500 | An unexpected failure reading market data |
| 502 | No selected exchange returned Spot data |

The server caches each snapshot for ten seconds and listens only on localhost. It is a local development tool and has no authentication.

## Read Hyperliquid Testnet spot data {#testnet}

```sh
node crypto-spot-api.mts snapshot --testnet --asset HYPE
```

Testnet mode reads Hyperliquid Testnet only. Testnet markets use their own token names, so check them with `markets --testnet`. To place real Spot orders, follow the [crypto trading API guide](/guides/crypto-trading-api). When configuring exchange API keys or wallet signing, use strict IP whitelists where supported and grant the minimum permissions required.

## Frequently asked questions {#faq}

### What is a crypto spot API?

A crypto spot API gives applications access to markets where one cryptocurrency is exchanged directly for another asset. This guide reads public Spot order books and candles from Hyperliquid and nine other exchanges with the Siebly TypeScript SDKs.

### Is there a crypto spot API without an API key?

Yes. Every request in this guide uses public market data. You do not need an API key or a wallet to read Spot order books, candles or the list of Hyperliquid Spot markets.

### What is the difference between a crypto spot API and a futures API?

A Spot market trades the asset itself, while a perpetual futures market trades a contract that tracks its price. This program reads Spot markets on all ten exchanges and, when Hyperliquid is selected, separately reports the corresponding Hyperliquid perpetual price for comparison.

### How do I get Bitcoin spot data from Hyperliquid?

On Hyperliquid Mainnet, the program reads the UBTC/USDC Spot market when you request BTC. UBTC is the Unit representation of Bitcoin. It maps ETH to UETH/USDC and SOL to USOL/USDC in the same way.

### Can I compare crypto spot prices across exchanges?

Yes. The API groups exchanges by quote currency and returns the median midpoint, lowest ask and highest bid separately for USD, USDC and USDT.

## Complete crypto spot API program {#complete-program}

<<< @/../examples/crypto-spot-api.ts

## Related crypto spot guides {#related}

- [Crypto futures API](/guides/crypto-futures-api): read perpetual futures data from ten exchanges.
- [Hyperliquid Spot API](/guides/hyperliquid-spot-api): stream Spot data and place Hyperliquid Spot orders.
- [Crypto trading pairs API](/guides/crypto-trading-pairs-api): list the markets available on each exchange.
- [Crypto portfolio API](/guides/crypto-portfolio-api): read balances across ten exchanges.
- [Hyperliquid API market data](https://docs.siebly.com/hyperliquid/guides/market-data.html): read Hyperliquid data directly with its SDK.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.

## Crypto basis for 10 exchanges {#crypto-basis-api}

To compare Spot and perpetual futures prices on Hyperliquid and nine other exchanges, see the [crypto basis API guide](/guides/crypto-basis-api).
