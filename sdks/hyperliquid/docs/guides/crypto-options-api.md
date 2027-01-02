---
title: "Crypto Options API in TypeScript: Option Chains, Implied Volatility and Prices"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto options data in TypeScript and Node.js. Compare Bitcoin, Ethereum and HYPE option chains, implied volatility, open interest and order books across OKX, Bybit, Gate.io and Coinbase."
faq:
  - q: "How do I get crypto options data with an API?"
    a: "Install the Siebly SDKs and run the program on this page. The chain command returns call and put options with strikes, expiries, bids, asks, mark prices and implied volatility."
  - q: "Do I need an API key for the crypto options API?"
    a: "No. Every command reads public market data. Exchange rate limits still apply."
  - q: "Why are some crypto option prices quoted in BTC?"
    a: "Inverse OKX and Coinbase options quote their premiums in the underlying cryptocurrency. Bybit, Gate.io and linear Coinbase options quote premiums in USDT or USDC. The program converts each premium into an approximate dollar value per unit of the underlying asset."
  - q: "Can I download crypto options data to CSV?"
    a: "Yes. Add --out exports/options.csv to the chain command. Use a .json extension to save the complete JSON response."
  - q: "Does this crypto options program place orders?"
    a: "No. It reads market data and calculates estimates from order book snapshots without sending orders."
---

# Crypto options API in TypeScript and Node.js {#crypto-options-api}

