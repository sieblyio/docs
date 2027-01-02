---
title: "Crypto Payment API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted crypto payment API in TypeScript. Create invoices priced in US dollars, accept cryptocurrency on Hyperliquid and nine other exchanges, verify incoming payments and send signed webhooks."
faq:
  - q: "How do I accept crypto payments with an API?"
    a: "Create an invoice with a cryptocurrency amount, network and receiving address. Send the customer the checkout page, then read incoming deposits from the receiving exchange. The program in this guide marks the invoice as paid when completed deposits cover the full amount."
  - q: "Does this crypto payment API need withdrawal permissions?"
    a: "No. It creates invoices and reads incoming deposits. Use read-only API keys restricted to your server's IP addresses. Hyperliquid payments are read from the public account ledger without a private key."
  - q: "How are payments to a shared deposit address identified?"
    a: "Each invoice receives a unique amount by adding a small increment to the converted price. The program matches a deposit when the exchange, asset, network and exact amount agree and the deposit arrived before the invoice expired."
  - q: "What happens if a customer sends too little or pays late?"
    a: "An underpayment remains in the unmatched deposits list until you assign it to an invoice. Late payments also require manual assignment, so you can review them before accepting the payment."
  - q: "Can I create crypto payment quotes without an API key?"
    a: "Yes. The quote command reads public market data from all 10 exchanges and converts a US dollar amount into cryptocurrency without credentials."
---

# Crypto Payment API in TypeScript for 10 Exchanges {#crypto-payment-api}

