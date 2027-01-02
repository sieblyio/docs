---
title: "Crypto Backtesting API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto backtesting API in TypeScript and Node.js. Test moving average, RSI and breakout rules on historical candles from Hyperliquid and nine other exchanges, with replayable datasets and CSV reports."
faq:
  - q: "What is a crypto backtesting API?"
    a: "A crypto backtesting API runs trading rules against historical cryptocurrency prices and returns simulated trades and performance statistics. This guide builds one with the Siebly TypeScript SDKs and public exchange data."
  - q: "Can I backtest the same crypto rule on several exchanges?"
    a: "Yes. The program downloads candles for the same UTC period from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, and runs a separate simulation for each exchange."
  - q: "Do I need API keys to backtest crypto market data?"
    a: "No. The program downloads public candles and only simulates orders. No exchange API key or wallet is required."
  - q: "How does the backtest avoid using future prices?"
    a: "Each simulated decision uses candles that have already closed. The resulting order executes at the opening price of the following candle."
  - q: "Can I repeat a crypto backtest with the same data?"
    a: "Yes. Save the downloaded candles with --save and pass that file to --replay. You can change the trading rules without downloading the data again."
---

# Crypto Backtesting API in TypeScript for 10 Exchanges {#crypto-backtesting-api}

Use this **crypto backtesting API** to run the same trading rules against historical prices from ten cryptocurrency exchanges. The TypeScript program downloads completed candles through the [Siebly](https://siebly.io/) SDKs, simulates a long-only position on each exchange and returns the simulated trades, account values and drawdowns. Run it from the command line, call it over HTTP or open its report in a browser.

## Crypto backtesting data sources {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Market |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | USDC perpetual |
| Binance | `binance` | `binance` | USDT spot |
| Bybit | `bybit-api` | `bybit` | USDT spot |
| OKX | `okx-api` | `okx` | USDT spot |
| Bitget | `bitget-api` | `bitget` | USDT spot |
| KuCoin | `kucoin-api` | `kucoin` | USDT spot |
| Gate.io | `gateio-api` | `gateio` | USDT spot |
| Coinbase | `coinbase-api` | `coinbase` | USD spot |
| Kraken | `@siebly/kraken-api` | `kraken` | USD spot |
| HTX | `@siebly/htx-api` | `htx` | USDT perpetual |

Each exchange starts with its own simulated capital. The program reports results in that market's quote currency, so USD, USDC and USDT amounts are kept separate.

## Install and run a crypto backtest {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-backtesting
cd crypto-backtesting
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-backtesting-api.mts` and run it:

```sh
node crypto-backtesting-api.mts run --asset BTC --interval 1h --candles 72 --save btc.json
```

The default run tests four rules on the last 72 completed hourly candles from all ten exchanges. The program also downloads earlier candles to calculate the indicators before the first simulated trade. With the default settings, the relative strength index needs 42 of these warm-up candles.

To choose exchanges and set the end of the period:

```sh
node crypto-backtesting-api.mts run --asset ETH --exchanges hyperliquid,binance,coinbase --interval 15m --candles 96 --rules sma,hold --fast 8 --slow 21
```

Add an end time in UTC, for example `--end 2026-12-30` for midnight at the start of 30 December 2026, or `--end 2026-12-30T12:00:00Z`. The end time must align with the selected interval. Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`.

## Crypto backtesting rules {#rules}

| Rule | Enter a position | Exit a position |
| --- | --- | --- |
| `sma` | The fast simple moving average is above the slow moving average | The fast average is at or below the slow average |
| `rsi` | The relative strength index is at or below 30 | The relative strength index is at or above 55 |
| `breakout` | The closing price is above the highest price of the preceding 20 candles | The closing price is below the lowest price of the preceding 20 candles |
| `hold` | Enter on the first candle of the simulated period | Exit at the end of the simulated period |

Set the moving average lengths with `--fast` and `--slow`, the RSI period with `--rsiPeriod`, the RSI thresholds with `--rsiEntry` and `--rsiExit`, and the breakout window with `--breakout`.

Each simulation uses all of its available capital for one position and supports fractional quantities. A signal is calculated from a completed candle and executed at the next candle's opening price. Any position still open at the end of the period is closed at the final candle's closing price.

Maximum drawdown is the largest percentage fall from a previous peak in simulated account value. It is measured at the end of each candle, including the final exit. The JSON report also includes `differenceFromHoldPercentPoints`, which compares each rule with holding the same asset over the same period.

## Include simulated slippage and compare periods {#slippage}

The default simulation applies 5 basis points of slippage to each purchase and sale. One basis point is 0.01%. Change it with `--slippage`, or set `--slippage 0` to use the candle prices without adjustment:

```sh
node crypto-backtesting-api.mts run --replay btc.json --rules sma,rsi,breakout,hold --slippage 10 --capital 5000 --format csv --out summary.csv
```

The JSON report's `periods` array contains separate simulations for the first and second halves of the period. Each half starts with the initial capital and closes any remaining position at its end. Both halves use the settings you supplied; the program does not optimise those settings.

The simulation accounts for slippage only. It does not include exchange trading costs, perpetual funding payments, borrowing, leverage or the available depth of the order book. Historical simulations do not predict future results.

## Save and replay crypto backtesting data {#replay}

Replay a saved archive to compare another set of parameters on exactly the same candles:

```sh
node crypto-backtesting-api.mts run --replay btc.json --rules rsi --rsiEntry 45 --rsiExit 55 --format trades --out trades.csv
node crypto-backtesting-api.mts run --replay btc.json --format json --out report.json
```

The archive contains the market, time range and candles for each exchange. The program never overwrites an existing archive when you use `--save`. If you increase an indicator period during replay, the program stops when the archive does not contain enough warm-up candles. Download a new archive with the larger setting in that case.

If an exchange fails or does not provide every candle, the program excludes that exchange and records it in `issues`. It does not fill missing candles or replace one exchange's data with another's. The command line exits with status 2 when only some exchanges are included and status 1 when the run fails or no exchange has complete data. Reduce the number of candles or choose another interval if an exchange has a shorter history.

## Start the crypto backtesting REST API {#api}

```sh
node crypto-backtesting-api.mts serve --port 4200
```

In another terminal:

```sh
curl "http://127.0.0.1:4200/v1"
curl "http://127.0.0.1:4200/v1/backtest?asset=BTC&exchanges=hyperliquid,binance&interval=1h&candles=48&rules=sma,hold"
curl -fo backtest.csv "http://127.0.0.1:4200/v1/backtest?asset=BTC&exchanges=hyperliquid,bybit&format=csv"
curl -fo archive.json "http://127.0.0.1:4200/v1/archive?asset=BTC&exchanges=hyperliquid,binance"
```

Open `http://127.0.0.1:4200/report?asset=BTC&exchanges=hyperliquid,binance` to see a table and a chart of the first exchange's simulated account values. The HTTP parameters use the same names as the command line options. Downloaded candles are cached for 60 seconds within the same interval, so several requests can reuse them.

Call the API from JavaScript:

```js
const url = new URL("http://127.0.0.1:4200/v1/backtest");
url.search = new URLSearchParams({
  asset: "BTC",
  exchanges: "hyperliquid,binance,okx",
  rules: "breakout,hold",
  candles: "48",
}).toString();

const response = await fetch(url);
if (!response.ok) throw new Error(await response.text());
const report = await response.json();

for (const exchange of report.results) {
  for (const result of exchange.results) {
    console.log(exchange.exchange, result.rule, result.returnPercent);
  }
}
```

To serve a previously saved archive without downloading new data, run:

```sh
node crypto-backtesting-api.mts serve --replay btc.json
```

In replay mode, change only the rule and output parameters.

| HTTP status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter |
| 403 | An unexpected Host header |
| 404 | An unknown endpoint |
| 405 | A request method other than GET |
| 429 | Five requests are already active |
| 502 | No selected exchange returned a complete candle series |

The server listens only on localhost. It is a local development tool and has no authentication.

## Backtest with Hyperliquid Testnet data {#testnet}

```sh
node crypto-backtesting-api.mts run --testnet --asset BTC --interval 1h --candles 24
```

Testnet mode reads Hyperliquid Testnet only. Some Testnet markets have intervals without candles, and the program excludes a series when those intervals are missing. Before moving from a simulation to an account that uses exchange API keys or wallet signing, use strict IP whitelists where supported and grant the minimum permissions required.

## Frequently asked questions {#faq}

### What is a crypto backtesting API?

A crypto backtesting API runs trading rules against historical cryptocurrency prices and returns simulated trades and performance statistics. This guide builds one with the Siebly TypeScript SDKs and public exchange data.

### Can I backtest the same crypto rule on several exchanges?

Yes. The program downloads candles for the same UTC period from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, and runs a separate simulation for each exchange.

### Do I need API keys to backtest crypto market data?

No. The program downloads public candles and only simulates orders. No exchange API key or wallet is required.

### How does the backtest avoid using future prices?

Each simulated decision uses candles that have already closed. The resulting order executes at the opening price of the following candle.

### Can I repeat a crypto backtest with the same data?

Yes. Save the downloaded candles with `--save` and pass that file to `--replay`. You can change the trading rules without downloading the data again.

## Complete crypto backtesting API program {#complete-program}

<<< @/../examples/crypto-backtesting-api.ts

## Related crypto backtesting guides {#related}

- [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api): backtest Hyperliquid perpetual, Spot and HIP-3 markets.
- [Crypto paper trading API](/guides/crypto-paper-trading-api): simulate orders across ten exchanges.
- [Historical crypto data API](/guides/historical-crypto-data-api): download longer ranges of candles.
- [Crypto technical indicators API](/guides/crypto-technical-indicators-api): calculate RSI, MACD and moving averages.
- [Hyperliquid API market data](https://docs.siebly.com/hyperliquid/guides/market-data.html): read Hyperliquid data directly with its SDK.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.

## Crypto DCA bot for 10 exchanges {#crypto-dca-bot}

To schedule recurring purchases, simulate historical dollar-cost averaging and run a paper account on Hyperliquid and nine other exchanges, see the [crypto DCA bot guide](/guides/crypto-dca-bot).

## Crypto grid trading bot for 10 exchanges {#crypto-grid-bot}

To backtest or paper trade arithmetic and geometric grids on Hyperliquid and nine other exchanges, see the [crypto grid trading bot guide](/guides/crypto-grid-bot).
