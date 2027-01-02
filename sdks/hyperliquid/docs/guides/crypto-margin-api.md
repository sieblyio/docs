---
title: "Crypto leverage and margin API in TypeScript for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Read and change crypto perpetual futures leverage and cross or isolated margin in TypeScript. One Node.js program covers Hyperliquid, Binance, Bybit, OKX and six other exchanges."
---

# Crypto leverage and margin API in TypeScript for 10 exchanges {#crypto-margin-api}

A crypto leverage and margin API reads and changes the leverage and margin mode of a perpetual futures contract. Cross-margin positions share collateral across the account, while isolated-margin positions use collateral allocated to each position. The program below uses the [Siebly SDKs](https://siebly.io/) to read these settings from ten exchanges and preview changes before sending them.

| Exchange | SDK package | Read leverage and margin | Change leverage or margin | BTC contract |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `RestClient.getActiveAssetData()` | `RestClient.updateLeverage()` | `BTC` |
| Binance | `binance` | `USDMClient.getFuturesSymbolConfig()` | `USDMClient.setLeverage()`, `USDMClient.setMarginType()` | `BTCUSDT` |
| Bybit | `bybit-api` | `RestClientV5.getPositionInfo()`, `RestClientV5.getAccountInfo()` | `RestClientV5.setLeverage()`, `RestClientV5.setMarginMode()` | `BTCUSDT` |
| OKX | `okx-api` | `RestClient.getLeverage()` | `RestClient.setLeverage()` | `BTC-USDT-SWAP` |
| Bitget | `bitget-api` | `RestClientV2.getFuturesAccountAsset()` | `RestClientV2.setFuturesLeverage()`, `RestClientV2.setFuturesMarginMode()` | `BTCUSDT` |
| KuCoin | `kucoin-api` | `FuturesClient.getMarginMode()`, `FuturesClient.getCrossMarginLeverage()` | `FuturesClient.updateMarginMode()`, `FuturesClient.changeCrossMarginLeverage()` | `XBTUSDTM` |
| Gate.io | `gateio-api` | `RestClient.getFuturesPosition()` | `RestClient.updateFuturesLeverage()` | `BTC_USDT` |
| Coinbase | `coinbase-api` | `CBAdvancedTradeClient.getPerpetualsPositions()` | Leverage and margin type on each order | Matched by asset |
| Kraken | `@siebly/kraken-api` | `DerivativesClient.getLeverageSettings()` | `DerivativesClient.setLeverageSettings()` | `PF_XBTUSD` |
| HTX | `@siebly/htx-api` | `FuturesClient.getLinearSwapCrossAccountInfo()`, `FuturesClient.getLinearSwapIsolatedAccountInfo()` | `FuturesClient.updateLinearSwapCrossLeverage()`, `FuturesClient.updateLinearSwapIsolatedLeverage()` | `BTC-USDT` |

## Install and configure access {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-margin
cd crypto-margin
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-margin-api.mts`. Create a `.env` file excluded from version control and add the variables for your exchanges:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x0000000000000000000000000000000000000000
BINANCE_API_KEY=your_binance_key
BINANCE_API_SECRET=your_binance_secret
```

Replace the example address with your Hyperliquid main account address. Reading Hyperliquid settings needs only this public address. To change them, add `HYPERLIQUID_API_WALLET_KEY` for an approved API wallet.

Apply a strict IP whitelist to every API key and grant only the minimum permissions required. Use read-only keys to list settings. Give write access to futures or derivatives only when the key needs to change leverage or margin, and disable withdrawals. Coinbase also needs `COINBASE_PERPETUALS_PORTFOLIO` set to the perpetuals portfolio UUID when listing settings. Kraken uses a derivatives API key.

Run `config` to list the environment variables and see which exchanges are configured:

```sh
node --env-file=.env crypto-margin-api.mts config
```

## Read crypto leverage across exchanges {#read}

```sh
node --env-file=.env crypto-margin-api.mts list --asset BTC --notional 1000
```

The program defaults to BTC. Without `--exchanges`, it selects every exchange with at least one configured credential and reports any missing variables. It queries exchanges concurrently. If one request fails, the other results are still displayed and the program exits with code 2.

Each row contains the exchange, contract, position side, leverage and margin mode. Hedge mode can produce separate long and short rows. The `maxLeverage` column is filled for Hyperliquid and Gate.io from their public market data. A null leverage value means the response does not provide a stored multiple, as with Kraken cross margin.

With `--notional 1000`, the table also estimates initial margin by dividing 1,000 by the leverage. At 2x, a position worth 1,000 has an estimated initial margin of 500. This calculation does not include maintenance margin or the exchange's margin tiers.

To read another asset or export the results:

```sh
node --env-file=.env crypto-margin-api.mts list --exchanges hyperliquid,binance,okx --asset ETH --json eth-margin.json --csv eth-margin.csv
```

Exports are created with permissions that allow only the file owner to read or write them. The program refuses to overwrite an existing export.

For a Hyperliquid HIP-3 market, include the DEX prefix exactly as the market defines it:

```sh
node --env-file=.env crypto-margin-api.mts list --exchanges hyperliquid --asset xyz:TSLA
```

Add `--testnet` to read or change Hyperliquid Testnet settings. For any other contract name, select one exchange and pass `--symbol`.

## Preview and change leverage {#change}

```sh
node --env-file=.env crypto-margin-api.mts set --exchanges hyperliquid,binance --asset BTC --leverage 3
```

The `set` command previews changes unless you add `--execute`. Before sending anything, the program reads every selected exchange and checks the requested change. It checks leverage limits for Hyperliquid, Binance and Gate.io. If any check fails, no changes are sent.

```sh
node --env-file=.env crypto-margin-api.mts set --exchanges hyperliquid,binance --asset BTC --leverage 3 --execute
```

Changes are applied to one exchange at a time. After each change, the program reads the settings again and marks the result `verified` if the returned values match the request. It skips requests for values that are already set. If a change fails or cannot be verified, it stops and leaves the remaining exchanges as `not-sent`. Run `list` to check the current settings before retrying, because changing the margin mode and changing leverage can take two separate requests.

The program accepts whole-number leverage from 1 to 200. Each exchange and contract can impose a lower limit. Changing leverage affects the margin required by existing positions and can change their liquidation prices.

## Switch between cross and isolated margin {#margin}

```sh
node --env-file=.env crypto-margin-api.mts set --exchanges hyperliquid,binance,gateio --asset BTC --margin isolated --leverage 2
```

Add `--execute` to apply the preview. If the exchange rejects the margin mode change because the contract has open positions or orders, close the positions and cancel the orders before retrying.

- **Hyperliquid and Gate.io:** one request sets both the margin mode and the leverage. On Gate.io, sending a leverage of `0` selects cross margin and `cross_leverage_limit` sets the leverage. This program supports Gate.io accounts in single-position mode.
- **Binance, Bitget and KuCoin:** the program changes the margin mode first, then the leverage. KuCoin isolated leverage is specified in each order, so use `--margin isolated` without `--leverage` to switch KuCoin to isolated margin. KuCoin uses the classic futures API, and Bitget uses the Classic V2 futures API.
- **Bybit:** the margin mode applies to the whole unified account. To change it, add `BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE=yes` to `.env`. A leverage change applies the same value to long and short positions.
- **OKX:** cross and isolated leverage are stored separately, and each order selects its margin mode. Specify both `--margin` and `--leverage`. For isolated positions in hedge mode, the program updates the long and short settings separately.
- **HTX:** cross and isolated settings also exist separately. Specify both `--margin` and `--leverage`.
- **Kraken:** setting a leverage multiple selects isolated margin. Use `--margin cross` without `--leverage` to remove that isolated setting and return to cross margin.

## Preview Coinbase leverage for an order {#coinbase}

Coinbase Advanced Trade accepts leverage and margin type with each order. The listing command reads these values from open perpetuals positions. To preview a post-only limit order, provide the Coinbase product ID, the order size as its `base_size`, and the limit price:

```sh
node --env-file=.env crypto-margin-api.mts coinbase-preview --symbol YOUR_PRODUCT_ID --side buy --size 1 --price 40000 --leverage 2 --margin isolated
```

The output includes the estimated order margin, liquidation buffer and any errors or warnings returned by Coinbase. This command does not place an order.

## Crypto leverage API questions {#faq}

### How do I change crypto futures leverage with an API?

Read the current leverage and margin mode, then call the exchange's leverage endpoint with the contract and the new value. On Hyperliquid this is `updateLeverage()`; on Binance USD-M futures it is `setLeverage()`.

### Does changing leverage open or close a futures position?

No. The `set` command changes account or contract settings and does not submit orders.

### Can I check Hyperliquid leverage without a private key?

Yes. Pass the public account address in `HYPERLIQUID_ACCOUNT_ADDRESS` and run `list`.

### Can this program change leverage for crypto spot margin trading?

No. It reads and changes perpetual futures settings. For Binance and Bybit spot margin borrowing, see the exchange-specific margin guides below.

## Complete crypto leverage and margin API program {#complete-program}

<<< @/../examples/crypto-margin-api.ts

## Related margin and futures guides {#related}

- [Hyperliquid margin and leverage API](/guides/hyperliquid-margin-api)
- [Binance margin API](https://docs.siebly.com/binance/guides/binance-margin-api.html)
- [Bybit margin API](https://docs.siebly.com/bybit/guides/bybit-margin-api.html)
- [OKX margin API](https://docs.siebly.com/okx/guides/okx-margin-api.html)
- [Crypto futures positions API](/guides/crypto-positions-api)
- [Crypto liquidations API](/guides/crypto-liquidations-api)
- [Siebly crypto exchange SDKs](https://siebly.com/)
