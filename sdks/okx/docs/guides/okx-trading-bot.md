---
title: "OKX trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build an OKX trading bot for Spot and perpetual swaps with the okx-api TypeScript SDK. Backtest closed candles, paper trade, use OKX demo trading and send live orders with stop-loss and take-profit exits."
faq:
  - q: "Does OKX have an API for trading bots?"
    a: "Yes. OKX provides REST and WebSocket APIs for market data, orders and account information. This bot uses the okx-api SDK to read candles and tickers and to send Spot and perpetual swap orders."
  - q: "Can I test an OKX trading bot without real money?"
    a: "Yes. Backtesting and paper trading use public market data without credentials. For orders on OKX's simulated trading system, use demo credentials with trade --demo --execute."
  - q: "Can this OKX trading bot short the market?"
    a: "It can open short positions on linear USDT perpetual swaps when you add --short. On Spot instruments it only buys and sells the currency it bought."
  - q: "Does the OKX trading bot close positions when it stops?"
    a: "No. Stopping the process preserves open positions in the state file. Use the close command to close demo or live positions."
---

# Build an OKX trading bot in TypeScript {#okx-trading-bot}

This Node.js trading bot watches up to five OKX instruments, including USDT Spot pairs and linear USDT perpetual swaps. It uses the [`okx-api`](https://www.npmjs.com/package/okx-api) OKX TypeScript SDK from [Siebly](https://siebly.io/) to download candles, receive WebSocket prices and send orders to an OKX demo or live account.

## Preview OKX trading bot signals {#preview}

Use Node.js 24 or later:

```sh
npm install okx-api
```

Save the [complete program](#complete-program) as `okx-trading-bot.mts`.

```sh
node okx-trading-bot.mts preview --instruments BTC-USDT,ETH-USDT-SWAP --short
node okx-trading-bot.mts preview --demo --instruments BTC-USDT-SWAP --rule breakout
```

The preview prints the latest closed candle, the calculated indicators and the order the bot would send if it had no position. Add `--demo` to read OKX demo market data. Previewing does not require API credentials.

| Rule | Open a position | Close a position |
| --- | --- | --- |
| `sma` (default) | Buy when the fast simple moving average is above the slow one; short when it is below and `--short` is set | When the averages cross |
| `rsi` | Buy when RSI is below 30; short when RSI is above 70 and `--short` is set | When RSI returns to 50 |
| `breakout` | Buy when the close exceeds the previous period's high; short when it falls below the previous low and `--short` is set | When the close returns to the midpoint of the previous channel |

Spot instruments only open long positions. `--short` applies to perpetual swaps.

```sh
node okx-trading-bot.mts preview --instruments SOL-USDT --interval 15m --rule sma --fast 5 --slow 20
node okx-trading-bot.mts preview --instruments BTC-USDT-SWAP --rule rsi --rsi-period 14 --short
```

Supported intervals are `1m`, `5m`, `15m`, `1h` and `4h`. The default moving averages use 9 and 21 candles. For `breakout`, `--slow` sets the number of previous candles used for the channel.

## Calculate OKX order sizes for Spot and swaps {#orders}

<<< @/../examples/okx-trading-bot.ts#orders

`--value` is the USDT value of a new position and defaults to 100. For Spot, the order size is in the base currency. For a perpetual swap, `loadMarket()` reads `ctVal` and `ctMult` to convert that value into contracts. Prices are rounded to `tickSz` and quantities to `lotSz`; an order below `minSz` is skipped.

Every order is an immediate-or-cancel (`ioc`) limit order. The limit is the current ask plus `--slippage` for a buy, or the current bid minus `--slippage` for a sell. The default allowance is 0.2%. Any part that cannot fill immediately is cancelled by OKX.

## Backtest the OKX trading bot {#backtest}

```sh
node okx-trading-bot.mts backtest --instruments BTC-USDT,ETH-USDT-SWAP --interval 15m --candles 500 --short --cost-bps 10 --out okx-backtest.json
```

The program downloads closed candles in pages with `getCandles()` and `getHistoricCandles()`, and stops if candles are missing. Each instrument is backtested separately. A signal calculated from a closed candle is applied at the next candle's opening price.

Within a candle, the backtest checks the stop-loss and take-profit levels. If both were reached in the same candle, it uses the stop-loss. At the end, it closes any remaining position. The simulation includes `--slippage` and `--cost-bps` (default 10 basis points per fill), and excludes funding payments on swaps. The printed summary omits individual trades; `--out` saves them as JSON.

## Paper trade OKX Spot and perpetual swaps {#paper}

```sh
node okx-trading-bot.mts paper --instruments BTC-USDT,ETH-USDT --every 10 --state okx-paper.json
node okx-trading-bot.mts status --state okx-paper.json
```

On its first run, the bot acts on the current signal. Afterwards, it processes each new closed candle once. It polls every `--every` seconds, with a default of 10, and stops after `--minutes`, with a default of 60. Use `--once` to process one check, for example from a scheduled job.

The paper account starts with no positions and records simulated cash flows; it does not limit the total cash used across instruments. Rerun the same command to resume. The saved settings are reused; to change them, use a new state file.

## Run the OKX trading bot in demo trading {#demo}

Create a separate API key for [OKX demo trading](/guides/testing-environments). Enable read and trade permissions, leave withdrawals disabled, and apply a strict IP whitelist containing only the addresses of your server.

Save the demo credentials in `.env` and add `.env` to `.gitignore`:

```dotenv
OKX_DEMO_API_KEY=your-demo-api-key
OKX_DEMO_API_SECRET=your-demo-api-secret
OKX_DEMO_API_PASSPHRASE=your-demo-passphrase
```

```sh
node --env-file=.env okx-trading-bot.mts trade --demo --instruments BTC-USDT,ETH-USDT-SWAP --short --value 100
node --env-file=.env okx-trading-bot.mts trade --demo --execute --instruments BTC-USDT,ETH-USDT-SWAP --short --value 100 --state okx-demo.json
```

Without `--execute`, `trade` only previews orders. Before sending an order, the bot checks the available balance and any existing orders. For opening orders, including swap orders, the available USDT balance must cover the full order value. Spot orders use `cash` mode. Swaps use cross margin and require the account to be in net position mode; closing a swap uses `reduceOnly`. The bot keeps the leverage already configured on the account. Use a separate subaccount or otherwise leave the selected instruments to this bot.

## Close OKX positions and limit losses {#exits}

The default stop-loss is 2% and the default take-profit is 4%. Change them with `--stop-percent` and `--take-percent`, or set `--take-percent 0` to disable take-profit. Between polls, a WebSocket ticker update triggers an immediate check when its last traded price crosses either level. These exits run in the Node.js process, so they are not monitored while it is stopped.

After a stop-loss or take-profit exit, the bot waits for a change in the signal before opening another position in that instrument. If the next signal reverses the position, the bot closes the existing position first and opens the opposite one only after the close has completed.

`--max-loss` defaults to 50 USDT. The bot adds up its recorded cash flows and the value of open positions across all selected instruments. When that result reaches the loss limit, it closes the positions and stops opening new ones. This halted state is saved. Set `--max-loss 0` to disable the limit.

```sh
node --env-file=.env okx-trading-bot.mts status --demo --state okx-demo.json
node --env-file=.env okx-trading-bot.mts close --demo --execute --instruments BTC-USDT,ETH-USDT-SWAP --short --state okx-demo.json
```

Stopping the process leaves its positions open. Running the closing command sends immediate-or-cancel orders to close them. If a Spot remainder is smaller than the minimum order size, the bot prints it as dust and leaves it in the account.

## Send live OKX trading bot orders {#live}

For a live account, set `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE` to a different key, with the same minimum permissions and strict IP whitelist described above. Store the key on your server.

```sh
node --env-file=.env okx-trading-bot.mts trade --live --execute --instruments BTC-USDT --value 100 --stop-percent 2 --max-loss 20 --state okx-live.json
```

If your account uses a different OKX API domain, set `OKX_MARKET` as described in [OKX SDK configuration](/guides/configuration). Live runs record the trading costs reported by OKX. If OKX deducts a Spot purchase cost from the purchased currency, the bot subtracts that quantity from its recorded position.

## Recover an interrupted OKX order {#recovery}

The bot saves a client order ID to its state file before submitting each order. If the response is lost, restarting with the same state file queries that ID and records any fill without resending the order. A confirmed rejection clears the pending order and stops the bot.

If the order cannot be found, check the client order ID in OKX before editing the state file. Order history on OKX is retained for a limited period, so resolve interrupted orders soon after the interruption. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file.

## OKX trading bot questions {#faq}

### Does OKX have an API for trading bots?

Yes. OKX provides REST and WebSocket APIs for market data, orders and account information. This bot uses the `okx-api` SDK to read candles and tickers and to send Spot and perpetual swap orders.

### Can I test an OKX trading bot without real money?

Yes. Backtesting and paper trading use public market data without credentials. For orders on OKX's simulated trading system, use demo credentials with `trade --demo --execute`.

### Can this OKX trading bot short the market?

It can open short positions on linear USDT perpetual swaps when you add `--short`. On Spot instruments it only buys and sells the currency it bought.

### Does the OKX trading bot close positions when it stops?

No. Stopping the process preserves open positions in the state file. Use the `close` command to close demo or live positions.

## Related OKX trading guides {#related}

- [OKX Spot API](/guides/okx-spot-api)
- [OKX Futures API](https://docs.siebly.com/okx/guides/okx-futures-api.html)
- [OKX API rate limits and errors](/guides/errors)
- [Hyperliquid market making bot](https://docs.siebly.com/hyperliquid/guides/hyperliquid-market-making-bot.html)
- [OKX SDK on Siebly.com](https://siebly.com/sdk/okx/)

## Complete OKX trading bot program {#complete-program}

<<< @/../examples/okx-trading-bot.ts
