---
title: "Hyperliquid API key: create and manage API wallets in TypeScript"
description: "Create a Hyperliquid API key equivalent, an API wallet (agent wallet), with @siebly/hyperliquid-api. Approve, verify, rotate and revoke API wallets on Mainnet or Testnet."
faq:
  - q: "Does Hyperliquid have an API key?"
    a: "Hyperliquid does not issue API key and secret pairs. Instead, your main account approves an API wallet, also called an agent wallet. The API wallet signs trading actions, while reads of market data and account balances need no key."
  - q: "How do I create a Hyperliquid API wallet?"
    a: "Create and approve an API wallet on the API page of the Hyperliquid app, or generate one locally and call RestClient.approveApiWallet() with the main account's signer. Mainnet and Testnet require separate approvals."
  - q: "Does a Hyperliquid API wallet need to be funded?"
    a: "No. The trading funds remain in your main account, subaccount or vault. The API wallet only signs actions for that account."
  - q: "Why does my Hyperliquid API wallet return an empty balance?"
    a: "You probably queried the API wallet's own address. Set accountAddress to the main account, subaccount or vault that holds the funds."
  - q: "How long does a Hyperliquid API wallet last?"
    a: "You can set an expiry of up to 180 days when approving an API wallet. Read getExtraAgents() to check the validUntil timestamp of each approved wallet."
  - q: "Can the same Hyperliquid API key be used on Testnet and Mainnet?"
    a: "Use separate API wallets for Testnet and Mainnet. Hyperliquid stores approvals separately for each network."
---

# Hyperliquid API key and API wallet in the SDK

Public market data needs no key. Signed exchange actions on the Hyperliquid API, such as placing or cancelling an order, need a signer. Hyperliquid has no API key and secret pair. Its equivalent is an API wallet, also called an agent wallet: a separate private key that your main account approves to sign on its behalf.

| Exchange-style setting | Hyperliquid equivalent | SDK option |
| --- | --- | --- |
| API secret | API wallet private key | `privateKey` |
| API key or account ID | Main account or subaccount address | `accountAddress` |

## Create an API wallet

