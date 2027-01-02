---
title: "XRP API in TypeScript: XRP prices, trading pairs and destination tags"
titleTemplate: ":title | Siebly Docs"
description: "Build an XRP (Ripple) API in TypeScript and Node.js. Get XRP prices and historical candles from 10 exchanges, list direct XRP trading pairs, convert XRP to drops and check destination tags."
faq:
  - q: "Is there a free XRP API without an API key?"
    a: "All 10 exchanges provide the public XRP market data used here without an API key, subject to each exchange's rate limits."
  - q: "How do I get the XRP price in JavaScript?"
    a: "Run node xrp-api.mts price or call xrpPrices(). The response contains each exchange's best bid and ask, the midpoint and the quote currency."
  - q: "Is the XRP API the same as a Ripple API?"
    a: "XRP is the native cryptocurrency of the XRP Ledger. It is often called Ripple, after the company that builds payment products. This program reads XRP exchange market data. Use an XRP Ledger server to read on-chain balances or submit transactions."
  - q: "How many drops are in one XRP?"
    a: "One XRP equals 1,000,000 drops. Use xrpUnits() to convert between XRP and drops without losing precision."
---

# XRP API in TypeScript and Node.js {#xrp-api}

The program below reads XRP market data from Hyperliquid and nine other exchanges through the [Siebly SDKs](https://siebly.io/). It also lists the Binance Spot pairs that trade directly against XRP and prepares the amount and destination tag for an XRP transfer.

## Install the XRP API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir xrp-api
cd xrp-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `xrp-api.mts`.

## Read Hyperliquid XRP perpetual and funding data {#hyperliquid}

```sh
node xrp-api.mts hyperliquid
```

`perpetual` contains the XRP mark, midpoint and oracle prices, the percentage change from the previous day's price, hourly funding and open interest. Open interest is returned in XRP and multiplied by the mark price to give a USDC value. `fundingLast24h` lists the funding rates published over the previous 24 hours.

Predicted funding rates from Hyperliquid, Binance and Bybit are divided by each venue's funding interval so that their hourly rates can be compared. If the interval is missing, `hourlyRate` is `null`.

`spotMarkets` lists Hyperliquid Spot markets whose base token name contains `XRP`, such as `FXRP`. They are separate tokens from native XRP on the XRP Ledger. Check each token's `tokenId` and `fullName`, and check `volume24hQuote`. An inactive market can report a mark price far from the perpetual price while `midPrice` is `null`.

With `--testnet`, the program reads Hyperliquid Testnet data only. Hyperliquid Testnet may not list an XRP perpetual. In that case, `hyperliquid --testnet` stops and reports that Hyperliquid did not return the XRP perpetual market on Testnet.

## List direct XRP trading pairs {#pairs}

```sh
node xrp-api.mts pairs
node xrp-api.mts pairs --assets BTC,EUR,TRX,RLUSD
```

This command lists active Binance Spot pairs where XRP is either the base or the quote asset. Examples include `XRPBTC`, `XRPEUR`, `XRPRLUSD` and `TRXXRP`. Each entry includes the best bid and ask, the spread in basis points, the price tick, minimum quantity, quantity step and minimum order value.

`counterPerXrp` is always the amount of the other asset equivalent to one XRP. For `TRXXRP`, where prices are quoted in XRP per TRX, the program inverts the midpoint. Assets named with `--assets` that have no active XRP pair appear in `unavailable`, and the CLI exits with code 1. This command reads Binance Mainnet and is disabled in Testnet mode.

## Get XRP prices from 10 exchanges {#exchanges}

```sh
node xrp-api.mts price
node xrp-api.mts price --exchanges hyperliquid,binance,coinbase
```

| Exchange | SDK | Current quote market | Historical candle market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | XRP perpetual, USDC | XRP perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | XRPUSDT Spot | XRPUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | XRPUSDT Spot | XRPUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | XRP-USDT Spot | XRP-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | XRPUSDT Spot | XRPUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | XRP-USDT Spot | XRP-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | XRP_USDT Spot | XRP_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | XRP-USD Spot | XRP-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | XRPUSD Spot | XRPUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | xrpusdt Spot | XRP-USDT perpetual |

`mid` is halfway between the best bid and best ask. The spread is expressed in basis points relative to the midpoint. Store USD, USDC and USDT quotes separately. If an exchange request fails or takes longer than 20 seconds, the error is added to `errors`, the other exchanges still return data and the CLI exits with code 1.

## Calculate XRP/BTC and XRP/ETH ratios {#ratio}

```sh
node xrp-api.mts ratio
node xrp-api.mts ratio --against ETH --exchanges hyperliquid,binance,coinbase
```

The program divides the XRP midpoint by the BTC or ETH midpoint from the same exchange and quote currency. `reference` identifies the denominator, `xrpInReference` is the amount of BTC or ETH equivalent to one XRP, and `referenceInXrp` is the reverse. These ratios are calculated from separate order books, with a receipt time for each book.

## Estimate an XRP buy or sell order {#estimate}

```sh
node xrp-api.mts estimate --side buy --amount 100
node xrp-api.mts estimate --side sell --amount 50 --exchanges hyperliquid,okx
```

A buy estimate uses the ask side of the order book, and a sell estimate uses the bid side, up to 20 levels. Both return the average price and its difference from the midpoint in basis points. When the available levels are insufficient, `complete` is `false` and `unfilledXrp` gives the remaining amount. The estimate excludes trading costs and sends no order.

## Download historical XRP prices {#history}

```sh
node xrp-api.mts history
node xrp-api.mts history --date 2026-12-01 --count 7 --ratio --against ETH --csv xrp.csv
node xrp-api.mts history --date 2026-12-20 --interval 1h --count 24 --exchanges hyperliquid,coinbase
```

Without a date, the program downloads the seven completed UTC days before today. A request can cover up to 31 daily candles or up to 168 hourly candles. Add `--ratio` to include `xrpInReference`, calculated from closing prices for the same interval. BTC is the default reference asset. CSV output records the chosen asset in the `reference` column.

HTX daily candles are assembled from six 4-hour candles, and an incomplete day is omitted. Each exchange retains a limited number of candles: roughly the latest 5,000 per interval on Hyperliquid and 720 on Kraken Spot. Missing intervals are listed in `missing`, and the CLI exits with code 1 if any selected exchange returns incomplete history.

## Convert XRP and drops {#convert}

One XRP equals 1,000,000 drops. The XRP Ledger records native XRP amounts in drops as strings.

```sh
node xrp-api.mts convert --amount 1.000001 --from xrp --units
node xrp-api.mts convert --amount 2500000 --from drops --exchange coinbase
node xrp-api.mts convert --amount 100 --from quote --exchange binance
```

Conversions use `BigInt` and return decimal strings. The program rejects fractional drops and amounts above 100 billion XRP, the amount created at the start of the XRP Ledger.

Add `--units` to convert between XRP and drops offline. Otherwise, the selected exchange's midpoint, rounded to eight decimal places, determines the value in that exchange's quote currency. When converting a quote amount, fractional drops are rounded down. When converting XRP to a quote amount, the result is rounded down to eight decimal places.

## Check an XRP destination tag {#destination-tag}

```sh
node xrp-api.mts transfer --amount 25.5 --tag 123456 --expected-tag 123456
```

Exchanges often give many customers the same XRP deposit address and use a [destination tag](https://xrpl.org/docs/concepts/transactions/source-and-destination-tags) to identify the customer. A destination tag is an integer from 0 to 4,294,967,295. The command checks that range and compares the tag with the value supplied by the recipient when you pass `--expected-tag`. Tag `0` is valid and is preserved.

The output contains `TransactionType`, the `Amount` in drops and the `DestinationTag`. The command works offline and does not sign or send a transaction. The receiving address is not included.

## Stream live XRP prices and trades {#stream}

```sh
node xrp-api.mts stream --seconds 30
```

The command subscribes to Hyperliquid's XRP best bid and offer and trades channels and prints each update as a JSON line. Press Ctrl+C to disconnect. Initial messages can contain trades from shortly before the subscription.

## Serve XRP data over REST and server-sent events {#serve}

```sh
node xrp-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/xrp` | Hyperliquid XRP perpetual, Spot markets and funding |
| `/api/pairs?assets=BTC,EUR,RLUSD` | Direct XRP Spot pairs and order rules on Binance |
| `/api/transfer-details?amount=25.5&destinationTag=123456&expectedTag=123456` | Checked transfer amount in drops and destination tag |
| `/api/prices?exchanges=hyperliquid,binance` | Current quotes |
| `/api/ratios?against=ETH` | Derived XRP ratios against BTC or ETH |
| `/api/estimate?side=buy&amount=100` | Estimated order execution |
| `/api/convert?amount=1.5&from=xrp&exchange=kraken` | Currency and unit conversion |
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

The server listens only on `127.0.0.1`. Prices, ratios, order estimates, direct XRP pairs and Hyperliquid market details are cached for ten seconds. Invalid input returns HTTP 400, and requests other than GET return HTTP 405. CSV responses include an `X-Complete` header. Add authentication, rate limits and the required cross-origin settings before allowing other machines or websites to connect.

## Import XRP API functions {#import}

```ts
import {
  xrpPrices,
  xrpPairs,
  xrpUnits,
  xrpTransferDetails,
} from './xrp-api.mts';

const { prices, errors } = await xrpPrices(['hyperliquid', 'coinbase']);
for (const price of prices) {
  console.log(price.exchange, price.mid, price.quote);
}
if (errors.length) console.error(errors);

const { markets } = await xrpPairs('BTC,EUR');
console.log(markets);

console.log(xrpUnits('2.5', 'xrp').drops);
console.log(xrpTransferDetails('25.5', '123456', '123456'));
```

Imported functions use Mainnet unless you call `configureXrpNetwork(true)`, which changes the network for every function in the module.

If you add private account access or trading, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## XRP API questions {#faq}

### Is there a free XRP API without an API key?

All 10 exchanges provide the public XRP market data used here without an API key, subject to each exchange's rate limits.

### How do I get the XRP price in JavaScript?

Run `node xrp-api.mts price` or call `xrpPrices()`. The response contains each exchange's best bid and ask, the midpoint and the quote currency.

### Is the XRP API the same as a Ripple API?

XRP is the native cryptocurrency of the XRP Ledger. It is often called Ripple, after the company that builds payment products. This program reads XRP exchange market data. Use an XRP Ledger server to read on-chain balances or submit transactions.

### How many drops are in one XRP?

One XRP equals 1,000,000 drops. Use `xrpUnits()` to convert between XRP and drops without losing precision.

## Complete XRP API program {#complete-program}

<<< @/../examples/xrp-api.ts

## Related XRP and crypto API guides {#related}

- [Bitcoin API](/guides/bitcoin-api): Bitcoin prices, satoshi conversions and live trades.
- [Ethereum API](/guides/ethereum-api): ETH prices, funding and wei conversions.
- [Solana API](/guides/solana-api): SOL prices, ecosystem tokens and lamports.
- [Cardano API](/guides/cardano-api): ADA prices, historical volatility and lovelace.
- [HYPE price API](/guides/hype-api): HYPE prices, charts, supply and wallet valuations.
- [Crypto networks API](/guides/crypto-networks-api): blockchain networks and deposit addresses from 10 exchanges.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): current and historical perpetual funding.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Meme coin API](/guides/crypto-meme-coin-api): DOGE, PEPE, SHIB and other meme coin prices from 10 exchanges.
