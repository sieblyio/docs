---
title: "Ethereum API in TypeScript: ETH prices, ETH/BTC ratios and funding from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build an Ethereum API in TypeScript and Node.js. Read Hyperliquid ETH perpetual and Spot data, get ETH prices and ETH/BTC ratios from 10 exchanges, convert wei and stream live ETH trades."
faq:
  - q: "Is there a free Ethereum API without an API key?"
    a: "The public Ethereum market data used in this program is available from all 10 exchanges without an API key. Each exchange applies its own rate limits."
  - q: "How do I get the Ethereum price in JavaScript?"
    a: "Run `node ethereum-api.mts price` or call `ethereumPrices()`. Each result contains the best bid and ask, their midpoint and the quote currency."
  - q: "Can this Ethereum API read wallet balances or send transactions on Ethereum?"
    a: "This program reads exchange market data. Use an Ethereum JSON-RPC node to read on-chain balances, estimate gas or send transactions."
  - q: "How do I convert ETH to wei in TypeScript?"
    a: "Call `ethereumUnits('1', 'eth')`. The function uses integer arithmetic and returns exact strings, since 1 ETH is 10^18 wei."
  - q: "Is the ETH/BTC ratio taken from a direct ETH/BTC market?"
    a: "No. The program divides the ETH price by the BTC price from the same exchange and quote currency."
  - q: "What is UETH on Hyperliquid?"
    a: "UETH is Unit Ethereum, a token traded on Hyperliquid Spot that represents ETH. Find its current Spot pair identifier through the `hyperliquid` command, because Spot pairs use identifiers such as `@151`."
---

# Ethereum API in TypeScript and Node.js {#ethereum-api}

