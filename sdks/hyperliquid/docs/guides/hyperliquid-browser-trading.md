---
title: "Hyperliquid API in the browser: build a trading app with a connected wallet"
titleTemplate: ":title | Siebly Docs"
description: "Build a frontend Hyperliquid trading app in TypeScript and Vite. Stream Spot, perpetual and HIP-3 markets, connect a browser wallet, and sign limit, market and closing orders."
faq:
  - q: "Can I use the Hyperliquid API directly from a browser?"
    a: "Yes. The @siebly/hyperliquid-api package has browser builds. A frontend can read public data and send orders signed by a connected browser wallet, subject to Hyperliquid's CORS policy."
  - q: "Do users need to connect a wallet to view Hyperliquid markets?"
    a: "No. Market data is public. Users can also enter an address to view an account without connecting or signing."
  - q: "Does this Hyperliquid browser app store private keys?"
    a: "No. It sends EIP-712 typed data to the connected wallet, which signs the request. The application never receives the user's private key."
---

# Hyperliquid browser trading app in TypeScript {#hyperliquid-browser-trading}

Build a Hyperliquid frontend with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK from [Siebly](https://siebly.io/). The [complete application](#complete-program) displays a price chart, order book and recent trades. Users can view any account by address or connect a browser wallet to place orders, cancel them and close perpetual positions. It starts on Hyperliquid Testnet.

## Create the Vite project {#install}

Use Node.js 22 or later.

```sh
mkdir hyperliquid-browser-trading
cd hyperliquid-browser-trading
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
npm install --save-dev vite typescript
```

Save the complete program as `main.ts`. Replace `index.html` in the project directory with:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Hyperliquid trading app</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/main.ts"></script>
  </body>
</html>
```

```sh
npx vite --host 127.0.0.1
```

Open the local address printed by Vite. The SDK supplies browser entry points, so the project needs no Node.js polyfills. Run `npx vite build` to create static files in `dist/`.

## Load Hyperliquid perpetuals, Spot and HIP-3 markets {#markets}

`loadMarkets()` reads perpetual and Spot metadata together. Spot pairs such as `@107` are displayed with their token names, while requests continue to use the native pair name. Delisted perpetual markets are excluded.

To add HIP-3 markets, enter a DEX name in the form and select **Load HIP-3 markets**. The program checks the name against `getPerpDexs()`. When you select one of those markets, the account panel reads positions and open orders from that DEX.

## Connect a browser wallet to Hyperliquid {#wallet}

The application discovers installed wallets through EIP-6963 and falls back to the injected `window.ethereum` provider. Connecting a wallet only requests its address. It does not send an order.

The adapter below implements the SDK's `HyperliquidSigner` interface. Before and after each signature request, it checks that the wallet session is still current.

<<< @/../examples/hyperliquid-browser-trading.ts#wallet

The Hyperliquid network is selected by the `testnet` option passed to `mountHyperliquidApp()`. Changing the network selected in the browser wallet disconnects the session; reconnect before trading again. Testnet and Mainnet have separate balances and markets.

## Stream Hyperliquid prices and account changes {#streams}

The application loads initial values with `RestClient`, then applies WebSocket updates. Changing the market or account closes the previous stream and creates another, which prevents late messages from the old market from appearing in the new view.

<<< @/../examples/hyperliquid-browser-trading.ts#streams

Account updates schedule a read of positions, balances, open orders and fills. Several updates arriving within 500 milliseconds share one refresh. The same refresh runs after a reconnection because WebSocket messages sent during a disconnection may be missing.

## Place and cancel Hyperliquid orders from the frontend {#orders}

The order form offers post-only limit, limit and market orders. Use **Preview order** to see the rounded price and size before signing.

| Order type | Request sent |
| --- | --- |
| Post-only limit | A limit order with `postOnly: true`. Hyperliquid rejects it if it would execute immediately. |
| Limit | A good-till-cancelled limit order. |
| Market | An immediate-or-cancel order priced 0.5% beyond the best ask for a buy or the best bid for a sell. Any unfilled quantity is cancelled. |

Sizes are rounded down to the market's `szDecimals`. Prices use at most five significant figures, except for integer prices, and respect the decimal limit for Spot or perpetuals. The default maximum order value is 100 USDC. This application is intended for USDC-quoted markets.

<<< @/../examples/hyperliquid-browser-trading.ts#orders

The application asks for confirmation before sending each order. Wallet extensions may request additional signatures during the first trading action. If the user rejects a signature, the status message reports the rejection.

Reduce-only closing orders read the current position first and then send an opposite order for that quantity. Check the remaining position afterwards if only part of a closing order filled.

## Handle browser errors and deployment {#deployment}

- **No browser wallet found:** open the application in a browser with an EIP-1193 compatible wallet extension installed.
- **The wallet account or network changed:** select **Connect wallet** again. The application discards the previous signing session.
- **Failed to fetch:** check the browser console for CORS or network errors. If browsers cannot call Hyperliquid directly from your deployment, proxy public reads through a server route, as described in the [Next.js guide](/guides/hyperliquid-nextjs).
- **An order request timed out:** select **Refresh account** and inspect open orders and fills before sending another order.

To publish for Mainnet, change the final call to `mountHyperliquidApp(rootElement, false)` and rebuild. Keep any server-side private keys out of the frontend bundle. Serve the application over HTTPS and use a content security policy that permits only the connections your deployment needs.

If you add server-side signing for automated trades, use a separate API wallet for each process with minimum permissions. Keep the key on a server restricted to a strict IP whitelist.

## Complete Hyperliquid browser application {#complete-program}

<<< @/../examples/hyperliquid-browser-trading.ts

## Related Hyperliquid frontend guides {#next-steps}

- [Vite public market data quickstart](/environments/vite)
- [Hyperliquid API in Next.js and React](/guides/hyperliquid-nextjs)
- [Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
- [Authentication and custom signers](/guides/authentication)
- [Hyperliquid API wallets](/guides/api-key)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
