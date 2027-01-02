---
title: "Crypto account updates API in TypeScript: private WebSocket streams from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Stream crypto account orders, fills, balances and positions over private WebSockets from Hyperliquid, Binance and eight other exchanges in TypeScript. Record updates to JSONL, remove duplicate fills and open a local dashboard."
---

# Crypto account updates API in TypeScript for 10 exchanges {#crypto-account-updates-api}

Private crypto exchange WebSockets, also called user data streams, send an update when an order changes, a trade fills or an account balance changes. This TypeScript program connects to the account streams of 10 exchanges with the [Siebly SDKs](https://siebly.io/) and combines their updates into one feed. It only reads account data and does not place or cancel orders.

## Private WebSocket streams for each crypto exchange {#exchanges}

| Exchange | SDK package | Value for --exchanges | Account and subscriptions |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | Orders, fills, positions across perpetual DEXs, Spot balances, funding and ledger updates |
| Binance | `binance` | `binance` | Spot user data stream through the WebSocket API |
| Bybit | `bybit-api` | `bybit` | `order`, `execution`, `position` and `wallet` |
| OKX | `okx-api` | `okx` | `orders` and `positions` for all instrument types, plus `account` |
| Bitget | `bitget-api` | `bitget` | Unified Trading Account (UTA) orders, fills, balances and positions |
| KuCoin | `kucoin-api` | `kucoin` | Classic Spot orders and balances |
| Gate.io | `gateio-api` | `gateio` | Spot balances, plus orders and fills for one currency pair |
| Coinbase | `coinbase-api` | `coinbase` | Advanced Trade user orders and heartbeats |
| Kraken | `@siebly/kraken-api` | `kraken` | Spot WebSocket v2 executions and balances |
| HTX | `@siebly/htx-api` | `htx` | Spot balance changes, plus orders and cleared trades for one symbol |

Gate.io and HTX default to Bitcoin against USDT. Set `GATEIO_CURRENCY_PAIR=ETH_USDT` or `HTX_SYMBOL=ethusdt` to monitor another pair. For Bitget Classic accounts or other futures products, see the [private account stream guide for that exchange](#exchange-guides).

## Install the SDKs and configure account access {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-account-updates-api
cd crypto-account-updates-api
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Create a `.env` file and add the variables for the exchanges you want to monitor. Replace the placeholder values with your own credentials.

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
BINANCE_API_KEY=your-binance-api-key
BINANCE_API_SECRET=your-binance-api-secret
```

| Exchange | Environment variables |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS` |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| Kraken | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET` |

Hyperliquid account streams use the public address of the main account, subaccount or vault. No private key is needed to read them. For the other exchanges, create dedicated read-only API keys, grant the minimum permissions required to read orders and account data, and restrict each key with a strict IP whitelist. Leave trading and withdrawal permissions disabled. Keep keys and the `.env` file on your server and out of version control.

## Stream crypto account updates {#stream}

Save the [complete program](#complete-program) as `crypto-account-updates-api.mts` and run:

```sh
node --env-file=.env crypto-account-updates-api.mts --exchanges hyperliquid --seconds 60
node --env-file=.env crypto-account-updates-api.mts --seconds 0 --output account-updates.jsonl --serve
```

The first command monitors Hyperliquid for one minute. The second connects to every configured exchange, writes events to a file and starts the local dashboard.

| Option | Behaviour |
| --- | --- |
| `--exchanges` | Comma-separated exchange names, or `all`. If omitted, the program selects exchanges that have any corresponding credential variable set. |
| `--seconds` | Run time, including connection setup. Default: 60 seconds. Use `0` to run until Ctrl+C or SIGTERM. |
| `--output` | New JSONL file for account events and connection interruptions. The program refuses to overwrite an existing file. |
| `--serve` | Start the dashboard and event stream on `127.0.0.1`. |
| `--port` | Dashboard port. Default: `8787`. |
| `--testnet` | Use testnet for Hyperliquid, Binance, Bybit or Gate.io. Select only these exchanges and use matching testnet credentials. |

If you provide only some of an exchange's credentials, the program stops before connecting and names the missing variable. Once running, each exchange connects independently, so a subscription error on one exchange does not stop the others.

## Read orders, fills and balances from the combined feed {#events}

Each event contains `exchange`, `channel`, `category`, `snapshot`, `receivedAt`, a local `sequence` number and the original message data in `data`. The category is `orders`, `fills`, `balances`, `positions` or `ledger`.

For an order or an execution, `details` contains the exchange order ID, trade ID when available, symbol, `buy` or `sell` side, price and quantity. Status values and symbols retain the exchange's own format. Decimal values remain strings. A field is `null` when the message does not supply it. Kraken, for example, can send a later order update without the symbol; the dashboard keeps the symbol from the earlier update.

The terminal prints each event without the original payload. These order details are still private, so keep terminal output and recordings private. The JSONL file stores the original payload as well and is created with owner-only read and write permissions on systems that support them.

### Snapshots and duplicate fills {#duplicates}

Hyperliquid sends previous fills when `userFills` starts. Coinbase sends an initial snapshot of user orders, and Kraken sends snapshots on its execution and balance channels. `snapshot: true` marks these messages and Hyperliquid's full position and Spot balance updates. Load any missing account data through REST.

The program removes repeated fills by exchange and trade identifier, adding the market where needed to distinguish identifiers. It remembers the latest 10,000 identifiers in memory. A fill-only event is dropped if all its fills have already been seen. If an order update also repeats a fill, the program keeps the order update and removes only the duplicate fill from `details`. The original payload in `data` is unchanged.

Order updates are not deduplicated by order ID because one order can change several times. The dashboard stores the latest received state under a key combining the exchange and order ID. A persistent application should store execution identifiers in its database so that duplicates are also detected after a restart.

## Open a local crypto account dashboard {#dashboard}

Start the program with `--serve` and open the complete URL printed in the terminal. The URL contains a random access token after `#`.

| Endpoint | Response |
| --- | --- |
| `/` | Dashboard with connection states, orders and recent events |
| `/state` | Current connection states, up to 100 orders and up to 100 recent event summaries |
| `/events` | Server-sent events containing each new account update and its original payload |

Pass the dashboard token in the `Authorization` header to read `/state` or `/events`:

```sh
curl -H "Authorization: Bearer YOUR_DASHBOARD_TOKEN" http://127.0.0.1:8787/state
```

The server listens only on `127.0.0.1` and rejects requests with a different Host header. Do not share the dashboard URL. Memory use is bounded: the program keeps the latest 200 events and up to 1,000 orders. Save events to JSONL if you need a longer history.

## Recover crypto account updates after a disconnect {#recovery}

The SDKs reconnect and restore their subscriptions automatically. When a connection is interrupted or restored, the program records the change and marks the account as needing reconciliation. A restored connection does not necessarily replay missed updates, and incoming data does not clear this flag.

After subscribing, and again after every Hyperliquid reconnection, the program reads Hyperliquid open orders on the default perpetual DEX and fills since the program started. It adds open orders that the stream has not already reported and deduplicates fills against the streamed data. The `allDexsClearinghouseState` subscription separately provides positions across perpetual DEXs, including HIP-3. If the REST fill response reaches 2,000 records, the program reports an error; retrieve that interval in smaller time ranges.

For a complete account view on any exchange:

1. Subscribe first and retain incoming events while loading existing orders, balances and positions through REST.
2. Load history from before the connection gap, following each exchange's pagination rules.
3. Merge the REST results with stored stream events using order and execution identifiers.
4. Resume any processing that depends on a complete account view only after the merge.

The following exchange guides explain which REST methods recover each account.

## Crypto account updates API questions {#faq}

### How do I get real-time crypto order updates?

Subscribe to the exchange's private order stream. Hyperliquid uses `orderUpdates`, Binance Spot uses `executionReport`, and Bybit uses the `order` topic. Listen for executions separately or inspect the execution fields of an order update to determine what quantity actually filled.

### Can I stream crypto account updates without an API key?

Hyperliquid provides account updates for a public wallet address. The other nine exchanges in this guide require API credentials for private streams. Public price streams do not usually require credentials; see the [crypto WebSocket API](/guides/crypto-websocket-api).

### Why is my private WebSocket connected but not receiving updates?

An account with no new orders or balance changes may receive nothing for some time. Check subscription errors and the key's permissions. A request to subscribe does not by itself confirm that the exchange accepted every subscription.

### Does stopping the program cancel open orders?

No. Stopping closes the WebSocket connections and the local dashboard. Existing orders remain on the exchange.

## Complete crypto account updates program {#complete-program}

<<< @/../examples/crypto-account-updates-api.ts

## Private account stream guides for each exchange {#exchange-guides}

- [Hyperliquid account updates](/guides/private-streams)
- [Binance user data stream](https://docs.siebly.com/binance/guides/private-streams.html)
- [Bybit private account updates](https://docs.siebly.com/bybit/guides/private-streams.html)
- [OKX private account updates](https://docs.siebly.com/okx/guides/private-streams.html)
- [Bitget private account updates](https://docs.siebly.com/bitget/guides/private-streams.html)
- [KuCoin private account updates](https://docs.siebly.com/kucoin/guides/private-streams.html)
- [Gate.io private account updates](https://docs.siebly.com/gateio/guides/private-streams.html)
- [Coinbase private account updates](https://docs.siebly.com/coinbase/guides/private-streams.html)
- [Kraken private account updates](https://docs.siebly.com/kraken/guides/private-streams.html)
- [HTX private account updates](https://docs.siebly.com/htx/guides/private-streams.html)

## Related crypto account guides {#related}

- [Crypto trade history API](/guides/crypto-trade-history-api): export previous executions.
- [Crypto order history API](/guides/crypto-order-history-api): retrieve open and historical orders.
- [Crypto portfolio API](/guides/crypto-portfolio-api): read current balances across exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): choose an SDK for each exchange.
