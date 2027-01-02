---
title: "Crypto trades API in TypeScript: tick data from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto trade and tick data in TypeScript and Node.js with the Siebly SDKs. Read recent trades and stream live executions from Hyperliquid, Binance and eight other exchanges, calculate VWAP and buy and sell volume, and export tick data to CSV, JSON and JSONL."
faq:
  - q: "How do I get crypto trade history with an API in TypeScript?"
    a: "Install the Siebly SDK for the exchange and call its public trades method. On Hyperliquid, use `RestClient.getRecentTrades()`. On Binance, use `MainClient.getRecentTrades()` for individual trades or `getAggregateTrades()` for trades grouped by order price and time."
  - q: "Is there a crypto tick data API without an API key?"
    a: "Yes. Both programs on this page use public trades and need no API key. To retrieve your own Hyperliquid account fills, use the separate `RestClient.getUserFills()` method with your account address."
  - q: "What is the difference between crypto tick data and OHLCV data?"
    a: "Trade tick data records each execution separately. OHLCV data combines the trades in a time interval into open, high, low, close and volume. You can build OHLCV candles from trades, but a candle does not retain the individual executions."
  - q: "How do I download historical crypto trades?"
    a: "Use the pagination supported by OKX, Bitget, Gate.io and Coinbase to retrieve older trades, or record live trades to a JSONL file as they happen. For longer periods, leave the live recorder running and save its output as JSONL."
  - q: "How can I tell whether a crypto trade was a buy or a sell?"
    a: "Check the taker side. Exchanges encode it differently: Hyperliquid uses `B` and `A`, Binance uses `isBuyerMaker`, and Coinbase reports the maker's side. The cross-exchange program converts all ten exchanges to the taker's `buy` or `sell`."
---

# Crypto trades API in TypeScript: tick data from 10 exchanges

