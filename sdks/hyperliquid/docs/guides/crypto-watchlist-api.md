---
title: "Crypto Watchlist API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto watchlist API in TypeScript and Node.js. Save and organise assets, track price changes across Hyperliquid, Binance and eight other exchanges, set price targets and serve a local dashboard."
faq:
  - q: "How do I build a crypto watchlist in TypeScript?"
    a: "Create named lists, save the assets you want to follow, and request current prices from the Siebly SDKs whenever you open a list. The program in this guide saves your lists to a JSON file and tracks each asset's change since you added it."
  - q: "Can I use the crypto watchlist API without API keys?"
    a: "Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."
  - q: "What is the difference between a crypto watchlist and a crypto portfolio?"
    a: "A watchlist follows selected assets and their price changes, whether or not you own them. A portfolio records quantities and calculates the value of your holdings."
  - q: "What happens if an exchange does not return a price?"
    a: "A composite price uses the remaining exchanges and reports the missing data. If you selected a single exchange and it fails, the asset stays in the watchlist and is marked as missing."
  - q: "Does the crypto watchlist place orders when a price target is reached?"
    a: "No. Targets only mark assets in the output. The program does not place orders or send external notifications."
---

# Crypto watchlist API in TypeScript for 10 exchanges {#crypto-watchlist-api}

