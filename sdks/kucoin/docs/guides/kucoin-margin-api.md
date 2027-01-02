---
title: "KuCoin Margin API in TypeScript and Node.js: cross and isolated margin"
titleTemplate: ":title | Siebly Docs"
description: "Use the KuCoin Margin API in TypeScript with kucoin-api. Read cross and isolated margin balances, debt ratios, collateral and borrowing rates, place margin orders, borrow and repay funds."
faq:
  - q: "Does the KuCoin Margin API require an API key?"
    a: "Margin configuration, collateral ratios and available lending inventory are public. Account balances, borrowing rates, order history and placing margin orders require a KuCoin API key, secret and passphrase."
  - q: "How do I switch between KuCoin cross margin and isolated margin?"
    a: "The example uses cross margin by default. Add --mode isolated and --symbol BTC-USDT to select the isolated margin account for that pair."
  - q: "Can I check a KuCoin margin order without placing it?"
    a: "Yes. The order command prints a preview by default. Add --validate to send the order to KuCoin's authenticated margin order test endpoint, which checks the request without placing an order."
---

# KuCoin Margin API in TypeScript and Node.js

Use the [kucoin-api](https://www.npmjs.com/package/kucoin-api) SDK from [Siebly](https://siebly.io/) to work with KuCoin margin trading in TypeScript. The [complete program](#complete-program) reads margin pairs and collateral, tracks borrowed funds and interest, and manages cross and isolated margin orders. These commands use KuCoin Classic accounts through `SpotClient`.

Cross margin shares collateral across the cross margin account. Isolated margin keeps a separate balance and debt ratio for each trading pair. Every command below uses cross margin unless you add `--mode isolated`.

## Install and list KuCoin margin pairs {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Save the complete program as `kucoin-margin-api.mts`, then run:

```sh
node kucoin-margin-api.mts markets
node kucoin-margin-api.mts markets --symbol BTC-USDT
node kucoin-margin-api.mts markets --all
node kucoin-margin-api.mts lending --currencies BTC,ETH,USDT
```

`markets` combines the pairs returned by `getSymbols()`, last traded prices from `getTickers()` and mark prices from `getMarginMarkPrices()`. It lists pairs with trading and cross margin enabled. If KuCoin's mark price list does not contain a pair, `markPrice` is `null`. The same command prints the maximum cross leverage and the warning and liquidation debt ratios from `getMarginConfigInfo()`.

`lending` returns KuCoin's collateral tiers and the amount of each currency available to borrow across the exchange. This inventory is separate from your own account's borrowing limit, which appears as `maxBorrowSize` in the account report.

## Configure a KuCoin margin API key {#authentication}

Put your credentials in a private `.env` file excluded from version control:

```dotenv
KUCOIN_API_KEY=your_api_key
KUCOIN_API_SECRET=your_api_secret
KUCOIN_API_PASSPHRASE=your_api_passphrase
KUCOIN_API_REGION=global
```

Use a strict IP whitelist on the API key and grant only the minimum permissions needed. Start with read permission and add margin trading permission only when the program needs to place orders, borrow or repay. These commands do not need withdrawal permission. Keep the key and secret on your server.

Set `KUCOIN_API_REGION` to the region of your account: `global`, `EU` or `AU`. All authenticated commands in this program connect to the live exchange.

## Read KuCoin cross and isolated margin accounts {#accounts}

```sh
node --env-file=.env kucoin-margin-api.mts account
node --env-file=.env kucoin-margin-api.mts account --mode isolated --symbol BTC-USDT
node --env-file=.env kucoin-margin-api.mts isolated-markets --symbol BTC-USDT
```

<<< @/../examples/kucoin-margin-api.ts#accounts

| Account field | Meaning |
| --- | --- |
| `debtRatio` | Account debt ratio returned by KuCoin, as a decimal |
| `status` | Exchange status of the margin account |
| `available`, `hold` | Currency available for use and currency reserved by orders |
| `liability` | Outstanding debt, divided into `liabilityPrincipal` and `liabilityInterest` |
| `maxBorrowSize` | Maximum additional amount this account can borrow in that currency |

The cross margin report compares `debtRatio` with the warning threshold. For isolated margin, the program flags `LIQUIDATION` or `BANKRUPTCY` account status. Add `--all` to include currencies with zero balances and no debt. `isolated-markets` shows the isolated pair's maximum leverage and whether its base and quote currencies can be borrowed.

To follow the account in a browser, run:

```sh
node --env-file=.env kucoin-margin-api.mts monitor --interval 30
```

Open `http://127.0.0.1:8788`. The read-only dashboard listens on localhost and refreshes the account every 30 seconds. `/api/account` returns JSON. If an update fails, the page keeps the previous data and displays the error.

## Place and cancel KuCoin margin orders {#orders}

```sh
node kucoin-margin-api.mts order --symbol BTC-USDT --side buy --price 40000 --size 0.001
node --env-file=.env kucoin-margin-api.mts order --symbol BTC-USDT --side buy --price 40000 --size 0.001 --validate
node --env-file=.env kucoin-margin-api.mts order --symbol BTC-USDT --mode isolated --side buy --price 40000 --size 0.001 --post-only --client-id margin-order-001 --execute
```

The first command uses only public data and prints the order. The second sends the request to KuCoin's validation endpoint with `submitHFMarginOrderTest()`. Only `--execute` places the order through `submitHFMarginOrder()`.

Before sending, the program checks that the price and size match the pair's increments, that minimum and maximum sizes are respected, and that the order value does not exceed `--max-value`. The default limit is 100 units of the pair's quote currency.

| Order option | Effect |
| --- | --- |
| `--type limit` | Default. Requires `--price` and `--size` |
| `--type market --side buy` | Requires `--funds`, the amount of quote currency to spend |
| `--type market --side sell` | Requires `--size`, the amount of base currency to sell |
| `--auto-borrow` | Lets KuCoin borrow missing funds for the order |
| `--auto-repay` | Lets KuCoin use the order proceeds to repay outstanding debt |
| `--post-only` | Places a limit order only if it adds liquidity to the order book |

Automatic borrowing and automatic repayment are disabled unless you select one. They cannot be combined in this program. For a market sell, the value check uses the latest traded price; the final execution value can differ.

```sh
node --env-file=.env kucoin-margin-api.mts orders --symbol BTC-USDT --mode isolated
node --env-file=.env kucoin-margin-api.mts lookup --symbol BTC-USDT --mode isolated --client-id margin-order-001
node --env-file=.env kucoin-margin-api.mts cancel --symbol BTC-USDT --mode isolated --client-id margin-order-001 --execute
```

If no client ID is supplied, the program generates one and prints it before sending the order. If the request times out, use `lookup` with that ID before deciding whether to submit another order. Cancellation checks that the order belongs to the selected margin mode. Cancelling an order does not repay funds already borrowed.

## Borrow, repay and change KuCoin margin leverage {#borrow}

```sh
node --env-file=.env kucoin-margin-api.mts rates --currency USDT --amount 100 --days 7
node --env-file=.env kucoin-margin-api.mts borrow --currency USDT --amount 20
node --env-file=.env kucoin-margin-api.mts repay --currency USDT --amount 10
node --env-file=.env kucoin-margin-api.mts leverage --mode isolated --symbol BTC-USDT --leverage 2
```

`rates` returns the hourly and annual borrowing rates for your VIP level. With `--amount`, it estimates simple interest by multiplying the current hourly rate by the amount and the number of hours. Actual interest changes if the rate changes.

The borrow, repay and leverage commands print previews until you add `--execute`. Before borrowing, the program checks `borrowEnabled`, `maxBorrowSize` and the account warning status. A borrowing request uses `FOK`, so KuCoin must fill the entire request or reject it. Before repaying, it checks the available balance in the selected margin account. A leverage change is rejected if it exceeds the maximum returned for the cross account or isolated pair.

If a borrow, repay or leverage request fails without a clear response, read the account and borrowing history before retrying. The program does not automatically repeat these requests.

## Export KuCoin margin fills and debt history {#history}

```sh
node --env-file=.env kucoin-margin-api.mts fills --symbol BTC-USDT --days 7 --csv kucoin-margin-fills.csv
node --env-file=.env kucoin-margin-api.mts history --currency USDT --kind borrow --csv kucoin-borrows.csv
node --env-file=.env kucoin-margin-api.mts history --currency USDT --kind repay
node --env-file=.env kucoin-margin-api.mts history --currency BTC --kind interest --mode isolated --symbol BTC-USDT
```

Each history command reads up to seven days. Use `--days` to shorten the period. Fills follow KuCoin's `lastId` cursor and remove duplicate records; borrowing, repayment and interest records use numbered pages. The program reads five pages by default and prints a warning if more records remain. Increase `--pages` to retrieve more. CSV output is written only to a new file.

## KuCoin margin API questions {#faq}

### Does the KuCoin Margin API require an API key?

Margin configuration, collateral ratios and available lending inventory are public. Account balances, borrowing rates, order history and placing margin orders require a KuCoin API key, secret and passphrase.

### How do I switch between KuCoin cross margin and isolated margin?

The example uses cross margin by default. Add `--mode isolated` and `--symbol BTC-USDT` to select the isolated margin account for that pair.

### Can I check a KuCoin margin order without placing it?

Yes. The `order` command prints a preview by default. Add `--validate` to send the order to KuCoin's authenticated margin order test endpoint, which checks the request without placing an order.

## Complete KuCoin margin API program {#complete-program}

<<< @/../examples/kucoin-margin-api.ts

## Related KuCoin and margin API guides {#next-steps}

- [KuCoin Spot API in TypeScript](/guides/kucoin-spot-api)
- [KuCoin Futures API in TypeScript](/guides/kucoin-futures-api)
- [Handle KuCoin API errors](/guides/errors)
- [Hyperliquid margin and leverage API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-margin-api.html)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
