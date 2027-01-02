---
title: "Bitget API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create a Bitget API key and passphrase, restrict its IP addresses and permissions, and check UTA V3, Classic V2 and private WebSocket access with bitget-api."
faq:
  - q: "Does the Bitget API need an API key?"
    a: "Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require an API key, API secret and passphrase."
  - q: "What is the Bitget API passphrase?"
    a: "It is a password you choose when you create the API key. It is separate from your Bitget account password. Bitget cannot recover a forgotten passphrase, and you cannot change it, so delete the key and create a new one."
  - q: "How do I check the permissions of a Bitget API key?"
    a: "For a Unified Trading Account, call getAccountInfo() on RestClientV3. For a Classic account, call getSpotAccount() on RestClientV2. Both return the key permissions and the IP whitelist."
  - q: "Can I use a live Bitget API key for demo trading?"
    a: "No. Create a separate demo API key in Bitget Demo mode and set demoTrading to true on both the REST and WebSocket clients."
  - q: "How do I revoke a Bitget API key?"
    a: "Delete the key in Bitget API Key Management. If the key has leaked, delete it immediately and then create a replacement with a new secret and passphrase."
---

# Bitget API key: create, secure and check keys in TypeScript

A Bitget API key lets your server read account balances, place orders and subscribe to private WebSocket streams. Bitget credentials have three parts: the **API key** and **secret key**, which Bitget generates, and the **passphrase**, which you choose. Public market data does not need a key.

