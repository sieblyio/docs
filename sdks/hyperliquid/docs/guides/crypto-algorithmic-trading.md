---
title: "Crypto algorithmic trading in TypeScript: algo trading on 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto algorithmic trading program in TypeScript for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Backtest trading rules, save paper trading sessions and send orders with position limits."
faq:
  - q: "How do I build a crypto algorithmic trading program in TypeScript?"
    a: "Install a Siebly SDK for each exchange, download closed candles and calculate entry and exit signals from them. Before sending an order, read the current order book and round the price and quantity to the market's increments. The program on this page combines these steps for 10 exchanges."
  - q: "Can I run the same algo trading rules on several crypto exchanges?"
    a: "Yes. The program applies one selected rule separately to each exchange. Select exchanges with `--exchange hyperliquid,binance,okx`, or omit that option to scan all 10."
  - q: "Do I need API keys for crypto algorithmic trading?"
    a: "Scanning, backtesting and paper trading use public market data and need no exchange credentials. Live trading requires exchange API keys or, on Hyperliquid, an approved API wallet."
  - q: "What happens to an algorithmic trading session after a restart?"
    a: "Paper and live sessions save positions, processed candles and pending orders to a JSON file. Restart with the same `--state` file and options to continue the session."
---

# Crypto algorithmic trading in TypeScript for 10 exchanges {#crypto-algorithmic-trading}

