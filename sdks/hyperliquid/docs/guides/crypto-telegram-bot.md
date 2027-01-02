---
title: "Crypto Telegram bot in TypeScript: prices, alerts and digests from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto Telegram bot with TypeScript and Node.js. Get prices from 10 exchanges, save watchlists, receive price alerts and schedule Telegram market digests."
faq:
  - q: "How do I build a crypto Telegram bot in TypeScript?"
    a: "Create a bot with Telegram's BotFather, install the Siebly SDKs and run the program on Node.js. The bot uses long polling, so it does not need a public web server."
  - q: "Does a crypto price Telegram bot need exchange API keys?"
    a: "This bot reads public market data and public Hyperliquid wallet information. You only need a Telegram bot token and the IDs of the chats allowed to use it."
  - q: "Can a Telegram bot send crypto price alerts?"
    a: "Yes. Use /alert BTC above 100000 binance for a threshold alert, or /alert ETH move 5 to monitor a 5% change in either direction from the price when the alert was created. The bot checks alerts every 30 seconds by default."
  - q: "Can I use the crypto Telegram bot in a group?"
    a: "Yes. Add the bot to the group, send a command to it, find the group's numeric ID with --discover and add that ID to TELEGRAM_ALLOWED_CHAT_IDS. Everyone in an allowed group shares its watchlist and alerts."
---

# Crypto Telegram bot in TypeScript and Node.js {#crypto-telegram-bot}

