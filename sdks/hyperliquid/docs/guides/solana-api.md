---
title: "Solana API in TypeScript: SOL prices, lamports and Solana tokens from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a Solana API in TypeScript and Node.js. Get SOL prices from 10 exchanges, read Hyperliquid funding and Solana ecosystem tokens, convert SOL to lamports and stream live trades."
faq:
  - q: "Is there a free Solana API without an API key?"
    a: "All 10 exchanges provide the public SOL market data used here without an API key, subject to each exchange's rate limits."
  - q: "How do I get the Solana price in JavaScript?"
    a: "Run node solana-api.mts price or call solanaPrices(). The response contains each exchange's best bid and ask, the midpoint and the quote currency."
  - q: "Can this Solana API read on-chain wallet balances or send transactions?"
    a: "The program reads exchange market data. Use a Solana JSON-RPC node to read on-chain balances, inspect transactions or send a signed transaction."
  - q: "How many lamports are in one SOL?"
    a: "One SOL equals 1,000,000,000 lamports. Use solanaUnits() to convert between the two units without losing precision."
---

# Solana API in TypeScript and Node.js {#solana-api}

On Hyperliquid, SOL is listed as a perpetual and as Unit Solana (`USOL`) on Spot. The program below reads both markets and retrieves SOL prices from nine other exchanges through the [Siebly SDKs](https://siebly.io/). It also returns Hyperliquid perpetual data for Solana ecosystem tokens such as JUP, JTO and BONK.

## Install the Solana API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir solana-api
cd solana-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `solana-api.mts`.

## Read Hyperliquid SOL perpetual and Spot data {#hyperliquid}

```sh
node solana-api.mts hyperliquid
node solana-api.mts hyperliquid --testnet
```

`perpetual` contains the SOL mark, midpoint and oracle prices, the percentage change from the previous day's price, hourly funding and open interest. Open interest is returned in SOL and multiplied by the mark price to give a USDC value. `fundingLast24h` lists the funding rates published over the previous 24 hours.

Predicted funding rates from Hyperliquid, Binance and Bybit are divided by each venue's funding interval so that their hourly rates can be compared. If the interval is missing, `hourlyRate` is `null`.

The program finds Spot markets by matching `SOL`, or `USOL` with the full name `Unit Solana`, against Hyperliquid's token metadata. The Mainnet `USOL/USDC` pair is `@156`; other tokens with similar tickers, such as `SOLV`, are excluded. Check `volume24hQuote` before using a Spot price, since an inactive market can have a stale mark price. With `--testnet`, the program reads Hyperliquid Testnet data only.

## Get Solana ecosystem token prices {#ecosystem}

```sh
node solana-api.mts ecosystem
node solana-api.mts ecosystem --tokens JUP,JTO,kBONK
```

By default, this command reads the Hyperliquid perpetual markets for `JUP`, `JTO`, `PYTH`, `kBONK`, `WIF`, `PUMP`, `FARTCOIN`, `POPCAT` and `TNSR`. For each market it returns the mark price, 24-hour change, hourly funding, open interest and trading volume. `solPerToken` is the price of one token divided by the SOL mark price.

Hyperliquid's `kBONK` contract is priced per 1,000 BONK. The program keeps that price in `markPrice` and divides it by 1,000 for `markPricePerToken`. Tokens whose markets are missing or delisted appear in `unavailable`. This includes `TNSR` on Testnet. If you name an unavailable token with `--tokens`, the CLI exits with code 1.

## Get SOL prices from 10 exchanges {#exchanges}

```sh
node solana-api.mts price
node solana-api.mts price --exchanges hyperliquid,binance,coinbase
```

| Exchange | SDK | Current quote market | Historical candle market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | SOL perpetual, USDC | SOL perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | SOLUSDT Spot | SOLUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | SOLUSDT Spot | SOLUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | SOL-USDT Spot | SOL-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | SOLUSDT Spot | SOLUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | SOL-USDT Spot | SOL-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | SOL_USDT Spot | SOL_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | SOL-USD Spot | SOL-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | SOLUSD Spot | SOLUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | solusdt Spot | SOL-USDT perpetual |

`mid` is halfway between the best bid and best ask. The spread is expressed in basis points relative to the midpoint. Store USD, USDC and USDT quotes separately. If an exchange request fails or takes longer than 20 seconds, the error is added to `errors`, the other exchanges still return data and the CLI exits with code 1.

## Calculate SOL/BTC and SOL/ETH ratios {#ratio}

```sh
node solana-api.mts ratio
node solana-api.mts ratio --against ETH --exchanges hyperliquid,binance,coinbase
```

The program divides the SOL midpoint by the BTC or ETH midpoint from the same exchange and quote currency. `reference` identifies the denominator, `solInReference` is the amount of BTC or ETH equivalent to one SOL, and `referenceInSol` is the reverse. These ratios are calculated from separate order books, with a receipt time for each book.

## Estimate a SOL buy or sell order {#estimate}

```sh
node solana-api.mts estimate --side buy --amount 100
node solana-api.mts estimate --side sell --amount 50 --exchanges hyperliquid,okx
```

A buy estimate uses the ask side of the order book, and a sell estimate uses the bid side, up to 20 levels. Both return the average price and its difference from the midpoint in basis points. When the available levels are insufficient, `complete` is `false` and `unfilledSol` gives the remaining amount. The estimate excludes trading costs and sends no order.

## Download historical SOL prices {#history}

```sh
node solana-api.mts history
node solana-api.mts history --date 2026-12-01 --count 7 --ratio --against ETH --csv solana.csv
node solana-api.mts history --date 2026-12-20 --interval 1h --count 24 --exchanges hyperliquid,coinbase
```

Without a date, the program downloads the seven completed UTC days before today. A request can cover up to 31 daily candles or up to 168 hourly candles. Add `--ratio` to include `solInReference`, calculated from closing prices for the same interval. BTC is the default reference asset. CSV output records the chosen asset in the `reference` column.

HTX daily candles are assembled from six 4-hour candles, and an incomplete day is omitted. Each exchange retains a limited number of candles: roughly the latest 5,000 per interval on Hyperliquid and 720 on Kraken Spot. Missing intervals are listed in `missing`, and the CLI exits with code 1 if any selected exchange returns incomplete history.

## Convert SOL and lamports {#convert}

One SOL equals 1,000,000,000 lamports.

```sh
node solana-api.mts convert --amount 1.000000001 --from sol --units
node solana-api.mts convert --amount 2500000000 --from lamports --exchange coinbase
node solana-api.mts convert --amount 100 --from quote --exchange binance
```

Conversions use `BigInt` and return decimal strings. The program rejects fractional lamports and amounts above the maximum unsigned 64-bit integer, 18,446,744,073,709,551,615 lamports. Hyperliquid's Spot metadata uses eight decimals for the `USOL` token; the conversion commands always use Solana's native nine decimals.

Add `--units` to convert between SOL and lamports offline. Otherwise, the selected exchange's midpoint, rounded to eight decimal places, determines the value in that exchange's quote currency. When converting a quote amount, fractional lamports are rounded down. When converting SOL to a quote amount, the result is rounded down to eight decimal places.

## Stream live SOL prices and trades {#stream}

```sh
node solana-api.mts stream --seconds 30
```

The command subscribes to Hyperliquid's SOL best bid and offer and trades channels and prints each update as a JSON line. Press Ctrl+C to disconnect. Initial messages can contain trades from shortly before the subscription.

## Serve Solana data over REST and server-sent events {#serve}

```sh
node solana-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/solana` | Hyperliquid SOL perpetual, Spot markets and funding |
| `/api/ecosystem?tokens=JUP,JTO,kBONK` | Hyperliquid perpetuals for Solana ecosystem tokens |
| `/api/prices?exchanges=hyperliquid,binance` | Current quotes |
| `/api/ratios?against=ETH` | Derived SOL ratios against BTC or ETH |
| `/api/estimate?side=buy&amount=100` | Estimated order execution |
| `/api/convert?amount=1.5&from=sol&exchange=kraken` | Currency and unit conversion |
| `/api/history?date=2026-12-20&count=3&format=csv&ratio=true&against=ETH` | Historical candles as JSON or CSV |
| `/api/events` | Server-sent events named `bbo` and `trade` |

Read the event stream in a browser:

```js
const events = new EventSource('http://127.0.0.1:8080/api/events');
events.addEventListener('bbo', (event) => {
  const quote = JSON.parse(event.data);
  console.log(quote.bid, quote.ask);
});
events.addEventListener('trade', (event) => {
  console.log(JSON.parse(event.data));
});
```

The server opens one Hyperliquid WebSocket connection when the first browser connects and shares it with later clients. It closes the connection after the last client disconnects and sends a heartbeat every 15 seconds.

The server listens only on `127.0.0.1`. Prices, ratios, order estimates, ecosystem tokens and Hyperliquid market details are cached for ten seconds. Invalid input returns HTTP 400, and requests other than GET return HTTP 405. CSV responses include an `X-Complete` header. Add authentication, rate limits and the required cross-origin settings before allowing other machines or websites to connect.

## Import Solana API functions {#import}

```ts
import {
  solanaPrices,
  solanaEcosystem,
  solanaUnits,
} from './solana-api.mts';

const { prices, errors } = await solanaPrices(['hyperliquid', 'coinbase']);
for (const price of prices) {
  console.log(price.exchange, price.mid, price.quote);
}
if (errors.length) console.error(errors);

const { markets } = await solanaEcosystem('JUP,kBONK');
console.log(markets);

console.log(solanaUnits('2.5', 'sol').lamports);
```

Imported functions use Mainnet unless you call `configureSolanaNetwork(true)`, which changes the network for every function in the module.

If you add private account access or trading, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## Solana API questions {#faq}

### Is there a free Solana API without an API key?

All 10 exchanges provide the public SOL market data used here without an API key, subject to each exchange's rate limits.

### How do I get the Solana price in JavaScript?

Run `node solana-api.mts price` or call `solanaPrices()`. The response contains each exchange's best bid and ask, the midpoint and the quote currency.

### Can this Solana API read on-chain wallet balances or send transactions?

The program reads exchange market data. Use a Solana JSON-RPC node to read on-chain balances, inspect transactions or send a signed transaction.

### How many lamports are in one SOL?

One SOL equals 1,000,000,000 lamports. Use `solanaUnits()` to convert between the two units without losing precision.

## Complete Solana API program {#complete-program}

<<< @/../examples/solana-api.ts

## Related Solana and crypto API guides {#related}

- [Bitcoin API](/guides/bitcoin-api): Bitcoin prices, satoshi conversions and live trades.
- [XRP API](/guides/xrp-api): XRP prices, direct trading pairs, drop conversions and destination tags.
- [Cardano API](/guides/cardano-api): ADA prices, historical volatility and lovelace.
- [HYPE price API](/guides/hype-api): HYPE prices, charts, supply and wallet valuations.
- [Ethereum API](/guides/ethereum-api): ETH prices, funding and wei conversions.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): current and historical perpetual funding.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