Create cryptocurrency invoices, show customers a checkout page and verify incoming payments from a Node.js application. The program uses [Siebly](https://siebly.io/) TypeScript SDKs to read prices and deposits from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Payments arrive in the merchant's own exchange account or Hyperliquid wallet.

## Crypto payment APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Reading incoming payments |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `getUserNonFundingLedgerUpdates()` |
| Binance | `binance` | `getDepositHistory()` |
| Bybit | `bybit-api` | `getDepositRecords()` |
| OKX | `okx-api` | `getDepositHistory()` |
| Bitget | `bitget-api` | `getDepositRecords()` |
| KuCoin | `kucoin-api` | `getDeposits()` |
| Gate.io | `gateio-api` | `getDepositRecords()` |
| Coinbase | `coinbase-api` | `CBAppClient.getTransactions()` |
| Kraken | `@siebly/kraken-api` | `getDepositsStatus()` |
| HTX | `@siebly/htx-api` | `getDepositWithdrawHistory()` |

## Install and try a crypto payment {#install}

Use Node.js 24 or later.

```sh
mkdir crypto-payments
cd crypto-payments
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-payment-api.mts`. The demo uses sample invoices for exact, partial, pending, late and missing payments:

```sh
node crypto-payment-api.mts demo
```

## Get a cryptocurrency payment quote {#quote}

```sh
node crypto-payment-api.mts quote --usd 25 --asset BTC
node crypto-payment-api.mts quote --usd 100 --asset ETH --exchange hyperliquid
```

Without `--exchange`, the command requests a quote from all 10 exchanges. Each invoice uses the price from the exchange receiving the payment and keeps that price until expiry. The converted amount is rounded up to between 4 and 8 decimal places, depending on the asset price.

Hyperliquid prices are quoted in USDC, Coinbase and Kraken prices in USD, and the other exchanges' prices in USDT. USDC and USDT amounts are treated as one US dollar each for these calculations.

## Configure the receiving account {#configure}

```sh
node crypto-payment-api.mts config
```

For Hyperliquid, set `HYPERLIQUID_ACCOUNT_ADDRESS` to the merchant's public wallet address. Customers can send USDC or supported Spot tokens to that wallet within Hyperliquid.

For the other exchanges, use read-only API keys for the listed credentials. Use strict IP whitelists containing only your server's addresses and grant the minimum permissions needed to read deposits. Disable trading and withdrawal permissions. Coinbase uses Coinbase App credentials; set `COINBASE_APP_ACCOUNT_ID` to the receiving account if you want to limit which accounts are checked.

Each invoice records which account or API key created it. If you change that account or rotate the API key, the program stops checking the existing unsettled invoices on that exchange rather than matching them against another account.

## Create a crypto invoice {#create}

```sh
node crypto-payment-api.mts create --reference order-1001 --usd 25 --asset USDC --exchange hyperliquid --minutes 30 --description "Order 1001"
node crypto-payment-api.mts create --reference order-1002 --usd 25 --asset BTC --exchange binance --network BTC --address YOUR_BINANCE_BTC_DEPOSIT_ADDRESS
node crypto-payment-api.mts create --reference order-1003 --usd 50 --asset XRP --exchange kraken --network YOUR_KRAKEN_XRP_NETWORK --address YOUR_KRAKEN_XRP_DEPOSIT_ADDRESS --memo YOUR_DESTINATION_TAG
```

Hyperliquid invoices fill in the receiving address automatically. For other exchanges, find your deposit address, network identifier and any required memo with the [crypto networks API](/guides/crypto-networks-api). Confirm that deposits are enabled and that the invoice amount meets the exchange's minimum deposit. Use the network identifier stored in that exchange's deposit records.

The `reference` identifies your order and must be unique within the payment store. Invoices expire after 30 minutes by default; `--minutes` accepts 1 to 1440.

Several customers can pay into the same exchange deposit address. To distinguish their payments, the program adds a small, unique increment to each amount. For example, two $25 USDC invoices require 25.0001 and 25.0002 USDC. The customer must ensure that the exact amount arrives in the merchant's account. If the sending wallet or exchange deducts a transfer cost from the amount sent, the received deposit will not match automatically.

On Hyperliquid, add `--payer 0x...` to accept a payment only from a specified wallet.

## Check incoming crypto payments {#check}

```sh
node crypto-payment-api.mts check
node crypto-payment-api.mts check --exchange hyperliquid
node crypto-payment-api.mts watch --samples 30 --every 60
node crypto-payment-api.mts show --id order-1001
```

| Status | Meaning |
| --- | --- |
| `awaiting` | No payment has been assigned. |
| `pending` | An assigned deposit is waiting for confirmation. |
| `partial` | Confirmed deposits cover only part of the invoice. |
| `paid` | Confirmed deposits equal the invoice amount. |
| `overpaid` | Confirmed deposits exceed the invoice amount. |
| `expired` | The invoice expired before full payment. |
| `cancelled` | The merchant cancelled the invoice. |

Pending deposits do not count towards the received amount. A deposit can be assigned to only one invoice, so repeated checks do not credit it twice.

If reading an exchange fails or reaches the page limit, the program leaves that exchange's unsettled invoices unchanged and reports the error. Increase `--pages` if the error indicates that more deposit history is available. The default is five pages per query.

## Assign partial or late payments {#assign}

```sh
node crypto-payment-api.mts unmatched
node crypto-payment-api.mts assign --id order-1001 --deposit DEPOSIT_KEY
node crypto-payment-api.mts assign --id order-1002 --deposit DEPOSIT_KEY --allow-late
```

Use the value in the deposit column to assign a payment to one invoice. You can assign several deposits to the same invoice to combine partial payments. The deposit must belong to the same exchange and asset, and must have arrived after the invoice was created. If the exchange reports a network or destination address, that information must also match.

Late deposits are listed with the matching invoice in the `lateInvoice` column. Use `--allow-late` only after deciding to accept the late payment. Expired invoices continue to be checked for unmatched late deposits for seven days.

Cancel an invoice that has no assigned payments with:

```sh
node crypto-payment-api.mts cancel --id order-1003
```

## Serve crypto checkout pages and a REST API {#serve}

Generate a token for your application's server, then start the local payment server:

```sh
export PAYMENTS_API_TOKEN="$(openssl rand -hex 32)"
node crypto-payment-api.mts serve --port 8787 --every 60
```

The `--every` option checks payments at the given interval in seconds, with a minimum of 30. Without it, call `POST /check` to update invoices.

```sh
curl http://127.0.0.1:8787/invoices \
  -H "Authorization: Bearer $PAYMENTS_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"reference":"order-1004","usd":"20","asset":"USDC","exchange":"hyperliquid"}'
```

The response contains a `checkoutUrl`. Customers can open that URL to see the amount, network, receiving address and memo.

| Endpoint | Access | Action |
| --- | --- | --- |
| `GET /pay/:id` | Anyone with the invoice ID | Show the checkout page |
| `GET /api/checkout/:id` | Anyone with the invoice ID | Read the public invoice status |
| `GET /quotes?exchange=hyperliquid&asset=BTC&usd=20` | Bearer token | Get a quote |
| `POST /invoices` | Bearer token | Create an invoice |
| `GET /invoices` | Bearer token | List invoices and transactions |
| `POST /check` | Bearer token | Check deposits and deliver webhooks |
| `POST /invoices/:id/cancel` | Bearer token | Cancel an invoice |

The server listens on `127.0.0.1` and accepts only local hostnames. Call the administrative endpoints from your application's backend and keep the token out of browser code.

## Send signed crypto payment webhooks {#webhooks}

Set these variables before creating or checking invoices:

```sh
export PAYMENT_WEBHOOK_URL="http://127.0.0.1:9000/payment-events"
export PAYMENT_WEBHOOK_SECRET="$(openssl rand -hex 32)"
```

Remote webhook URLs must use HTTPS. Each status change adds an event to the local payment store. The program delivers pending events in order and retries undelivered events on the next check or when you run:

```sh
node crypto-payment-api.mts notify
```

The webhook includes `x-payment-timestamp` and `x-payment-signature` headers. Verify the signature against the raw request body before parsing JSON:

```ts
import { verifyWebhook } from "./crypto-payment-api.mts";

const secret = process.env.PAYMENT_WEBHOOK_SECRET!;

export function readPaymentEvent(
  rawBody: string,
  timestamp: string,
  signature: string,
): unknown {
  if (!verifyWebhook(secret, timestamp, rawBody, signature))
    throw new Error("Invalid or expired payment webhook.");
  return JSON.parse(rawBody) as unknown;
}
```

`verifyWebhook()` rejects timestamps more than five minutes from the current time. A delivery retry keeps the same event `id`, so store processed IDs and ignore duplicates in the receiving application.

## Use the crypto payment API in TypeScript {#import}

```ts
import {
  checkPayments,
  createInvoice,
} from "./crypto-payment-api.mts";

const file = "payments/invoices.json";

const invoice = await createInvoice(file, {
  reference: "order-1005",
  usd: "15",
  asset: "USDC",
  exchange: "hyperliquid",
});
console.log(invoice.amount, invoice.address);

const result = await checkPayments(file, "hyperliquid");
for (const current of result.invoices)
  console.log(current.reference, current.status, current.received);
for (const error of result.errors) console.error(error);
```

## Export crypto invoices {#export}

```sh
node crypto-payment-api.mts list
node crypto-payment-api.mts export --out payments/invoices.csv
node crypto-payment-api.mts export --exchange binance --out payments/binance.json
```

The default store is `payments/invoices.json`; select another file with `--store`. Writes replace the file atomically, and a lock file prevents the command line and server from overwriting each other's changes. On systems that support file permissions, the store and exports are readable only by their owner. Export commands refuse to overwrite an existing file.

If a process stops unexpectedly and leaves an `invoices.json.lock` file, confirm that no process is using the store before deleting the lock.

## Frequently asked questions {#faq}

### How do I accept crypto payments with an API?

Create an invoice with a cryptocurrency amount, network and receiving address. Send the customer the checkout page, then read incoming deposits from the receiving exchange. The program in this guide marks the invoice as paid when completed deposits cover the full amount.

### Does this crypto payment API need withdrawal permissions?

No. Reading deposits requires read permissions only. The program does not transfer funds or send refunds.

### How are payments to a shared deposit address identified?

Each invoice receives a unique amount by adding a small increment to the converted price. The program matches a deposit when the exchange, asset, network and exact amount agree and the deposit arrived before the invoice expired.

### What happens if a customer sends too little or pays late?

An underpayment remains in the unmatched deposits list until you assign it to an invoice. Late payments also require manual assignment, so you can review them before accepting the payment.

### Can I create crypto payment quotes without an API key?

Yes. The quote command reads public market data from all 10 exchanges and converts a US dollar amount into cryptocurrency without credentials.

## Complete crypto payment API program {#complete-program}

<<< @/../examples/crypto-payment-api.ts

## Related guides {#related}

- [Crypto networks and deposit addresses API](/guides/crypto-networks-api)
- [Export crypto deposits and withdrawals](/guides/crypto-deposits-withdrawals-api)
- [Hyperliquid transfers API](/guides/hyperliquid-transfers-api)
- [Crypto converter API](/guides/crypto-converter-api)
- [Explore Siebly SDKs](https://siebly.com/)

## SDK documentation for each exchange

| Exchange | SDK documentation |
| --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) |
