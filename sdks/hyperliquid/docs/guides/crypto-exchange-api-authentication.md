---
title: "Crypto exchange API authentication and API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Authenticate crypto exchange API requests in TypeScript on Hyperliquid, Binance, Bybit, OKX and six other exchanges. Check API key permissions, IP whitelists, expiry dates and server clocks, and verify replacement keys."
---

# Crypto exchange API authentication in TypeScript for 10 exchanges {#crypto-exchange-api-authentication}

Check the API keys your application uses on ten crypto exchanges with one Node.js command. The [complete program](#complete-program) uses the [Siebly SDKs](https://siebly.io/) to send signed read requests and report each key's permissions, IP restrictions and expiry. It can also compare saved reports and check a replacement key before you deploy it.

## Crypto exchange API credentials and signing {#exchanges}

| Exchange | TypeScript SDK | Credentials | SDK method used to check access |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Public account address for reading; approved API wallet for trading | `getUserRole()`, `getExtraAgents()` |
| Binance | `binance` | API key and secret | `getApiKeyPermissions()` |
| Bybit | `bybit-api` | API key and secret | `getQueryApiKey()` |
| OKX | `okx-api` | API key, secret and passphrase | `getAccountConfiguration()` |
| Bitget | `bitget-api` | API key, secret and passphrase | `getAccountInfo()` on `RestClientV3` |
| KuCoin | `kucoin-api` | API key, secret and passphrase | `getApikeyInfo()` |
| Gate.io | `gateio-api` | API key and secret | `getAccountDetail()`, `getAccountMainKeys()` |
| Coinbase | `coinbase-api` | Coinbase Developer Platform key name and private key | `getApiKeyPermissions()` |
| Kraken | `@siebly/kraken-api` | Spot API key and secret | `getApiKeyInfo()` |
| HTX | `@siebly/htx-api` | Spot API key and secret | `getUserUid()`, `getSubUserApiKey()` |

Each SDK constructs and signs authenticated REST requests from the credentials passed to its client. Create separate credentials on each exchange. OKX, Bitget and KuCoin require the passphrase created with the API key, which is separate from your account password. Hyperliquid signs trading actions with a wallet; its account queries only need the public address.

The program connects to the production services by default. Kraken and HTX checks cover Spot keys, and Bitget uses the Unified Trading Account client. Coinbase checks use Advanced Trade.

## Install the SDKs and configure API keys {#install}

Use Node.js 24 or later.

```sh
mkdir crypto-api-authentication
cd crypto-api-authentication
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Create a separate key for each application. Restrict every key with a strict IP whitelist containing only your server's outbound IP addresses, and grant the minimum permissions the application needs. For a portfolio tracker, enable read access only. Leave withdrawals and transfers disabled. Store credentials on your server and keep them out of browser bundles and source control.

Copy the [complete program](#complete-program) into `crypto-exchange-api-authentication.mts`. Print the environment variable names with:

```sh
node crypto-exchange-api-authentication.mts env
```

Create a private `.env` file and add the variables for the exchanges you use:

```sh
touch .env
chmod 600 .env
printf '.env\n' >> .gitignore
```

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x0000000000000000000000000000000000000001
BINANCE_API_KEY=your_binance_api_key
BINANCE_API_SECRET=your_binance_api_secret
OKX_API_KEY=your_okx_api_key
OKX_API_SECRET=your_okx_api_secret
OKX_API_PASSPHRASE=your_okx_api_passphrase
```

Replace these example values with your own credentials. For Coinbase, set `COINBASE_API_KEY` to the key name and `COINBASE_API_SECRET` to the private key. You can store a multiline private key in one quoted value with `\n` between lines; the program converts those sequences to line breaks.

## Check crypto API key permissions {#check}

By default, the program checks every exchange that has at least one credential variable set, using the read-only profile:

```sh
node --env-file=.env crypto-exchange-api-authentication.mts check
node --env-file=.env crypto-exchange-api-authentication.mts check --exchanges binance,okx --json
```

If an exchange has only some of its variables, its report names the missing variable. The exchanges are checked in parallel, and a failure on one does not stop the others.

For a trading application, add `--profile trade`:

```sh
node --env-file=.env crypto-exchange-api-authentication.mts check --exchanges binance --profile trade
```

| Status | Meaning |
| --- | --- |
| `pass` | The request succeeded and the reported settings match the selected profile. |
| `review` | The request succeeded, but a permission, IP restriction or expiry needs attention, or the permissions could not be retrieved. |
| `error` | A credential is missing or malformed, or the exchange request failed. |

The trade profile accepts any trading permission and also flags keys that cannot trade. On the exchange, enable trading only for the products your application uses. Both profiles flag withdrawal and transfer permissions. They also flag an empty IP whitelist when the exchange reports that field. The program requests a manual review for every Bybit wallet permission and for Gate.io write access to the wallet.

`check` exits with status 1 if any selected exchange needs review or returns an error. You can run it during deployment and stop the deployment when a key has more access than expected.

The report lists permission names and settings without API keys, secrets, account identifiers or IP addresses. For an SDK error, it prints a general message and the HTTP status if one is available.

## Check Hyperliquid API wallets {#hyperliquid}

Set `HYPERLIQUID_ACCOUNT_ADDRESS` and pass `--exchanges hyperliquid` to count the active API wallets approved for that account. To check a particular wallet, add its public address:

```sh
export HYPERLIQUID_API_WALLET_ADDRESS=0x0000000000000000000000000000000000000002
node --env-file=.env crypto-exchange-api-authentication.mts check --exchanges hyperliquid --profile trade
node --env-file=.env crypto-exchange-api-authentication.mts check --exchanges hyperliquid --profile trade --testnet
```

The program calls `getUserRole()` to confirm that the API wallet belongs to the account, then reads its expiry from `getExtraAgents()`. Because an API wallet can sign trades, selecting one under the default read-only profile produces a `review` status. No private key is required for either Hyperliquid check.

`--testnet` applies only when Hyperliquid is the sole selected exchange. To check multisignature signers and other approved applications, use the [Hyperliquid account permissions guide](/guides/hyperliquid-account-permissions-api).

## Compare your server clock with exchange time {#clock}

Many exchanges include a timestamp in signed requests and reject requests when that timestamp is too far from their own clock. Kraken uses an increasing nonce. Check the public server time without credentials:

```sh
node crypto-exchange-api-authentication.mts clock
```

`offsetMs` is the exchange time minus the midpoint between sending and receiving the request. A positive value means your server clock is behind. If the absolute difference exceeds 5,000 milliseconds, the command exits with status 1. Synchronise the server clock before repeating the authenticated check. Kraken returns whole seconds, which can account for part of its offset. The clock command skips Hyperliquid.

## Save and compare API key reports {#reports}

```sh
node --env-file=.env crypto-exchange-api-authentication.mts check --output keys-january.json
node --env-file=.env crypto-exchange-api-authentication.mts check --compare keys-january.json --output keys-february.json
```

The output file is created with owner-only permissions on systems that support them. The program refuses to overwrite an existing file. Keep these reports private because they still describe the access granted to your exchange accounts.

The comparison lists exchanges that were added or removed and changes to permissions, IP restrictions and expiry. Compare the same set of exchanges for each run.

## Verify a replacement crypto API key {#rotate}

Create the replacement key on the exchange before removing the old one. Add the replacement credentials with the `NEW_` prefix, for example:

```dotenv
NEW_BINANCE_API_KEY=your_new_binance_api_key
NEW_BINANCE_API_SECRET=your_new_binance_api_secret
```

Then run:

```sh
node --env-file=.env crypto-exchange-api-authentication.mts rotate --exchanges binance
```

`rotate` checks the current and replacement credentials side by side and flags a replacement that reuses the current key or secret. Its exit status depends only on the replacement, so you can still check a new key after the old one has been revoked. Once the replacement passes, deploy it and revoke the old key on the exchange.

For Hyperliquid, set `NEW_HYPERLIQUID_ACCOUNT_ADDRESS` to the same account and `NEW_HYPERLIQUID_API_WALLET_ADDRESS` to the new wallet's public address, using `--profile trade`. The program does not create or revoke credentials.

## Check API permissions when your application starts {#startup}

Import `checkExchange()` from the saved program to stop your application from starting with an unsuitable key:

```typescript
import { checkExchange } from './crypto-exchange-api-authentication.mts';

const report = await checkExchange('binance', process.env, 'read-only');
if (report.status !== 'pass') {
  throw new Error('Binance API key check failed.');
}
```

## Fix crypto exchange API authentication errors {#errors}

- **Missing environment variable:** check the spelling and run the command with `--env-file=.env`. Variables already exported in your shell take precedence over values in `.env`.
- **HTTP 401 or 403:** confirm that the key and secret belong together, that the key has not expired, and that the server's outbound IP address is on the whitelist. The key must also have permission for the requested endpoint.
- **Credentials rejected on Testnet:** each test environment uses its own credentials. Check the exchange's Testnet or demo trading guide for the SDK option to set.
- **Gate.io or HTX permissions unavailable:** the signed account request succeeded, but the program could not find a single matching key in the permission list. This can happen with subaccount keys. Check the key on the exchange or follow the exchange-specific guide.
- **Coinbase IP restrictions not reported:** the Coinbase permissions response does not include an IP allowlist. Check the allowlist in Coinbase Developer Platform.
- **HTTP 429:** wait before running the command again.

## Crypto exchange API authentication questions {#faq}

### Can I use read-only API keys for a crypto portfolio tracker?

Yes. A portfolio tracker only needs permission to read balances and transaction history. After running the default read-only check, follow the [crypto portfolio API](/guides/crypto-portfolio-api).

### Does the API key check place orders or change permissions?

No. It sends read requests only. Change permissions, create keys and revoke keys through the exchange.

### Why does a key work on one computer but fail on another?

An IP-restricted key accepts requests only from the addresses on its whitelist. The two computers may also have different clock settings or use keys from different environments.

## Complete crypto exchange API authentication program {#complete-program}

<<< @/../examples/crypto-exchange-api-authentication.ts

## Authentication guides for each crypto exchange {#exchange-guides}

- [Hyperliquid API wallets and signatures](/guides/authentication)
- [Binance API authentication](https://docs.siebly.com/binance/guides/authentication.html)
- [Bybit API authentication](https://docs.siebly.com/bybit/guides/authentication.html)
- [OKX API authentication](https://docs.siebly.com/okx/guides/authentication.html)
- [Bitget API authentication](https://docs.siebly.com/bitget/guides/authentication.html)
- [KuCoin API authentication](https://docs.siebly.com/kucoin/guides/authentication.html)
- [Gate.io API authentication](https://docs.siebly.com/gateio/guides/authentication.html)
- [Coinbase API authentication](https://docs.siebly.com/coinbase/guides/authentication.html)
- [Kraken API authentication](https://docs.siebly.com/kraken/guides/authentication.html)
- [HTX API authentication](https://docs.siebly.com/htx/guides/authentication.html)

## Related crypto exchange API guides {#related}

- [Crypto exchange API comparison](/guides/crypto-exchange-api-comparison)
- [Crypto account updates API](/guides/crypto-account-updates-api)
- [Crypto subaccounts API](/guides/crypto-subaccounts-api)
- [Crypto trading API](/guides/crypto-trading-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Binance SDK overview](https://siebly.io/sdk/binance/javascript)
