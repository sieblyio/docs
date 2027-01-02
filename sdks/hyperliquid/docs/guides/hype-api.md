---
title: "HYPE Price API in TypeScript: live prices, chart and market cap"
titleTemplate: ":title | Siebly Docs"
description: "Get the HYPE price in TypeScript from Hyperliquid and nine other exchanges. Chart Hyperliquid HYPE Spot and perpetual prices, calculate market capitalisation and value a wallet's HYPE and staking balances."
faq:
  - q: "Is there a free HYPE price API without an API key?"
    a: "All 10 exchanges provide the public HYPE market data used here without an API key, subject to each exchange's rate limits."
  - q: "How do I get the HYPE price in JavaScript?"
    a: "Run node hype-api.mts price or call hypePrices(). Each exchange returns its best bid and ask, the midpoint and the quote currency."
  - q: "Why do HYPE prices differ between exchanges?"
    a: "The exchanges have separate order books and quote HYPE in USD, USDC or USDT. The Hyperliquid quote in the price command comes from the HYPE perpetual, while the other exchanges provide Spot quotes. Prices are also collected at slightly different times."
  - q: "How is HYPE market cap calculated?"
    a: "Multiply the HYPE Spot price by the circulating supply returned by RestClient.getTokenDetails(). Fully diluted valuation multiplies the same price by the maximum supply."
  - q: "Can I read a wallet's HYPE balance without connecting the wallet?"
    a: "Yes. The wallet command reads HyperCore Spot balances, staking balances and perpetual positions using a public wallet address."
---

# HYPE price API in TypeScript and Node.js {#hype-api}

HYPE is Hyperliquid's native token. The TypeScript program below gets the HYPE price from Hyperliquid and nine other exchanges using the [Siebly SDKs](https://siebly.io/). On Hyperliquid itself, it charts HYPE Spot and perpetual prices, calculates HYPE market capitalisation and values the HYPE held and staked by a public wallet. Every command is read-only and works without an API key or private key.

## Install the HYPE API SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir hype-api
cd hype-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `hype-api.mts` and run:

```sh
node hype-api.mts price
node hype-api.mts price --exchanges hyperliquid,binance,coinbase
```

## Get HYPE prices from 10 exchanges {#exchanges}

| Exchange | SDK | Current quote market | Historical candle market |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | HYPE perpetual, USDC | HYPE perpetual, USDC |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | HYPEUSDT Spot | HYPEUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | HYPEUSDT Spot | HYPEUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | HYPE-USDT Spot | HYPE-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | HYPEUSDT Spot | HYPEUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | HYPE-USDT Spot | HYPE-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | HYPE_USDT Spot | HYPE_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | HYPE-USD Spot | HYPE-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | HYPEUSD Spot | HYPEUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | hypeusdt Spot | HYPE-USDT perpetual |

`mid` is halfway between the best bid and best ask. `summary` contains the median, lowest and highest midpoints returned by the selected exchanges. It treats USD, USDC and USDT as equivalent, so use it as an indicative price and keep the original quote currency when storing individual values. If an exchange request fails or takes longer than 20 seconds, the error is added to `errors`, the other exchanges still return data and the CLI exits with code 1.

## Read Hyperliquid HYPE Spot, perpetual and funding data {#hyperliquid}

```sh
node hype-api.mts hyperliquid
node hype-api.mts hyperliquid --testnet
```

`perpetual` contains the mark, midpoint and oracle prices, the percentage change from the previous day's price, hourly funding and open interest. Open interest is returned in HYPE and multiplied by the mark price to give a USDC value. `fundingLast24h` lists the funding rates published over the previous 24 hours. Each predicted funding rate is also converted to an hourly rate when Hyperliquid reports the funding interval.

`spotMarkets` lists the Spot pairs whose base token is HYPE, including HYPE/USDC. Each entry has a `coin` identifier from the Spot metadata, such as `@107` on Mainnet. The program looks up this identifier because it differs between Mainnet and Testnet. An inactive pair can have a mark price while its `midPrice` is `null`.

Add `--testnet` to a Hyperliquid command to read Testnet data instead of Mainnet data.

## Calculate HYPE market cap and read token supply {#supply}

```sh
node hype-api.mts supply
```

`getTokenDetails()` returns circulating, total and maximum supply. To find the token, the program first reads `getSpotMetadata()` and selects the token named `HYPE`.

| Output | Calculation |
| --- | --- |
| `marketCapitalisation` | HYPE price multiplied by circulating supply |
| `fullyDilutedValuation` | HYPE price multiplied by maximum supply |
| `supplyHype.nonCirculating` | Total supply minus circulating supply |
| `comparison.perpetualPremiumPercent` | Difference between the perpetual mark price and the Spot midpoint, as a percentage of the Spot midpoint |

