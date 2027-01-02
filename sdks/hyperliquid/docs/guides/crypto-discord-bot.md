---
title: "Crypto Discord bot in TypeScript for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto Discord bot in TypeScript and Node.js. Add price and comparison slash commands and send price digests and alerts to Discord webhooks from Hyperliquid, Binance, Bybit, OKX and six other exchanges."
---

# Crypto Discord bot in TypeScript for 10 exchanges

Use the [Siebly](https://siebly.io/) TypeScript SDKs to add crypto prices to a Discord server. The [complete program](#complete-program) handles the `/crypto` and `/compare` slash commands, posts price digests to a Discord channel webhook, and watches a JSON file of price alerts. Exchange requests are public and need no exchange API keys.

Hyperliquid prices are perpetual mid prices quoted in USDC, with the mark price used when no mid price exists. Coinbase and Kraken return Spot prices in USD. Binance, Bybit, OKX, Bitget, KuCoin, Gate.io and HTX return Spot prices in USDT.

## Install and preview crypto prices {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-discord-bot.mts`. Preview the output before connecting Discord:

```sh
node crypto-discord-bot.mts prices --assets BTC,ETH
node crypto-discord-bot.mts prices --assets SOL --exchanges hyperliquid,binance,bybit,okx
```

Each request accepts up to five assets. The program queries the selected exchanges in parallel and reuses each exchange's response for ten seconds. If an exchange fails or does not list an asset, the reply still includes the remaining exchanges.

| Exchange | SDK | SDK call |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `getPerpAssetContexts()` |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `get24hrChangeStatistics()` |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `getTickers()` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `getTickers()` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `getSpotTicker()` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `getTickers()` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `getSpotTicker()` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `getPublicProducts()` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `getTicker()` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `get24hMarketSummary()` |

## Send a crypto price digest to a Discord webhook {#digest}

In your Discord channel settings, open **Integrations**, create a webhook and copy its URL. Save the URL in a `.env` file:

```sh
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN
```

Post a digest:

```sh
node --env-file=.env crypto-discord-bot.mts digest --assets BTC,ETH --exchanges all
```

You can schedule this command with cron or another job scheduler to post regular digests. Discord limits a message to 2,000 characters, and the program splits longer digests across messages. Every message disables mentions. The program uses `wait=true` to receive confirmation that Discord saved the message, and retries HTTP 429 responses up to twice after the delay Discord returns.

## Watch 10 exchanges and alert Discord {#alerts}

Create `alerts.json`:

```json
[
  { "id": "hl-btc-high", "exchange": "hyperliquid", "asset": "BTC", "above": 100000 },
  { "id": "binance-eth-low", "exchange": "binance", "asset": "ETH", "below": 2000 },
  { "id": "bybit-sol-high", "exchange": "bybit", "asset": "SOL", "above": 300 }
]
```

Start the monitor:

```sh
node --env-file=.env crypto-discord-bot.mts watch --file alerts.json --interval 60
```

The interval is in seconds and must be at least 15. A file can contain up to 50 rules covering up to five different assets. Each rule needs a unique `id`, an exchange identifier from the command-line list (`hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` or `htx`), an asset, and either `above` or `below`.

Each rule sends one notification when its condition is met, including when it is already met on the first check. The program records delivered rules in `alerts.json.state.json`, so restarting does not repeat them. Editing a rule makes it eligible to trigger again. Failed deliveries remain pending for the next check. Add `--once` to perform a single check.

Restart the monitor after changing `alerts.json`, and run only one monitor for each file.

## Add crypto slash commands to Discord {#slash-commands}

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications). Copy its **Application ID** and **Public Key** from the general information page.
2. Create or open the application's bot and copy its bot token.
3. Install the application on your server using an OAuth2 URL with the `bot` and `applications.commands` scopes.
4. Enable Developer Mode in Discord and copy your server ID.
5. Add these values to `.env`:

```sh
DISCORD_APPLICATION_ID=111111111111111111
DISCORD_PUBLIC_KEY=your_64_character_public_key
DISCORD_BOT_TOKEN=your_discord_bot_token
DISCORD_GUILD_ID=222222222222222222
DISCORD_ALLOWED_GUILD_IDS=222222222222222222
```

Register the commands in that server and start the HTTP server:

```sh
node --env-file=.env crypto-discord-bot.mts register
node --env-file=.env crypto-discord-bot.mts serve
```

Registration replaces the application's existing commands in the selected server. The bot token is only needed for registration; remove it from `.env` afterwards if you do not plan to register commands again.

Discord sends slash commands to a public HTTPS endpoint. Expose port 8787 through an HTTPS reverse proxy or development tunnel, then set the application's **Interactions Endpoint URL** to the public URL ending in `/discord/interactions`. The server listens on `127.0.0.1` by default. Set `HOST` if your proxy or container needs another listening address, and set `PORT` to change the port.

Discord verifies the endpoint by sending a signed ping. The program checks every request's Ed25519 signature against the raw request body and rejects requests with timestamps more than five minutes old. It also restricts commands to the server IDs in `DISCORD_ALLOWED_GUILD_IDS`.

Discord requires an initial response within three seconds. The server immediately acknowledges each command and then fills in the reply after reading the exchanges.

| Slash command | Result |
| --- | --- |
| `/crypto assets:BTC,ETH` | Hyperliquid prices for BTC and ETH |
| `/crypto assets:BTC exchange:kraken` | Kraken's BTC price |
| `/compare asset:BTC` | BTC prices from all 10 exchanges |

Run `serve` and `watch` as separate processes if you want both slash commands and alerts.

## Protect Discord tokens and webhook URLs {#security}

Treat the bot token and webhook URL as secrets. Keep `.env` out of version control, apply a strict IP whitelist to access to the server and its secrets, and register commands only on the servers that need them. Delete and recreate a webhook if its URL is exposed. If you extend this bot to read private exchange accounts or place orders, use exchange API keys with minimum permissions and strict IP whitelists.

## Crypto Discord bot questions {#faq}

### Do I need discord.js to build a crypto Discord bot?

No. This program uses Node.js to verify Discord interaction requests and Node's built-in `fetch` to send messages. The only installed dependencies are the exchange SDKs.

### Can I post crypto prices to Discord without creating a Discord bot?

Yes. The `digest` and `watch` commands need only a channel webhook URL.

### Why are some prices different between exchanges?

Hyperliquid uses perpetual markets, while the other adapters read Spot markets. Some exchanges quote in USD and others in USDT or USDC. Kraken's Spot ticker does not provide a rolling 24-hour percentage change, so the program leaves that value out.

## Complete crypto Discord bot program {#complete-program}

<<< @/../examples/crypto-discord-bot.ts

## Related crypto Discord and price guides {#next-steps}

- [Build a Hyperliquid Telegram bot](/guides/hyperliquid-telegram-bot)
- [Crypto price API for 10 exchanges](/guides/crypto-price-api)
- [Stream crypto prices over WebSocket](/guides/crypto-websocket-api)
- [Connect TradingView webhooks to crypto exchanges](/guides/tradingview-webhook)
- [Compare Siebly SDKs](https://siebly.com/)