Open the [API page of the Hyperliquid app](https://app.hyperliquid.xyz/API) while connected with the main account, generate an API wallet, and approve it. Store the API wallet private key as soon as it is shown. Approvals are per network, so approve a separate API wallet on Testnet if you trade there as well.

When you set it up:

- Give each trading process its own API wallet. Hyperliquid tracks nonces per signer, so separate wallets keep processes independent.
- An approved API wallet can be given an expiry. When it is replaced or expires, generate a new one instead of reusing the old address.
- Keep the private key on a server you control. Do not put it in a browser bundle, a mobile app, or a public repository.

## Use the API wallet with the SDK

Supply the API wallet private key and the main account address through environment variables, then construct the client:

<<< @/../examples/authenticated-client.ts

The API wallet only signs. Account data belongs to the main account, so always set `accountAddress`. Creating the client does not check the approval. This example asks Hyperliquid which account the API wallet signs for:

<<< @/../examples/api-wallet-check.ts{js}

Save that example as `api-wallet.mjs`, install `ethers` alongside the SDK, and run it with Node.js 24:

```sh
node --env-file=.env api-wallet.mjs
```

A successful check prints the API wallet address and the account it signs for. See [`getUserRole()`](/api/classes/RestClient#getuserrole) and [Error handling](/guides/errors) if the request fails.

## Mainnet and Testnet

Mainnet is the default. For Testnet, approve an API wallet in the Testnet app, set `HYPERLIQUID_TESTNET=true` for the example above, and pass `testnet: true` to every client. See [Hyperliquid Testnet with the SDK](/guides/testing-environments#testnet).

## Common failures

| Symptom | What to check |
| --- | --- |
| `User or API Wallet 0x... does not exist.` | The API wallet is approved for this account on the same network as the client |
| `The signer is not a Hyperliquid account on this network. Set accountAddress when using an API wallet.` | `accountAddress` is set to the main account or subaccount, not the API wallet address |
| Nonce errors with several processes | Each process uses its own API wallet |
| An approval cannot be submitted | The approval is signed by the main account, and that account already exists on the selected network |
| The approved wallet list is empty or balances are empty | Query the main account address with `list --mainnet` for Mainnet; the program defaults to Testnet |

## Generate, approve and rotate Hyperliquid API wallets in TypeScript {#manage-api-wallets}

With [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) 1.2.0, the account owner can approve an API wallet by calling [`RestClient.approveApiWallet()`](/api/classes/RestClient#approveapiwallet). The [complete program](#complete-api-wallet-program) generates a key, saves it to a file that only its owner can read, previews the approval and checks the expiry dates of existing wallets.

Use Node.js 24 or later and install the SDK and ethers:

```sh
npm install @siebly/hyperliquid-api ethers
mkdir -p .secrets
printf '.env\n.secrets/\n' >> .gitignore
```

Save the complete program as `hyperliquid-api-wallet-manager.mts`. Create a private `.env` file with your account address:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
```

The program uses Testnet by default. Add `--mainnet` to any command to use Mainnet. Wallet files record the network and account they were generated for, and the program refuses to load a file for a different network or account.

| Command | What it does |
| --- | --- |
| `list` | Reads approved API wallets and their expiry dates using only the public account address |
| `generate` | Creates a new API wallet and saves its private key without printing it |
| `approve` | Previews approval of a new named API wallet, or submits it with `--live` |
| `rotate` | Replaces the API wallet registered under the same name with a newly generated one |
| `verify` | Checks the approval and reads the account's open orders, positions and rate limits |

### List Hyperliquid API wallets and check expiry dates {#list-api-wallets}

```sh
node --env-file=.env hyperliquid-api-wallet-manager.mts list --warn 7
```

[`getExtraAgents()`](/api/classes/RestClient#getextraagents) returns each wallet's `address`, `name` and `validUntil`, a Unix timestamp in milliseconds. The list is sorted with the earliest expiry first. A wallet is marked `expired` after that time and `expiring` when fewer than the specified number of days remain. The default warning period is three days. If you pass an API wallet address by mistake, the program tells you which account address to use.

### Generate and approve a named API wallet {#approve-api-wallet}

```sh
node --env-file=.env hyperliquid-api-wallet-manager.mts generate --name orders-bot --file .secrets/orders-bot.json

node --env-file=.env hyperliquid-api-wallet-manager.mts approve --file .secrets/orders-bot.json --days 30
```

The approval command prints a preview and does not sign or send anything. It also works if you prefer to approve manually: enter the public `address` printed by `generate` on the API page of the Hyperliquid app for the same network.

To submit the approval from the program, run it in a trusted administrative terminal and supply `HYPERLIQUID_OWNER_PRIVATE_KEY`, the main account's private key, through a secret manager or a protected environment variable. Then repeat the command with `--live`:

```sh
node --env-file=.env hyperliquid-api-wallet-manager.mts approve --file .secrets/orders-bot.json --days 30 --live
```

Remove the owner key from that environment afterwards and keep it off the trading server. The program checks that the owner key belongs to `HYPERLIQUID_ACCOUNT_ADDRESS` before using it. An API wallet cannot approve another API wallet for the account.

The SDK sends an `approveAgent` action with the fields in [`ApproveApiWalletRequest`](/api/interfaces/ApproveApiWalletRequest):

| Field | Value in this program |
| --- | --- |
| `agentAddress` | Public address of the new API wallet |
| `agentName` | The chosen name followed by `valid_until` and the expiry timestamp, such as `orders-bot valid_until 1800000000000` |

Hyperliquid allows one unnamed API wallet and up to three named API wallets, with two additional named wallets per subaccount. The program accepts expiry periods from 1 to 180 days and defaults to 30. If a live request times out, run `list` or `verify` to see whether Hyperliquid accepted it before sending another approval.

### Verify an API wallet and use it for a subaccount {#verify-api-wallet}

```sh
node --env-file=.env hyperliquid-api-wallet-manager.mts verify --file .secrets/orders-bot.json

node --env-file=.env hyperliquid-api-wallet-manager.mts verify --file .secrets/orders-bot.json --trading 0x3333333333333333333333333333333333333333
```

`verify` checks that the private key matches the saved public address and calls `getUserRole()` to confirm the wallet is approved for your account. It then reads orders and positions. It does not place an order.

The optional `--trading` address selects a subaccount or vault. The client keeps the main account in `accountAddress` and sets `vaultAddress` to the trading address. A subaccount must belong to the main account. For a vault, Hyperliquid still checks whether the signer can act when an order is sent. See [subaccounts](/guides/hyperliquid-subaccounts-api) and [vaults](/guides/hyperliquid-vaults-api).

In your own server, import `verifiedTradingClient()` to perform the same check during startup. It accepts an ethers `Wallet` or another [`HyperliquidSigner`](/api/interfaces/HyperliquidSigner), so a signing service can hold the private key and return only signatures:

```typescript
import { Wallet } from 'ethers';
import {
  loadWallet,
  verifiedTradingClient,
} from './hyperliquid-api-wallet-manager.mts';

const account = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
if (!account) throw new Error('Set HYPERLIQUID_ACCOUNT_ADDRESS.');

const saved = await loadWallet('.secrets/orders-bot.json', account, true);
const signer = new Wallet(saved.privateKey);
export const tradingClient = await verifiedTradingClient(signer, account, true);
```

### Rotate or revoke a Hyperliquid API wallet {#rotate-api-wallet}

Generate a different file for the replacement:

```sh
node --env-file=.env hyperliquid-api-wallet-manager.mts generate --name orders-bot --file .secrets/orders-bot-2.json

node --env-file=.env hyperliquid-api-wallet-manager.mts rotate --file .secrets/orders-bot-2.json --days 30

node --env-file=.env hyperliquid-api-wallet-manager.mts rotate --file .secrets/orders-bot-2.json --days 30 --live
```

Stop the trading process before submitting the live rotation. Approving a new wallet with the same name deregisters the previous one immediately, and submitting the rotation requires the same owner key as the first approval. Verify the new wallet, deploy its key to the trading process, then delete the old key file. To avoid interrupting trading, approve a separate wallet under a different name first, switch the process to it, and then remove the old wallet in the Hyperliquid app.

To revoke a wallet immediately, remove it on the API page of the Hyperliquid app. If a key may have leaked, revoke it with the main account, then review open orders, fills and positions. Use a separate approved API wallet or the main account to cancel any remaining orders.

### API wallet nonces across processes {#api-wallet-nonces}

Hyperliquid tracks nonces per signing key. One API wallet used for several subaccounts shares a single nonce sequence. Give each process its own API wallet where possible. If several processes must share a key, pass a [`NonceProvider`](/api/interfaces/NonceProvider) as `nonceProvider` in the client options and coordinate unique nonces through shared storage. The default nonce manager only coordinates clients within the same module instance. See Hyperliquid's [nonces and API wallets reference](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets).

Use dedicated, expiring API wallets and grant only the minimum permissions needed. Apply strict IP whitelists on your servers wherever supported, and restrict access to the key files. Run monitoring and market data services with only the public account address.

## Hyperliquid API key questions {#faq}

### Does Hyperliquid have an API key?

Hyperliquid does not issue API key and secret pairs. Instead, your main account approves an API wallet, also called an agent wallet. The API wallet signs trading actions, while reads of market data and account balances need no key.

### How do I create a Hyperliquid API wallet?

Create and approve an API wallet on the API page of the Hyperliquid app, or generate one locally and call RestClient.approveApiWallet() with the main account's signer. Mainnet and Testnet require separate approvals.

### Does a Hyperliquid API wallet need to be funded?

No. The trading funds remain in your main account, subaccount or vault. The API wallet only signs actions for that account.

### Why does my Hyperliquid API wallet return an empty balance?

You probably queried the API wallet's own address. Set accountAddress to the main account, subaccount or vault that holds the funds.

### How long does a Hyperliquid API wallet last?

You can set an expiry of up to 180 days when approving an API wallet. Read getExtraAgents() to check the validUntil timestamp of each approved wallet.

### Can the same Hyperliquid API key be used on Testnet and Mainnet?

Use separate API wallets for Testnet and Mainnet. Hyperliquid stores approvals separately for each network.

## Complete Hyperliquid API wallet program {#complete-api-wallet-program}

::: details Save as hyperliquid-api-wallet-manager.mts

<<< @/../examples/hyperliquid-api-wallet-manager.ts

:::

## More Hyperliquid API guides {#next-steps}

[API wallets and signatures](/guides/authentication#api-keys) · [Testnet](/guides/testing-environments) · [Troubleshooting](/guides/troubleshooting)

Verify a Testnet API wallet approval and run an optional test order with the [Hyperliquid Testnet toolkit](/guides/testing-environments#hyperliquid-testnet-toolkit).

- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Place and cancel Hyperliquid orders](https://docs.siebly.com/hyperliquid/guides/orders.html)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [All 10 Siebly exchange SDKs](https://siebly.io/)
- [Hyperliquid Account Permissions API](/guides/hyperliquid-account-permissions-api): audit API wallets, signers and approved builders without a private key.