The valuation uses the HYPE/USDC Spot midpoint, or the token mark price if that midpoint is unavailable. `futureEmissions` is the value reported by Hyperliquid and is not added to the supply figures.

`relatedMarkets` lists separate tokens with HYPE in their name, such as KHYPE and STHYPE. Their supply is excluded from the HYPE valuation.

## Create a HYPE price chart {#chart}

```sh
node hype-api.mts chart --count 30 --svg hype.svg
node hype-api.mts chart --interval 1h --count 24
```

The chart compares closing prices of the Hyperliquid HYPE/USDC Spot market and the HYPE perpetual. It uses completed UTC intervals, with a default of 30 days. Request up to 90 daily candles or 168 hourly candles. Without `--svg`, the command prints every point with the percentage difference between the two closing prices.

Missing candles are listed in `missing` and shown as gaps in the corresponding line. The CLI exits with code 1 if either market is missing a candle for an interval.

## Download historical HYPE prices from multiple exchanges {#history}

```sh
node hype-api.mts history
node hype-api.mts history --date 2026-12-01 --count 7 --ratio --against BTC --csv hype.csv
node hype-api.mts history --date 2026-12-20 --interval 1h --count 24 --exchanges hyperliquid,coinbase
```

Without a date, the program downloads the seven completed UTC days before today. A request can cover up to 31 daily candles or up to 168 hourly candles. Add `--ratio` to include `hypeInReference`, calculated from closing prices for the same interval. BTC is the default reference asset, and `--against ETH` selects ETH instead.

HTX daily candles are assembled from six 4-hour candles, and an incomplete day is omitted. Each exchange retains a limited number of candles: roughly the latest 5,000 per interval on Hyperliquid and 720 on Kraken Spot. Missing intervals are listed in `missing`.

To calculate current ratios, run `node hype-api.mts ratio --against ETH`. The program divides the HYPE midpoint by the BTC or ETH midpoint from the same exchange.

## Value HYPE in a wallet, including staking {#wallet}

```sh
node hype-api.mts wallet --address YOUR_PUBLIC_WALLET_ADDRESS
```

Replace the address with the public address of the wallet, or set `HYPERLIQUID_ACCOUNT_ADDRESS` and run `node hype-api.mts wallet`.

The output separates the Spot balance, delegated stake, undelegated stake and pending staking withdrawals. `totalHyperCoreHype` adds these four amounts and `totalHyperCoreValue` multiplies the total by the HYPE token mark price. HYPE held for open orders remains part of the Spot total and is also reported as `heldHype`.

`delegations` lists the validators that received the wallet's stake. `returnedRewardsHype` is the sum of the reward entries returned by `getStakingRewards()`; these rewards are not added to the total again. HYPE perpetual positions appear separately under `perpetualPositions`. The total covers this wallet's HyperCore balances and excludes HyperEVM, subaccounts and other exchanges.

## Convert HYPE to USD or USDT {#convert}

```sh
node hype-api.mts convert --amount 2.5 --from hype --exchange coinbase
node hype-api.mts convert --amount 100 --from quote --exchange binance
node hype-api.mts convert --amount 1.5 --from hype --units
```

HyperCore records HYPE with eight decimal places, while native HYPE on HyperEVM uses 18. With `--units`, the command converts offline and returns both integer representations as strings. Pass `--from wei` to convert an integer number of HyperCore base units.

Currency conversions use the selected exchange's midpoint, rounded to eight decimal places. The program uses `BigInt`, rounds the result down and rejects amounts greater than one billion HYPE.

## Estimate HYPE orders and list Binance pairs {#estimate}

```sh
node hype-api.mts estimate --side buy --amount 10
node hype-api.mts estimate --side sell --amount 5 --exchanges hyperliquid,okx
node hype-api.mts pairs
node hype-api.mts pairs --assets USDT,USDC
```

A buy estimate uses the ask side of the order book, and a sell estimate uses the bid side, up to 20 levels. Both return the average price and its difference from the midpoint in basis points. When the available levels are insufficient, `complete` is `false` and `unfilledHype` gives the remaining amount. The estimate excludes trading costs and sends no order.

`pairs` lists active Binance Spot pairs where HYPE is either the base or the quote asset, with bid and ask prices, price ticks and minimum order rules. Filter by the other asset with `--assets`. This command reads Binance Mainnet and is disabled in Testnet mode.

## Stream live HYPE prices and trades {#stream}

```sh
node hype-api.mts stream --seconds 30
```

The command subscribes to the best bid and offer and trades channels of the Hyperliquid HYPE perpetual and prints each update as a JSON line. Press Ctrl+C to disconnect. Initial messages can contain trades from shortly before the subscription.

