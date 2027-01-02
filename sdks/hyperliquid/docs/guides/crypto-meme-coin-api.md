---
title: "Meme Coin API in TypeScript: DOGE, PEPE, SHIB and BONK Prices"
titleTemplate: ":title | Siebly Docs"
description: "Get meme coin prices in TypeScript and Node.js from Hyperliquid and nine other exchanges. Compare DOGE, PEPE, SHIB and BONK, read funding and order books, and export CSV."
faq:
  - q: "Is there a free meme coin API?"
    a: "Yes. The program on this page reads public market data from 10 exchanges without an API key. Each exchange's rate limits apply."
  - q: "How do I get the PEPE price with an API?"
    a: "Run node crypto-meme-coin-api.mts prices --assets PEPE. The program reads Hyperliquid's kPEPE perpetual and PEPE Spot markets on the other exchanges, and returns the price of one PEPE token."
  - q: "Why does Hyperliquid call some meme coins kPEPE or kSHIB?"
    a: "The lowercase k prefix means the perpetual contract is quoted per 1,000 tokens. The program divides those prices by 1,000 and multiplies contract quantities by 1,000."
  - q: "Can I add another meme coin?"
    a: "Yes. Pass up to 30 comma-separated tickers to --assets, for example --assets DOGE,PEPE,BRETT."
  - q: "Does this meme coin API discover newly created on-chain tokens?"
    a: "No. It reads Hyperliquid perpetuals and Spot markets listed on the other nine exchanges, matching them by ticker symbol."
---

# Meme coin API in TypeScript and Node.js {#crypto-meme-coin-api}

