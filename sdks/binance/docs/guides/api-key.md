---
title: "Binance API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a Binance API key for production, Spot Testnet or Demo Trading, use Ed25519, RSA or HMAC keys with the binance SDK, and check IP restrictions and permissions in TypeScript."
faq:
  - q: "Does the Binance API need an API key?"
    a: "No key is needed for public market data such as prices, order books and candles. Account balances, orders and private user data streams require a Binance API key."
  - q: "Which Binance API key type should I use?"
    a: "Binance recommends Ed25519. You register the public key with Binance and keep the private key on your server. Binance also supports RSA and existing HMAC keys."
  - q: "Can I use the same Binance API key for production, Testnet and demo trading?"
    a: "No. Production, Spot Testnet and Demo Trading issue separate API keys. Select the matching environment on every REST and WebSocket client."
  - q: "How do I check the permissions of a Binance API key?"
    a: "Call getApiKeyPermissions() on MainClient from the binance SDK. For a production key, the response shows whether IP restrictions are enabled and which permissions the key has."
  - q: "What does Binance error -2015 mean?"
    a: "Binance did not accept the API key, the IP address or the key permissions. Check that the key belongs to the selected environment, that your server's outbound IP address is allowed and that the key has the required permission."
---

# Binance API key setup with the SDK

A Binance API key lets your server read account data, place orders and subscribe to private WebSocket streams. Public data, such as prices and order books, does not need a key. This guide shows you how to create a key and use the [binance](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/) to check its permissions and IP restrictions before you deploy an application.

For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals disabled.

## Create a key