Send `/price BTC` to this Telegram bot to receive Bitcoin prices from 10 exchanges in one message. The same bot keeps a watchlist for each chat, sends price alerts and delivers scheduled digests. It uses the [Siebly SDKs](https://siebly.io/) to read public exchange data and does not place orders.

## Install the crypto Telegram bot SDKs {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-telegram-bot
cd crypto-telegram-bot
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-telegram-bot.mts`.

| Exchange | SDK | Market returned by `/price` |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Perpetual, USDC |
| Binance | `binance` | Spot, USDT |
| Bybit | `bybit-api` | Spot, USDT |
| OKX | `okx-api` | Spot, USDT |
| Bitget | `bitget-api` | Spot, USDT |
| KuCoin | `kucoin-api` | Spot, USDT |
| Gate.io | `gateio-api` | Spot, USDT |
| Coinbase | `coinbase-api` | Spot, USD |
| Kraken | `@siebly/kraken-api` | Spot, USD |
| HTX | `@siebly/htx-api` | Spot, USDT |

## Try the Telegram commands without a bot token {#local}

```sh
node crypto-telegram-bot.mts --local /price BTC
node crypto-telegram-bot.mts --local /book ETH binance
node crypto-telegram-bot.mts --local /convert 2 ETH coinbase
node crypto-telegram-bot.mts --local /ratio ETH BTC okx
node crypto-telegram-bot.mts --local /history BTC kraken 7
```

Local mode prints the reply in your terminal. It stores watchlists and alerts in `crypto-telegram-local.json`; set `CRYPTO_TELEGRAM_LOCAL_STATE` to use another file. Run `node crypto-telegram-bot.mts --local /check` to check saved local alerts and digests.

Prices are the midpoint between the best bid and best ask. The spread is shown in basis points: one basis point is 0.01%. If an exchange does not list an asset or its request fails, the other exchanges still appear in the reply, and the program logs the error. USD, USDT and USDC prices are displayed in their original currencies without converting between them.

## Connect the bot to Telegram {#connect}

1. Send `/newbot` to [@BotFather](https://core.telegram.org/bots#how-do-i-create-a-bot) in Telegram and copy the bot token.
2. Open your new bot and send `/start`. For a group, add the bot and send `/start@YourBot`, replacing `YourBot` with its username.
3. Save the token in a `.env` file:

```sh
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
```

4. Find your chat ID:

```sh
node --env-file=.env crypto-telegram-bot.mts --discover
```

Discovery prints the IDs from pending updates and leaves those updates available to the next request. Add the allowed IDs to `.env` and start the bot:

```sh
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_ALLOWED_CHAT_IDS=123456789,-1001234567890
CRYPTO_TELEGRAM_INTERVAL_SECONDS=30
```

```sh
echo .env >> .gitignore
echo 'crypto-telegram*.json*' >> .gitignore
chmod 600 .env
node --env-file=.env crypto-telegram-bot.mts
```

The bot refuses to start without an allowed chat and ignores messages and button presses from other chats. Each allowed chat can send 20 commands per minute. Members of an allowed group share that group's watchlist, digests and alerts. In forum groups, alerts and digests reply to the topic where they were created.

Telegram bot tokens cannot be restricted to an IP address. Keep the token on the server, restrict access to the server with a strict IP whitelist and revoke a leaked token through BotFather. If you later add private exchange data or trading, use strict IP whitelists on exchange API keys where supported and grant only the minimum permissions required.

## Read crypto prices, history and Hyperliquid data {#commands}

| Command | Reply |
| --- | --- |
| `/price BTC [exchange]` | Current midpoint and spread from all exchanges, or from one exchange |
| `/book BTC [exchange]` | Five best bids and asks |
| `/convert 2 ETH [exchange]` | Estimated value at the current midpoint |
| `/ratio ETH BTC [exchange]` | Ratio between two assets on the same exchange |
| `/history BTC [exchange] [days]` | One to 14 completed daily candles, three by default |
| `/perp HYPE` | Hyperliquid mark price, hourly funding, open interest and 24-hour traded value |
| `/wallet <public address>` | Hyperliquid default perpetual account, positions and Spot balances |
| `/exchanges` | Exchange names accepted by the commands |
| `/help` | Command list |

Use exchange names such as `hyperliquid`, `binance`, `gateio` or `kraken`. `/price` reads all exchanges when you omit the name; the other commands default to Hyperliquid. Price replies include buttons to refresh the price, open the order book or add the asset to the watchlist. If the price reply covers all exchanges, the order book and watchlist buttons use Hyperliquid.

Historical candles use UTC days and exclude the current day. HTX history comes from linear perpetual contracts: the bot combines six four-hour candles into each daily candle and omits incomplete days. Send `/history BTC 7` to get seven days from Hyperliquid.

The `/wallet` command needs only a public address. Do not send a private key or seed phrase to the bot. For [Hyperliquid Spot and HIP-3 markets](/guides/hyperliquid-telegram-bot), use the dedicated Hyperliquid Telegram bot.

## Save a crypto watchlist and schedule Telegram digests {#watchlist}

```text
/watch BTC binance
/watch ETH hyperliquid
/watch SOL coinbase
/watchlist
/subscribe 24
```

Each chat can save up to 10 exchange and asset combinations. `/subscribe` accepts a whole number of hours from 1 to 168. The first digest arrives after that interval, and each subsequent digest is scheduled from the time the previous one was delivered. Use `/digest` to receive one immediately and `/unsubscribe` to stop scheduled messages.

Remove an entry with `/unwatch BTC binance`. Removing the last entry also disables scheduled digests.

## Send crypto price alerts to Telegram {#alerts}

```text
/alert BTC above 100000 binance
/alert ETH below 1500 coinbase
/alert HYPE move 5
/alerts
/cancel 3
```

An `above` alert triggers when the midpoint is greater than or equal to the threshold; `below` includes prices equal to the threshold. A `move` alert triggers after a change of the specified percentage in either direction, measured from the midpoint saved when you created the alert.

The bot checks alerts at startup and every 30 seconds afterwards. Change this interval with `CRYPTO_TELEGRAM_INTERVAL_SECONDS`, from 10 to 3600. Checks run one at a time, so a slow check delays the next one. Alerts are sent once and then removed. Each chat can have 20 active alerts, and untriggered alerts expire after 30 days. `/cancel` removes a Telegram alert only.

## Keep Telegram watchlists and alerts after a restart {#storage}

The program saves watchlists, digest schedules, alerts and the Telegram update offset in `crypto-telegram-<bot ID>.json`, where `<bot ID>` is the numeric ID of your Telegram bot. Set `CRYPTO_TELEGRAM_STATE` to choose a file on persistent storage. The directory must already exist. The program writes a temporary file with permissions `600` and renames it to replace the previous state.

Run one process per bot and state file. If you remove a chat from the allowed list, its saved data remains on disk, but the bot stops sending messages to that chat until you add it again.

This program uses [Telegram long polling](https://core.telegram.org/bots/api#getupdates). It needs outbound HTTPS access and no inbound web server. If the bot already has a webhook, the program stops at startup rather than deleting the webhook. Telegram error 409 usually means another process is polling the same bot; stop the other process before restarting.

If Telegram returns HTTP 429, the bot waits for the time Telegram specifies and retries up to twice. Other failed alert deliveries are retried at the next check, and failed digests are retried after five minutes. An HTTP 403 means the bot cannot message that chat, for example because a user blocked it. The bot then deletes that chat's alerts and disables its digest, while keeping its watchlist.

Telegram and the local state file cannot confirm a delivery in a single transaction. If the process stops after Telegram receives a message but before the state is saved, that alert or digest can be sent again. Commands older than ten minutes are ignored when the bot processes updates after downtime. Press Ctrl+C to stop the bot.

## Import crypto prices and daily candles {#import}

```ts
import { cryptoQuote, dailyCandles } from './crypto-telegram-bot.mts';

const quote = await cryptoQuote('hyperliquid', 'BTC');
console.log(quote.mid, quote.quote);

const candles = await dailyCandles('kraken', 'ETH', 7);
console.table(candles);
```

Importing the module does not start Telegram polling. Order books are cached for five seconds, and alerts for the same exchange and asset share a price request.

## Crypto Telegram bot questions {#faq}

### How do I build a crypto Telegram bot in TypeScript?

Create a bot with Telegram's BotFather, install the Siebly SDKs and run the program on Node.js. The bot uses long polling, so it does not need a public web server.

### Does a crypto price Telegram bot need exchange API keys?

This bot reads public market data and public Hyperliquid wallet information. You only need a Telegram bot token and the IDs of the chats allowed to use it.

### Can a Telegram bot send crypto price alerts?

Yes. Use /alert BTC above 100000 binance for a threshold alert, or /alert ETH move 5 to monitor a 5% change in either direction from the price when the alert was created. The bot checks alerts every 30 seconds by default.

### Can I use the crypto Telegram bot in a group?

Yes. Add the bot to the group, send a command to it, find the group's numeric ID with --discover and add that ID to TELEGRAM_ALLOWED_CHAT_IDS. Everyone in an allowed group shares its watchlist and alerts.

## Complete crypto Telegram bot program {#complete-program}

<<< @/../examples/crypto-telegram-bot.ts

## Related crypto bot guides {#related}

- [Hyperliquid Telegram bot](/guides/hyperliquid-telegram-bot): Hyperliquid Spot, perpetual and HIP-3 data with WebSocket alerts.
- [Crypto Discord bot](/guides/crypto-discord-bot): crypto prices and alerts in Discord.
- [Crypto price alerts API](/guides/crypto-price-alerts-api): monitor prices from 10 exchanges.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): REST and WebSocket clients.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
