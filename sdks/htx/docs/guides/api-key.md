---
title: "HTX API key: create, secure and check API keys in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Create an HTX API key with HMAC or Ed25519, check IP restrictions, permissions and expiry, and verify Spot, Futures and subaccount access with @siebly/htx-api."
faq:
  - q: "Does the HTX API need an API key?"
    a: "No key is needed for public market data such as prices, order books and candles. Private data, including balances and orders, requires an HTX access key and its corresponding secret or private key."
  - q: "Can I still use a Huobi API key with HTX?"
    a: "HTX was formerly called Huobi. Create a current API key on HTX API Management and store it as HTX_API_KEY and HTX_API_SECRET for @siebly/htx-api."
  - q: "Can the same HTX API key access Spot and Futures?"
    a: "Yes. HTX documents that an API key is shared across its Spot and Futures products. Each product also requires the account to have access to that product. Use a separate key for each application, with a strict IP whitelist and the minimum permissions required."
  - q: "Do HTX API keys expire?"
    a: "An HTX API key without an IP whitelist can expire after 90 days. The HTX API Management page states that a trading or withdrawal key without an IP address is automatically deactivated after 90 days of inactivity. The key query endpoint returns validDays, which is -1 when the key is permanently valid."
  - q: "Can I recover an HTX API secret?"
    a: "HTX shows the secret of a system-generated key only when you create it. If you lose the secret or the private key of a self-generated Ed25519 key, create a new API key and delete the old one."
  - q: "Is the HTX user UID the same as the Spot account ID?"
    a: "No. The UID returned by getUserUid() identifies the user. The account ID returned by getAccounts() identifies a particular account, such as the Spot account used to read balances."
---

# HTX API key: create, secure and check keys in TypeScript

An HTX API key lets your server read account data, place orders and subscribe to private WebSocket streams. HTX was formerly called Huobi, and some API references and domain names still use that name. Each system-generated key has an access key and a secret key. HTX does not use an API passphrase. Public market data does not need a key.

