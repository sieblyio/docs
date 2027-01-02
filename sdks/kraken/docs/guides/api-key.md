---
title: "Kraken API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create Kraken Spot and Futures API keys, set permissions and IP restrictions, and check keys, nonces and private WebSockets with @siebly/kraken-api."
faq:
  - q: "Does the Kraken API need an API key?"
    a: "Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require a Kraken API key and private key."
  - q: "Can I use the same Kraken API key for Spot and Futures?"
    a: "No. Kraken issues separate keys for Spot and Futures REST APIs. Use a Spot key with SpotClient and a Futures key with DerivativesClient."
  - q: "Which permissions should a Kraken API key have?"
    a: "For monitoring, enable Query Funds and the order and trade queries the application needs. Add order creation, modification or cancellation only for trading, and enable WebSocket access only for private streams. Leave withdrawals disabled and set a strict IP whitelist on every key."
  - q: "Where is the API secret on Kraken?"
    a: "Kraken calls the API secret the private key. Pass it to apiSecret in the SDK exactly as Kraken issued it. The SDK decodes the base64 value when signing requests."
  - q: "Can I reset the nonce of a Kraken Spot API key?"
    a: "No. Kraken does not allow a Spot key's nonce to be reset to a lower value. Create a new API key if the existing nonce cannot be recovered, for example because an earlier client sent a value far above the current time."
  - q: "Do Kraken API keys expire?"
    a: "You can set an optional expiration date when configuring a Spot API key. The returned valid_until field contains that time, or 0 when no expiration is set."
---

# Kraken API key: create, secure and check keys in TypeScript

A Kraken API key gives your server access to private account data, orders and WebSocket streams. Kraken issues each key as an **API key** and a **private key**, which the SDK calls the API secret. Public market data does not need a key.