1. Sign in to the account and environment that your application will use. On production, open your profile, then Account, then API Management, and choose Create API.
2. Choose a key type. Binance recommends a self-generated Ed25519 key. Self-generated Ed25519 and RSA keys require you to register a public key; keep the private key on your server. A system-generated key uses HMAC and gives you an API key and a secret. Binance describes HMAC keys as deprecated, so prefer Ed25519 for new applications. See [Binance API key types](https://developers.binance.com/en/docs/products/spot/faqs/api_key_types).
3. Name the key after the application and confirm with your two-factor device or passkey.
4. Enable reading only for dashboards, reporting and account monitoring. Add trading only when the application needs to place or cancel orders.
5. Select the option to restrict access to trusted IP addresses only, and add your server's outbound IP addresses. If the server uses a proxy, use the outbound address that Binance sees.
6. Store the credentials immediately in a secret manager or a protected file. Binance shows an HMAC secret only once. Do not commit credentials to source control or include them in browser or mobile code.

Binance limits an HMAC key with no IP restriction to reading. Its [guide to creating API keys](https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072) describes the account requirements and current steps.

A separate Binance subaccount can isolate one application from the rest of your funds. Create and restrict that application's key on the subaccount with its own IP whitelist and minimum permissions.

| Application | Binance key setting | Profile in this guide |
| --- | --- | --- |
| Public market data only | No API key | None |
| Balances, positions and reports | Enable reading | `read-only` |
| Spot trading | Enable reading and Spot trading | `spot` |
| Margin trading | Enable reading and margin trading | `margin` |
| USD-M and COIN-M futures | Enable reading and futures | `futures` |
| Options trading | Enable reading and options | `options` |

Binance uses the same `enableSpotAndMarginTrading` flag for Spot and margin trading. The `margin` profile also requires `enableMargin`. Before using futures, open a futures account on Binance and review the key's futures permission.

## Use the key with the SDK

Supply API credentials through protected server-side environment variables. This production example reads the key's permissions:

```ts
import { MainClient } from 'binance';

const api_key = process.env.BINANCE_API_KEY;
const api_secret = process.env.BINANCE_API_SECRET;
if (!api_key || !api_secret) {
  throw new Error('Set BINANCE_API_KEY and BINANCE_API_SECRET.');
}

const client = new MainClient({ api_key, api_secret, recvWindow: 5000 });
const permissions = await client.getApiKeyPermissions();
console.log({
  ipRestricted: permissions.ipRestrict,
  reading: permissions.enableReading,
  spotTrading: permissions.enableSpotAndMarginTrading,
  futures: permissions.enableFutures,
  withdrawals: permissions.enableWithdrawals,
});
```

The SDK signs private requests automatically. Keep the server clock synchronised with NTP rather than widening `recvWindow`. Store these credentials on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

You can import `auditKey()` and `restClient()` from the [complete program](#complete-program) to enforce the same policy when your application starts. Importing the program does not run its command-line interface.

## Testnet and demo keys

| Environment | Command option | Credential variables | Client options |
| --- | --- | --- | --- |
| [Spot Testnet](/guides/testing-environments#spot-testnet) (default for this program) | `--env testnet` | `BINANCE_TESTNET_API_KEY`, `BINANCE_TESTNET_API_SECRET` | `testnet: true` |
| Production | `--env production` | `BINANCE_API_KEY`, `BINANCE_API_SECRET` | Defaults |
| [Demo Trading](/guides/testing-environments#demo-trading), including futures demo | `--env demo` | `BINANCE_DEMO_API_KEY`, `BINANCE_DEMO_API_SECRET` | `demoTrading: true`, `testnet: false` |

Each environment issues its own keys. Spot Testnet credentials will not work on production or Demo Trading. Never enable both `testnet` and `demoTrading` on the same client. Apply a strict IP whitelist where the environment supports it and grant only the minimum permissions to Testnet and demo keys as well as production keys.

## Check a Binance API key before deployment {#check}

Use Node.js 24 and install the SDK:

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-api-key.mts`. Running it without arguments reads the public server time from Spot Testnet and compares it with the local clock. Clock checks need no credentials:

```sh
node binance-api-key.mts clock --env production
```

To check a Testnet key, create a private `.env` file with your credentials and add `.env` to `.gitignore`:

```dotenv
BINANCE_TESTNET_API_KEY=your_testnet_api_key
BINANCE_TESTNET_API_SECRET=your_testnet_api_secret
```

Run the checker from the same server, so that Binance sees the application's outbound IP address:

```sh
node --env-file=.env binance-api-key.mts check --env testnet
node --env-file=.env binance-api-key.mts check --env production --profile spot
```

The `check` command first reads the Spot account to verify that the key and signature work. On production, it then calls [`getApiKeyPermissions()`](/api/classes/MainClient#getapikeypermissions). It reports whether IP restrictions are enabled, when the key was created and which permissions are enabled. It does not print the key, the secret or account balances.

The default `read-only` profile reports a problem if the key has any permission beyond reading. Trading profiles report missing permissions and permissions outside the selected profile. Every profile reports a missing IP restriction and any withdrawal or transfer permission. If Binance returns an expiry for Spot and margin trading permission, the `spot` and `margin` profiles report an expired permission as a problem and warn when it expires within 14 days.

The program exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

Spot Testnet does not support the wallet endpoints, including the API key permissions endpoint. On Spot Testnet and Demo Trading, `check` therefore verifies access by reading the account and returns `permissionsChecked: false`. Review the restrictions of those keys in the environment where you created them.

## Check a Binance futures API key {#futures}

```sh
node --env-file=.env binance-api-key.mts check --env production --profile futures --product usdm
node --env-file=.env binance-api-key.mts futures --env demo --product usdm
node --env-file=.env binance-api-key.mts futures --env demo --product coinm
```

On production, the `futures` profile audits the key and reads USD-M futures balances. The `futures` command reads futures balances directly with `USDMClient` or `CoinMClient`, without printing them. Use it for a direct futures check on production or Demo Trading. For futures demo, use `--env demo`. If your futures and Spot checks require different keys, put each set in a separate protected environment file and pass the appropriate file to `--env-file`. A futures read-only monitoring key can use the `read-only` profile on production, followed by the `futures` command to verify futures access. Keep its strict IP whitelist and minimum permissions.

## Ed25519 keys

Binance also accepts a self-generated Ed25519 key, or an RSA key. Generate an Ed25519 key pair on your server in a directory outside your repository:

```sh
node binance-api-key.mts keypair --out /path/to/private/binance-ed25519.pem
node binance-api-key.mts keypair --type rsa --out /path/to/private/binance-rsa.pem
```

Each command writes the private key with owner-only permissions on Linux and macOS, and writes the public key to the same path followed by `.pub`. It refuses to overwrite existing files. In Binance API Management, choose a self-generated key and register only the public key. Then restrict the new key with a strict IP whitelist and minimum permissions.

Set the path to the private key instead of setting an HMAC secret:

```dotenv
BINANCE_TESTNET_API_KEY=your_testnet_api_key
BINANCE_TESTNET_API_SECRET_PATH=/path/to/private/binance-ed25519.pem
```

For production use `BINANCE_API_SECRET_PATH`, and for Demo Trading use `BINANCE_DEMO_API_SECRET_PATH`. The checker requires exactly one of the HMAC secret or private key path. It reads the PEM file and passes its contents to the SDK as `api_secret`. The SDK detects Ed25519, RSA and HMAC and signs accordingly. Protect the private key file and never upload it.

To load a production private key in your own application:

<<< @/../examples/ed25519-client.ts

The same `api_secret` option works on `USDMClient`, `CoinMClient`, `WebsocketClient` and `WebsocketAPIClient`. `session.logon` on the WebSocket API uses an Ed25519 key.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env binance-api-key.mts stream --env testnet
node --env-file=.env binance-api-key.mts stream --env production
```

This command subscribes to Spot user data through Binance's WebSocket API and closes the connection after Binance confirms the subscription. With an Ed25519 key, the SDK authenticates the session and subscribes. With an HMAC or RSA key, it sends a signed subscription request. The command fails if the subscription fails or no confirmation arrives within 15 seconds. A read-only key with a strict IP whitelist is sufficient for this check. See [Binance private streams](/guides/private-streams) to keep a connection open and process account events.

## Check Binance subaccount API keys {#subaccounts}

Create a separate key for each subaccount application, with a strict IP whitelist and only the permissions that application needs. Put the subaccount key and its secret or private key path in a separate protected environment file, then run:

```sh
node --env-file=.env.subaccount binance-api-key.mts check --env production --profile spot
```

Checking with the subaccount's own key reports all of that key's permissions, including withdrawals and transfers, without giving a master account key to the application. Add every environment file to `.gitignore`.

## Rotate or revoke a Binance API key {#rotate}

1. Create a replacement key on the same account and in the same environment. Apply the same strict IP whitelist and minimum permissions. You can use rotation to replace an existing HMAC key with an Ed25519 key.
2. Keep the current credentials in their existing variables. Add the replacement in `BINANCE_TESTNET_NEW_API_KEY` and `BINANCE_TESTNET_NEW_API_SECRET`. For production, use the prefix `BINANCE_NEW`; for Demo Trading, use `BINANCE_DEMO_NEW`. For Ed25519 or RSA, use the corresponding `_API_SECRET_PATH` variable, for example `BINANCE_NEW_API_SECRET_PATH`.
3. Compare the two keys:

```sh
node --env-file=.env binance-api-key.mts rotate --env production --profile read-only
```

4. Deploy the replacement to the variables used by your application, restart the application and reconnect private WebSocket streams.
5. Confirm that the application works, then delete the old key in Binance API Management and remove its secret from your servers.

The comparison checks that both keys read the same account. On production, it also audits the replacement and lists added and removed permissions. It does not create, change or delete any keys. If the current key has already been deleted, check the replacement directly with `check`. If you suspect that a key has leaked, delete it in Binance API Management immediately, review recent account activity and open orders, then deploy a replacement.

## Common failures

| Code or symptom | What to check |
| --- | --- |
| `-1021` | The timestamp is outside the receive window. Run the `clock` command and synchronise the server clock. See [authentication](/guides/authentication#signing-and-timestamps). |
| `-1022` | The signature is invalid. Check the matching secret or private key, and load the complete PEM file for Ed25519 or RSA. |
| `-2014` | The API key format is invalid, often because the value is empty or truncated. |
| `-2015` | The key, IP address or permissions were not accepted. Check the environment, the server's outbound IP address and the permissions granted to the key. See [Why does Binance return error -2015?](/faq/why-does-binance-return-error-2015) |
| HTTP `418` or `429` | The request rate is too high. Wait before sending more requests. See [rate limits](/guides/rate-limits). |
| HTTP `403` or `451` | Check whether this server can access Binance and whether a network filter is blocking requests. |

Do not log whole SDK errors: they can include credentials or signatures in request URLs. The checker prints only selected error codes and fixed diagnostic messages.

## Frequently asked questions {#faq}

### Does the Binance API need an API key?

No key is needed for public market data such as prices, order books and candles. Account balances, orders and private user data streams require a Binance API key.

### Which Binance API key type should I use?

Binance recommends Ed25519. You register the public key with Binance and keep the private key on your server. Binance also supports RSA and existing HMAC keys.

### Can I use the same Binance API key for production, Testnet and demo trading?

No. Production, Spot Testnet and Demo Trading issue separate API keys. Select the matching environment on every REST and WebSocket client.

### How do I check the permissions of a Binance API key?

Call getApiKeyPermissions() on MainClient from the binance SDK. For a production key, the response shows whether IP restrictions are enabled and which permissions the key has.

### What does Binance error -2015 mean?

Binance did not accept the API key, the IP address or the key permissions. Check that the key belongs to the selected environment, that your server's outbound IP address is allowed and that the key has the required permission.

## Complete Binance API key program {#complete-program}

::: details Save as binance-api-key.mts

<<< @/../examples/binance-api-key.ts

:::

## Related Binance API guides {#next-steps}

- [Binance API in Node.js and TypeScript](/guides/binance-api-nodejs)
- [Binance authentication and signatures](/guides/authentication)
- [Binance Spot API](/guides/binance-spot-api)
- [Binance Futures API](/guides/futures-api)
- [Binance Testnet and demo trading](/guides/testing-environments)
- [Binance error handling](/guides/errors)
- [Connect AI agents with a read-only Binance MCP server](/guides/binance-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Bybit API keys](https://docs.siebly.com/bybit/guides/api-key.html)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