Hyperliquid lists Ether as the `ETH` perpetual and as Unit Ethereum (`UETH`) on Spot. The program below reads both markets, including ETH funding and open interest, and gets ETH prices from nine other exchanges with the [Siebly SDKs](https://siebly.io/). You can also calculate ETH/BTC ratios, estimate an order from order book levels and forward live Hyperliquid updates to a browser.

The [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#estimate-orders) lists the clients and market naming conventions for all 10 exchanges and estimates execution across their order books.

## Install the Ethereum API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir ethereum-api
cd ethereum-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `ethereum-api.mts`.

## Read Hyperliquid ETH prices, Spot markets and funding {#hyperliquid}

```sh
node ethereum-api.mts hyperliquid
node ethereum-api.mts hyperliquid --testnet
```

The perpetual data includes the mark price, oracle price, hourly funding rate and open interest, both in ETH and multiplied by the mark price in USDC. `fundingLast24h` lists the funding rates published during the previous 24 hours and their sum.

Hyperliquid also returns predicted ETH funding for Hyperliquid, Binance and Bybit. These venues use different funding intervals, so the program divides each rate by `fundingIntervalHours`. If the interval is missing, `hourlyRate` is `null`.

Spot markets are discovered from metadata and include every quote currency listed for ETH or UETH. On Mainnet, UETH trades against USDC and USDH. An inactive pair can have `midPrice: null` and a stale mark price; check `volume24hQuote` before using its price. Testnet returns its own markets and identifiers, and `--testnet` disables requests to the other exchanges.

## Get ETH prices from 10 exchanges {#exchanges}

```sh
node ethereum-api.mts price
node ethereum-api.mts price --exchanges hyperliquid,binance,coinbase
```

| Exchange | SDK | Current quote market | Historical candle market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | ETH perpetual, USDC | ETH perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | ETHUSDT Spot | ETHUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | ETHUSDT Spot | ETHUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | ETH-USDT Spot | ETH-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | ETHUSDT Spot | ETHUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | ETH-USDT Spot | ETH-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | ETH_USDT Spot | ETH_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | ETH-USD Spot | ETH-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | ETHUSD Spot | ETHUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | ethusdt Spot | ETH-USDT perpetual |

Kraken can return its internal pair name `XETHZUSD` for an ETHUSD order book request.

The `mid` field is halfway between the best bid and best ask. Spread is measured in basis points relative to that midpoint. Keep USD, USDC and USDT quotes separate when storing prices. If an exchange request fails or takes longer than 20 seconds, the error is added to `errors`, the remaining exchanges still return data and the CLI exits with code 1.

## Calculate the ETH/BTC ratio {#ratio}

```sh
node ethereum-api.mts ratio
```

For each exchange, the program reads the ETH and BTC order books and divides their midpoints. `ethInBtc` is the amount of BTC equivalent to one ETH, and `btcInEth` is the reverse. The two order books are retrieved separately, so each result includes both receipt times.

## Estimate an ETH buy or sell order {#estimate}

```sh
node ethereum-api.mts estimate --side buy --amount 10
node ethereum-api.mts estimate --side sell --amount 5 --exchanges hyperliquid,okx
```

The estimate walks through up to 20 levels of each order book, using asks for a buy and bids for a sell. It returns the average price and the difference from the midpoint in basis points. If those levels cannot fill the whole amount, `complete` is `false` and `unfilledEth` shows the remainder. The calculation excludes trading costs and sends no order.

## Download historical ETH prices and ratios {#history}

```sh
node ethereum-api.mts history
node ethereum-api.mts history --date 2026-12-01 --count 7 --ratio --csv ethereum.csv
node ethereum-api.mts history --date 2026-12-20 --interval 1h --count 24 --exchanges hyperliquid,coinbase
```

The default is the seven completed UTC days before today. Request up to 31 daily candles or up to 168 hourly candles. With `--ratio`, each candle also contains `ethInBtc`, calculated from the ETH and BTC closing prices for the same interval. HTX daily candles are built from 4-hour candles, and a daily candle is kept only when all six are present.

Exchanges discard older candles. Hyperliquid provides roughly the latest 5,000 candles per interval, and Kraken Spot provides approximately the most recent 720. Unavailable intervals appear in `missing`. Unavailable values are left empty in the CSV file, and the CLI exits with code 1 if any selected exchange returns incomplete history.

## Convert ETH, gwei and wei {#convert}

One ETH equals 1,000,000,000 gwei and 1,000,000,000,000,000,000 wei.

```sh
node ethereum-api.mts convert --amount 0.000000000000000001 --from eth --units
node ethereum-api.mts convert --amount 21000000000000 --from wei --exchange coinbase
node ethereum-api.mts convert --amount 500 --from quote --exchange binance
```

Unit conversions use `BigInt` and return decimal strings to preserve every wei. Add `--units` to convert between ETH, gwei and wei without requesting a price. Without that option, the program values the amount using the selected exchange's midpoint, rounded to eight decimal places. Fractional wei and fractional quote values smaller than eight decimal places are rounded down after a price conversion.

## Stream live ETH prices and trades {#stream}

```sh
node ethereum-api.mts stream --seconds 30
```

The Hyperliquid WebSocket subscription prints best bid and offer changes and ETH trades as JSON lines. Press Ctrl+C to disconnect. The initial messages can include trades that occurred shortly before the subscription.

## Serve Ethereum data over REST and server-sent events {#serve}

```sh
node ethereum-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/ethereum` | Hyperliquid ETH perpetual, Spot markets and funding |
| `/api/prices?exchanges=hyperliquid,binance` | Current quotes |
| `/api/ratios` | ETH/BTC and BTC/ETH ratios |
| `/api/estimate?side=buy&amount=10` | Estimated order execution |
| `/api/convert?amount=1.5&from=eth&exchange=kraken` | Currency and unit conversion |
| `/api/history?date=2026-12-20&count=3&format=csv&ratio=true` | Historical candles as JSON or CSV |
| `/api/events` | Server-sent events named `bbo` and `trade` |

Open the event stream from a browser with named event listeners:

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

All connected browser clients share one Hyperliquid WebSocket client. The server opens it when the first client connects and closes it when the last client disconnects. A heartbeat every 15 seconds keeps idle connections open.

The server listens only on `127.0.0.1`. Prices, ratios, order estimates and Hyperliquid market details are cached for ten seconds. Invalid input returns HTTP 400. CSV responses include `X-Complete`, which is `false` when some requested data is missing. Add authentication, rate limits and appropriate cross-origin settings before allowing other machines or websites to connect.

## Import Ethereum API functions {#import}

```ts
import {
  ethereumPrices,
  ethereumHistory,
  ethereumUnits,
} from './ethereum-api.mts';

const { prices, errors } = await ethereumPrices(['hyperliquid', 'coinbase']);
for (const price of prices) {
  console.log(price.exchange, price.mid, price.quote);
}
if (errors.length) console.error(errors);

const history = await ethereumHistory('2026-12-20', 3, '1d', ['hyperliquid'], true);
console.log(history.results);

console.log(ethereumUnits('2.5', 'gwei').wei);
```

Imported functions use Mainnet unless you call `configureEthereumNetwork(true)`. That setting affects every function in the module.

If you add private account access or trading, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## Ethereum API questions {#faq}

### Is there a free Ethereum API without an API key?

The public Ethereum market data used in this program is available from all 10 exchanges without an API key. Each exchange applies its own rate limits.

### How do I get the Ethereum price in JavaScript?

Run `node ethereum-api.mts price` or call `ethereumPrices()`. Each result contains the best bid and ask, their midpoint and the quote currency.

### Can this Ethereum API read wallet balances or send transactions on Ethereum?

This program reads exchange market data. Use an Ethereum JSON-RPC node to read on-chain balances, estimate gas or send transactions.

### How do I convert ETH to wei in TypeScript?

Call `ethereumUnits('1', 'eth')`. The function uses integer arithmetic and returns exact strings, since 1 ETH is 10^18 wei.

### Is the ETH/BTC ratio taken from a direct ETH/BTC market?

No. The program divides the ETH price by the BTC price from the same exchange and quote currency.

### What is UETH on Hyperliquid?

UETH is Unit Ethereum, a token traded on Hyperliquid Spot that represents ETH. Find its current Spot pair identifier through the `hyperliquid` command, because Spot pairs use identifiers such as `@151`.

## Complete Ethereum API program {#complete-program}

<<< @/../examples/ethereum-api.ts

## Related Ethereum and crypto API guides {#related}

- [Bitcoin API](/guides/bitcoin-api): Bitcoin prices, satoshi conversions and live trades.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): current and historical perpetual funding.
- [Hyperliquid HyperEVM API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-hyperevm-api.html): read tokens and balances linked to HyperEVM.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
