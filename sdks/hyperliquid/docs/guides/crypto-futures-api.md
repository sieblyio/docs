---
title: "Crypto futures API in TypeScript: perpetual futures data from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Read crypto futures and perpetual contract data in TypeScript and Node.js with the Siebly SDKs. Get mark and index prices, open interest and contract sizes from Hyperliquid, Binance and eight other exchanges, and calculate position sizes and initial margin."
faq:
  - q: "How do I use a crypto futures API in TypeScript?"
    a: "Install the Siebly SDK for the exchange and create its futures client. For Hyperliquid, call `RestClient.getPerpAssetContexts()`. For Binance USD-M futures, create `USDMClient` and call `getExchangeInfo()`, `getMarkPrice()` and `getOpenInterest()`."
  - q: "Is there a crypto futures API without an API key?"
    a: "Yes. Both programs in this guide read public perpetual market data. Hyperliquid also returns positions for a public account address without a private key."
  - q: "What is the difference between crypto futures and perpetual futures?"
    a: "Dated futures expire and settle on a fixed date. Perpetual futures have no expiry date, and periodic funding payments keep their price near the underlying market."
  - q: "How do I get crypto open interest from multiple exchanges?"
    a: "Run the cross-exchange program with the assets you need. It converts open interest from all 10 exchanges into the underlying coin and adds a total for each asset, using one side of Bybit's open interest."
  - q: "How do I convert crypto futures contracts to coins?"
    a: "Multiply the number of contracts by the contract size published by the exchange. For OKX, include both `ctVal` and the contract multiplier `ctMult`."
  - q: "Does this futures program place orders?"
    a: "No. It reads market data and calculates an order quantity and initial margin for a chosen position value. Placing an order requires separate order requests with trading permissions."
---

# Crypto futures API in TypeScript: perpetual futures data from 10 exchanges

