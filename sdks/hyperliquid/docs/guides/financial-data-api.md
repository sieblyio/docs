---
title: "Financial Data API in TypeScript: Crypto, Stocks, Gold, Oil and Forex"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted financial data API in TypeScript with Hyperliquid and nine other exchanges. Read crypto, stock, index, gold, oil and forex prices, download historical candles and convert currencies."
faq:
  - q: "Can I use this financial data API without an API key?"
    a: "Yes. The program reads public market data from all 10 exchanges and does not require exchange API keys or a wallet. Each exchange's rate limits still apply."
  - q: "Does this gold price API return the price of physical gold?"
    a: "Hyperliquid provides gold perpetual prices. The other exchanges provide prices for gold-backed tokens such as PAXG and XAUT. These prices can differ from physical gold or interbank gold prices."
  - q: "Are the stock prices from a stock exchange?"
    a: "Stock prices come from Hyperliquid perpetual contracts and tokenised stocks listed on crypto exchanges. The `kind` field identifies the type of instrument behind each quote."
  - q: "Where do the forex rates come from?"
    a: "Forex rates come from Hyperliquid currency perpetuals and from Spot markets that pair currencies or stablecoins. When a Spot market is quoted in the opposite direction, the program inverts its price."
  - q: "Does this program place trades?"
    a: "No. It is a read-only market data program and has no order placement or withdrawal commands."
---

# Financial data API in TypeScript and Node.js {#financial-data-api}

