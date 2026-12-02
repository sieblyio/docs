---
title: "How do I get Binance futures liquidations in Node.js?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Stream Binance USD-M futures liquidations in Node.js with the binance SDK using the forceOrder stream, and read your own liquidations with getForceOrders. Includes a tested TypeScript example."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I get Binance futures liquidations in Node.js?"
    a: "Subscribe to the forceOrder stream on the Binance USD-M futures WebSocket. With the binance SDK, subscribeAllLiquidationOrders('usdm') streams liquidations for every symbol and subscribeSymbolLiquidationOrders('BTCUSDT', 'usdm') follows one symbol. The old public REST route for liquidation history, allForceOrders, now returns 404, so collecting the stream is how you build a history."
---

# How do I get Binance futures liquidations in Node.js?

Subscribe to the `forceOrder` stream on the Binance USD-M futures WebSocket. With the [`binance`](https://www.npmjs.com/package/binance) SDK, `subscribeAllLiquidationOrders('usdm')` streams liquidations for every symbol and `subscribeSymbolLiquidationOrders('BTCUSDT', 'usdm')` follows one symbol. The old public REST route for liquidation history, `/fapi/v1/allForceOrders`, now returns 404, so collecting the stream is how you build a history.

## Stream every liquidation

This example subscribes to all USD-M liquidations, prints each one and closes after 60 seconds. It needs no API key:

<<< @/../examples/liquidations-stream.ts

A line of output looks like `MANTRAUSDT BUY liquidation: 2517 at 0.002176`. The `beautify` option gives readable field names and numeric values. Without it, the raw event keeps Binance's short field names under the `message` event.

## What the stream sends

- Binance sends a snapshot, not every fill. For each symbol it pushes the largest liquidation order in each 1000 millisecond window, and nothing when no liquidation happens.
- Liquidations are quiet on some symbols and busy on others. Leave the stream running for a while before you judge it.
- Binance serves USD-M liquidations on the `/market` route of `wss://fstream.binance.com`. The SDK chooses that route for you, which matters because the legacy `/ws` path does not deliver market streams any more. See [troubleshooting](/guides/troubleshooting).
- Use `'coinm'` instead of `'usdm'` for COIN-M futures.

## Follow one symbol

```ts
await ws.subscribeSymbolLiquidationOrders('BTCUSDT', 'usdm');
```

Add this to the example in place of the all-symbol call. The SDK lower-cases the symbol for the `btcusdt@forceOrder` topic.

## Read your own liquidations

Your own account's liquidation and auto-deleveraging orders are a private REST query. With a futures-enabled key:

```ts
import { USDMClient } from 'binance';

const futures = new USDMClient({
  api_key: process.env.BINANCE_API_KEY,
  api_secret: process.env.BINANCE_API_SECRET,
});

const orders = await futures.getForceOrders({ symbol: 'BTCUSDT', autoCloseType: 'LIQUIDATION' });
console.log(orders.length, 'liquidation orders on this account');
console.table(
  orders.map((order) => ({
    symbol: order.symbol,
    side: order.side,
    price: order.avgPrice,
    quantity: order.executedQty,
    total: order.cumQuote,
    time: new Date(order.time).toISOString(),
  })),
);
```

Each row shows the symbol, side, average fill price, filled quantity, total quote notional and time.

## Store a history

Because the public history route is gone, write each event to a file or database as it arrives. Keep the event time, symbol, side, price and quantity. The SDK reconnects after a dropped connection, and the [WebSocket streams guide](/guides/websockets#recover-after-a-disconnect) explains how to handle a gap in the data.

## Related guides

- [Binance Futures API in the SDK](/guides/futures-api)
- [Binance WebSocket streams in the SDK](/guides/websockets)
- [USDMClient reference](/api/classes/USDMClient)
- [Binance's liquidation order stream reference](https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Liquidation-Order-Streams)
- [More Binance SDK questions](/faq/)
