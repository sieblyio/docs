---
title: "Crypto networks API in TypeScript: blockchain networks and deposit addresses for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Read supported crypto blockchain networks and deposit addresses from Hyperliquid and nine other exchanges in TypeScript. Check deposit and withdrawal status, memos and token contracts, and find shared networks between exchanges."
---

# Crypto networks API in TypeScript for 10 exchanges {#crypto-networks-api}

The sending exchange and the receiving exchange must both support the blockchain network used for a transfer. This program uses the [Siebly SDKs](https://siebly.io/) to list blockchain networks for each asset, match the different network names used by exchanges and retrieve deposit addresses with any required memo or tag. It never sends a withdrawal or transfer.

## Crypto network and deposit address APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for --exchanges | List networks | Read deposit addresses |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `RestClient.getSpotMetadata()` | Public account address |
| Binance | `binance` | `binance` | `MainClient.getBalances()` | `MainClient.getDepositAddress()` |
| Bybit | `bybit-api` | `bybit` | `RestClientV5.getCoinInfo()` | `RestClientV5.getMasterDepositAddress()` |
| OKX | `okx-api` | `okx` | `RestClient.getCurrencies()` | `RestClient.getDepositAddress()` |
| Bitget | `bitget-api` | `bitget` | `RestClientV3.getCoins()` | `RestClientV3.getDepositAddress()` |
| KuCoin | `kucoin-api` | `kucoin` | `SpotClient.getCurrency()` | `SpotClient.getDepositAddressesV3()` |
| Gate.io | `gateio-api` | `gateio` | `RestClient.getSpotCurrency()`, `RestClient.getCurrencyChains()` | `RestClient.createDepositAddress()` |
| Coinbase | `coinbase-api` | `coinbase` | `CBExchangeClient.getCurrency()` | `CBAppClient.getAccount()`, `CBAppClient.getAddresses()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `SpotClient.getDepositMethods()`, `SpotClient.getWithdrawalMethods()` | `SpotClient.getDepositAddresses()` |
| HTX | `@siebly/htx-api` | `htx` | `SpotClient.getReferenceCurrencies()` | `SpotClient.getDepositAddress()` |

## Install and list crypto networks without an API key {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-networks-api
cd crypto-networks-api
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-networks-api.mts` and run:

```sh
node crypto-networks-api.mts list --assets HYPE --format table
node crypto-networks-api.mts list --assets USDC,USDT --network arbitrum --format csv --out exports/arbitrum.csv
```

Hyperliquid, Bitget, KuCoin, Gate.io, Coinbase and HTX provide network information without an API key. Binance, Bybit, OKX and Kraken require credentials. If you omit `--exchanges`, the program queries every public exchange and each private exchange whose credentials are set, then names any skipped exchanges on standard error. If you explicitly select an exchange without its required credentials, the program stops and names the missing variable.

Pass up to ten asset symbols to `--assets`; the default is `USDT`. The `--network` filter accepts a common name such as `ethereum`, an alias such as `ERC20`, or the identifier returned by an exchange. Output defaults to JSON. The `--out` option refuses to overwrite an existing file.

## Configure API keys for crypto network and deposit data {#credentials}

Set the variables for each exchange you want to query:

| Exchange | Environment variables |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS`, only for reading addresses |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | Address only: `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | Address only: `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | Address only: `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | Address only: `COINBASE_APP_API_KEY`, `COINBASE_APP_API_SECRET` |
| Kraken | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` |
| HTX | Address only: `HTX_API_KEY`, `HTX_API_SECRET` |

Apply strict IP whitelists where the exchange supports them and grant only the minimum read permissions needed for wallet and deposit data. Do not enable trading or withdrawals for these keys.

## Match blockchain network names across exchanges {#names}

For each asset and network, the JSON `networks` array contains:

- `network`: a common network name, such as `ethereum`, `tron` or `arbitrum`.
- `exchangeNetwork`: the identifier used by that exchange, which the address command passes back to the exchange.
- `depositEnabled` and `withdrawEnabled`: `true`, `false`, or `null` when the exchange data does not establish the status.
- `minDeposit`, `minWithdrawal` and `maxWithdrawal`: amounts in the selected asset.
- `confirmations`, `requiresMemo` and `contractAddress`: additional transfer details when supplied.

For example, Bitget calls Ethereum `ERC20` and Coinbase calls it `ethereum`; both become `ethereum`. Unrecognised network names are retained in lowercase without punctuation. The mapping keeps Arbitrum One separate from Arbitrum Nova.

Coinbase reports one status for each network. The program uses that status for both directions. Kraken returns separate lists of deposit and withdrawal methods; if a method appears in only one list, the other direction is `null`.

The response also contains `missing` for assets that an exchange did not return and `errors` for failed requests. A failed exchange does not discard data from the others, and `partial` becomes `true`.

## Find networks connecting two crypto exchanges {#routes}

```sh
node crypto-networks-api.mts routes --assets USDT --from kucoin --to coinbase --amount 100 --format table
node crypto-networks-api.mts routes --assets HYPE --from gateio --to hyperliquid --include-address --account 0xYOUR_PUBLIC_WALLET
```

The program matches the same asset symbol on the same common network. Each route has one of three statuses:

| Status | Meaning |
| --- | --- |
| `available` | Source withdrawals and destination deposits are enabled, and no conflict was found |
| `verify` | A status or contract address is missing, or a requested deposit address could not be read |
| `blocked` | Withdrawals or deposits are disabled, contract addresses differ, or the amount is outside the reported limits |

Different tokens can share a ticker. If both exchanges provide a contract address, the program compares them, ignoring letter case only for hexadecimal `0x` addresses. If one of the two exchanges omits its contract address, the route is marked `verify`. When neither exchange provides a contract address, as with native coins, the program relies on the asset and network match.

Add `--include-address` to retrieve the destination address for routes that are not blocked. Check the network and address again immediately before sending funds, because exchanges can suspend transfers.

## Get a crypto deposit address and memo {#address}

```sh
node crypto-networks-api.mts address --exchange kucoin --assets USDT --network tron
node crypto-networks-api.mts address --exchange coinbase --assets USDC --network base
```

Each result contains `address` and `memo`. Both are strings, so leading zeroes in a memo are preserved. If the exchange says a memo is required but returns none, the command fails. The command also stops if deposits are disabled on the selected network. If more than one exchange network matches your filter, repeat the command with the exact `exchangeNetwork` value.

Some exchanges can assign a deposit address when you first request one. This program does not explicitly ask for a new address: Kraken is called with `new: false`, and Coinbase lists existing addresses without calling `createAddress()`. If KuCoin or Kraken returns an empty list, generate an address in the exchange interface and run the command again.

For Coinbase, the program looks up your account by currency through the Coinbase App API. Optionally set `--account` to a Coinbase account ID. Saved output files are readable and writable only by their owner.

## Read Hyperliquid HyperCore and HyperEVM tokens {#hyperliquid}

```sh
node crypto-networks-api.mts list --assets USDC,HYPE --exchanges hyperliquid,kucoin,gateio,coinbase --format table
node crypto-networks-api.mts address --exchange hyperliquid --assets USDC --network hypercore --account 0xYOUR_PUBLIC_WALLET
node crypto-networks-api.mts list --assets USDC --testnet
```

Hyperliquid's `getSpotMetadata()` lists Spot tokens on HyperCore and any linked HyperEVM contract. The program creates a `hypercore` record and, when a contract exists, a separate `hyperevm` record. The `identifier` field contains the token name and token ID. If two tokens have the same name, pass that identifier to `--assets`.

The metadata does not report whether deposits or withdrawals are enabled, so both status fields are `null`. Routes involving Hyperliquid are marked `verify` unless another condition blocks them. On HyperCore, `contractAddress` contains the same token identifier, which some centralised exchanges also report. The HyperCore address command returns your own account address for an internal Hyperliquid transfer. Do not use that address as an Arbitrum bridge address. For deposits through the bridge, see [Hyperliquid deposits, withdrawals and transfers](/guides/hyperliquid-transfers-api).

Testnet reads only Hyperliquid Testnet.

## Monitor crypto deposit and withdrawal suspensions {#monitor}

```sh
node crypto-networks-api.mts monitor --assets USDT,USDC --samples 12 --every 300 --out exports/network-changes.jsonl
```

The first sample stores the current network data. Later samples print `added`, `removed` or `changed` records when a network appears or disappears, or when its deposit status, withdrawal status or contract address changes. If an exchange request fails, the monitor keeps that exchange's previous data. Press Ctrl+C to stop early.

## Serve public crypto network data from a local REST API {#api}

```sh
node crypto-networks-api.mts serve --port 8798
```

In another terminal:

```sh
curl "http://127.0.0.1:8798/networks?assets=USDC&exchanges=hyperliquid,coinbase"
curl "http://127.0.0.1:8798/routes?assets=USDT&from=kucoin&to=coinbase"
curl -fo networks.csv "http://127.0.0.1:8798/networks?assets=USDT&format=csv"
```

The server listens on `127.0.0.1` and caches identical requests for 30 seconds. It only reads the six exchanges with public network data and does not expose deposit addresses, even if API keys are present in its environment.

| HTTP status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter, or an exchange that requires credentials |
| 404 | An unknown endpoint |
| 405 | A request method other than GET or HEAD |
| 500 | An unexpected failure |
| 502 | No selected exchange returned network data |
| 503 | Too many concurrent requests |

## Crypto networks API questions {#faq}

### How do I check which blockchain networks an exchange supports for USDT?

Run `list --assets USDT --exchanges kucoin`, replacing `kucoin` with the exchange you need. Read `exchangeNetwork` to see the identifier expected by that exchange.

### Why does a deposit address have a memo or tag?

Some exchanges use one deposit address for many customers. The memo or tag identifies the customer account. Copy both values when sending funds.

### Does this program transfer cryptocurrency?

No. The `routes` command compares current exchange data. After making a transfer, use the [crypto deposits and withdrawals API](/guides/crypto-deposits-withdrawals-api) to follow its status.

## Complete crypto networks API program {#complete-program}

<<< @/../examples/crypto-networks-api.ts

## Related crypto network and transfer guides {#related}

- [Crypto deposits and withdrawals API](/guides/crypto-deposits-withdrawals-api): export and match transfer history.
- [Hyperliquid HyperEVM API](/guides/hyperliquid-hyperevm-api): inspect links between HyperCore and HyperEVM.
- [Crypto trading pairs API](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html): find the markets where an asset trades.
- [Stablecoin API](/guides/stablecoin-api): read stablecoin prices across exchanges.
- [Siebly crypto exchange SDKs](https://siebly.com/): choose an SDK for each exchange.
- [Siebly](https://siebly.io/): explore the TypeScript SDKs.

## Crypto payment invoices {#crypto-payment-api}

Use a deposit address and its network in the [crypto payment API](/guides/crypto-payment-api) to create invoices and track customer payments.
