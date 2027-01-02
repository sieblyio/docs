---
title: "DEX API in TypeScript: Hyperliquid decentralised exchange and 10-exchange quotes"
titleTemplate: ":title | Siebly Docs"
description: "Build a read-only DEX API in TypeScript with the Hyperliquid SDK. List decentralised exchange markets, read public wallets and trades, stream live data, and compare quotes across Hyperliquid and nine centralised exchanges."
faq:
  - q: "Is there a DEX API that does not require an API key?"
    a: "Hyperliquid's public market data and public wallet data can be read without an API key or private key. The other nine exchanges in this program also provide the order book data through public endpoints. Each exchange applies its own rate limits."
  - q: "How is the Hyperliquid DEX API different from an automated market maker API?"
    a: "Hyperliquid matches buyers and sellers using an order book. This program calculates quotes by walking through the visible bid and ask levels. It does not calculate prices from automated market maker pools or execute token swaps."
  - q: "Can this DEX API execute a swap or place an order?"
    a: "No. All commands are read-only. To place and cancel orders, use the [crypto trading API for 10 exchanges](/guides/crypto-trading-api)."
  - q: "Why is the Hyperliquid Spot price different from the perpetual price?"
    a: "The Hyperliquid perpetual and Spot markets have separate order books. Perpetual prices can differ from Spot prices because of funding, demand for long or short positions and the depth available in each book."
  - q: "Can I use this DEX API on Hyperliquid Testnet?"
    a: "Yes. Add `--testnet`, for example `node dex-api.mts markets --testnet`. Testnet market identifiers can differ from Mainnet, and the program discovers them from the selected network."
---

# DEX API in TypeScript with Hyperliquid and 9 centralised exchanges {#dex-api}

