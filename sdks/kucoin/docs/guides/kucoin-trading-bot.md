---
title: "KuCoin trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a KuCoin Spot trading bot in TypeScript with kucoin-api. Run several trading pairs, backtest closed candles, paper trade, validate orders and send live KuCoin orders with stop-loss and trailing stops."
faq:
  - q: "How do I create a KuCoin trading bot in TypeScript?"
    a: "Install kucoin-api, load closed candles with SpotClient.getKlines(), calculate a signal, and send orders with SpotClient.submitHFOrder(). The program on this page combines these steps and saves positions between runs."
  - q: "Can I test a KuCoin trading bot without real money?"
    a: "Yes. Backtesting and paper trading use public market data without credentials. The validate command uses credentials to check orders with KuCoin's test-order endpoint without placing them."
  - q: "Does this KuCoin trading bot support futures?"
    a: "This program trades USDT Spot pairs. For futures contracts, see the [KuCoin Futures API](/guides/kucoin-futures-api)."
  - q: "Can one KuCoin trading bot run on several pairs?"
    a: "Yes. Pass a comma-separated list to --symbols. The pairs share one USDT budget and one loss limit."
---

# KuCoin trading bot in TypeScript and Node.js {#kucoin-trading-bot}

This Node.js program trades KuCoin Spot pairs using closed candles. It uses the [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) KuCoin TypeScript SDK from [Siebly](https://siebly.io/) to download market data, receive ticker updates over WebSocket and send orders to KuCoin.

## Preview KuCoin trading bot signals {#preview}

Use Node.js 24 or later:

```sh
npm install kucoin-api
```

Save the [complete program](#complete-program) as `kucoin-trading-bot.mts`.

```sh
node kucoin-trading-bot.mts preview --symbols BTC-USDT,ETH-USDT
node kucoin-trading-bot.mts preview --symbols SOL-USDT --interval 15m --rule breakout
```

The preview prints the latest closed candle, the indicators and a sample buy order for each pair. It uses public market data and needs no API key. You can select up to 10 Spot pairs quoted in USDT.

| Rule | Buy | Sell |
| --- | --- | --- |
| `sma` (default) | When the fast simple moving average is above the slow one | When the fast average falls below the slow one |
| `rsi` | When RSI is below 30 | When RSI reaches 55 or higher |
| `breakout` | When the close exceeds the highest price of the previous candles | When the close falls below the midpoint of that previous range |

The default moving averages use 9 and 21 candles. Change them with `--fast` and `--slow`. For breakouts, `--slow` sets the number of previous candles. For RSI, `--rsi` sets the period and defaults to 14. Supported intervals are `1m`, `5m`, `15m`, `1h` and `4h`.

## Calculate KuCoin order prices and quantities {#orders}

<<< @/../examples/kucoin-trading-bot.ts#orders

The bot reads each pair's price increment, quantity increment and minimum order size with `SpotClient.getSymbol()`. `--value` sets the USDT budget for each purchase and defaults to 100. `--capital` sets the total USDT budget shared by all selected pairs and defaults to 1000. The program reserves 1% of a purchase budget for trading costs.

Orders are immediate-or-cancel limit orders. The buy limit is the current ask plus `--slippage`, and the sell limit is the current bid minus the same percentage. The default is 0.2%. KuCoin cancels any quantity that cannot fill immediately.

## Backtest the KuCoin trading bot {#backtest}

```sh
node kucoin-trading-bot.mts backtest --symbols BTC-USDT,ETH-USDT --interval 1h --candles 1200 --trailing 1.5 --out kucoin-backtest.json
```

The program downloads closed candles in pages with `SpotClient.getKlines()` and stops if any requested candle is missing. All pairs share the same simulated cash balance. A signal calculated from a closed candle is applied at the next candle's opening price.

Within each candle, the simulation checks the stop-loss and trailing stop before the take-profit level. At the end, it closes remaining positions. Simulated fills include `--slippage` and `--cost-bps`, which defaults to 10 basis points per fill. Add `--out` to save the individual trades.

## Paper trade KuCoin Spot pairs {#paper}

```sh
node kucoin-trading-bot.mts paper --symbols BTC-USDT,ETH-USDT --every 10 --state kucoin-paper.json
node kucoin-trading-bot.mts status --state kucoin-paper.json
```

On its first run, the bot acts on the current signal. Afterwards, it processes each new closed candle once per pair. It polls every `--every` seconds and stops after `--minutes`, which defaults to 60. Add `--once` to perform one check, for example from a scheduled job.

Run the same command with the same state file to continue. Saved settings are restored automatically. Use a new state file to change the settings.

## Validate KuCoin orders and send live trades {#live}

Create a separate API key for this bot. Enable read permission and Spot trading, leave withdrawals and transfers disabled, and apply a strict IP whitelist containing only the addresses of your server.

Save the credentials in `.env` and add `.env` to `.gitignore`:

```dotenv
KUCOIN_API_KEY=your-api-key
KUCOIN_API_SECRET=your-api-secret
KUCOIN_API_PASSPHRASE=your-api-passphrase
```

Send sample buy orders to KuCoin's test-order endpoint first:

```sh
node --env-file=.env kucoin-trading-bot.mts validate --symbols BTC-USDT,ETH-USDT
```

This checks the signed request without placing an order. See [KuCoin testing environments](/guides/testing-environments) for the limits of this check.

Fund the KuCoin trading account with USDT, then preview and start the bot:

```sh
node --env-file=.env kucoin-trading-bot.mts trade --symbols BTC-USDT,ETH-USDT --capital 500
node --env-file=.env kucoin-trading-bot.mts trade --live --execute --symbols BTC-USDT,ETH-USDT --capital 500 --state kucoin-live.json
```

Without `--execute`, `trade` previews public market data and signals. Live orders require both `--live` and `--execute`. At the start of a new live session, the bot checks that the trading account has at least `--capital` USDT available. Before each order, it checks the current balance and stops if another open order exists for the same pair. Leave the selected pairs to this bot or use a separate subaccount.

The bot records the trading costs reported by KuCoin. If KuCoin deducts a purchase cost from the purchased currency, the bot subtracts that quantity from its recorded position. Costs charged in a different currency, such as KCS, cause the bot to pause for manual reconciliation; disable deduction in another currency for this subaccount.

If your account uses a different KuCoin API domain, set `KUCOIN_API_REGION` as described in [KuCoin SDK configuration](/guides/configuration).

## Set KuCoin stop-loss and trailing stops {#exits}

The default stop-loss is 2% and the default take-profit is 4%. Change them with `--stop` and `--take`. Set `--take 0` to disable take-profit. Add `--trailing 1.5` to sell when the bid falls 1.5% below the highest bid recorded since purchase.

The bot checks these levels on WebSocket ticker updates and on every REST poll. These exits run in the Node.js process, so they are not monitored while it is stopped. After an exit caused by one of these levels, the bot waits for a sell signal before buying that pair again.

`--max-loss` defaults to 50 USDT. The bot adds its remaining cash budget to the value of its positions. If the loss reaches this limit, it sells the positions and stops opening new ones. This halted state is saved. Set `--max-loss 0` to disable the limit.

```sh
node --env-file=.env kucoin-trading-bot.mts close --live --execute --state kucoin-live.json
```

Stopping the process leaves its positions open. The closing command sells the quantities recorded in the state file. If a remainder is smaller than the minimum order size, the bot prints it and leaves it in the account.

## Recover an interrupted KuCoin order {#recovery}

The bot saves a client order ID to its state file before submitting each order. If the response is lost, it queries that ID with `getHFOrderDetailsByClientOid()` and records any fill without resending the order. If the order cannot be found, it remains pending in the state file.

```sh
node --env-file=.env kucoin-trading-bot.mts status --recover --state kucoin-live.json
```

If the order still cannot be found, check the client order ID in KuCoin before editing the state file. The bot also saves the current candle before acting on it, so a restart does not repeat an entry for that candle. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file.

## KuCoin trading bot questions {#faq}

### How do I create a KuCoin trading bot in TypeScript?

Install `kucoin-api`, load closed candles with `SpotClient.getKlines()`, calculate a signal, and send orders with `SpotClient.submitHFOrder()`. The program on this page combines these steps and saves positions between runs.

### Can I test a KuCoin trading bot without real money?

Yes. Backtesting and paper trading use public market data without credentials. The `validate` command uses credentials to check orders with KuCoin's test-order endpoint without placing them.

### Does this KuCoin trading bot support futures?

This program trades USDT Spot pairs. For futures contracts, see the [KuCoin Futures API](/guides/kucoin-futures-api).

### Can one KuCoin trading bot run on several pairs?

Yes. Pass a comma-separated list to `--symbols`. The pairs share one USDT budget and one loss limit.

## Related KuCoin trading guides {#related}

- [KuCoin Spot API](/guides/kucoin-spot-api)
- [KuCoin API authentication](/guides/authentication)
- [KuCoin WebSocket API](https://docs.siebly.com/kucoin/guides/websockets.html)
- [KuCoin SDK on Siebly.com](https://siebly.com/sdk/kucoin/)

## Complete KuCoin trading bot program {#complete-program}

<<< @/../examples/kucoin-trading-bot.ts