This self-hosted financial data API collects crypto, stock, index, commodity and forex prices through one TypeScript program. It starts with [Hyperliquid](https://docs.siebly.com/hyperliquid/), where HIP-3 DEXs list perpetual contracts for markets such as gold (`xyz:GOLD`), crude oil (`xyz:CL`) and NVIDIA (`xyz:NVDA`), and adds Spot data from nine other exchanges.

| Exchange | SDK package | Markets read by this program |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Crypto perpetuals and HIP-3 stock, index, commodity and forex perpetuals |
| Binance | `binance` | Spot crypto, gold-backed tokens, currencies and tokenised stocks |
| Bybit | `bybit-api` | Spot crypto, gold-backed tokens, currencies and tokenised stocks |
| OKX | `okx-api` | Spot crypto, gold-backed tokens, currencies and tokenised stocks |
| Bitget | `bitget-api` | Spot crypto, gold-backed tokens, currencies and tokenised stocks |
| KuCoin | `kucoin-api` | Spot crypto, gold-backed tokens, currencies and tokenised stocks |
| Gate.io | `gateio-api` | Spot crypto, gold-backed tokens and tokenised stocks |
| Coinbase | `coinbase-api` | Spot crypto, gold-backed tokens and currency pairs |
| Kraken | `@siebly/kraken-api` | Spot crypto, gold-backed tokens and currency pairs |
| HTX | `@siebly/htx-api` | Spot crypto and gold-backed tokens |

## Install and get financial market prices {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir financial-data-api
cd financial-data-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `financial-data-api.mts` and run:

```sh
node financial-data-api.mts quotes --format table
node financial-data-api.mts markets --instruments GOLD,EURUSD,NVDA --format table
```

By default, `quotes` reads Bitcoin, gold, WTI crude oil, EUR/USD and NVIDIA. Each quote contains the best bid and ask, their midpoint and the spread as a percentage. Its `priceUnit` records the currency of the returned price.

The `markets` command lists active markets and their IDs. An ID combines the exchange and its native symbol, for example `hyperliquid:xyz:GOLD` or `binance:PAXGUSDT`. Use these IDs with the history, details and conversion commands.

## Choose crypto, stocks, commodities or forex {#instruments}

```sh
node financial-data-api.mts quotes --category stocks --format table
node financial-data-api.mts quotes --category forex --format table
node financial-data-api.mts quotes --instruments GOLD,OIL,BRENT --exchanges hyperliquid,binance,kraken --format table
node financial-data-api.mts quotes --instruments all --format json --out financial-data.json
```

| Category | Instruments |
| --- | --- |
| `crypto` | `BTC`, `ETH`, `SOL`, `HYPE` |
| `commodities` | `GOLD`, `SILVER`, `OIL` (WTI), `BRENT` |
| `forex` | `EURUSD`, `GBPUSD`, `USDJPY`, `AUDUSD` |
| `stocks` | `NVDA`, `TSLA`, `AAPL` |
| `indices` | `SP500` |

Listings differ between exchanges. The `markets` command shows which of these instruments each selected exchange currently lists. Silver, oil and the S&P 500 index are mapped to Hyperliquid contracts in this program.

For Hyperliquid, the program combines `getPerpCategories()`, `getAllPerpMetadata()` and `getSpotMetadata()`, excludes delisted contracts and reads the collateral token of each DEX. If several HIP-3 DEXs list the same instrument, quotes use the `xyz` market when available. The `markets` list includes the other matching DEXs so you can request their history by ID.

For the other exchanges, the program checks active Spot markets against the mappings in `INSTRUMENTS`. Coinbase and Kraken prefer USD pairs; the other centralised exchanges prefer USDT pairs. Each quote identifies its instrument type in `kind`: cryptocurrency, perpetual, gold-backed token, tokenised stock or currency market. The program returns each exchange's quote separately because these instruments can trade at different prices. Check `spreadPercent` as well: a wide spread means the best bid and ask are far apart.

## Read forex rates and convert currency values {#forex}

Hyperliquid's `xyz:EUR` contract quotes EUR/USD, while Coinbase can list USDT/EUR. For a market in the opposite direction, the program sets `inverted` to `true` and calculates the reciprocal price. The inverted bid comes from the original ask, and the inverted ask comes from the original bid.

Convert the value of an asset into USD, EUR, GBP, JPY or AUD:

```sh
node financial-data-api.mts convert --market hyperliquid:xyz:GOLD --amount 2 --currency EUR
node financial-data-api.mts convert --market coinbase:BTC-USD --amount 0.5 --currency GBP
```

The converter multiplies the amount by the asset's midpoint price and then applies a forex rate. It tries Hyperliquid first, followed by the other selected exchanges in order. For conversion, USD, USDT and USDC are treated as equivalent, so a result based on a stablecoin price is approximate.

## Download gold, oil and stock price history {#history}

```sh
node financial-data-api.mts history --market hyperliquid:xyz:GOLD --interval 1d --count 30 --format csv --out gold.csv
node financial-data-api.mts history --market hyperliquid:xyz:CL --interval 1h --count 24
node financial-data-api.mts history --market coinbase:USDC-EUR --interval 1d --count 7
```

Intervals are `1m`, `5m`, `15m`, `1h` and `1d`. The `--count` option accepts 1 to 100 candles. The program returns completed candles only. Most candle intervals align with UTC; daily candles for Bitget tokenised stocks align with UTC+8, and their timestamps are returned in UTC.

Inverted forex candles also invert the high and low: the new high is the reciprocal of the old low. Candle volume remains in the original market's base asset, named by `volumeUnit`.

## Stream Hyperliquid financial market prices {#stream}

```sh
node financial-data-api.mts details --market hyperliquid:xyz:BRENTOIL
node financial-data-api.mts stream --instruments BTC,GOLD,OIL,EURUSD,NVDA --seconds 30
node financial-data-api.mts quotes --instruments BTC,ETH --testnet --format table
```

`details` reads the Hyperliquid mark price, oracle price, previous day's price, open interest, hourly funding rate and 24-hour volume. `stream` subscribes to best bid and ask updates through the Hyperliquid WebSocket and prints each event as JSON. Testnet mode reads Hyperliquid only.

## Serve the financial data API and web page {#serve}

```sh
node financial-data-api.mts serve --port 8787
```

Open `http://127.0.0.1:8787` to view prices by asset class. Select a market to load its last seven daily candles. The server listens on the local loopback address.

| Endpoint | Response |
| --- | --- |
| `/api/instruments` | Configured instruments and their market mappings |
| `/api/markets?instruments=GOLD` | Active markets for the requested instruments |
| `/api/quotes?category=forex` | Quotes for a category or for `instruments=BTC,GOLD` |
| `/api/history?market=hyperliquid:xyz:GOLD&interval=1d&count=30` | Completed candles and percentage change |
| `/api/hyperliquid?market=hyperliquid:xyz:CL` | Hyperliquid mark, oracle, funding and open interest |
| `/api/convert?market=binance:PAXGUSDT&amount=2&currency=EUR` | Converted asset value |

Add `format=csv` to a data endpoint to download CSV. The server caches market lists for five minutes, quotes for 15 seconds and candles for 30 seconds. If an exchange request fails, the quotes response keeps the successful data and lists the failed request in `errors`. Combinations for which an exchange has no mapped active market appear in `unavailable`. See [crypto API rate limits](/guides/crypto-api-rate-limits) before increasing polling frequency.

## Import the financial data reader {#import}

```ts
import {
  createFinancialData,
  type FinancialMarket,
} from './financial-data-api.mts';

const data = createFinancialData({
  exchanges: ['hyperliquid', 'binance', 'kraken'],
});

const { quotes, errors } = await data.quotes({
  instruments: ['BTC', 'GOLD', 'EURUSD'],
});
console.log(quotes, errors);

const catalogue = await data.markets({ category: 'commodities' });
const markets: FinancialMarket[] = catalogue.markets;
console.log(markets.map((market) => market.id));

const history = await data.history('hyperliquid:xyz:GOLD', '1d', 7);
console.log(history.candles);
```

Source code for the Hyperliquid client is available in [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api). Find the other exchange packages on [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/).

## Financial data API questions {#faq}

### Can I use this financial data API without an API key?

Yes. The program reads public market data from all 10 exchanges and does not require exchange API keys or a wallet. Each exchange's rate limits still apply.

### Does this gold price API return the price of physical gold?

Hyperliquid provides gold perpetual prices. The other exchanges provide prices for gold-backed tokens such as PAXG and XAUT. These prices can differ from physical gold or interbank gold prices.

### Are the stock prices from a stock exchange?

No. Stock prices come from Hyperliquid perpetual contracts and tokenised stocks listed on crypto exchanges. The `kind` field identifies the type of instrument behind each quote.

### Where do the forex rates come from?

Forex rates come from Hyperliquid currency perpetuals and from Spot markets that pair currencies or stablecoins. When a Spot market is quoted in the opposite direction, the program inverts its price.

### Does this program place trades?

No. It is a read-only market data program and has no order placement or withdrawal commands.

## Complete financial data API program {#complete-program}

<<< @/../examples/financial-data-api.ts

## Related financial market data guides {#related}

- [Hyperliquid Stocks API](/guides/hyperliquid-stocks-api): browse every categorised stock, commodity, index and forex perpetual on Hyperliquid.
- [Hyperliquid TypeScript and JavaScript SDK](/): start with Hyperliquid REST and WebSocket clients.
- [Crypto market data API](/guides/crypto-market-data-api): serve a self-hosted crypto REST API.
- [Crypto converter API](/guides/crypto-converter-api): convert between cryptocurrencies.
- [Historical crypto data API](/guides/historical-crypto-data-api): download longer crypto candle histories.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
