---
title: "Hyperliquid Telegram bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid Telegram bot with @siebly/hyperliquid-api. Look up prices, order books and public wallets, and receive persistent WebSocket price alerts in Telegram."
---

# Hyperliquid Telegram bot in TypeScript and Node.js

This Telegram bot uses the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/). Send it a command to get a Hyperliquid price, order book, wallet balance or list of open orders. It can also save price alerts and send a Telegram message when the Hyperliquid WebSocket reports a matching price.

The bot only reads Hyperliquid data. It needs a Telegram bot token, but no Hyperliquid API key or private key.

## Try the Hyperliquid bot commands locally {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-telegram-bot.mts`. Local mode prints the same reply that Telegram would receive:

```sh
node hyperliquid-telegram-bot.mts --local /price BTC
node hyperliquid-telegram-bot.mts --local /price HYPE/USDC
node hyperliquid-telegram-bot.mts --local /price xyz:AAPL
node hyperliquid-telegram-bot.mts --local --testnet /book BTC
```

`BTC` refers to the perpetual on Hyperliquid's main DEX. Use `HYPE/USDC` for a Spot pair and prefix HIP-3 markets with their DEX, as in `xyz:AAPL`. Add `--testnet` before or after the command to read Hyperliquid Testnet.

## Create a Telegram bot and find your chat ID {#connect}

1. Open a chat with [@BotFather](https://core.telegram.org/bots#how-do-i-create-a-bot) in Telegram and send `/newbot`. Copy the token it gives you.
2. Send `/start` to your new bot. To use a group, add the bot to the group and send a command there.
3. Create a file named `.env` in the same directory:

```sh
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
```

Find the numeric chat ID:

```sh
node --env-file=.env hyperliquid-telegram-bot.mts --discover
```

Discovery lists the chats found in pending Telegram updates without confirming those updates. Add the chosen IDs to `.env`. Group chat IDs are usually negative.

```sh
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_ALLOWED_CHAT_IDS=123456789,-1001234567890
```

Start the bot:

```sh
node --env-file=.env hyperliquid-telegram-bot.mts
```

The bot ignores commands from every chat that is not listed. Everyone in an allowed group can use the same commands, so choose a private chat if you do not want to share the wallets you look up.

Keep `.env` out of version control. Telegram bot tokens do not support IP restrictions, so apply a strict IP whitelist to access to the server and its secrets, and disable any Telegram bot permissions you do not need. If the token leaks, revoke it with BotFather. To add trading later, use a separate [Hyperliquid API wallet](/guides/api-key) with minimum permissions and strict IP restrictions on the server that stores it.

## Hyperliquid Telegram commands {#commands}

| Command | Reply |
| --- | --- |
| `/price BTC` | Mid price, mark price, change from the previous day's price, 24-hour traded value, hourly funding and open interest |
| `/book HYPE/USDC` | Five best ask and bid levels with prices and sizes |
| `/markets` | Ten perpetual markets ranked by 24-hour traded value; `/markets xyz` reads a HIP-3 DEX |
| `/wallet 0x...` | Perpetual account value, positions and Spot balances for a public address |
| `/orders 0x...` | Open orders, including Spot orders on the main DEX |
| `/fills 0x...` | Ten most recent fills |
| `/alert BTC above 100000` | Creates a one-time price alert |
| `/alerts` | Lists active alerts for the current chat |
| `/cancel 3` | Cancels alert 3 |
| `/help` | Shows the command list |

For HIP-3 positions or orders, append the DEX name, for example `/wallet 0x... xyz`. Replace `0x...` with the full public account address. The bot reads the default perpetual DEX when you omit this argument.

Spot replies include prices and traded value without funding or open interest. Negative position sizes are short positions. In a group, Telegram may append the bot's username to a command, such as `/price@YourBot BTC`; the bot accepts its own username and ignores commands addressed to other bots.

## Save Hyperliquid price alerts {#alerts}

```text
/alert BTC above 100000
/alert ETH below 2000
/alert xyz:AAPL below 300
```

Each alert triggers once. Above and below conditions include the threshold itself. If the current price already meets the condition, the bot sends the alert immediately after confirming that it created it.

The bot subscribes to `allMids` for the main DEX, which also includes Spot prices, and opens additional subscriptions for HIP-3 DEXs when needed. Every 60 seconds it also checks active alerts through REST, which covers reconnect gaps and retries failed Telegram deliveries.

Alerts are stored in `hyperliquid-telegram-mainnet.json`, or `hyperliquid-telegram-testnet.json` on Testnet. Set `HYPERLIQUID_TELEGRAM_STATE` to choose another path. Each chat can have up to 20 active alerts. Run only one process per state file. The `/cancel` command removes a saved alert; it does not cancel an exchange order.

## Long polling and shutdown {#polling}

The program calls Telegram's `getUpdates` with a 25-second timeout and confirms each update on the following request. It does not need a public web server. Use a dedicated Telegram bot: Telegram does not allow `getUpdates` while a webhook is configured, and running two polling processes for the same bot causes conflicts.

Telegram has a 4,096-character limit for message text. The bot sends plain text and splits longer replies into smaller messages. When Telegram returns HTTP 429, the bot waits for the time Telegram specifies and retries up to twice. Commands older than ten minutes are skipped, for example after the process has been offline.

Press Ctrl+C or send SIGTERM to stop. An alert already delivered to Telegram is removed from the state file; if the process stops between delivery and saving, that alert can be sent again.

## Hyperliquid Telegram bot questions {#faq}

### Does the Hyperliquid Telegram bot need a private key?

No. This bot reads public market and wallet data only. None of its commands places orders, signs messages or transfers funds.

### Why does the Telegram bot not reply?

Check that the chat ID is in `TELEGRAM_ALLOWED_CHAT_IDS` and that only one instance of the bot is running. Run the same command with `--local` to check the Hyperliquid request independently of Telegram. If startup reports a webhook, use another Telegram bot or remove the existing webhook if you no longer need it.

### Which host should run the bot?

Any host that runs Node.js 24 or later, can make outbound HTTPS and WebSocket connections, and can keep the alert state file on persistent storage. See [Hyperliquid API SDK in production](/guides/production) for connection recovery.

## Complete Hyperliquid Telegram bot program {#complete-program}

<<< @/../examples/hyperliquid-telegram-bot.ts

## Related Hyperliquid bot guides {#next-steps}

- [Build a crypto Discord bot for 10 exchanges](/guides/crypto-discord-bot)
- [Build a crypto Telegram bot for 10 exchanges](/guides/crypto-telegram-bot)
- [Read Hyperliquid prices](/guides/hyperliquid-price-api)
- [Read a Hyperliquid wallet](/guides/hyperliquid-wallet-api)
- [Build a Hyperliquid trading bot](/guides/trading-bot)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)

To send Hyperliquid events to your own HTTP service instead, see [Hyperliquid webhooks](/guides/hyperliquid-webhooks).