A **crypto options API** returns the call and put contracts listed for assets such as Bitcoin and Ethereum. This program uses the [Siebly TypeScript SDKs](https://siebly.io/) to read options from OKX, Bybit, Gate.io and Coinbase, convert their prices into common units and match contracts across exchanges.

A call option pays the difference when the settlement price is above its strike. A put option pays the difference when the settlement price is below its strike. Each contract has a fixed expiry time.

| Exchange | SDK package | Options data requests |
| --- | --- | --- |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | `getInstruments()`, `getTickers()`, `getOptionMarketData()`, `getMarkPrice()`, `getOpenInterest()` |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | `getInstrumentsInfo()` and `getTickers()` with `category: "option"` |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | `getOptionsContracts()`, `getOptionsTickers()` |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | `CBAdvancedTradeGlobalClient.getInstruments()` and `getBookSummaryByCurrency()` |

Coinbase options are read through Coinbase Global derivatives. The [underlying prices command](#underlying) also reads Hyperliquid, Binance, Bitget, KuCoin, Kraken and HTX.

## Install and list crypto options markets {#install}

Use Node.js 24 or later. The [complete program](#complete-program) imports all ten SDKs because it can also read underlying prices from every exchange.

```sh
mkdir crypto-options
cd crypto-options
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-options-api.mts`, then run:

```sh
node crypto-options-api.mts markets --format table
node crypto-options-api.mts expiries --underlying BTC --format table
```

`markets` lists the assets available on each exchange. `expiries` lists UTC expiry dates and shows which exchanges list contracts for each date. BTC is the default underlying asset.

## Read a crypto options chain {#chain}

```sh
node crypto-options-api.mts chain --underlying BTC --type call --strikes 5 --format table
node crypto-options-api.mts chain --underlying ETH --exchange bybit --type put --out exports/eth-puts.csv
node crypto-options-api.mts chain --underlying HYPE --exchanges bybit,gateio,coinbase --strikes 3
```

The chain defaults to the nearest expiry and the five strikes closest to the underlying price on each exchange. Set `--expiry` to a UTC date returned by `expiries`, or use `--expiry all`. Use `--strike` for one exact strike and `--limit` to cap the number of rows. The default limit is 100 rows.

Each row contains `bid`, `ask` and `mark` in the currency named by `priceCurrency`, together with `bidUsd`, `askUsd` and `markUsd`. A missing bid or ask is `null`.

| Exchange | Premium conversion | Contract size |
| --- | --- | --- |
| OKX | Inverse premiums are multiplied by the OKX forward price. Linear premiums are already in USD. | `ctVal` multiplied by `ctMult` |
| Bybit | USDT premiums are used directly. | Orders are sized in underlying units. |
| Gate.io | USDT premiums are used directly. | Contract `multiplier` |
| Coinbase | Premiums quoted in the underlying asset are multiplied by Coinbase's underlying price. USDC premiums are used directly. | `contract_size` |

Converted premiums are per one unit of the underlying asset. The program treats USDT and USDC as equal to one US dollar. Multiply a premium by `contractSize` to calculate the premium for one contract.

Open interest is expressed in underlying units. OKX provides this value in `oiCcy`; the program multiplies Gate.io's contract count by its multiplier and uses the values reported by Bybit and Coinbase Global. Implied volatility is a percentage, so `59.45` means 59.45%. Coinbase chain rows have a `null` delta; the `book` command reads Coinbase delta for an individual contract.

## Compare the same crypto option across exchanges {#compare}

```sh
node crypto-options-api.mts compare --underlying BTC --type call --limit 10 --format table
node crypto-options-api.mts compare --underlying ETH --expiry all --type put --limit 10 --out exports/eth-comparison.json
```

The program matches options only when the underlying asset, exact expiry timestamp, strike and option type are the same. It excludes contracts listed on only one exchange. By default, it chooses the nearest expiry available on at least two exchanges and returns the ten matched contracts closest to the underlying price.

Each comparison includes the lowest ask, the highest bid, the range of mark prices and the range of implied volatility. The settlement currencies remain separate in the JSON output. Exchange requests happen at slightly different times, so compare quotes as snapshots.

## Compare implied volatility across expiries {#summary}

```sh
node crypto-options-api.mts summary --underlying BTC --format table
node crypto-options-api.mts summary --underlying ETH --exchange okx
```

`summary` groups contracts by exchange, expiry and settlement currency. For each group it returns:

- `atmStrike`: the strike nearest the underlying price among contracts with implied volatility data.
- `atmImpliedVolatilityPercent`: the average mark implied volatility at that strike.
- `atmStraddleUsd`: the combined mark price of the call and put at that strike.
- `putCallRatio`: put open interest divided by call open interest, or `null` if call open interest is zero.
- `minimumPayoutStrike`: the listed strike at which the combined intrinsic value of all open calls and puts in that group is lowest, sometimes called max pain.

## Estimate an options trade from the order book {#book}

```sh
node crypto-options-api.mts book --exchange okx --underlying BTC --type call --units 0.1
node crypto-options-api.mts book --exchange gateio --underlying ETH --type put --side sell --units 1
```

Without `--instrument`, the program selects the nearest expiry and the strike closest to the underlying price. You can pass an `instrument` value from the chain output together with its `--exchange`.

The `--units` value is measured in underlying asset units. The program converts OKX and Gate.io order book contract counts using each contract's size. It reads up to 20 levels on OKX, Gate.io and Coinbase, and 25 on Bybit. The estimate walks through those levels and returns the average price and total value. If the returned levels cannot fill the requested amount, `complete` is `false`.

## Calculate crypto call and put values at expiry {#payoff}

```sh
node crypto-options-api.mts payoff --exchange bybit --underlying BTC --type call --units 0.1 --format table
node crypto-options-api.mts payoff --exchange coinbase --underlying ETH --type put --units 1 --prices 1200,1400,1600,1800
```

The calculation uses the current ask as the purchase premium. By default it calculates five settlement prices, from 20% below to 20% above the option's underlying price. It returns the break-even price and subtracts the premium from each expiry value. For inverse options, the results are dollar estimates at the stated settlement prices.

## Compare option premiums with underlying prices {#underlying}

```sh
node crypto-options-api.mts underlying --underlying BTC --format table
node crypto-options-api.mts underlying --underlying ETH --type put --strike 1500
```

This command averages the mark prices of options at the selected strike and divides that average by the underlying price on each of the ten exchanges. Without `--strike`, it selects the strike nearest the underlying price. Without `--type`, it uses calls. Hyperliquid supplies a perpetual price; the other nine exchanges supply Spot prices. If an exchange does not list the asset, its price is `null`.

| Exchange | SDK package |
| --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/) |
| Binance | [`binance`](https://docs.siebly.com/binance/) |
| Bybit | [`bybit-api`](https://docs.siebly.com/bybit/) |
| OKX | [`okx-api`](https://docs.siebly.com/okx/) |
| Bitget | [`bitget-api`](https://docs.siebly.com/bitget/) |
| KuCoin | [`kucoin-api`](https://docs.siebly.com/kucoin/) |
| Gate.io | [`gateio-api`](https://docs.siebly.com/gateio/) |
| Coinbase | [`coinbase-api`](https://docs.siebly.com/coinbase/) |
| Kraken | [`@siebly/kraken-api`](https://docs.siebly.com/kraken/) |
| HTX | [`@siebly/htx-api`](https://docs.siebly.com/htx/) |

## Save and monitor changes in options data {#snapshots}

```sh
node crypto-options-api.mts save --underlying BTC --file exports/btc-snapshot.json
node crypto-options-api.mts diff --file exports/btc-snapshot.json --limit 20 --format table
node crypto-options-api.mts watch --underlying BTC --interval 15 --count 3 --format table
```

`save` writes the full options chain and refuses to overwrite an existing file. `diff` compares that snapshot with current data and reports changes in mark price, implied volatility and open interest, plus added and removed contracts. It excludes exchanges that failed in either snapshot.

`watch` repeats the `compare` command. The minimum interval is five seconds. Omit `--count` to continue until you press Ctrl+C.

## Serve crypto options data from a local REST API {#serve}

```sh
node crypto-options-api.mts serve --port 8787
```

In another terminal:

```sh
curl "http://127.0.0.1:8787/chain?underlying=ETH&exchanges=okx,bybit&strikes=3"
curl "http://127.0.0.1:8787/compare?underlying=BTC&type=call&limit=5"
curl "http://127.0.0.1:8787/summary?underlying=BTC"
```

The server accepts GET requests on `/markets`, `/expiries`, `/chain`, `/compare`, `/summary`, `/book`, `/payoff` and `/underlying`. Query parameters have the same names as the command-line options without the leading `--`. Successful chain requests are cached for ten seconds.

The server listens only on `127.0.0.1` and has no authentication. Add authentication and rate limits before exposing it to other machines.

## Import the crypto options functions {#import}

```typescript
import {
  compareOptions,
  createClients,
  loadOptions,
  type CryptoOption,
} from "./crypto-options-api.mts";

const clients = createClients();
const snapshot = await loadOptions(clients, "BTC", ["okx", "bybit", "gateio", "coinbase"]);

const calls: CryptoOption[] = snapshot.options.filter(
  (option) => option.type === "call",
);
console.log(compareOptions(calls, { limit: 5 }));
console.log(snapshot.failures);
```

If one exchange fails, `loadOptions()` keeps the data from the others and adds the error to `failures`. The command-line program prints the available data and exits with status 1 when an exchange fails.

## Crypto options API questions {#faq}

### How do I get crypto options data with an API?

Install the Siebly SDKs and run the program on this page. The chain command returns call and put options with strikes, expiries, bids, asks, mark prices and implied volatility.

### Do I need an API key for the crypto options API?

No. Every command reads public market data. Exchange rate limits still apply.

### Why are some crypto option prices quoted in BTC?

Inverse OKX and Coinbase options quote their premiums in the underlying cryptocurrency. Bybit, Gate.io and linear Coinbase options quote premiums in USDT or USDC. The program converts each premium into an approximate dollar value per unit of the underlying asset.

### Can I download crypto options data to CSV?

Yes. Add `--out exports/options.csv` to the chain command. Use a `.json` extension to save the complete JSON response.

### Does this crypto options program place orders?

No. It reads market data and calculates estimates from order book snapshots without sending orders.

## Complete crypto options API program {#complete-program}

<<< @/../examples/crypto-options-api.ts

## Related crypto options and derivatives guides {#related}

- [OKX options API](https://docs.siebly.com/okx/guides/okx-options-api.html)
- [Bybit options API](https://docs.siebly.com/bybit/guides/bybit-options-api.html)
- [Coinbase options API](https://docs.siebly.com/coinbase/guides/coinbase-options-api.html)
- [Gate.io market data API](https://docs.siebly.com/gateio/guides/market-data.html)
- [Crypto futures API for 10 exchanges](/guides/crypto-futures-api)
- [Hyperliquid API in TypeScript](/guides/hyperliquid-api-nodejs)
- [Explore Siebly SDKs](https://siebly.com/)
