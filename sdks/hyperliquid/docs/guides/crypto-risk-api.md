---
title: "Crypto Risk API in TypeScript: Portfolio VaR and Stress Tests for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto portfolio risk in TypeScript with Hyperliquid, Binance and eight other exchanges. Get value at risk, expected shortfall, risk contributions and stress tests without an API key."
faq:
  - q: "What is a crypto risk API?"
    a: "A crypto risk API estimates the potential losses of a cryptocurrency portfolio from market data. This guide builds one with the Siebly TypeScript SDKs and returns value at risk, expected shortfall, volatility, drawdowns and stress scenarios as JSON."
  - q: "Is there a crypto value at risk API without an API key?"
    a: "Yes. The program downloads public candles from Hyperliquid and nine other exchanges. It does not need exchange API keys or account access, and it does not place orders."
  - q: "What is the difference between value at risk and expected shortfall?"
    a: "Value at risk is a loss threshold at a chosen confidence level. Expected shortfall is the average loss in the tail beyond that confidence level, which describes how severe the larger historical losses were."
  - q: "Can value at risk be negative?"
    a: "Yes. A negative value at risk means that even the return at the chosen lower quantile was a gain during the observed period. The program does not replace negative estimates with zero."
  - q: "Does value at risk show the maximum loss a portfolio can suffer?"
    a: "No. Value at risk and expected shortfall estimate losses from a limited historical sample. Future losses can be larger, which is why the program also includes stress scenarios."
  - q: "How can I calculate Hyperliquid Testnet portfolio risk?"
    a: "Add --testnet to the command. This uses public Hyperliquid Testnet candles only. Testnet prices can differ from mainnet prices."
---

# Crypto Risk API in TypeScript for 10 Exchanges {#crypto-risk-api}