The [Siebly TypeScript SDKs](https://siebly.io/) return meme coin prices for DOGE, PEPE, SHIB, BONK, WIF and other tokens without an exchange API key. The program below reads [Hyperliquid](https://docs.siebly.com/hyperliquid/) perpetuals and converts every quote to the price of one token before comparing it with Spot markets on nine other exchanges.

| Exchange | SDK package | Market data |
| --- | --- | --- |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals, including funding and open interest |
| Binance | [binance](https://www.npmjs.com/package/binance) | USDT Spot |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | USDT Spot |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | USDT Spot |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | USDT Spot |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | USDT Spot |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | USDT Spot |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | USD Spot |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot; XDG is normalised to DOGE |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot |

## Install and get meme coin prices {#install}

Use Node.js 24 or later.

```sh
mkdir meme-coin-api
cd meme-coin-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-meme-coin-api.mts`, then run:

```sh
node crypto-meme-coin-api.mts coins --format table
node crypto-meme-coin-api.mts prices
node crypto-meme-coin-api.mts prices --assets DOGE,PEPE,SHIB,BONK --exchanges hyperliquid,binance,kraken --format json
node crypto-meme-coin-api.mts prices --sort volume
```

The default list contains DOGE, PEPE, SHIB, BONK, WIF, FLOKI, TRUMP, FARTCOIN, PENGU, POPCAT, MEME and TURBO. `--assets` replaces this list with up to 30 tickers. Sort the summary by `volume`, `change`, `difference` or `exchanges`; `order` keeps the input order.

Each JSON response contains individual markets and a summary per coin. The summary includes the median price per token, the median 24-hour change and the difference between the Hyperliquid perpetual and the median Spot price, in basis points. Hyperliquid uses the current midpoint, or the mark price if there is no midpoint. Other exchanges use their last traded price.

The program matches markets by ticker. Check contract addresses separately before treating tokens with the same ticker as the same asset. USD, USDC and USDT quotes are compared at face value.

## Convert kPEPE and other bundled prices {#units}

Hyperliquid quotes PEPE, SHIB, BONK and FLOKI perpetuals per 1,000 tokens under the names `kPEPE`, `kSHIB`, `kBONK` and `kFLOKI`. It also uses this convention for `kNEIRO` and `kDOGS`.

| Output field | Meaning |
| --- | --- |
| `symbol` | Symbol used by the exchange, such as `kPEPE` |
| `multiplier` | Number of tokens represented by one quoted unit, usually 1 or 1,000 |
| `nativePrice` | Original price returned by the exchange |
| `price` | Normalised price of one token |
| `tokensVolume24h` | Base volume converted to individual tokens |

On the Spot exchanges, the program looks for the ordinary pair first, then a pair with a `1000` prefix. Delisted Hyperliquid markets are excluded.

## Read Hyperliquid meme coin funding and open interest {#perpetuals}

```sh
node crypto-meme-coin-api.mts perpetuals --assets DOGE,PEPE,WIF
node crypto-meme-coin-api.mts perpetuals --testnet --format table
```

`perpetuals` calls `getPerpAssetContexts()` from `@siebly/hyperliquid-api`. It returns the mark and oracle prices, hourly funding rate, open interest and maximum leverage. `fundingRateHourly` is a fraction: a value of `0.0001` is 0.01%. Open interest is returned both in tokens and as a value calculated from the mark price.

`--testnet` switches Hyperliquid requests to Testnet. Add `--exchanges hyperliquid` to other commands that normally read several exchanges.

## Download historical meme coin prices {#history}

```sh
node crypto-meme-coin-api.mts history --asset PEPE --interval 1d --count 30
node crypto-meme-coin-api.mts history --asset kBONK --interval 1h --count 24 --out bonk-history.csv
```

`history` reads Hyperliquid candles through `getCandles()` and converts prices and volume to individual tokens. Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`, with up to 500 candles per request. The latest candle can still be open. JSON output calculates the percentage change and maximum drawdown from closed candles only.

## Compare meme coin order books {#depth}

```sh
node crypto-meme-coin-api.mts depth --asset PEPE --amount 1000 --format table
node crypto-meme-coin-api.mts depth --asset DOGE --exchanges hyperliquid,bybit,okx --amount 5000 --band 100
```

`depth` reads up to 20 levels on each side of the order book. `--band` sets the range around the midpoint in basis points; the default is 50. `bandCovered` is false when the returned levels stop before the edge of that range.

The buy estimate spends the specified quote amount by walking through the asks. The sell estimate sells the number of tokens worth the same amount at that market's midpoint. Both estimates report any amount that the returned levels cannot fill. Both estimates use the current order book snapshot.

## Value meme coin holdings {#value}

```sh
node crypto-meme-coin-api.mts value --holdings DOGE:100,PEPE:1000000,SHIB:500000
```

Enter the number of individual tokens after each ticker. The program multiplies each quantity by the median price across the selected exchanges. It also converts each quantity into Hyperliquid contract units. If a coin has no price, its value is `null` and the response is marked as partial.

## Export and monitor meme coin prices {#snapshots}

```sh
node crypto-meme-coin-api.mts prices --out meme-prices.csv
node crypto-meme-coin-api.mts prices --format json --out meme-before.json
node crypto-meme-coin-api.mts prices --format json --out meme-after.json
node crypto-meme-coin-api.mts diff meme-before.json meme-after.json

node crypto-meme-coin-api.mts watch --assets DOGE,PEPE --seconds 30 --count 10 --threshold 2
```

`--out` creates a JSON or CSV file and refuses to overwrite an existing file. CSV price exports contain one row per exchange and coin. `diff` compares two JSON snapshots, reporting price changes and markets that appeared or disappeared. It skips markets when either snapshot failed to read that exchange or did not request that coin.

`watch` repeats the price request at intervals of at least 10 seconds. It runs 10 iterations by default; press Ctrl+C to stop earlier. With `--threshold`, it reports coins whose median price has changed by at least that percentage since the first successful reading of the coin.

## Serve meme coin data from a local REST API {#serve}

```sh
node crypto-meme-coin-api.mts serve --port 3000
```

In another terminal:

```sh
curl "http://127.0.0.1:3000/api/coins"
curl "http://127.0.0.1:3000/api/prices?assets=PEPE,DOGE&format=csv"
curl "http://127.0.0.1:3000/api/depth?asset=SHIB&amount=1000"
```

| Endpoint | Query parameters |
| --- | --- |
| `/api/coins` | None |
| `/api/prices` | `assets`, `exchanges`, `sort`, `format` |
| `/api/perpetuals` | `assets` |
| `/api/history` | `asset`, `interval`, `count`, `format` |
| `/api/depth` | `asset`, `exchanges`, `amount`, `band` |
| `/api/value` | `holdings`, `exchanges` |

Successful ticker snapshots are cached for 10 seconds. The server listens only on `127.0.0.1`, accepts GET requests and has no authentication. Add authentication and rate limits before exposing it to other machines.

## Import the meme coin API functions {#import}

```typescript
import {
  getMemeCoinSnapshot,
  parseExchanges,
  type Snapshot,
} from './crypto-meme-coin-api.mts';

const snapshot: Snapshot = await getMemeCoinSnapshot({
  assets: ['DOGE', 'PEPE', 'SHIB'],
  exchanges: parseExchanges('hyperliquid,binance,coinbase'),
});

console.log(snapshot.summaries);
console.log(snapshot.failures);
```

If an exchange fails or times out, the program keeps the other exchanges' data and lists the error in `failures`. A successful exchange request that returns no matching market lists that coin under `unavailable`. The command-line program exits with status 2 if any exchange fails.

All requests read public data. If you extend the program with private account access or trading, use strict IP whitelists where supported and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## Meme coin API questions {#faq}

### Is there a free meme coin API?

Yes. The program on this page reads public market data from 10 exchanges without an API key. Each exchange's rate limits apply.

### How do I get the PEPE price with an API?

Run `node crypto-meme-coin-api.mts prices --assets PEPE`. The program reads Hyperliquid's kPEPE perpetual and PEPE Spot markets on the other exchanges, and returns the price of one PEPE token.

### Why does Hyperliquid call some meme coins kPEPE or kSHIB?

The lowercase k prefix means the perpetual contract is quoted per 1,000 tokens. The program divides those prices by 1,000 and multiplies contract quantities by 1,000.

### Can I add another meme coin?

Yes. Pass up to 30 comma-separated tickers to `--assets`, for example `--assets DOGE,PEPE,BRETT`.

### Does this meme coin API discover newly created on-chain tokens?

No. It reads Hyperliquid perpetuals and Spot markets listed on the other nine exchanges, matching them by ticker symbol.

## Complete meme coin API program {#complete-program}

<<< @/../examples/crypto-meme-coin-api.ts

## Related crypto price guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices for other cryptocurrencies.
- [Crypto market cap API](/guides/crypto-market-cap-api): read circulating supply and market capitalisation.
- [Crypto market screener API](/guides/crypto-market-screener-api): filter markets by volume, price change and spread.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): read current and historical funding.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