This guide shows you how to create credentials and use the [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) TypeScript SDK from [Siebly](https://siebly.io/) to check a key before you deploy an application.

For every key, use a strict IP whitelist containing only the outbound addresses of your server, and grant only the minimum permissions required. Keep withdrawals disabled.

## Create an HTX API key {#create}

1. Sign in to HTX. If the application should be separate from your main account, use a subaccount. HTX supports separate API keys for each subaccount.
2. Open the profile menu and select **API Management**, or open the [HTX API Management page](https://www.htx.com/en-us/apikey/). Click **Create API Key**.
3. Choose **System-Generated** to let HTX create an access key and a secret key for HMAC-SHA256. Choose **Self-generated** if you want to register your own Ed25519 public key.
4. Give the key a descriptive note, such as the name of the application that will use it.
5. Set the permissions. Start with Read only.
6. Link the key to the outbound IP addresses of your server. If the server uses a proxy, use the outbound address that HTX sees. Separate multiple addresses with commas. An HTX key can have up to 20 IP addresses or IP segments. Prefer individual addresses over broad segments.
7. If HTX offers a trading pair restriction for the key, limit a trading key to the pairs your application uses.
8. Complete the security verification and immediately store the access key and secret in a secret manager or a protected environment file. HTX shows the secret only once.

Menu names can change slightly between the HTX website and app. A main account can have up to 20 API keys.

| Application | HTX permissions | Permission value returned by the API | Profile in this guide |
| --- | --- | --- | --- |
| Public market data only | No API key | None | None |
| Balances, positions, reports and monitoring | Read | `readOnly` | `read-only` |
| Placing orders and cancelling orders | Read and Trade | `readOnly,trade` | `trade` |

HTX also offers Withdraw permission, returned as `withdraw`, for main account keys. Leave it disabled unless a separate, specifically authorised service needs it. HTX describes Trade permission as covering orders, cancellations and transfers on some Spot endpoints. Use a separate subaccount to limit the funds available to a trading application. Subaccount keys can have Read and Trade permissions.

## Use a self-generated Ed25519 key {#ed25519}

With an Ed25519 key, you upload only the public key to HTX and keep the private key on your server. Choose **Self-generated** on the API Management page and follow [HTX's Ed25519 instructions](https://www.htx.com/support/74983478597614) to generate and register the key pair. Apply a strict IP whitelist and minimum permissions to Ed25519 keys as well.

The SDK detects the signing method from `apiSecret`. Pass either the HMAC secret issued by HTX or an unencrypted Ed25519 private key in PKCS#8 PEM format, beginning and ending with the PKCS#8 BEGIN and END lines. Set both values on every REST and WebSocket client that needs them. Do not convert the private key or upload it anywhere.

To store a PEM private key in a single-line environment variable, preserve the line breaks as literal `\n` sequences inside double quotes. The complete program in this guide converts those sequences back to line breaks and checks that the key is an Ed25519 key. An HMAC secret needs no conversion.

## Choose a connection route {#routes}

The released SDK uses HTX production services and does not expose a testnet or demo trading switch. HTX's legacy Spot Testnet has stopped. Start with public market data, then use a read-only key to verify private access without placing orders.

| Route | Command option | Spot REST | Spot WebSocket |
| --- | --- | --- | --- |
| AWS production route (default) | `--route aws` | `baseUrlKey: 'spotAWS'` | `wsEnvironment: 'aws'` |
| Standard production route | `--route standard` | `baseUrlKey: 'spot'` | `wsEnvironment: 'standard'` |

Both routes use the same credentials. Neither is a simulation environment. The SDK selects the addresses and signs requests for the selected host. See [HTX configuration](/guides/configuration) and [testing without orders](/guides/testing-environments).

## Install and run the HTX API key checker {#check}

Use Node.js 24 and install the SDK:

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-api-key.mts`. Running it without arguments, or with `clock`, reads the public HTX server time and compares it with the local clock. Clock checks need no credentials:

```sh
node htx-api-key.mts clock
node htx-api-key.mts clock --route standard
```

To check a main account key, create a private `.env` file with your credentials and add `.env` to `.gitignore`:

```dotenv
HTX_API_KEY=your_access_key
HTX_API_SECRET=your_secret_key
```

On Linux, run `chmod 600 .env` to restrict access to this file. Run the checker from the same server, so that HTX sees the application's outbound IP address:

```sh
node --env-file=.env htx-api-key.mts check --balances
node --env-file=.env htx-api-key.mts check --profile trade
```

The checker calls `getUserUid()` and then [`getSubUserApiKey()`](/api/classes/SpotClient#getsubuserapikey). Despite its name, this second method queries the API keys of either the parent account or one of its subaccounts. It uses HTX's API key query endpoint, which requires only Read permission. The checker passes both the UID and the access key, and selects the entry that matches the supplied key.

It reports the key status, signing method, permissions, number of whitelisted entries, remaining validity and creation time. It does not print the credentials, account identifiers or allowed IP addresses.

The default `read-only` profile reports a problem if the key has any permission other than Read. The `trade` profile requires Read and Trade and reports every other permission. Both profiles report missing or overly broad IP restrictions and expired keys. The checker accepts individual IP addresses and narrow CIDR ranges: IPv4 prefixes of /24 or longer and IPv6 prefixes of /64 or longer. It prints a warning when a key has seven days or fewer remaining.

To compare the whitelist with an approved list, set `HTX_EXPECTED_IPS` to the comma-separated outbound addresses of your servers. The checker then reports a problem if the two lists differ.

The program exits with code 0 when the check passes, 2 when it finds a policy problem and 1 when configuration or a request fails. You can run it during deployment and stop the deployment if a key fails the check.

## Verify Spot and Futures access {#balances}

Adding `--balances` calls `getAccounts()`, selects an active Spot account and reads its balance with `getAccountBalance()`. It also reads open orders with `getOpenOrders()`. The output contains only the number of balance rows and open orders returned.

The HTX UID and Spot account ID are different. The UID identifies the user, while an account ID identifies one account belonging to that user. If your user has more than one active Spot account, set `HTX_SPOT_ACCOUNT_ID` to select one explicitly.

To verify Futures access, choose the account mode that your HTX account uses:

```sh
node --env-file=.env htx-api-key.mts check --balances --futures cross
```

| `--futures` value | `FuturesClient` method |
| --- | --- |
| `cross` | `getLinearSwapCrossAccountInfo()` |
| `isolated` | `getLinearSwapIsolatedAccountInfo()` |
| `unified` | `getLinearSwapUnifiedAccountInfo()` |
| `v5` | `getMultiAssetAccountBalance()` |

These futures options read USDT-margined account data. They do not change the account mode or move funds. If the request fails, check the account mode and whether futures trading is enabled for the account. See the [HTX Futures API guide](/guides/htx-futures-api).

## Use an HTX API key in your application {#use}

```ts
import { SpotClient } from "@siebly/htx-api";

const apiKey = process.env.HTX_API_KEY;
const apiSecret = process.env.HTX_API_SECRET;
if (!apiKey || !apiSecret) {
  throw new Error("Set HTX_API_KEY and HTX_API_SECRET.");
}

const client = new SpotClient({ apiKey, apiSecret });
const { data: uid } = await client.getUserUid();
const { data: keys } = await client.getSubUserApiKey({ uid, accessKey: apiKey });
const key = keys.find((item) => item.accessKey === apiKey);
if (!key) {
  throw new Error("HTX returned no information for this API key.");
}
console.log({
  readOnly: key.permission === "readOnly",
  ipRestricted: Boolean(key.ipAddresses),
  active: key.status === "normal",
});
```

The SDK signs private requests automatically. For a system-generated key, HTX verifies an HMAC-SHA256 signature, encoded as Base64, of the HTTP method, host, request path and sorted, encoded query parameters. Ed25519 keys sign with your private key instead. Both use a UTC timestamp. The host is part of the signed content, so use the SDK's `baseUrlKey` and `wsEnvironment` options rather than rewriting requests after they are signed.

Keep the server clock synchronised with NTP. HTX's documentation describes a permitted timestamp difference of one minute in its FAQ and five minutes in its signing instructions; the checker reports a problem at five seconds. Store credentials on your server, restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

You can import `auditKey()` and `inspectKey()` from the complete program to enforce the same policy when your application starts. Importing the program does not run its command-line interface.

## Check private WebSocket authentication {#websocket}

```sh
node --env-file=.env htx-api-key.mts stream
```

This command first audits the key against the selected profile. If the audit passes, it opens a private Spot WebSocket connection and subscribes to `accounts.update#2` on `spotPrivateV2`. It closes the connection after receiving both the authentication confirmation and the subscription confirmation. It fails if either fails or if both have not arrived within 15 seconds. A read-only key with a strict IP whitelist is sufficient for this check. See [HTX private account updates](/guides/private-streams) to keep a connection open and process account events.

## Audit all keys and check HTX subaccounts {#subaccounts}

```sh
node --env-file=.env htx-api-key.mts inventory
node --env-file=.env htx-api-key.mts subaccounts
```

`inventory` audits every API key on the main account and marks the key currently used by the checker. `subaccounts` lists the main account's subaccounts across all pages and audits every key belonging to each one. It waits briefly between subaccount requests to limit the request rate. Keep the subaccount names in this output private.

Both commands compare every listed key with the selected profile. An inventory can therefore report problems for trading keys when you use the read-only profile. Review those entries individually if the account has a mixture of read-only and trading keys, and check each trading key directly with the `trade` profile.

HTX documents the API key query endpoint for use by a parent account. To check a subaccount key directly, keep a read-only main account key in `HTX_API_KEY` and `HTX_API_SECRET`, and add the subaccount credentials:

```dotenv
HTX_SUB_API_KEY=your_subaccount_access_key
HTX_SUB_API_SECRET=your_subaccount_secret_key
```

Then run:

```sh
node --env-file=.env htx-api-key.mts check --subaccount --balances
node --env-file=.env htx-api-key.mts stream --subaccount
```

The subaccount key reads its own UID and account data. The main account key reads the subaccount key's metadata, after the program confirms that the UID belongs to one of the main account's subaccounts. Protect both main account and subaccount keys with strict IP whitelists and minimum permissions.

## Rotate or revoke an HTX API key {#rotate}

1. Create a replacement key on the same account. Apply the same strict IP whitelist and minimum permissions.
2. Keep the current credentials in `HTX_API_KEY` and `HTX_API_SECRET`. Add the replacement in `HTX_NEW_API_KEY` and `HTX_NEW_API_SECRET`. For a subaccount, keep `HTX_SUB_API_KEY` and `HTX_SUB_API_SECRET`, and add `HTX_SUB_NEW_API_KEY` and `HTX_SUB_NEW_API_SECRET`.
3. Compare the two keys:

```sh
node --env-file=.env htx-api-key.mts rotate --profile read-only
node --env-file=.env htx-api-key.mts rotate --subaccount --profile trade
```

The rotation command audits the replacement key, compares its user UID with the current key's UID and lists added and removed permissions. If the replacement passes, it reads the Spot balance to confirm access. It does not revoke either key. If the current key has expired or was deleted and cannot read its UID, verify the intended user's UID in HTX and pass it with `--uid`. For a main account rotation, the replacement key itself reads the metadata. For a subaccount rotation, the main account must still have a working read-only key to query the replacement key's metadata.

4. Deploy the replacement credentials to REST clients and restart private WebSocket connections.
5. Run `check --balances` and `stream` with the replacement deployed.
6. Delete the old key in HTX API Management and remove its credentials from your secret manager and servers.

If a secret has been exposed, delete the affected key immediately, before creating and deploying a replacement. Review recent orders, transfers and withdrawals for unexpected activity.

## Fix HTX API key errors {#troubleshooting}

| Problem | What to check |
| --- | --- |
| `api-signature-not-valid` | Pair the access key with the secret or private key issued for it. Remove accidental whitespace, confirm that the key has not been deleted, and check permissions and the IP whitelist. |
| Invalid or expired timestamp | Run `clock` and synchronise the server with NTP. If you sign requests yourself, use UTC in the format `YYYY-MM-DDTHH:mm:ss`, without fractional seconds. |
| `login-required` | Confirm that the request is signed and that the key still exists. For key metadata queries, use a main account key and the correct user UID. |
| IP address rejected | Add the server's current outbound public IP address, not its private or local address. Check whether a proxy or hosting change altered the outbound address. |
| Permission denied | Check the permissions in HTX API Management. Create a separate trading key only for an application that needs to place orders. |
| `account-account-id-inexistent` | Call `getAccounts()` to find the Spot account ID. Do not substitute the user UID. |
| Futures request fails but Spot works | Confirm that the account has futures access and select the matching futures account mode. |
| Key expired | Create a replacement with an IP whitelist. HTX marks expired keys with `status: "expired"`. |
| HTTP 429 | Wait before retrying and reduce the request rate. |
| `gateway-internal-error` | Wait and retry the read request. If a standard or AWS route has connectivity problems, try the other production route. |

Do not log raw SDK errors, because some can contain authenticated request details. The checker prints only selected error codes and suggested fixes. If you share diagnostic information, remove credentials, signatures and account details first.

## Frequently asked questions {#faq}

### Does the HTX API need an API key?

No key is needed for public market data such as prices, order books and candles. Private data, including balances and orders, requires an HTX access key and its corresponding secret or private key.

### Can I still use a Huobi API key with HTX?

HTX was formerly called Huobi. Create a current API key on HTX API Management and store it as HTX_API_KEY and HTX_API_SECRET for @siebly/htx-api.

### Can the same HTX API key access Spot and Futures?

Yes. HTX documents that an API key is shared across its Spot and Futures products. Each product also requires the account to have access to that product. Use a separate key for each application, with a strict IP whitelist and the minimum permissions required.

### Do HTX API keys expire?

An HTX API key without an IP whitelist can expire after 90 days. The HTX API Management page states that a trading or withdrawal key without an IP address is automatically deactivated after 90 days of inactivity. The key query endpoint returns validDays, which is -1 when the key is permanently valid.

### Can I recover an HTX API secret?

HTX shows the secret of a system-generated key only when you create it. If you lose the secret or the private key of a self-generated Ed25519 key, create a new API key and delete the old one.

### Is the HTX user UID the same as the Spot account ID?

No. The UID returned by getUserUid() identifies the user. The account ID returned by getAccounts() identifies a particular account, such as the Spot account used to read balances.

## Complete HTX API key program {#complete-program}

::: details Save as htx-api-key.mts

<<< @/../examples/htx-api-key.ts

:::

## Related HTX API guides {#next-steps}

- [HTX API in Node.js and TypeScript](/guides/htx-api-nodejs)
- [HTX authentication and Spot balances](/guides/authentication)
- [HTX account and balance API](/guides/htx-account-balance-api)
- [HTX Futures API](/guides/htx-futures-api)
- [HTX error handling](/guides/errors)
- [Connect AI agents with a read-only HTX MCP server](/guides/htx-mcp-server)
- [Hyperliquid API wallets](https://docs.siebly.com/hyperliquid/guides/api-key.html)
- [Binance API key setup](https://docs.siebly.com/binance/guides/api-key.html)
- [Bybit API key setup](https://docs.siebly.com/bybit/guides/api-key.html)
- [OKX API key setup](https://docs.siebly.com/okx/guides/api-key.html)
