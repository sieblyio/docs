---
title: "Crypto TWAP API in TypeScript: TWAP and VWAP orders for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto TWAP API in TypeScript and Node.js. Plan, simulate and paper trade TWAP, VWAP and percentage-of-volume orders on Hyperliquid, Binance and eight other exchanges."
faq:
  - q: "What is a crypto TWAP order?"
    a: "A time-weighted average price order divides a larger quantity into equal parts and executes those parts at regular intervals."
  - q: "What is the difference between TWAP and VWAP?"
    a: "TWAP distributes an order evenly over time. VWAP distributes it according to expected trading volume, using larger quantities in intervals where the market has historically traded more."
  - q: "Does this crypto TWAP API place live orders?"
    a: "No. It creates schedules and simulates executions using public candlestick data. No API keys are required."
  - q: "What happens to unfilled quantities?"
    a: "TWAP and VWAP carry unfilled quantities forward to later intervals. When the execution period ends, any remaining quantity stays unfilled. Percentage-of-volume execution does not carry forward missed quantities."
---

# Crypto TWAP API in TypeScript for 10 exchanges {#crypto-twap-api}

A **crypto TWAP API** splits a purchase or sale into smaller orders executed over a set period. This guide builds a Node.js program with the [Siebly](https://siebly.io/) SDKs that compares time-weighted average price (TWAP), volume-weighted average price (VWAP) and percentage-of-volume (POV) execution on ten exchanges.

The program uses public market data and only simulates orders. To submit and cancel native orders on Hyperliquid, see the [Hyperliquid TWAP API](/guides/hyperliquid-twap-api).

## Supported crypto exchanges and SDKs {#exchanges}

| Exchange | SDK package | Value for exchanges | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | USDC |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | USDT |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | USDT |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | USDT |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | USDT |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | USDT |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | USDT |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | USD |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | USDT |

## Install and simulate TWAP and VWAP orders {#install}

Use Node.js 24 or later and install the SDKs:

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-twap-api.mts`.


```sh
node crypto-twap-api.mts simulate --asset BTC --quantity 0.5 --side buy --interval 1h --lookback 24
node crypto-twap-api.mts simulate --asset ETH --quantity 2 --side sell --exchanges hyperliquid,binance --interval 15m --lookback 16 --details
node crypto-twap-api.mts simulate --asset BTC --testnet
```

By default, each command reads public data from all ten exchanges. The requested quantity is simulated separately on every selected exchange, so a quantity of 0.5 BTC on three exchanges produces three independent simulations of 0.5 BTC. The program only uses completed candles. Add `--testnet` to use Hyperliquid Testnet.

## Create a future execution schedule {#plan}

```sh
node crypto-twap-api.mts plan --asset BTC --quantity 1 --interval 1h --lookback 24 --training 48
```

The schedule starts at the next interval boundary in UTC. For example, an hourly plan created at 10:20 starts at 11:00. Each slice lists the TWAP and VWAP quantities. POV quantities cannot be planned in advance because they depend on future trading volume.

<<< @/../examples/crypto-twap-api.ts#weights

The VWAP profile uses candles preceding the execution period. For intraday intervals, it averages the volume recorded at the same time of day in UTC. For daily candles, it averages volume by day of the week. Use at least one full cycle of training data to cover every hour or day: 24 candles for hourly data, 96 for 15-minute data or seven for daily data.

If some times have no matching training data, the profile fills them using recent training volumes and reports `mixed`. If no times match, it redistributes the recent training volumes across the execution period and reports `recent`. If the training volume is zero, it uses equal weights. Historical volume does not guarantee the same distribution in the future.

## Compare execution methods {#methods}

<<< @/../examples/crypto-twap-api.ts#execution

| Method | Quantity in each interval |
| --- | --- |
| `twap` | The same fraction of the total quantity for every interval |
| `vwap` | A fraction based on the volume profile calculated before execution |
| `pov` | A percentage of that interval's trading volume, until the order is filled |

TWAP and VWAP try to recover quantities missed because of a price limit, a volume cap or a missing candle. POV only considers the current interval. All three stop after the selected number of intervals, leaving any remainder unfilled.

Simulated fills use the candle's opening price, adjusted by `slippageBps`. POV and the optional volume cap use the full volume of the candle, which is only known when that candle closes. Treat these results as an approximation. The simulation does not model order book depth, exchange minimum sizes or price rounding.

## Set price limits and volume caps {#limits}

```sh
node crypto-twap-api.mts simulate --asset BTC --exchanges hyperliquid --side buy --quantity 5 --limit 55000 --maxParticipation 5 --slippageBps 5 --details
```

Replace the example limit with a price relevant to the period you are testing. A buy skips an interval if its adjusted price is above the limit; a sell skips it if the adjusted price is below the limit. The program does not assume a fill merely because another price within the candle crossed the limit.

| Option | Default | Description |
| --- | --- | --- |
| `asset` | `BTC` | One asset symbol, such as `BTC` or `ETH` |
| `exchanges` | All ten | Comma-separated exchange values from the table above, or `all` |
| `side` | `buy` | `buy` or `sell` |
| `quantity` | `1` | Amount of the base asset for each exchange |
| `interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `lookback` | `24` | Number of execution intervals, from 1 to 200 |
| `training` | `48` | Number of preceding candles used for the VWAP profile, from 1 to 300 |
| `limit` | Disabled | Maximum buy price or minimum sell price, in each exchange's quote currency |
| `participation` | `10` | Percentage of candle volume used by POV, from 0.01 to 100 |
| `maxParticipation` | Disabled | Maximum percentage of each candle's volume for every method |
| `slippageBps` | `0` | Price adjustment against the order, in basis points, from 0 to 1,000 |

The sum of `lookback` and `training` cannot exceed 500. Hyperliquid and HTX use perpetual markets; the other adapters use Spot markets. Quote currencies differ between exchanges, as do the conventions for reporting volume, so compare results within each exchange before comparing different exchanges.

## Read the execution report {#report}

Each exchange report includes the filled and remaining quantity, the average execution price and two benchmarks:

- `arrivalPrice` is the opening price of the first execution interval. It is null if that candle is missing.
- `marketVwap` weights the average of each execution candle's high, low and close by its volume. This benchmark is calculated after the fact and is not used to schedule VWAP orders.

Both differences are measured in basis points. A positive value means the simulated execution was less favourable than the benchmark: a higher buy price or a lower sell price. Take completion rates into account as well, because methods that fill different quantities are not directly equivalent.

## Save data and export CSV {#exports}

```sh
node crypto-twap-api.mts save --asset SOL --lookback 24 --training 48 --out sol-data.json
node crypto-twap-api.mts simulate --input sol-data.json --side sell --quantity 10 --maxParticipation 5
node crypto-twap-api.mts simulate --input sol-data.json --format csv --out sol-executions.csv
```

A saved dataset lets you test different quantities, sides and limits without downloading the data again. The program refuses to save a dataset if any selected exchange returns an error or missing candles. It also refuses to overwrite an existing output file.

During a simulation, an exchange error does not discard results from other exchanges. The report then contains `complete: false`, and the command exits with status 2.

## Run a persistent paper order {#paper}

```sh
node crypto-twap-api.mts paper-start --asset BTC --quantity 0.1 --exchanges hyperliquid,binance --interval 15m --lookback 8 --training 96 --state twap-paper.json
node crypto-twap-api.mts paper-update --state twap-paper.json --details
node crypto-twap-api.mts paper-status --state twap-paper.json
node crypto-twap-api.mts paper-cancel --state twap-paper.json
```

The same paper account tracks three independent simulations, one for each execution method. Start with a one-minute interval if you want to try the process quickly.

- `paper-start` saves the settings and earlier candles. Execution begins at the next interval boundary.
- `paper-update` downloads completed candles since the previous update. Repeating it does not duplicate fills.
- `paper-status` reads the saved account without contacting an exchange.
- `paper-cancel` keeps existing fills and cancels the remaining quantity. Run `paper-update` first if you want to include candles that closed before cancellation.

If a candle is missing, the affected exchange waits for it and retries on the next update. Use `paper-update --skipMissing` to mark missing candles as skipped and continue. This option does not skip past an exchange request error.

<<< @/../examples/crypto-twap-api.ts#paper

The file is replaced atomically, and a lock prevents two commands from changing it at the same time. If the process is forcibly stopped, check that it is no longer running before removing the remaining `.lock` file. Use the same `--testnet` setting for every command on a Testnet paper account.

## Start the local crypto TWAP REST API {#api}

```sh
node crypto-twap-api.mts serve --port 8787
```

In another terminal:

```sh
curl 'http://127.0.0.1:8787/v1/plan?asset=BTC&exchanges=hyperliquid,binance&quantity=0.5&lookback=12'
curl 'http://127.0.0.1:8787/v1/simulate?asset=BTC&exchanges=hyperliquid&quantity=0.5&lookback=12&details=true'
```

Both endpoints accept the options listed above. The server listens only on `127.0.0.1`, accepts up to four concurrent data requests and caches successful responses for 30 seconds. `/health` returns the service status. The REST API cannot read or change paper accounts.

## Frequently asked questions {#faq}

### What is a crypto TWAP order?

A time-weighted average price order divides a larger quantity into equal parts and executes those parts at regular intervals.

### What is the difference between TWAP and VWAP?

TWAP distributes an order evenly over time. VWAP distributes it according to expected trading volume, using larger quantities in intervals where the market has historically traded more.

### Does this crypto TWAP API place live orders?

No. It creates schedules and simulates executions using public candlestick data. No API keys are required.

### What happens to unfilled quantities?

TWAP and VWAP carry unfilled quantities forward to later intervals. When the execution period ends, any remaining quantity stays unfilled. Percentage-of-volume execution does not carry forward missed quantities.

## Complete crypto TWAP API program {#complete-program}

<<< @/../examples/crypto-twap-api.ts

## Related crypto order execution guides {#related}

- [Hyperliquid TWAP API](/guides/hyperliquid-twap-api): create, track and cancel native Hyperliquid TWAP orders.
- [Crypto trading API](/guides/crypto-trading-api): place orders on ten exchanges.
- [Crypto DCA bot](/guides/crypto-dca-bot): simulate recurring purchases across exchanges.
- [Crypto order book API](/guides/crypto-order-book-api): estimate execution from market depth.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