A crypto trades API returns individual executions: the time, price, quantity and side of each trade. These records, also called trade tick data or time and sales, let you calculate VWAP, compare buying and selling volume and build candles over custom intervals. The open-source [Siebly SDKs](https://siebly.io/) read public trades from Hyperliquid and nine other exchanges without an API key.

## Read and stream Hyperliquid trades {#hyperliquid}

Install Hyperliquid's SDK with `npm install @siebly/hyperliquid-api`. Save this example as `hyperliquid-trades.mts` and run `node hyperliquid-trades.mts` using Node.js 24 or later.

<<< @/../examples/hyperliquid-trades.ts

`getRecentTrades()` returns the latest public trades, usually 10 on a Hyperliquid perpetual market. The program prints those trades, then subscribes to `trades` and prints new executions for 15 seconds. Hyperliquid's side `B` means the buyer initiated the trade and `A` means the seller initiated it. The `users` field contains the buyer and seller addresses, in that order. The program removes duplicate trades using the trade time and `tid`.

Pass another market as an argument:

```sh
node hyperliquid-trades.mts ETH
node hyperliquid-trades.mts HYPE/USDC
```

For a Spot pair such as `HYPE/USDC`, the program looks up Hyperliquid's internal identifier, for example `@107`. A name containing a colon refers to a HIP-3 perpetual market deployed by another DEX.

## Crypto trades APIs for 10 exchanges {#exchanges}

| Exchange | SDK | BTC market | REST method | WebSocket stream |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html#recent-trades) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` perpetual | `RestClient.getRecentTrades()` | `trades` |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` | `MainClient.getRecentTrades()` | `btcusdt@trade` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` | `RestClientV5.getPublicTradingHistory()` | `publicTrade.BTCUSDT` |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` | `RestClient.getHistoricTrades()` | `trades` |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` | `RestClientV2.getSpotHistoricTrades()` | `publicTrade` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` | `SpotClient.getTradeHistories()` | `/market/match:BTC-USDT` |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` | `RestClient.getSpotTrades()` | `spot.trades` |
| [Coinbase](https://docs.siebly.com/coinbase/products/exchange.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` | `CBExchangeClient.getProductTrades()` | `market_trades` |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `XBTUSD` | `SpotClient.getRecentTrades()` | `trade` |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `btcusdt` | `SpotClient.getHistoryTrades()` | `market.btcusdt.trade.detail` |

The cross-exchange program uses Hyperliquid perpetuals and Spot markets on the other nine exchanges.

## Download recent crypto trades from 10 exchanges {#download}

```sh
mkdir crypto-trades
cd crypto-trades
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the following program as `crypto-trades.mts`:

<<< @/../examples/crypto-trades.ts

Run it with no arguments to read recent BTC trades, or choose another asset and export the results:

```sh
node crypto-trades.mts
node crypto-trades.mts --asset ETH --count 300 --csv trades.csv --json trades.json
node crypto-trades.mts --exchanges okx,bitget,gateio,coinbase --count 500 --csv history.csv
```

By default, each exchange returns up to 100 trades, and all selected exchanges are queried in parallel. OKX, Bitget, Gate.io and Coinbase are paginated backwards by trade ID, up to the requested count. The other exchanges return one response, limited by the exchange and the requested count:

| Exchange | Maximum trades requested per REST run |
| --- | --- |
| Hyperliquid | The latest trades returned by the exchange, usually 10 |
| Bybit | 60 on Spot |
| KuCoin | The latest trades returned by the exchange, usually 100 |
| Binance, Kraken | 1,000 |
| HTX | The available recent trades, sliced to the requested count |
| OKX, Bitget, Gate.io, Coinbase | Up to 5,000 through pagination |

If an exchange fails partway through pagination, the program keeps the trades already received from it and the data from other exchanges, prints the error and exits with status 1.

## Normalise trade sides and timestamps {#normalised-data}

Every exported trade has the same fields:

| Field | Meaning |
| --- | --- |
| `exchange`, `symbol`, `market` | Exchange, exchange symbol and `spot` or `perpetual` |
| `id` | Trade identifier, stored as a string to preserve large IDs |
| `time` | Execution time in UTC |
| `price` | Price in the quote currency |
| `quantity` | Amount of the base coin |
| `value` | `price` multiplied by `quantity` |
| `quote` | `USD`, `USDC` or `USDT` |
| `side` | Taker side, the side that executed against an existing order |

Binance sets `isBuyerMaker` to `true` when the buyer was the maker, which means the taker sold. Coinbase reports the maker's side in both REST and WebSocket trades, so the program reverses it. KuCoin timestamps are in nanoseconds and Kraken REST timestamps are in seconds; both are converted to milliseconds. HTX returns groups of trades. The program flattens these groups and uses each trade's `trade-id` as its identifier.

## Calculate VWAP, volume delta and candles {#analysis}

The printed summary groups trades by exchange. Volume-weighted average price is the total traded value divided by the total quantity. Buy volume and sell volume follow the taker side, and `delta` is buy volume minus sell volume.

Each exchange's REST snapshot covers a different time span, recorded in the `from` and `to` fields of the JSON export. The program retains each market's quote currency without converting between USD, USDC and USDT.

The JSON export includes `candles` for every exchange. To build one-minute candles:

```sh
node crypto-trades.mts --exchanges binance,kraken --count 1000 --candle 60 --json candles.json
```

Candles start at multiples of the chosen interval in UTC. Each candle records open, high, low, close, volume, VWAP, trade count and buy and sell volume. Intervals with no trades are omitted. The first and last candles in a snapshot can be incomplete because the downloaded trades may start or end partway through those intervals.

## Filter large crypto trades {#large-trades}

```sh
node crypto-trades.mts --asset BTC --count 500 --min-value 50000 --csv large-trades.csv
```

The program collects the requested recent trades, then `--min-value 50000` keeps those worth at least 50,000 in the market's quote currency. The filter applies to the printed list of latest trades and to exported trade records. Summaries and candles still include every collected trade.

## Record live crypto tick data over WebSocket {#live}

```sh
node crypto-trades.mts --asset BTC --live --seconds 60 --jsonl btc-trades.jsonl --csv btc-trades.csv
```

Live mode collects trades from the WebSocket streams for the selected duration, 15 seconds by default. Hyperliquid, Coinbase, Kraken and HTX can send recent trades when the subscription starts. The program deduplicates trades within each exchange and writes matching trades to the JSONL file once per second, one JSON object per line. It refuses to overwrite an existing JSONL file. Press Ctrl+C to stop early and save the collected data.

OKX combines multiple matching trades from the same taker order and price into one WebSocket message. Live mode therefore records only stream data and does not merge it with the individual trades returned by REST.

The SDK clients reconnect automatically. The program prints a warning when a connection is interrupted because trades during the disconnection may be missing. It keeps up to 20,000 trades per exchange in memory and prints a warning if older trades are removed; any JSONL recording retains the trades already written to it.

## Serve live trades as a local API {#api}

```sh
node crypto-trades.mts --asset SOL --serve --port 8080
```

Open `http://127.0.0.1:8080` for a browser table of the latest trades, updated every second. The server also provides:

- `/trades` returns up to 500 recent trades as JSON. Filter with `/trades?exchange=hyperliquid&minValue=1000`.
- `/summary` returns summaries and candles. Use `/summary?exchange=binance` for one exchange.
- `/events` sends the latest 100 trades through server-sent events.

The server listens only on `127.0.0.1`.

## Command options

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | One asset ticker, such as `BTC` or `ETH` |
| `--count` | `100` | Recent REST trades per exchange, from 1 to 5,000 |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--candle` | `10` | Candle length in seconds, from 1 to 86,400 |
| `--min-value` | `0` | Minimum trade value in the quote currency |
| `--live` | Off | Collect trades from WebSocket streams |
| `--seconds` | `15` | Recording duration with `--live` |
| `--csv` | No file | Save the selected trades as CSV when the run ends |
| `--json` | No file | Save trades, summaries and candles as JSON when the run ends |
| `--jsonl` | No file | Write streamed trades during `--live` or `--serve` |
| `--serve` | Off | Keep streaming and serve a local web page and JSON API |
| `--port` | `8080` | Port used with `--serve` |

## Frequently asked questions

### How do I get crypto trade history with an API in TypeScript?

Install the Siebly SDK for the exchange and call its public trades method. On Hyperliquid, use `RestClient.getRecentTrades()`. On Binance, use `MainClient.getRecentTrades()` for individual trades or `getAggregateTrades()` for trades grouped by order price and time.

### Is there a crypto tick data API without an API key?

Yes. Both programs on this page use public trades and need no API key. To retrieve your own Hyperliquid account fills, use the separate `RestClient.getUserFills()` method with your account address.

### What is the difference between crypto tick data and OHLCV data?

Trade tick data records each execution separately. OHLCV data combines the trades in a time interval into open, high, low, close and volume. You can build OHLCV candles from trades, but a candle does not retain the individual executions.

### How do I download historical crypto trades?

Use the pagination supported by OKX, Bitget, Gate.io and Coinbase to retrieve older trades, or record live trades to a JSONL file as they happen. For longer periods, leave the live recorder running and save its output as JSONL.

### How can I tell whether a crypto trade was a buy or a sell?

Check the taker side. Exchanges encode it differently: Hyperliquid uses `B` and `A`, Binance uses `isBuyerMaker`, and Coinbase reports the maker's side. The cross-exchange program converts all ten exchanges to the taker's `buy` or `sell`.

## Related crypto market data guides

- [Read crypto order books and market depth](/guides/crypto-order-book-api).
- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api).
- [Download historical crypto data](/guides/historical-crypto-data-api).
- [Stream crypto prices over WebSocket](/guides/crypto-websocket-api).
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/).
- [Binance SDK overview](https://siebly.io/sdk/binance/).
- [Place, check and cancel crypto orders on 10 exchanges](/guides/crypto-trading-api).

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

## Crypto whale tracker API for 10 exchanges {#crypto-whale-tracker-api}

To detect large trades and order book walls across Hyperliquid and nine other exchanges, see the [crypto whale tracker API guide](/guides/crypto-whale-tracker-api).