This guide shows you how to create these credentials and use the [bitget-api](https://www.npmjs.com/package/bitget-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before deploying an application. It covers Unified Trading Accounts (UTA) with the V3 API and Classic accounts with the V2 API. For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals and transfers disabled.

## Create a Bitget API key {#create}

1. Sign in to Bitget with the account or sub-account that your application should access.
2. Open [API Key Management](https://www.bitget.com/account/newapi) and create a new API key. Choose a system-generated key so that the SDK can sign requests with HMAC-SHA256.
3. Give the key a label that identifies the application, such as a reporting service or an order management service.
4. Choose a unique passphrase and save it in a secret manager. Do not reuse your Bitget account password or the passphrase of another API key.
5. Select only the permissions the application needs. Start with read-only access.
6. Bind the key to the outbound IP addresses of your server. If the server sends requests through a proxy, use the address that Bitget sees.
7. Complete the security verification and immediately save the API key, secret key and passphrase together in your secret manager.

See the [Bitget API quick start](https://www.bitget.com/api-doc/uta/guide) for the current instructions. Bitget cannot retrieve a forgotten passphrase, and a passphrase cannot be changed after the key is created. If you lose it, delete the key and create another one.

Never put these credentials in a browser bundle, mobile application, source control or logs. If your website needs to show account data, make the signed request from your own server after authenticating the user.

## Choose Bitget API key permissions {#permissions}

Bitget recommends Unified Trading Accounts for new integrations. Classic accounts remain available for existing integrations. Choose the SDK client that matches your account; see [Bitget clients](/clients).

| Application | Unified Trading Account permissions | Classic permissions | Profile in this guide |
| --- | --- | --- | --- |
| Public market data only | No API key | No API key | None |
| Balances, reports and monitoring | Read-only account management (`uta_mgt`) and, if needed, read-only trading information (`uta_trade`) | Read-only permissions for the products you need, such as `stor` for Spot | `read-only` |
| Placing orders and reading account data | Read and write trading (`uta_trade`) | `stow` for Spot, or `coow` and `cpow` for futures | `trade` |

On a UTA key, the overall mode is returned in `permType`. Both the mode and the list of permissions matter: `uta_trade` on a read-only key only reads trading information, whereas on a read and write key it allows placing and cancelling orders. Similarly, `uta_mgt` on a read and write key allows changes to account settings such as leverage and holding mode. The default trade profile therefore flags `uta_mgt` on a read and write key.

The checker accepts the `permType` spellings that Bitget returns: `read-only`, `read_only` and `readonly` for read-only keys, and `read-and-write` and `read_and_write` for read and write keys.

Leave withdrawal, transfer, copy trading and sub-account management permissions disabled. Use a separate key for each application and each environment. To limit the funds an application can reach, create its key under a dedicated sub-account. A sub-account can manage its own keys only after the main account enables **API Key Management** in the sub-account permission settings. The main account can still view, edit or delete any key belonging to its sub-accounts.

## Restrict the key to your server IP addresses {#ip-whitelist}

Bitget allows up to 60 IP addresses per API key. Bind only the addresses your application uses. If you move to another server, add the new server's address before moving the application, then remove the old address.

Run the checker from the same server as your application. The checker reads the whitelist saved at Bitget from the `ips` field and accepts only specific IPv4 or IPv6 addresses. It flags an empty whitelist, which means the key is not restricted by IP address.

## Store and load Bitget credentials {#store}

Use Node.js 24 and install the SDK:

```sh
npm install bitget-api
```

Create a private `.env` file and add `.env` and `.demo.env` to `.gitignore`:

```dotenv
BITGET_API_KEY=your_api_key
BITGET_API_SECRET=your_api_secret
BITGET_API_PASSPHRASE=your_api_passphrase
BITGET_EXPECTED_IPS=192.0.2.10
BITGET_EXPECTED_UID=123456789
```

Replace the placeholders with your own values. On Linux and macOS, run `chmod 600 .env` to restrict access to this file. In production, load the credentials from your secret manager instead.

`BITGET_EXPECTED_IPS` and `BITGET_EXPECTED_UID` are optional. The first lists the exact addresses expected in the key's whitelist, separated by commas. The second is the Bitget user ID of the account or sub-account that should own the key. The 192.0.2.10 address above is reserved for documentation, so replace it with your server's address.

## Run the Bitget API key checker {#check}

Save the [complete program](#complete-program) as `bitget-api-key.mts`. Running it without arguments, or with `clock`, reads the public Bitget server time and compares it with the local clock. This needs no credentials.

```sh
node bitget-api-key.mts clock
node --env-file=.env bitget-api-key.mts local
node --env-file=.env bitget-api-key.mts check --balances
node --env-file=.env bitget-api-key.mts check --profile trade
node --env-file=.env bitget-api-key.mts check --subaccount
```

The `local` command sends no requests. It checks that all three credentials are present, have no leading or trailing whitespace, and are not placeholders. It cannot tell whether Bitget will accept them.

The default commands check a live Unified Trading Account. The `check` command calls [`getAccountInfo()`](/api/classes/RestClientV3#getaccountinfo) and prints the permissions, whether the key is read-only, whether it belongs to a sub-account and the number of whitelisted addresses. It does not print credentials, balances, user IDs or IP addresses.

- The default `read-only` profile requires a read-only key and rejects any write permission.
- The `trade` profile requires a read and write key with `uta_trade`. Add `--management` only if the application really needs to change UTA account settings and you have enabled `uta_mgt`.
- `--subaccount` fails unless the key belongs to a sub-account.
- `--balances` reads [`getBalances()`](/api/classes/RestClientV3#getbalances) after the key passes the audit and prints only the number of assets returned.

The checker never places orders, changes account settings or moves funds. It exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

## Check a Classic Bitget API key {#classic}

Add `--account classic` to use the V2 API:

```sh
node --env-file=.env bitget-api-key.mts check --account classic --balances
node --env-file=.env bitget-api-key.mts check --account classic --profile trade --product spot
node --env-file=.env bitget-api-key.mts check --account classic --profile trade --product futures
```

This calls [`getSpotAccount()`](/api/classes/RestClientV2#getspotaccount), which returns the key permissions in `authorities`. With `--balances`, it reads Classic Spot assets. The read-only profile accepts the documented Classic read permissions.

The Classic trade profile defaults to Spot (`stow`). Use `--product futures` for futures (`coow` or `cpow`), or `--product spot-futures` when the same application needs both. Write permissions outside the selected product are reported as problems, as are transfers (`wtow`) and withdrawals (`wwow`).

The checker does not switch between UTA and Classic automatically. If Bitget returns error `40084`, the account is in Classic mode and the V3 API cannot be used for that account. Run the check again with `--account classic`.

## Use a Bitget API key in your application {#use}

```ts
import { RestClientV3 } from "bitget-api";

const apiKey = process.env.BITGET_API_KEY;
const apiSecret = process.env.BITGET_API_SECRET;
const apiPass = process.env.BITGET_API_PASSPHRASE;
if (!apiKey || !apiSecret || !apiPass) {
  throw new Error("Set BITGET_API_KEY, BITGET_API_SECRET and BITGET_API_PASSPHRASE.");
}

const client = new RestClientV3({ apiKey, apiSecret, apiPass });
const { data } = await client.getAccountInfo();
console.log({
  permissionMode: data.permType,
  permissions: data.permissions,
  ipRestricted: Boolean(data.ips),
});
```

For each private REST request, the SDK creates a Base64-encoded HMAC-SHA256 signature over the timestamp, HTTP method, request path, query string and body. It sends the API key, signature, timestamp and passphrase in the `ACCESS-KEY`, `ACCESS-SIGN`, `ACCESS-TIMESTAMP` and `ACCESS-PASSPHRASE` headers. Bitget rejects requests whose timestamp differs from its server time by more than 30 seconds. Keep the server clock synchronised with NTP; the checker reports a problem when the difference reaches 5 seconds.

Store all three credentials on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed. If you import the complete program into your application, you can call `loadCredentials()` and create a `KeyClient` at startup to enforce the same policy. Importing the program does not run its command-line interface.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env bitget-api-key.mts stream
node --env-file=.env bitget-api-key.mts stream --account classic
```

This command first audits the key against the selected profile. If the audit passes, it subscribes to the private account stream: the `account` topic on `WebsocketClientV3` for UTA, or the Spot `account` channel on `WebsocketClientV2` for Classic. It closes the connection when Bitget confirms that subscription. It fails if Bitget reports an error, the connection drops, or no confirmation arrives within 15 seconds. It does not print account events.

A read-only key with a strict IP whitelist is sufficient for this check. See [Bitget private account updates](/guides/private-streams) to process a continuous stream.

## Check a Bitget demo API key {#demo}

1. Sign in to Bitget and switch to **Demo mode**.
2. Open **Personal Center**, then **API Key Management**, and create a **Demo API Key**.
3. Save the demo credentials in a separate protected `.demo.env` file:

```dotenv
BITGET_DEMO_API_KEY=your_demo_api_key
BITGET_DEMO_API_SECRET=your_demo_api_secret
BITGET_DEMO_API_PASSPHRASE=your_demo_api_passphrase
```

Apply a strict IP whitelist and minimum permissions to demo keys as well. Then run:

```sh
node --env-file=.demo.env bitget-api-key.mts check --env demo
node --env-file=.demo.env bitget-api-key.mts stream --env demo
```

With `--env demo`, the checker loads only the demo variables and sets `demoTrading: true` on the REST and WebSocket clients. The SDK adds the demo trading header to REST requests and selects the demo WebSocket service. The checker refuses demo credentials that reuse a live API key or secret loaded into the same environment. Not every production endpoint is available in demo trading; see [Bitget Demo trading](/guides/testing-environments).

## Rotate or revoke a Bitget API key {#rotate}

1. Create a replacement key under the same account or sub-account, with the same strict IP whitelist and minimum permissions, and choose a new passphrase.
2. Keep the current credentials in their existing variables. Add the replacement in `BITGET_NEW_API_KEY`, `BITGET_NEW_API_SECRET` and `BITGET_NEW_API_PASSPHRASE`. For demo trading, use `BITGET_DEMO_NEW_API_KEY`, `BITGET_DEMO_NEW_API_SECRET` and `BITGET_DEMO_NEW_API_PASSPHRASE`.
3. Compare the two keys:

```sh
node --env-file=.env bitget-api-key.mts rotate --profile read-only
```

The command audits the replacement, confirms that both keys belong to the same account and lists any permissions added or removed. Problems with the current key are reported separately, so you can still replace an overly permissive key with a restricted one.

4. Deploy the replacement to the variables used by your application, restart the application and reconnect private WebSocket streams.
5. Confirm that the application works, then delete the old key from **API Key Management**. Remove its credentials from deployment files and secret managers.

If a key has leaked, delete it in Bitget immediately before creating a replacement. If the current key has already been deleted, set `BITGET_EXPECTED_UID` so that the rotation command can verify the replacement account, or check the replacement on its own with `check`.

## Fix Bitget API key authentication errors {#errors}

| Code or symptom | What to check |
| --- | --- |
| `40001`, `40002`, `40003` | The key, secret or signature is missing. Check that the application loaded all three environment variables. |
| `40006` | The API key is invalid. Check for copying errors, confirm that you selected the live or demo environment matching the key, and check whether the key was deleted. |
| `40008` | The request timestamp expired. Run `clock` and synchronise the server clock with NTP. |
| `40009` | The signature is invalid. Use the secret issued with this API key. This SDK uses HMAC signing, so use a system-generated HMAC key. |
| `40084` or `25245` | The selected API does not match the account mode. Use `--account classic` for a Classic account and the default UTA client for a Unified Trading Account. |
| HTTP `429` | Rate limit reached. Wait before running the check again. |
| Passphrase or IP rejection | Use the passphrase chosen for this API key, not your account password, and add the server's current outbound IP address to the key's whitelist. |

The checker prints only the error code and a fixed explanation, never the raw response, which could contain account details. See [Bitget error handling](/guides/errors) and the [Bitget API error codes](https://www.bitget.com/api-doc/uta/error).

## Frequently asked questions {#faq}

### Does the Bitget API need an API key?

Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require an API key, API secret and passphrase.

### What is the Bitget API passphrase?

It is a password you choose when you create the API key. It is separate from your Bitget account password. Bitget cannot recover a forgotten passphrase, and you cannot change it, so delete the key and create a new one.

### How do I check the permissions of a Bitget API key?

For a Unified Trading Account, call `getAccountInfo()` on `RestClientV3`. For a Classic account, call `getSpotAccount()` on `RestClientV2`. Both return the key permissions and the IP whitelist.

### Can I use a live Bitget API key for demo trading?

No. Create a separate demo API key in Bitget Demo mode and set `demoTrading` to `true` on both the REST and WebSocket clients.

### How do I revoke a Bitget API key?

Delete the key in Bitget API Key Management. If the key has leaked, delete it immediately and then create a replacement with a new secret and passphrase.

## Complete Bitget API key program {#complete-program}

::: details Save as bitget-api-key.mts

<<< @/../examples/bitget-api-key.ts

:::

## Related Bitget API guides {#next-steps}

- [Bitget API in Node.js and TypeScript](/guides/bitget-api-nodejs)
- [Bitget authentication](/guides/authentication)
- [Bitget Demo trading](/guides/testing-environments)
- [Bitget API orders](/guides/orders)
- [Bitget error handling](/guides/errors)
- [Connect AI agents with a read-only Bitget MCP server](/guides/bitget-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Coinbase API key setup](https://docs.siebly.com/coinbase/guides/api-key.html)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript SDK on Siebly.io](https://siebly.io/sdk/bitget/javascript)