This TypeScript program runs the same trading rules on Hyperliquid and nine other crypto exchanges. It compares moving average, RSI and breakout rules on historical candles, saves paper trading sessions between runs, and can send limit orders to test or production accounts. It uses the [Siebly crypto exchange SDKs](https://siebly.io/) to read market data and submit orders.

The program opens long positions only and holds at most one position per exchange. For short perpetual positions on Hyperliquid, see the [Hyperliquid algorithmic trading API](/guides/hyperliquid-algorithmic-trading).

## Crypto algorithmic trading APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `--exchange` | BTC market | Order method |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` perpetual | `RestClient.submitLimitOrder()` |
| Binance | `binance` | `binance` | `BTCUSDT` Spot | `MainClient.submitNewOrder()` |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` Spot | `RestClientV5.submitOrder()` |
| OKX | `okx-api` | `okx` | `BTC-USDT` Spot | `RestClient.submitOrder()` |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` Spot | `RestClientV3.submitNewOrder()` |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` Spot | `SpotClient.submitHFOrder()` |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` Spot | `RestClient.submitSpotOrder()` |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` Spot | `CBAdvancedTradeClient.submitOrder()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `XBTUSD` Spot | `SpotClient.submitOrder()` |
| HTX | `@siebly/htx-api` | `htx` | `btcusdt` Spot | `SpotClient.submitOrder()` |

## Install and scan crypto markets {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-algorithmic-trading
cd crypto-algorithmic-trading
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-algorithmic-trading.mts`.

```sh
node crypto-algorithmic-trading.mts scan --asset BTC --interval 1h
node crypto-algorithmic-trading.mts scan --exchange hyperliquid,coinbase --asset ETH --interval 15m --rule breakout --json
```

Scanning reads public candles and prints the latest closed candle's indicators for each exchange. The default command is `scan`, the default asset is BTC and the default interval is `1h`. Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. The `4h` interval on Coinbase is aggregated from hourly candles.

The program ignores the candle that is still open. If an exchange returns a gap, it uses only the continuous candles after the last gap. It skips an exchange when there are not enough candles or when the request fails, and sets a non-zero exit code.

## Entry and exit rules for crypto algo trading {#rules}

<<< @/../examples/crypto-algorithmic-trading.ts#rules

| `--rule` | Entry | Indicator exit |
| --- | --- | --- |
| `trend` (default) | Fast simple moving average crosses above the slow average | Fast average falls below the slow average |
| `rsi` | 14-period RSI crosses back above 30 | RSI reaches 50 or more |
| `breakout` | Close is above the highest high of the previous slow period | Close falls below the fast average |

Change the moving average lengths with `--fast` (default 10) and `--slow` (default 30). The fast period must be smaller than the slow period. RSI uses Wilder's smoothing. Each rule needs more than 60 continuous closed candles.

## Backtest crypto algorithmic trading rules {#backtest}

```sh
node crypto-algorithmic-trading.mts backtest --asset BTC --interval 1h --candles 500
node crypto-algorithmic-trading.mts backtest --exchange hyperliquid --rule rsi --interval 15m --cost-bps 10 --json
```

Without `--rule`, the backtest compares all three rules separately on every selected exchange. `--candles` accepts up to 700 candles, including those used to calculate the initial indicators.

A signal calculated from a closed candle is executed at the next candle's opening price. Stop-loss and take-profit checks use the candle's high and low. The backtest checks the stop loss first, including when a candle reaches both levels. If the candle opens beyond the level being executed, the backtest uses the opening price. Any position left at the end closes at the final candle's closing price.

Each simulated order includes `--slippage` (default 0.1%) and `--cost-bps` (default 10 basis points of the order value). The report lists the net change, trading costs and maximum drawdown in each market's quote currency. It excludes Hyperliquid funding payments and exchange quantity increments, and does not apply the session's cross-exchange position limits. Add `--json` to include individual simulated trades.

## Paper trade and resume a saved session {#paper}

```sh
node crypto-algorithmic-trading.mts paper --exchange hyperliquid,binance,kraken --asset ETH --rule breakout --interval 5m --minutes 60 --poll 60 --state eth-paper.json
node crypto-algorithmic-trading.mts status --state eth-paper.json
node crypto-algorithmic-trading.mts export --state eth-paper.json --out eth-executions.csv
```

Paper trading buys at the current ask and sells at the current bid, then applies the simulated slippage and trading costs. It rounds the initial order to the exchange's price and quantity increments and checks minimum order values.

With the default `--minutes 0`, the program runs one cycle. Set `--minutes` to repeat the cycle after each `--poll` interval, which defaults to 60 seconds. On the first cycle, the program evaluates the latest closed candle. Later cycles evaluate a candle only once. Every cycle checks open positions against the current bid for stop-loss and take-profit exits.

Resume by repeating the same command with the same options. A changed setting requires a new `--state` file. Paper and live trading use different default files: `algorithmic-paper.json` and `algorithmic-live.json`, with `-test` added when using test environments. The lock file beside each session prevents two processes from writing to it at once.

## Set order, position and loss limits {#limits}

| Option | Default | Meaning |
| --- | --- | --- |
| `--value` | `50` | Value of each new position in the market's quote currency |
| `--max-positions` | `3` | Maximum number of exchanges with an open position or pending order |
| `--max-orders` | `20` | Maximum orders across the saved session; new entries reserve an order for closing the position |
| `--stop` | `2` | Percentage fall from the recorded entry price that closes a position |
| `--take` | `4` | Percentage rise from the recorded entry price that closes a position |
| `--max-spread` | `0.5` | Maximum bid and ask spread, as a percentage, for opening a position |
| `--max-loss` | `100` | Session loss that halts new entries and attempts to close recorded positions |
| `--slippage` | `0.1` | Percentage adjustment for simulated fills and live limit prices |
| `--cost-bps` | `10` | Simulated cost per order in basis points for backtesting and paper trading |

The session loss check adds realised and unrealised changes across exchanges, treating USDC, USDT and USD amounts as equal. Backtests report each quote currency separately. Once halted by the loss limit, the session remains halted after a restart.

An entry is evaluated on the latest closed candle. If a limit prevents that entry, the program does not retry it on a later cycle unless another candle produces a new entry signal. Stop losses run only while the process is running and are checked at each polling cycle, so the execution price can differ from the configured level.

## Send algorithmic trading orders to exchanges {#live}

Start with a test environment after running a paper session:

```sh
node crypto-algorithmic-trading.mts paper --test --exchange hyperliquid --asset BTC --rule breakout
node crypto-algorithmic-trading.mts live --test --exchange hyperliquid --asset BTC --rule breakout --value 50 --minutes 60 --submit
```

`--test` selects Hyperliquid, Binance, Bybit and Gate.io Testnet, and OKX and Bitget demo trading. Omit `--test` to use production accounts. Live trading requires an explicit `--exchange` list and `--submit`.

| Exchange | Environment variables for live trading |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS`, `HYPERLIQUID_API_WALLET_KEY` |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| Kraken | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET` |

Use dedicated API keys with strict IP whitelists wherever the exchange supports them. Grant only the minimum permissions needed to read the account and place orders, and disable withdrawals. On Hyperliquid, use an [approved API wallet](/guides/api-key). Keep credentials in environment variables on the server running the program.

Use a dedicated account or subaccount for each live session. The program tracks only its own recorded positions and does not read existing holdings before its first purchase. It skips a new entry if the market already has open orders. Hyperliquid sells are reduce-only. On Spot exchanges, an exchange may deduct trading costs from the purchased asset; if that reduces the available balance, the saved sell quantity can exceed it and the sell order can fail.

Live orders are limit orders priced above the best ask for buys and below the best bid for sells by `--slippage`. The price is then rounded to the market's increment. After several status checks, the program requests cancellation of any unfilled remainder. It records partial fills using the actual filled quantity.

Live entry prices and calculated changes use the bid or ask observed before submission as a reference price. Compare the order IDs with your [crypto trade history](/guides/crypto-trade-history-api) for actual execution prices and costs.

## Recover pending orders and stop the program {#recovery}

The program saves the client order ID before sending a live order. While an order remains unresolved, that exchange cannot receive another order from the session.

```sh
node crypto-algorithmic-trading.mts status --state algorithmic-live-test.json
node crypto-algorithmic-trading.mts reconcile --test --state algorithmic-live-test.json
node crypto-algorithmic-trading.mts attach --test --state algorithmic-live-test.json --exchange hyperliquid --order-id 123456
```

`reconcile` reads pending orders and cancels unfilled remainders. If a submission timed out before the program received an exchange order ID, find the order on the exchange using the saved client order ID and run `attach` with its exchange order ID. The program verifies that the client order IDs match before recording it. It never automatically resends an uncertain order. If the exchange never received the order, retain the session file, check the account and resolve the pending entry manually before restarting.

Press Ctrl+C to stop after the current exchange operation. Stopping leaves recorded positions open; restart the session or close those positions on the exchange. If the process was killed and left a `.lock` file, confirm that no process is using the session before deleting the lock.

## Crypto algorithmic trading questions {#faq}

### How do I build a crypto algorithmic trading program in TypeScript?

Install a Siebly SDK for each exchange, download closed candles and calculate entry and exit signals from them. Before sending an order, read the current order book and round the price and quantity to the market's increments. The program on this page combines these steps for 10 exchanges.

### Can I run the same algo trading rules on several crypto exchanges?

Yes. The program applies one selected rule separately to each exchange. Select exchanges with `--exchange hyperliquid,binance,okx`, or omit that option to scan all 10.

### Do I need API keys for crypto algorithmic trading?

Scanning, backtesting and paper trading use public market data and need no exchange credentials. Live trading requires exchange API keys or, on Hyperliquid, an approved API wallet.

### What happens to an algorithmic trading session after a restart?

Paper and live sessions save positions, processed candles and pending orders to a JSON file. Restart with the same `--state` file and options to continue the session.

## Complete crypto algorithmic trading program {#complete-program}

<<< @/../examples/crypto-algorithmic-trading.ts

## Related crypto algorithmic trading guides {#related}

- [Crypto trading API](/guides/crypto-trading-api): place, check and cancel individual orders on 10 exchanges.
- [Crypto backtesting API](https://docs.siebly.com/hyperliquid/guides/crypto-backtesting-api.html): save historical datasets and run backtests through a REST API.
- [Crypto trading bot in TypeScript](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html): a smaller example that prints moving average signals.
- [Crypto TWAP API](/guides/crypto-twap-api): split an order into smaller orders over time.
- [Crypto stop loss and take profit API](/guides/crypto-stop-loss-take-profit-api): use exchange-native exit orders.
- [Siebly SDKs](https://siebly.com/): download the SDK for your exchange.