Create separate keys for Spot and Futures. Then use the [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) TypeScript SDK from [Siebly](https://siebly.io/) to inspect each key before deploying an application. Restrict every key with a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals disabled.

## Create a Kraken Spot API key {#create}

1. Sign in to Kraken Pro.
2. Open the account menu in the upper-right corner and select **Settings**.
3. Open the **API** tab and select **Create API key**.
4. Give the key a unique name that identifies the application, such as a reporting service.
5. Select only the permissions that application needs.
6. Under **IP Address Restriction**, add the public outbound IP address of your server. If requests pass through a proxy, add the address that Kraken sees.
7. Enable the **WebSocket interface** if the application subscribes to private WebSocket streams.
8. Optionally, set **Key Expiration** for a temporary key. Use **Query Start/End Date/Time** to limit the historical data a reporting key can read.
9. Leave **Custom Nonce Window** disabled unless your application receives nonce errors because requests arrive out of order.
10. Select **Generate key** and save the API key and private key in a secret manager.

See [Kraken's instructions for creating an API key on Kraken Pro](https://support.kraken.com/articles/how-to-create-an-api-key-on-kraken-pro) for the current website steps. Keep the QR code for a key as private as the credentials themselves.

Kraken also lets you add two-factor authentication to an API key through the Security page. A client using that key must then supply the one-time password as `otp` on private REST requests. The complete program in this guide is written for keys without this additional API key authentication.

## Choose minimum permissions {#permissions}

Kraken returns the permissions of a Spot key as identifiers. The following table maps those identifiers to their uses.

| Permission | Purpose | Recommended use |
| --- | --- | --- |
| `query-funds` | Read account balances | Balance monitoring and trading applications |
| `query-open-trades` | Read open orders and positions | Order monitoring and trading applications |
| `query-closed-trades` | Read closed orders and trade history | Historical reporting |
| `modify-trades` | Create and modify orders | Only applications that place orders |
| `close-trades` | Cancel orders | Only applications that need to cancel orders |
| `query-ledger` | Read ledger entries | Accounting and reporting |
| `create-ws-token` | Obtain a private WebSocket token | Applications with private WebSocket subscriptions |
| `export-data` | Create, retrieve and remove data exports | A separate reporting key, if required |
| `add-funds`, `earn-funds` | Deposit funds and use Earn | Leave disabled for monitoring and trading |
| `withdraw-funds` | Withdraw funds | Leave disabled |
| `add-withdraw-address`, `update-withdraw-address` | Add or change withdrawal addresses | Leave disabled |

Create a separate key for each application. That lets you delete one key without interrupting other services, and each key keeps its own nonce sequence. Apply an IP whitelist to read-only keys too, because they can still expose private account information.

## Create a separate Kraken Futures API key {#futures}

Kraken uses different API keys for its Spot and Futures REST APIs.

| | Spot and margin | Futures |
| --- | --- | --- |
| Where to create the key | Kraken Pro **Settings**, **API** tab | Kraken Derivatives **Settings**, API panel |
| SDK REST client | `SpotClient` | `DerivativesClient` |
| Inspect the current key | `SpotClient.getApiKeyInfo()` | `DerivativesClient.checkApiKeyV3()` |
| Authentication headers | `API-Key`, `API-Sign` | `APIKey`, `Authent` |
| REST nonce | Required and included in the request body | Optional header; the SDK omits it |
| Permission model | Individual permissions | General access and withdrawal access levels |

1. Sign in to Kraken Derivatives and open **Settings** from the menu under your name.
2. Select **Create Key** in the API panel.
3. For **General API**, choose **Read Only** for monitoring. Choose **Full Access** only for an application that places or cancels Futures orders.
4. For **Withdrawal API**, choose **No Access**.
5. Create the key and apply any IP restriction available in the Futures API key settings, limiting access to your server's outbound address.
6. Save the public and private keys immediately. Kraken shows the Futures private key only once.
7. Run the Futures key check below and confirm that the returned IP whitelist is present.

See [Kraken's instructions for creating a Derivatives API key](https://support.kraken.com/articles/360022839451-how-to-create-an-api-key-for-kraken-derivatives). If the Futures check reports no IP whitelist, add the restriction in the Futures key settings before using the key.

`DerivativesClient.checkApiKeyV3()` returns `allowedCidrBlock`, and newer responses also include `allowedCidrBlocks`. The program checks both fields. It also reads `permissions.general` and `permissions.transfer`, each of which is `NO_ACCESS`, `READ_ONLY` or `FULL_ACCESS`.

## Store the credentials {#store}

Use Node.js 24 or later and install the SDK:

```sh
npm install @siebly/kraken-api
```

Save the credentials in a private `.env` file on your server, or inject them from a secret manager. Include only the product your application uses:

```dotenv
KRAKEN_API_KEY=your_spot_api_key
KRAKEN_API_SECRET=your_spot_private_key
KRAKEN_FUTURES_API_KEY=your_futures_api_key
KRAKEN_FUTURES_API_SECRET=your_futures_private_key
```

Add `.env` to `.gitignore` and restrict file access with `chmod 600 .env`. Never put credentials in browser code, mobile app bundles, shared logs or source control. Keep the `KRAKENTRACE` environment variable unset when handling private account data, because it enables SDK output of request and response details.

Pass the private key exactly as Kraken issued it. Both clients decode the base64 private key and sign requests with HMAC-SHA512. For Spot, the SDK hashes the nonce and request data with SHA-256 and includes the request path in the signed message. For Futures, it signs the request parameters and the endpoint path with an empty nonce.

## Check a key with the SDK {#inline}

This small program reads the settings of a Spot key:

```ts
import { SpotClient, type SpotApiKeyInfo } from "@siebly/kraken-api";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

const client = new SpotClient(
  {
    apiKey: required("KRAKEN_API_KEY"),
    apiSecret: required("KRAKEN_API_SECRET"),
  },
  { timeout: 10_000 },
);

const response = await client.getApiKeyInfo();
const info: SpotApiKeyInfo = response.result;
console.log({
  permissions: info.permissions,
  hasIpWhitelist: info.ip_allowlist.length > 0,
  hasExpiry: info.valid_until !== "0",
  nonceWindow: info.nonce_window,
});
```

Save it as `check-kraken.mts` and run `node --env-file=.env check-kraken.mts`. For Futures, create a `DerivativesClient` with the Futures credentials and call `checkApiKeyV3()`, which returns the key details directly. Neither key information endpoint needs an account or trading permission.

The SDK methods for checking keys are:

| Task | Method |
| --- | --- |
| Read Spot key permissions, IP whitelist, expiry and nonce window | `SpotClient.getApiKeyInfo()` |
| Read Futures key permissions and IP restrictions | `DerivativesClient.checkApiKeyV3()` |
| Read Spot balances | `SpotClient.getAccountBalance()` |
| Read Spot open orders | `SpotClient.getOpenOrders()` |
| Read Futures accounts | `DerivativesClient.getAccounts()` |
| Read Futures open orders | `DerivativesClient.getOpenOrders()` |
| Obtain a Spot WebSocket token | `SpotClient.getWebSocketsToken()` |

## Run the complete check {#run}

Copy the [complete program](#complete-program) into `kraken-api-key.mts`, then run:

```sh
node kraken-api-key.mts clock
node --env-file=.env kraken-api-key.mts local
node --env-file=.env kraken-api-key.mts check --account --orders
node --env-file=.env kraken-api-key.mts check --product futures --account --orders
```

- `clock` reads the public Kraken Spot server time without using credentials. It fails if the local clock differs by five seconds or more.
- `local` checks that the credential variables are present and that the private key is valid base64, without sending requests.
- `check` reads the current key's permissions and IP whitelist. For Spot, it also reports expiry, the nonce window and whether historical queries are restricted.

`--product` defaults to `spot`. By default, the program accepts only read-only keys and fails if the key has no IP whitelist, has write permissions, has an unrecognised permission or has expired. A notice appears when a Spot key expires within seven days or has a custom nonce window.

The program exits with status `1` if a check fails. Its output contains counts and permission names, not credentials, key names, account identifiers, IP addresses, balances or WebSocket tokens.

To check a trading key, list the write permissions allowed for that application:

```sh
node --env-file=.env kraken-api-key.mts check --allow modify-trades,close-trades --account --orders
node --env-file=.env kraken-api-key.mts check --product futures --allow full-access --account --orders
```

For Spot, `--allow` accepts `modify-trades` and `close-trades`. For Futures, it accepts `full-access`. Withdrawals, deposits, Earn, exports, withdrawal address changes and Futures transfer write access always fail the check.

`--account` counts Spot asset balances or Futures accounts. `--orders` counts open orders. Both run only after the key passes the policy check and send requests sequentially. None of these commands places or cancels orders, transfers funds, or creates, modifies or deletes API keys.

### Require specific IP addresses {#expected}

Add either or both optional variables to your environment:

```dotenv
KRAKEN_EXPECTED_IPS=192.0.2.10
KRAKEN_FUTURES_EXPECTED_IPS=192.0.2.10
```

Replace the example values with your own. The expected addresses and the whitelist returned by Kraken must contain the same individual IP addresses. The program accepts IPv4 addresses with `/32` and IPv6 addresses with `/128`, and flags broader ranges and empty whitelists.

When the server moves to a new outbound address, add the new address to the key before the move and remove the old address afterwards.

## Understand Kraken nonces {#nonce}

Kraken Spot requires an increasing nonce for each API key. The SDK uses the current time in milliseconds and increments the previous value when another request from the same client occurs in the same millisecond or the clock moves backwards.

Each client instance maintains its own nonce. If several clients or processes use the same key, they can generate duplicate nonces, or sign asynchronously so that a later request arrives first. To avoid this:

- Reuse one Spot client per API key within an application.
- Await each private request before sending the next one with the same key, or put those requests through a single queue.
- Give independently running services separate API keys.
- Keep the server clock synchronised.

The Spot WebSocket client obtains its authentication token through its own REST client, including when it reconnects. If the application reads REST data and private streams at the same time, give the WebSocket client its own restricted API key to avoid nonce conflicts.

A **Custom Nonce Window** lets Kraken accept some nonces that arrive slightly out of order. A wider window also allows older signed requests to remain acceptable, so leave it at zero or use the smallest value needed. Kraken cannot reset an existing Spot key's nonce. If a client has sent a nonce in microseconds, for example, subsequent millisecond nonces are rejected; replace that key.

The Futures REST API treats the nonce as optional. `DerivativesClient` omits the `Nonce` header and signs with an empty nonce, so the manual nonce-ordering advice above mainly concerns Spot.

## Rotate or revoke a Kraken API key {#rotate}

1. Create a replacement key for the same account and product, with the same minimum permissions and a strict IP whitelist.
2. Keep the current credentials in the existing variables and add the replacement credentials:

```dotenv
KRAKEN_NEW_API_KEY=your_new_spot_api_key
KRAKEN_NEW_API_SECRET=your_new_spot_private_key
KRAKEN_FUTURES_NEW_API_KEY=your_new_futures_api_key
KRAKEN_FUTURES_NEW_API_SECRET=your_new_futures_private_key
```

3. Run the rotation check from the deployment server:

```sh
node --env-file=.env kraken-api-key.mts rotate --account
node --env-file=.env kraken-api-key.mts rotate --product futures --allow full-access --account --orders
```

4. Restart the application with the replacement credentials. Create new private WebSocket connections so they use the new key.
5. Confirm that the application works, then delete the old key in the API settings of Kraken Pro or Kraken Derivatives. Remove the old credentials and the temporary replacement variables from your environment files.

The rotation check confirms that both keys belong to the same account and audits the replacement. It fails if the replacement lacks a permitted permission that the current key has. The replacement can pass even when the current key has excessive permissions. The current key must still authenticate so that the program can compare the two accounts.

If the current key has leaked, delete it immediately on Kraken and create a replacement, rather than waiting for a planned rotation. Then review recent orders, withdrawals and transfers, and check the replacement with `check`. Update every service that stored the old key, because repeated requests with a deleted key can temporarily lock out other API keys from the same IP address.

## Check private WebSocket access {#stream}

For the Spot balance stream, enable `create-ws-token`; you can also grant `query-funds` to read an initial balance through REST. For Futures, use a separate Futures key with read-only access.

```sh
node --env-file=.env kraken-api-key.mts stream
node --env-file=.env kraken-api-key.mts stream --product futures
```

This command first audits the key, then opens a private WebSocket, subscribes to `balances`, waits up to 15 seconds for a successful subscription response and closes the connection. It does not print account updates.

For Spot, `WebsocketClient` obtains a token through the Kraken Spot REST API and attaches it to private subscriptions. Kraken Spot WebSocket tokens are valid for 15 minutes. Use `WS_KEY_MAP.spotPrivateV2` for `balances` or `executions`; the `executions` channel reports orders and trades.

For Futures, the SDK connects with `WS_KEY_MAP.derivativesPrivateV1`, requests a challenge and signs it with the Futures private key. Kraken has announced that this Derivatives WebSocket will stop working on **1 March 2027**. Its replacement, the [Unified WebSocket](https://docs.kraken.com/exchange/guides/futures/websockets), uses a token obtained with a Kraken Spot API key; Derivatives API keys do not authenticate to it. The published `@siebly/kraken-api` 1.3.1 uses the Derivatives WebSocket for private Futures streams. See [WebSocket subscriptions](/guides/websockets) for the status of Unified streams in the SDK.

For an ongoing subscription and recovery after disconnects, see [private account updates](/guides/private-streams).

## Check keys without placing orders {#testing}

Kraken Spot has no public testnet, and Kraken retired the public Futures demo environment on 14 July 2026. The SDK throws an error if `testnet` is set to `true`. Use the read-only checks in this guide on production credentials with minimum permissions. See [testing without orders](/guides/testing-environments) for other ways to test an application.

## Fix Kraken API key authentication errors {#errors}

| Error | What to check |
| --- | --- |
| `EAPI:Invalid key` | Check that the key exists, has not expired and is a Spot key. Also review the key's IP Address Restriction. Stop retrying until the configuration is fixed. |
| `EAPI:Invalid signature` | Use the private key issued with this API key. Remove copied whitespace and pass the original base64 value without decoding it yourself. |
| `EAPI:Invalid nonce` | Run `clock` and synchronise the server clock. Find other clients or processes using the same key and send their private requests sequentially or give them separate keys. If an earlier nonce was far ahead of the current time, create a new key. |
| `EGeneral:Permission denied` | Read the key's permissions with `check`. Add only the permission required by the request, and check any restriction on historical query dates. |
| `EGeneral:Temporary lockout` | Find and stop the client sending a deleted or invalid key. Kraken can lock out every API key used from that IP address. |
| Error mentioning `otp` | The key requires an additional two-factor authentication value. Supply a valid value with the private REST request. |
| Futures `authenticationError` or HTTP `401` | Use a Futures key with `--product futures`, together with its matching private key. Check the IP restrictions. |
| Futures `nonceDuplicate` or `nonceBelowThreshold` | A request included an invalid optional nonce. The SDK omits this header for Futures REST requests. |
| HTTP `429` or Futures `apiLimitExceeded` | The rate limit was reached. Wait before retrying and see [error handling](/guides/errors). |
| The IP whitelist contains an entry that is not an individual IP address | The program's strict policy rejects address ranges and unrestricted values. Use individual server addresses. |

The complete program reports a fixed description for each known error instead of printing raw exceptions, which could contain request details. It does not retry failed authentication requests.

## Kraken API key FAQ {#faq}

### Does the Kraken API need an API key?
Public market data such as prices, order books and candles does not need a key. Reading account balances, placing orders and subscribing to private WebSocket streams require a Kraken API key and private key.

### Can I use the same Kraken API key for Spot and Futures?
No. Kraken issues separate keys for Spot and Futures REST APIs. Use a Spot key with SpotClient and a Futures key with DerivativesClient.

### Which permissions should a Kraken API key have?
For monitoring, enable Query Funds and the order and trade queries the application needs. Add order creation, modification or cancellation only for trading, and enable WebSocket access only for private streams. Leave withdrawals disabled and set a strict IP whitelist on every key.

### Where is the API secret on Kraken?
Kraken calls the API secret the private key. Pass it to apiSecret in the SDK exactly as Kraken issued it. The SDK decodes the base64 value when signing requests.

### Can I reset the nonce of a Kraken Spot API key?
No. Kraken does not allow a Spot key's nonce to be reset to a lower value. Create a new API key if the existing nonce cannot be recovered, for example because an earlier client sent a value far above the current time.

### Do Kraken API keys expire?
You can set an optional expiration date when configuring a Spot API key. The returned valid_until field contains that time, or 0 when no expiration is set.

## Complete Kraken API key program {#complete-program}

::: details Save as kraken-api-key.mts

<<< @/../examples/kraken-api-key.ts

:::

## Related Kraken API guides {#next-steps}

- [Kraken API in Node.js and TypeScript](/guides/kraken-api-nodejs)
- [Kraken authentication and account balances](/guides/authentication)
- [Kraken Futures API](/guides/kraken-futures-api)
- [Kraken private account updates](/guides/private-streams)
- [Kraken error handling](/guides/errors)
- [Connect AI agents with a read-only Kraken MCP server](/guides/kraken-mcp-server)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
- [Gate.io API key setup](https://docs.siebly.com/gateio/guides/api-key.html)