Build a **crypto risk API** to measure the risk of a Bitcoin, Ethereum and Solana portfolio. This TypeScript and Node.js program uses the [Siebly](https://siebly.io/) SDKs to calculate historical and parametric value at risk (VaR), expected shortfall, each asset's contribution to portfolio risk, drawdowns and stress scenarios. Export the results as JSON, CSV or an HTML report, or serve them from a local REST API.

## Crypto portfolio risk data from 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Bitcoin market | Candle method |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | `getCandles()` |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | `getKlines()` |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | `getKline()` |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | `getHistoricCandles()` |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | `getSpotCandles()` |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | `getKlines()` |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | `getSpotCandles()` |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | `getPublicProductCandles()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | `getCandles()` |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` |

All candle requests are public and need no API key. The program excludes the current unfinished interval. Coinbase four-hour candles are built from hourly candles, and HTX daily candles are built from four-hour candles. Coinbase and Kraken use USD pairs, while most other markets use USDT. Treat the calculated amounts as approximate dollar values; the program does not adjust for differences between USD and USDT.

Each row of the report applies the same hypothetical portfolio separately to one exchange's prices. The rows are not combined into a single cross-exchange account.

## Install and calculate crypto value at risk {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-risk
cd crypto-risk
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-risk-api.mts` and run it:

```sh
node crypto-risk-api.mts report --save risk-data.json --out risk-report.json
```

The default report downloads 168 closed hourly candles for BTC, ETH and SOL from every exchange. It uses equal weights, a portfolio value of 10,000, a 95% confidence level and a holding period of one candle.

To calculate Hyperliquid portfolio risk only:

```sh
node crypto-risk-api.mts report --exchanges hyperliquid --assets BTC,ETH,SOL --weights 50,30,20 --capital 25000
node crypto-risk-api.mts report --testnet --format html --out hyperliquid-testnet-risk.html
```

## How crypto VaR and expected shortfall are calculated {#calculation}

For each exchange, the program aligns the timestamps shared by all selected assets. A simple asset return is the ending close divided by the starting close, minus one. The portfolio return is the sum of each asset return multiplied by its weight. Each window starts with the original weights.

| Result | Calculation |
| --- | --- |
| Historical VaR | Sort portfolio losses from smallest to largest and select the observation at position ceiling of confidence multiplied by the number of observations. |
| Historical expected shortfall | Average the largest losses in the worst fraction of observations, equal to 1 minus the confidence level. If this fraction covers part of an observation, include that observation proportionally. |
| Parametric VaR | Assume normally distributed portfolio returns: minus the mean return, plus the normal critical value multiplied by the sample standard deviation. |
| Parametric expected shortfall | Minus the mean return, plus the standard deviation multiplied by the normal density at the critical value, divided by 1 minus the confidence level. |
| Annualised volatility | The sample standard deviation of single-interval portfolio returns, multiplied by the square root of the number of intervals in a 365-day crypto market year. |
| Maximum drawdown | The largest percentage fall from a previous peak when the initial portfolio is held unchanged throughout the downloaded period. |

Losses are positive when the portfolio loses value. For example, a 95% historical VaR of 100 means that approximately 95% of the observed portfolio windows lost no more than 100.

The default historical sample contains 167 one-hour returns. At 99% confidence, only about two observations fall in the tail. Use a longer window and compare several methods before relying on an estimate. With `--lookback`, the program accepts up to 300 candles.

## Change portfolio weights, confidence and holding period {#options}

```sh
node crypto-risk-api.mts report --input risk-data.json --weights 60,25,15 --confidence 0.99 --horizon 4 --capital 20000 --format csv --out risk-report.csv
node crypto-risk-api.mts report --input risk-data.json --weights 50,-50,0 --format html --out long-short-risk.html
```

Weights follow the order of `--assets`. Negative weights represent short positions. The program divides every weight by the sum of the absolute weights, so `50,-50,0` becomes a long position of half the capital and a short position of half the capital. The calculations exclude funding payments, trading costs and liquidation rules.

A `--horizon` greater than one uses overlapping windows. For example, `--interval 1h --horizon 4` measures four-hour returns starting at each hourly candle. Overlapping observations are not independent. The program requires at least 20 single-interval returns and, for longer holding periods, at least 10 holding-period returns.

| Option | Default | Description |
| --- | --- | --- |
| `--assets` | `BTC,ETH,SOL` | Up to six unique asset symbols. |
| `--exchanges` | All ten | Comma-separated exchange values from the table above. |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d`. |
| `--lookback` | `168` | Number of closed candles, from 30 to 300. |
| `--weights` | Equal weights | One relative weight per asset. |
| `--capital` | `10000` | Starting portfolio value. |
| `--confidence` | `0.95` | `0.9`, `0.95`, `0.975` or `0.99`. |
| `--horizon` | `1` | Holding period in candles, from 1 to 30. |
| `--format` | `json` | `json`, `csv` or `html`. |
| `--save`, `--input` | None | Save downloaded candles or read a previously saved dataset. |
| `--out` | Standard output | Write the report to a new file. Existing files are not overwritten. |
| `--testnet` | Off | Use Hyperliquid Testnet. |

## Find which assets contribute most to crypto portfolio risk {#contributions}

The JSON report includes an `assets` array for each exchange. The program calculates the covariance between single-interval returns and uses it to divide portfolio volatility among the assets. `riskSharePercent` is each asset's share of portfolio variance. A negative contribution means that the position reduced overall volatility in the observed data. If portfolio volatility is zero, the risk share is `null`.

The report also compares the portfolio's historical VaR with the sum of standalone VaR values calculated for each position, using the same direction and size. This difference is reported as `differenceFromSumOfStandaloneVaR`.

## Stress test a crypto portfolio {#stress}

The `stress` array applies these scenarios to the current portfolio:

- Every asset falls by 10%, 20% or 50%.
- Every asset rises by 20% or 50%.
- Each asset falls by 30% while the other assets remain unchanged.
- The worst observed portfolio period is replayed using the individual asset returns from that period.

Each scenario reports the change in portfolio value, the percentage change, the resulting portfolio value and the contribution of each asset.

## Monitor crypto portfolio risk {#monitor}

```sh
node crypto-risk-api.mts monitor --exchanges hyperliquid,binance --samples 5 --every 300 --format csv --out risk-monitor.csv
```

Monitoring writes separate JSON lines or one CSV file with a single header. `--samples` accepts 1 to 1,000 reports, and `--every` is the delay in seconds between reports, with a minimum of 10. Because the program uses closed candles, results change only when a new candle closes.

## Serve crypto portfolio risk from a local REST API {#serve}

```sh
node crypto-risk-api.mts serve --port 8787
```

| Endpoint | Response |
| --- | --- |
| `GET /` | HTML dashboard with asset contributions and stress scenarios. |
| `GET /risk` | Full JSON risk report. |
| `GET /risk.csv` | CSV summary with one row per exchange. |
| `GET /assets` | Asset contributions and stress scenarios as JSON. |
| `GET /health` | Server health check. |

```sh
curl 'http://127.0.0.1:8787/risk?exchanges=hyperliquid,binance&assets=BTC,ETH&weights=70,30&confidence=0.95'
curl -o risk.csv 'http://127.0.0.1:8787/risk.csv'
```

The server listens only on `127.0.0.1`. It caches live datasets for up to 60 seconds and allows two concurrent dataset downloads. Invalid options return HTTP 400. If no exchange has enough data, the server returns HTTP 503. Add `--input risk-data.json` to serve a saved dataset without downloading candles.

## Missing candles and request failures {#missing}

The program never fills missing candles with invented prices. It skips returns across gaps and marks the report as incomplete. If an exchange does not have enough aligned data for every selected asset, that exchange is omitted and the others are still reported. Command-line reports exit with code 0 for a complete report, 2 for an incomplete report with some results, and 1 for an error or when no exchange can be analysed.

If you extend your own application to read private accounts, keep exchange credentials on your server, grant API keys the minimum permissions required, and use strict IP whitelists. The public-data program on this page needs no credentials.

## Frequently asked questions {#faq}

### What is a crypto risk API?

A crypto risk API estimates the potential losses of a cryptocurrency portfolio from market data. This guide builds one with the Siebly TypeScript SDKs and returns value at risk, expected shortfall, volatility, drawdowns and stress scenarios as JSON.

### Is there a crypto value at risk API without an API key?

Yes. The program downloads public candles from Hyperliquid and nine other exchanges. It does not need exchange API keys or account access, and it does not place orders.

### What is the difference between value at risk and expected shortfall?

Value at risk is a loss threshold at a chosen confidence level. Expected shortfall is the average loss in the tail beyond that confidence level, which describes how severe the larger historical losses were.

### Can value at risk be negative?

Yes. A negative value at risk means that even the return at the chosen lower quantile was a gain during the observed period. The program does not replace negative estimates with zero.

### Does value at risk show the maximum loss a portfolio can suffer?

No. Value at risk and expected shortfall estimate losses from a limited historical sample. Future losses can be larger, which is why the program also includes stress scenarios.

### How can I calculate Hyperliquid Testnet portfolio risk?

Add --testnet to the command. This uses public Hyperliquid Testnet candles only. Testnet prices can differ from mainnet prices.

## Complete crypto risk API program {#complete-program}

<<< @/../examples/crypto-risk-api.ts

## Related crypto portfolio risk guides {#related}

- [Crypto volatility API](/guides/crypto-volatility-api): calculate historical volatility and find price spikes.
- [Crypto correlation API](/guides/crypto-correlation-api): compare correlation matrices and Bitcoin beta.
- [Crypto portfolio API](/guides/crypto-portfolio-api): combine and value account balances.
- [Crypto PnL API](/guides/crypto-pnl-api): calculate realised and unrealised profit and loss.
- [Historical crypto data API](/guides/historical-crypto-data-api): download and store historical candles.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
- [Hyperliquid documentation](https://docs.siebly.com/hyperliquid/): explore the Hyperliquid TypeScript SDK.