A **crypto watchlist API** stores a selection of cryptocurrencies and returns their current market data. This guide builds one with [Siebly SDKs](https://siebly.io/), TypeScript and Node.js. You can keep several named lists, add notes and tags, compare prices since each asset was added, and mark assets that reach your upper or lower price targets.

## Crypto watchlist data from 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `--source` | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | BTC perpetual | USDC |
| Binance | `binance` | `binance` | BTCUSDT Spot | USDT |
| Bybit | `bybit-api` | `bybit` | BTCUSDT Spot | USDT |
| OKX | `okx-api` | `okx` | BTC-USDT Spot | USDT |
| Bitget | `bitget-api` | `bitget` | BTCUSDT Spot | USDT |
| KuCoin | `kucoin-api` | `kucoin` | BTC-USDT Spot | USDT |
| Gate.io | `gateio-api` | `gateio` | BTC_USDT Spot | USDT |
| Coinbase | `coinbase-api` | `coinbase` | BTC-USD Spot | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | XXBTZUSD Spot | USD |
| HTX | `@siebly/htx-api` | `htx` | btcusdt Spot | USDT |

By default, each asset uses a composite price, the median of the prices returned by all available exchanges. Set a single exchange as the source to follow only that market. Hyperliquid uses the perpetual midpoint, or the mark price if there is no midpoint. The other exchanges use the last traded Spot price.

The program does not convert between USD, USDC and USDT. The JSON response lists the market and quote currency for every exchange price.

## Install and create a crypto watchlist {#install}

Use Node.js 24 or later and install the SDKs:

```sh
mkdir crypto-watchlist
cd crypto-watchlist
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-watchlist-api.mts` and run:

```sh
node crypto-watchlist-api.mts create --list main
node crypto-watchlist-api.mts add --list main --assets BTC,ETH,SOL --tags major
node crypto-watchlist-api.mts show --list main
```

The lists are saved in `watchlist.json` in the current directory. Use `--file` to choose another file. Omit `--list` to use the list named `main`.

When you add an asset, the program saves the current price from every exchange that returns one. It requests all 10 exchanges at this point so that you can switch the asset to another exchange later and still compare it with the original price. If an asset has no price from its selected source, the whole `add` command fails and saves nothing.

## Organise multiple crypto watchlists {#organise}

```sh
node crypto-watchlist-api.mts create --list hyperliquid
node crypto-watchlist-api.mts add --list hyperliquid --assets BTC,ETH,HYPE --source hyperliquid
node crypto-watchlist-api.mts lists
node crypto-watchlist-api.mts edit --list main --assets BTC --note "Compare weekly trading volume" --tags major,bitcoin
node crypto-watchlist-api.mts edit --list main --assets ETH --source coinbase
node crypto-watchlist-api.mts remove --list main --assets SOL
```

Each file holds up to 50 lists, and each list holds up to 100 assets. You can add or change up to 20 assets in one command. Clear a note with `--note ""` and clear tags with `--tags ""`. To switch back to the median price, use `--source composite`.

Delete a complete list only when you no longer need it:

```sh
node crypto-watchlist-api.mts delete --list hyperliquid --confirm
```

## Track crypto price changes since adding an asset {#changes}

```sh
node crypto-watchlist-api.mts show --list main --sort since
node crypto-watchlist-api.mts show --list main --tag major --sort change --format json
node crypto-watchlist-api.mts reset --list main --assets BTC,ETH
```

For each exchange, the program compares the current price with the price saved from that same exchange when the asset was added. The composite change is the median of those per-exchange changes. If an exchange had no initial price or returns no current price, it is left out of this calculation.

The 24-hour change is also a median across the exchanges with available data. Kraken Spot is not included in that median because its Spot ticker opening price refers to the start of the current UTC day.

The JSON response includes:

| Field | Meaning |
| --- | --- |
| `price` | Current price from the selected exchange, or the median across exchanges |
| `baselinePrice` | Median of the selected baseline prices |
| `changeSinceAddedPercent` | Percentage change compared with the saved baseline |
| `change24hPercent` | Latest 24-hour percentage change |
| `dispersionPercent` | Difference between the highest and lowest returned prices, divided by the median, as a percentage |
| `quoteVolume24h` | Sum of available 24-hour quote volumes, combining Spot and Hyperliquid perpetual volume |
| `state` | `watching`, `above`, `below` or `missing` |
| `exchanges` | Individual exchange prices used for the asset |

Sort values are `order`, `asset`, `change`, `since` and `volume`. The numeric sorts put the highest values first and missing values last. The `reset` command replaces the baseline with current prices and sets a new start time.

## Monitor crypto watchlist price targets {#targets}

```sh
node crypto-watchlist-api.mts edit --list main --assets BTC --above 120000 --below 50000
node crypto-watchlist-api.mts watch --list main --interval 60
node crypto-watchlist-api.mts watch --list main --interval 10 --rounds 3 --format json
```

Replace the example prices with your own targets. An upper target is reached when the price is equal to or above `--above`; a lower target is reached when the price is equal to or below `--below`.

The `watch` command reads the saved file before every refresh, so changes made in another terminal appear on the next round. The interval is at least 10 seconds and is measured from the end of one refresh to the start of the next. It reports a target when the asset first appears at that target and again if the asset returns to it after another state. JSON watch output contains one object per line, with newly reached targets in `newTargets`.

Remove both targets with:

```sh
node crypto-watchlist-api.mts edit --list main --assets BTC --clear-targets
```

For signed webhook notifications, see the [crypto price alerts API](/guides/crypto-price-alerts-api).

## Export and import crypto watchlists {#export}

```sh
node crypto-watchlist-api.mts export --out watchlists-backup.json
node crypto-watchlist-api.mts export --list hyperliquid --out hyperliquid-watchlist.json
node crypto-watchlist-api.mts import --file restored-watchlists.json --input watchlists-backup.json
node crypto-watchlist-api.mts export --list main --format csv --tag major --out main.csv
```

JSON exports preserve notes, tags, targets and baseline prices without requesting new market data. Imports add lists to the destination file or create a new file. If any imported list name already exists, or the networks differ, the import saves nothing.

CSV exports contain current prices and accept `--tag` and `--sort`. Text that a spreadsheet could interpret as a formula is prefixed with an apostrophe. Export commands refuse to overwrite an existing file.

Writes use a lock file and replace the JSON file atomically. If a process is forcibly stopped while writing and leaves a `.lock` file, remove that lock only after confirming that no process is still writing.

## Serve a crypto watchlist dashboard and REST API {#api}

```sh
node crypto-watchlist-api.mts serve --port 8787
```

Open `http://127.0.0.1:8787` to switch between lists, filter by tag and sort assets. The dashboard refreshes every 30 seconds.

| Endpoint | Response |
| --- | --- |
| `/api/lists` | Saved list names and the number of assets in each |
| `/api/watchlist?list=main&tag=major&sort=since` | Current prices, changes and target states |
| `/api/watchlist?list=main&format=csv` | Current watchlist as CSV |
| `/api/export` | All saved lists as importable JSON |
| `/api/export?list=main` | One saved list as importable JSON |

The server listens only on `127.0.0.1` and is read-only. It caches repeated price requests for 10 seconds. Edit watchlists with the command-line program while the server is running.

## Handle missing crypto watchlist prices {#errors}

Each issue identifies the exchange and, where relevant, the asset. If a single selected exchange fails, the program does not substitute another exchange's price. The `show`, `watch` and CSV `export` commands exit with status 2 if at least one displayed asset has no price, and status 1 if none of the displayed assets in a refresh has a price. A missing price from some exchanges does not change the exit status when a composite asset still has another price; check `issues` for those failures.

## Use Hyperliquid Testnet for a crypto watchlist {#testnet}

```sh
node crypto-watchlist-api.mts create --testnet --list main
node crypto-watchlist-api.mts add --testnet --assets BTC,ETH
node crypto-watchlist-api.mts show --testnet
```

Testnet commands use `watchlist-testnet.json` by default. Each file records its network, and later commands follow the network stored in that file even if you omit `--testnet`. Testnet lists use Hyperliquid only.

## Frequently asked questions {#faq}

### How do I build a crypto watchlist in TypeScript?

Create named lists, save the assets you want to follow, and request current prices from the Siebly SDKs whenever you open a list. The program in this guide saves your lists to a JSON file and tracks each asset's change since you added it.

### Can I use the crypto watchlist API without API keys?

Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required.

### What is the difference between a crypto watchlist and a crypto portfolio?

A watchlist follows selected assets and their price changes, whether or not you own them. A portfolio records quantities and calculates the value of your holdings.

### What happens if an exchange does not return a price?

A composite price uses the remaining exchanges and reports the missing data. If you selected a single exchange and it fails, the asset stays in the watchlist and is marked as missing.

### Does the crypto watchlist place orders when a price target is reached?

No. Targets only mark assets in the output. The program does not place orders or send external notifications.

## Complete crypto watchlist API program {#complete-program}

<<< @/../examples/crypto-watchlist-api.ts

## Related crypto watchlist guides {#related}

- [Crypto dashboard for 10 exchanges](/guides/crypto-dashboard): view prices, charts, order books and live Hyperliquid trades.
- [Crypto price API](/guides/crypto-price-api): get current prices and compare exchanges.
- [Crypto market screener API](/guides/crypto-market-screener-api): find assets by price movement and volume.
- [Crypto portfolio API](/guides/crypto-portfolio-api): value the assets held in your accounts.
- [Crypto database API](/guides/crypto-database-api): store and query historical price snapshots.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