A crypto futures API returns the contract specifications and market data for futures contracts. Perpetual futures have no expiry date and use funding payments to keep their price close to the underlying market. The open-source [Siebly SDKs](https://siebly.io/) read public perpetual data from Hyperliquid and nine other exchanges without an API key. The program below converts each exchange's contracts and open interest into amounts of the underlying coin.

## Get and stream Hyperliquid perpetual futures data {#hyperliquid}

Install Hyperliquid's SDK with `npm install @siebly/hyperliquid-api`. Save this example as `hyperliquid-futures.mts` and run `node hyperliquid-futures.mts` using Node.js 24 or later.

<<< @/../examples/hyperliquid-futures.ts

`getPerpAssetContexts()` returns two arrays. The context at each index describes the asset at the same index in `meta.universe`. The example skips delisted markets, lists the ten markets with the highest open interest value and streams BTC market data until 15 seconds have passed since startup.

Pass a HIP-3 DEX name to read the markets deployed on that DEX, for example `node hyperliquid-futures.mts xyz`. The program lists the available DEX names and streams the selected DEX's largest market. Set `HYPERLIQUID_ACCOUNT_ADDRESS` to a public account address to also print that account's open positions, entry prices and liquidation prices. A negative Hyperliquid position size is a short position.

## Crypto futures APIs for 10 exchanges {#exchanges}

| Exchange | SDK | BTC perpetual | Contract data | Mark price and open interest |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` | `RestClient.getPerpAssetContexts()` | `RestClient.getPerpAssetContexts()` |
| [Binance](https://docs.siebly.com/binance/guides/futures-api.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` | `USDMClient.getExchangeInfo()` | `USDMClient.getMarkPrice()`, `getOpenInterest()` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` | `RestClientV5.getInstrumentsInfo()` | `RestClientV5.getTickers()` |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT-SWAP` | `RestClient.getInstruments()` | `RestClient.getMarkPrice()`, `getOpenInterest()` |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` | `RestClientV3.getInstruments()` | `RestClientV3.getTickers()` |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `XBTUSDTM` | `FuturesClient.getSymbols()` | `FuturesClient.getSymbols()` |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` | `RestClient.getFuturesContracts()` | `RestClient.getFuturesContracts()` |
| [Coinbase](https://docs.siebly.com/coinbase/products/global.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC_USDC-PERPETUAL` | `CBAdvancedTradeGlobalClient.getInstruments()` | `CBAdvancedTradeGlobalClient.getTicker()` |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `PF_XBTUSD` | `DerivativesClient.getInstruments()` | `DerivativesClient.getTickers()` |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` | `FuturesClient.getLinearSwapContractInfo()` | `FuturesClient.getLinearSwapMarkKlines()`, `getLinearSwapOpenInterest()` |

The cross-exchange program reads linear perpetuals quoted in USDT, USDC or USD. Coinbase requests use its Global derivatives markets. HTX provides its mark price through mark price candles, so the program uses the close of the latest one-minute candle.

## Install the SDKs

```sh
mkdir crypto-futures
cd crypto-futures
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

## Read perpetual futures data from 10 exchanges {#futures-data}

Save the following program as `crypto-futures.mts`.

<<< @/../examples/crypto-futures.ts

```sh
node crypto-futures.mts
node crypto-futures.mts --assets BTC,ETH --sort open-interest --json futures.json --csv futures.csv
```

By default, the program reads BTC, ETH and SOL from all 10 exchanges in parallel. If one exchange fails, it prints the other exchanges' data, reports the error and exits with status 1. An asset that an exchange does not list under the expected perpetual symbol is recorded under `missing`.

| Option | Default | Values |
| --- | --- | --- |
| `--assets` | `BTC,ETH,SOL` | Up to 10 comma-separated asset tickers |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--sort` | `default` | `open-interest` sorts each asset's markets by open interest value |
| `--notional` | Off | Target position value used to calculate an order quantity |
| `--leverage` | `1` | Leverage used with `--notional`, from 1 to 200 |
| `--history` | Off | Include hourly open interest history from Binance and Bybit |
| `--watch` | Off | Take repeated snapshots and print changes in open interest |
| `--count` | `10` | Number of snapshots with `--watch` |
| `--interval` | `60` | Seconds between snapshots, at least 10 |
| `--json`, `--csv` | No file | Export the latest snapshot |
| `--history-csv` | No file | Export historical open interest; also enables `--history` |
| `--serve` | Off | Serve the data as a local JSON API |
| `--port` | `8787` | Port used with `--serve` |

In watch mode, each new snapshot replaces the export files.

## Convert futures contracts into coin quantities {#contract-sizes}

On Hyperliquid, Binance, Bybit, Bitget, Coinbase and Kraken, the selected markets accept order quantities in the underlying coin. OKX, KuCoin, Gate.io and HTX accept a number of contracts. Multiply a contract quantity by the contract's size to get the coin quantity:

`coin quantity = number of contracts × contract size`

For example, one OKX `BTC-USDT-SWAP` contract represents 0.01 BTC, so 2.5 contracts are 0.025 BTC. The program reads these sizes from the exchanges instead of assuming fixed values. Each exported row contains `orderUnit`, `contractSize` (the amount of coin in one order unit), `sizeStep`, `minOrder` and `priceTick`.

Hyperliquid does not publish a fixed price tick in its market metadata. Its perpetual prices allow up to five significant figures, with further limits on decimal places based on the size precision, and integer prices are always allowed. Its exported `priceTick` is therefore `null`.

## Calculate a futures position size and initial margin {#position-size}

```sh
node crypto-futures.mts --assets BTC --notional 1000 --leverage 5
```

The program divides the target value by the mark price and the contract size, then rounds the order quantity down to the market's size step. It flags quantities below the minimum order size or minimum order value, and leverage above the maximum reported for that market. The JSON export stores these calculations under `positions`.

For Gate.io, calculated orders use whole contracts. Some Gate.io markets also accept fractional contracts, but the default contract response can omit their fractional minimum.

Initial margin is the position value divided by leverage. A position worth 1,000 USDT at 5x leverage needs 200 USDT of initial margin. This estimate excludes margin changes caused by price movements and funding. The exchange applies its own leverage limits, which can be lower for large positions. `maxLeverage` is `null` for Binance, Kraken and HTX because the public responses used here do not give a single maximum.

## Compare crypto open interest across exchanges {#open-interest}

Open interest is the number of contracts that remain open. It differs from trading volume, which counts every trade over a period. The program converts open interest to the underlying coin and multiplies it by the mark price:

| Exchange | Reported open interest | Conversion |
| --- | --- | --- |
| Hyperliquid, Binance, Bitget, Coinbase | Underlying coin | None |
| Bybit | `openInterest` adds both sides; `singleOpenInterest` is one side | Use `singleOpenInterest`, or halve `openInterest` if it is absent |
| OKX | Contracts and coin | Use the coin amount, `oiCcy` |
| KuCoin, Gate.io | Contracts | Multiply by the contract size |
| Kraken | Contracts | Multiply by the contract size, which is 1 BTC for `PF_XBTUSD` |
| HTX | Contracts and coin | Use the coin amount, `amount` |

Coinbase reports that the open interest in its derivatives ticker is delayed by eight hours. Keep that difference in mind when comparing snapshots.

The summary adds the open interest of all markets that returned it. The total treats USDT, USDC and USD as equivalent, so treat the combined value as an approximation.

```sh
node crypto-futures.mts --assets BTC --watch --count 5 --interval 60
node crypto-futures.mts --assets BTC,ETH --history --history-csv open-interest.csv
```

With `--watch`, the program prints the change in each market's open interest since the previous snapshot. With `--history`, it adds 25 hourly observations from Binance and Bybit, covering about 24 hours, and calculates the percentage change between the first and last observation.

## Mark price, index price and last price {#prices}

- The **last price** is the price of the most recent trade.
- The **index price** is a reference price for the underlying asset, usually calculated from several markets. Hyperliquid calls this reference the oracle price.
- The **mark price** is the value an exchange uses to calculate unrealised profit and loss and to determine liquidations.

`markIndexDifferencePercent` is `(markPrice - indexPrice) / indexPrice × 100`. The Hyperliquid asset context does not include a last traded price, so its `lastPrice` is `null`. For funding payments, see the [crypto funding rate API guide](/guides/crypto-funding-rate-api).

## Serve crypto futures data from your own JSON API {#serve}

```sh
node crypto-futures.mts --assets BTC,ETH --notional 1000 --leverage 3 --serve --port 8787
```

Open `http://127.0.0.1:8787/futures` for all configured assets or `http://127.0.0.1:8787/futures/BTC` for one asset. The server listens on the local machine and caches each snapshot for 15 seconds. Concurrent requests share the same exchange requests.

To update your application after placing futures orders, use the exchange's account stream. Create API keys with only the permissions the application needs, disable withdrawals unless required, and restrict each key to a strict IP whitelist. Before placing orders with real funds, read the [Hyperliquid orders guide](/guides/orders) or the orders guide for your exchange.

## Frequently asked questions

### How do I use a crypto futures API in TypeScript?

Install the Siebly SDK for the exchange and create its futures client. For Hyperliquid, call `RestClient.getPerpAssetContexts()`. For Binance USD-M futures, create `USDMClient` and call `getExchangeInfo()`, `getMarkPrice()` and `getOpenInterest()`.

### Is there a crypto futures API without an API key?

Yes. Both programs in this guide read public perpetual market data. Hyperliquid also returns positions for a public account address without a private key.

### What is the difference between crypto futures and perpetual futures?

Dated futures expire and settle on a fixed date. Perpetual futures have no expiry date, and periodic funding payments keep their price near the underlying market.

### How do I get crypto open interest from multiple exchanges?

Run the cross-exchange program with the assets you need. It converts open interest from all 10 exchanges into the underlying coin and adds a total for each asset, using one side of Bybit's open interest.

### How do I convert crypto futures contracts to coins?

Multiply the number of contracts by the contract size published by the exchange. For OKX, include both `ctVal` and the contract multiplier `ctMult`.

### Does this futures program place orders?

No. It reads market data and calculates an order quantity and initial margin for a chosen position value. Placing an order requires separate order requests with trading permissions.

## Related crypto futures guides

- [Compare crypto funding rates from 10 exchanges](/guides/crypto-funding-rate-api).
- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api).
- [Read crypto order books and market depth](/guides/crypto-order-book-api).
- [Read crypto portfolio balances](/guides/crypto-portfolio-api).
- [Place and cancel Hyperliquid orders](/guides/orders).
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/).
- [Binance SDK overview](https://siebly.io/sdk/binance/).
- [List crypto trading pairs and detect new listings on 10 exchanges](/guides/crypto-trading-pairs-api).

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

## Crypto basis for 10 exchanges {#crypto-basis-api}

To compare Spot and perpetual futures prices on Hyperliquid and nine other exchanges, see the [crypto basis API guide](/guides/crypto-basis-api).

## Crypto options on multiple exchanges {#crypto-options-api}

Compare call and put options across OKX, Bybit, Gate.io and Coinbase with the [crypto options API](/guides/crypto-options-api).