Hyperliquid is a decentralised exchange (DEX) with central limit order books for perpetual futures and Spot tokens. You can read its market data and public wallet accounts without an API key. This TypeScript program uses the [Siebly SDKs](https://siebly.io/) to discover Hyperliquid markets, read public trades and wallets, and estimate the cost of buying or selling the same quantity on Hyperliquid and nine centralised exchanges (CEXs). It only reads data and never sends an order.

## DEX and CEX APIs for 10 crypto exchanges {#exchanges}

| Exchange | SDK package | Value for `--exchanges` | Market for ETH | Order book method |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` or `hyperliquid-spot` | ETH perpetual or UETH/USDC Spot | `RestClient.getOrderBook()` |
| Binance | `binance` | `binance` | ETHUSDT Spot | `MainClient.getOrderBook()` |
| Bybit | `bybit-api` | `bybit` | ETHUSDT Spot | `RestClientV5.getOrderbook()` |
| OKX | `okx-api` | `okx` | ETH-USDT Spot | `RestClient.getOrderBook()` |
| Bitget | `bitget-api` | `bitget` | ETHUSDT Spot | `RestClientV2.getSpotOrderBookDepth()` |
| KuCoin | `kucoin-api` | `kucoin` | ETH-USDT Spot | `SpotClient.getOrderBookLevel100()` |
| Gate.io | `gateio-api` | `gateio` | ETH_USDT Spot | `RestClient.getSpotOrderBook()` |
| Coinbase | `coinbase-api` | `coinbase` | ETH-USD Spot | `CBAdvancedTradeClient.getPublicProductBook()` |
| Kraken | `@siebly/kraken-api` | `kraken` | ETHUSD Spot | `SpotClient.getOrderBook()` |
| HTX | `@siebly/htx-api` | `htx` | ethusdt Spot | `SpotClient.getMarketDepth()` |

## Install and list Hyperliquid DEX markets {#install}

Use Node.js 24 or later:

```sh
mkdir dex-api
cd dex-api
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `dex-api.mts` and run:

```sh
node dex-api.mts dexes
node dex-api.mts markets --limit 10
node dex-api.mts markets --dex spot --search HYPE
node dex-api.mts markets --dex xyz --search TSLA
```

`dexes` lists Hyperliquid's main perpetual exchange under the name `main`, followed by the HIP-3 perpetual exchanges created by other deployers. Each entry includes the deployer address, collateral token and number of active and delisted markets.

## Read perpetual, Spot and HIP-3 market data {#markets}

The `markets` command returns active markets sorted by 24-hour trading volume. For each market, `coin` is the identifier used by Hyperliquid's order book, trade and WebSocket requests. Many Spot markets use identifiers such as `@107` for HYPE/USDC. The `name` field gives the readable pair.

Perpetual rows include the hourly funding rate and open interest, measured in the base asset. `change24hPercent` compares the current mark price with the price 24 hours earlier. HIP-3 markets have a prefix such as `xyz:TSLA`, and some HIP-3 exchanges use collateral other than USDC.

<<< @/../examples/dex-api.ts#markets

## Estimate DEX and CEX prices for a trade size {#quote}

```sh
node dex-api.mts quote --asset ETH --side buy --quantity 1
node dex-api.mts quote --asset BTC --side sell --quantity 0.1 --out btc-sale.json
node dex-api.mts quote --asset SOL --exchanges hyperliquid-spot,coinbase,kraken --quantity 10
```

`--quantity` is measured in units of the base asset. The default request reads Hyperliquid perpetual and Spot books along with the Spot books of the other nine exchanges. For BTC, ETH and SOL, the Hyperliquid Spot adapter resolves UBTC, UETH and USOL against USDC from the current Spot metadata.

The program consumes asks from the lowest price upwards for a purchase, and bids from the highest price downwards for a sale:

<<< @/../examples/dex-api.ts#estimate

Each quote contains the average price, total value, `worstPrice` and `impactBps`. The impact is the difference between the average execution price and that exchange's midpoint, in basis points. Quotes that cannot fill the whole quantity within the requested depth have `complete: false` and appear after complete quotes. `--depth` accepts 5 to 20 levels per side and defaults to 20.

USD, USDC and USDT amounts are compared at a nominal one-to-one rate. The estimates exclude trading costs, funding payments and transfers between exchanges. Order books change continuously, so an executed order can fill at a different price.

## Split a quantity across Spot order books {#split}

The `combined.spot` object distributes the requested quantity across the available Spot order books, taking the best available price level next at each step. `combined.perpetual` contains the equivalent estimate for Hyperliquid's perpetual market, kept separate because a perpetual position does not transfer ownership of the asset.

<<< @/../examples/dex-api.ts#split

`combined` is `null` when the first and last order books were received more than five seconds apart. The allocations do not round quantities to each exchange's lot size or check minimum order values.

If an exchange fails or does not list the asset, the program returns the remaining quotes and adds an entry to `errors`. The command exits with code 2 when some exchanges fail and code 1 when none return a quote.

## Read public DEX trades and wallet accounts {#wallet}

```sh
node dex-api.mts trades --market ETH --limit 5
node dex-api.mts trades --market HYPE/USDC
node dex-api.mts trades --market xyz:TSLA
node dex-api.mts wallet --address 0xYOUR_PUBLIC_WALLET
```

Each Hyperliquid trade includes the public addresses of the buyer and seller. Copy one of those addresses, or use your own public address, in the `wallet` command:

<<< @/../examples/dex-api.ts#wallet

By default, `wallet` reads perpetual positions and open orders from the main Hyperliquid exchange. Add `--dex xyz` to read another perpetual DEX. Spot balances and recent fills are not filtered by that option. To calculate values for all exchanges or compare saved wallet snapshots, see the [Hyperliquid wallet API](/guides/hyperliquid-wallet-api).

## Stream and record live DEX order books and trades {#stream}

```sh
node dex-api.mts stream --market BTC --seconds 30 --out btc-stream.ndjson
node dex-api.mts stream --market HYPE/USDC --seconds 15
```

The stream prints JSON lines until the time limit expires or you press Ctrl+C. Order book messages contain the five best bids and asks. With `--out`, the same messages are saved to a new file. Both streaming and read commands refuse to overwrite an existing output file.

<<< @/../examples/dex-api.ts#stream

## Serve the DEX API as local JSON endpoints {#serve}

```sh
node dex-api.mts serve --port 8787
```

In another terminal:

```sh
curl "http://127.0.0.1:8787/markets?dex=spot&limit=5"
curl "http://127.0.0.1:8787/quote?asset=ETH&side=buy&quantity=1"
curl "http://127.0.0.1:8787/trades?market=BTC&limit=5"
```

The server supports GET requests to `/health`, `/dexes`, `/markets`, `/quote`, `/trades` and `/wallet`. Query parameter names match the command options without the leading `--`. It caches identical requests for two seconds and runs up to four uncached requests at a time.

The server listens only on `127.0.0.1` and has no authentication. Add authentication and access controls if you expose it to other machines.

| HTTP status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter |
| 403 | The Host header is not the local server address |
| 404 | An unknown endpoint |
| 405 | A request method other than GET |
| 502 | The exchange request failed or no selected exchange returned a quote |
| 503 | Too many concurrent requests |

## Use the DEX API from a TypeScript application {#import}

```ts
import { createDexApi } from './dex-api.mts';

const api = createDexApi();
const markets = await api.listMarkets('main', 'ETH', 5);
console.log(markets);

const quote = await api.quote('ETH', 'buy', 1, ['hyperliquid', 'hyperliquid-spot', 'binance']);
console.log(quote.quotes);
```

Pass `true` to `createDexApi()`, or add `--testnet` to a command, to read Hyperliquid Testnet data. Testnet quotes are limited to `hyperliquid` and `hyperliquid-spot`.

To submit orders after reading these prices, follow the [Hyperliquid orders guide](/guides/orders). If you add exchange API keys, use strict IP whitelists where supported and grant only the minimum permissions required. For Hyperliquid, use a separate API wallet for trading.

## DEX API questions {#faq}

### Is there a DEX API that does not require an API key?

Hyperliquid's public market data and public wallet data can be read without an API key or private key. The other nine exchanges in this program also provide the order book data through public endpoints. Each exchange applies its own rate limits.

### How is the Hyperliquid DEX API different from an automated market maker API?

Hyperliquid matches buyers and sellers using an order book. This program calculates quotes by walking through the visible bid and ask levels. It does not calculate prices from automated market maker pools or execute token swaps.

### Can this DEX API execute a swap or place an order?

No. All commands are read-only. To place and cancel orders, use the [crypto trading API for 10 exchanges](/guides/crypto-trading-api).

### Why is the Hyperliquid Spot price different from the perpetual price?

The Hyperliquid perpetual and Spot markets have separate order books. Perpetual prices can differ from Spot prices because of funding, demand for long or short positions and the depth available in each book.

### Can I use this DEX API on Hyperliquid Testnet?

Yes. Add `--testnet`, for example `node dex-api.mts markets --testnet`. Testnet market identifiers can differ from Mainnet, and the program discovers them from the selected network.

## Complete DEX API program {#complete-program}

<<< @/../examples/dex-api.ts

## Related DEX and crypto exchange guides {#related}

- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api): trade and stream builder-deployed perpetual markets.
- [Hyperliquid wallet API](/guides/hyperliquid-wallet-api): value and compare public wallet holdings.
- [Crypto order book API](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html): record market depth across exchanges.
- [Crypto exchange API comparison](/guides/crypto-exchange-api-comparison): compare authentication, testing environments and response times.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Siebly](https://siebly.io/): explore the TypeScript SDKs.