## Serve HYPE prices and charts from a local API {#serve}

```sh
node hype-api.mts serve --port 8080
```

| Endpoint | Response |
| --- | --- |
| `/api/hype` | Hyperliquid HYPE perpetual, Spot markets and funding |
| `/api/prices?exchanges=hyperliquid,binance` | Current quotes and median midpoint |
| `/api/supply` | HYPE supply, market capitalisation and related tokens |
| `/api/chart?count=30&interval=1d&format=svg` | HYPE chart as SVG, or JSON without `format=svg` |
| `/api/wallet?address=0x...` | Public wallet balances, staking and HYPE positions |
| `/api/pairs?assets=USDT,USDC` | Direct HYPE Spot pairs and order rules on Binance |
| `/api/ratios?against=BTC` | Derived HYPE ratios against BTC or ETH |
| `/api/estimate?side=buy&amount=10` | Estimated order execution |
| `/api/convert?amount=1.5&from=hype&exchange=kraken` | Currency and unit conversion |
| `/api/history?date=2026-12-20&count=3&format=csv` | Historical candles as JSON or CSV |
| `/api/events` | Server-sent events named `bbo` and `trade` |

Display the chart and read live quotes in a browser:

```js
const image = document.createElement('img');
image.src = 'http://127.0.0.1:8080/api/chart?count=30&format=svg';
image.alt = 'HYPE Spot and perpetual prices';
document.body.append(image);

const events = new EventSource('http://127.0.0.1:8080/api/events');
events.addEventListener('bbo', (event) => {
  const quote = JSON.parse(event.data);
  console.log(quote.bid, quote.ask);
});
```

The server listens only on `127.0.0.1` and caches most responses for ten seconds. It opens one Hyperliquid WebSocket connection when the first browser connects, shares it with later clients and closes it after the last client disconnects. Invalid input returns HTTP 400, and requests other than GET return HTTP 405. Add authentication, rate limits and the required cross-origin settings before allowing other machines or websites to connect.

## Import HYPE API functions {#import}

```ts
import {
  hypePrices,
  hypeSupply,
  hypeChart,
  hypeChartSvg,
} from './hype-api.mts';

const { prices, summary, errors } = await hypePrices();
for (const price of prices) {
  console.log(price.exchange, price.mid, price.quote);
}
console.log(summary.medianMidpoint);
if (errors.length) console.error(errors);

const supply = await hypeSupply();
console.log(supply.marketCapitalisation, supply.fullyDilutedValuation);

const chart = await hypeChart(7, '1d');
const svg = hypeChartSvg(chart);
console.log(svg.length);
```

Imported functions use Mainnet unless you call `configureHypeNetwork(true)`, which changes the network for every function in the module.

If you add private account access or trading, use strict IP whitelists where the exchange supports them and grant API keys only the minimum permissions required. Use a separate API wallet for Hyperliquid orders.

## HYPE price API questions {#faq}

### Is there a free HYPE price API without an API key?

All 10 exchanges provide the public HYPE market data used here without an API key, subject to each exchange's rate limits.

### How do I get the HYPE price in JavaScript?

Run node hype-api.mts price or call hypePrices(). Each exchange returns its best bid and ask, the midpoint and the quote currency.

### Why do HYPE prices differ between exchanges?

The exchanges have separate order books and quote HYPE in USD, USDC or USDT. The Hyperliquid quote in the price command comes from the HYPE perpetual, while the other exchanges provide Spot quotes. Prices are also collected at slightly different times.

### How is HYPE market cap calculated?

Multiply the HYPE Spot price by the circulating supply returned by RestClient.getTokenDetails(). Fully diluted valuation multiplies the same price by the maximum supply.

### Can I read a wallet's HYPE balance without connecting the wallet?

Yes. The wallet command reads HyperCore Spot balances, staking balances and perpetual positions using a public wallet address.

## Complete HYPE price API program {#complete-program}

<<< @/../examples/hype-api.ts

## Related HYPE and Hyperliquid API guides {#related}

- [Hyperliquid Staking API](/guides/hyperliquid-staking-api): stake, delegate and unstake HYPE.
- [Hyperliquid HyperEVM API](/guides/hyperliquid-hyperevm-api): read HyperCore and HyperEVM balances and move tokens between them.
- [Hyperliquid Token API](/guides/hyperliquid-token-api): supply and metadata for every Hyperliquid Spot token.
- [Hyperliquid price API](/guides/hyperliquid-price-api): prices for any Hyperliquid market.
- [Bitcoin API](/guides/bitcoin-api), [Ethereum API](/guides/ethereum-api), [Solana API](/guides/solana-api) and [XRP API](/guides/xrp-api): guides for other crypto assets.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
