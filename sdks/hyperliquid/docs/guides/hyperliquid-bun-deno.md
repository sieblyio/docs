---
title: "Hyperliquid API with Bun and Deno in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid API server with Bun and Deno. Serve perpetual, Spot and HIP-3 markets, candles and order books, and stream live trades and order books with Server-Sent Events."
faq:
  - q: "Can I use the Hyperliquid TypeScript SDK with Bun?"
    a: "Yes. Install @siebly/hyperliquid-api with bun add and run TypeScript modules directly with Bun. This guide passes the same request handler to Bun.serve."
  - q: "Can I use the Hyperliquid TypeScript SDK with Deno?"
    a: "Yes. Add the SDK to a Deno 2 project with deno add npm:@siebly/hyperliquid-api, then serve the request handler with Deno.serve."
  - q: "Does this Hyperliquid server need a private key?"
    a: "No. Every route reads public market data. The server does not load a wallet or submit orders."
---

# Hyperliquid API with Bun and Deno in TypeScript

This guide builds one Hyperliquid market data server that runs on both Bun and Deno. It uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/) with native fetch. The [complete module](#complete-program) accepts standard `Request` objects and returns `Response` objects, so the same code can be hosted by `Bun.serve` or `Deno.serve`.

## Create the project with Bun or Deno {#install}

For Bun:

```sh
mkdir hyperliquid-server
cd hyperliquid-server
bun init -y
bun add @siebly/hyperliquid-api
```

For a separate Deno 2 project:

```sh
mkdir hyperliquid-server
cd hyperliquid-server
deno init
deno add npm:@siebly/hyperliquid-api
```

Save the [complete module](#complete-program) as `hyperliquid.ts` in either project.

## Start the Hyperliquid server on Bun {#bun}

Create `bun-server.ts`:

```typescript
import { createHyperliquidService } from './hyperliquid.ts';

const service = createHyperliquidService({
  testnet: process.env.HYPERLIQUID_TESTNET === 'true',
  ...(process.env.ALLOWED_ORIGIN ? { allowedOrigin: process.env.ALLOWED_ORIGIN } : {}),
});

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT ?? '8787'),
  idleTimeout: 30,
  fetch: service.handle,
});

console.log('Listening on http://127.0.0.1:' + server.port);

function shutdown() {
  service.close();
  void server.stop(true);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
```

```sh
bun add -d @types/bun
bun bun-server.ts
```

## Start the same server on Deno {#deno}

Create `deno-server.ts`:

```typescript
import { createHyperliquidService } from './hyperliquid.ts';

const service = createHyperliquidService({
  testnet: Deno.env.get('HYPERLIQUID_TESTNET') === 'true',
  ...(Deno.env.get('ALLOWED_ORIGIN') ? { allowedOrigin: Deno.env.get('ALLOWED_ORIGIN')! } : {}),
});

const server = Deno.serve(
  { hostname: '127.0.0.1', port: Number(Deno.env.get('PORT') ?? '8787') },
  service.handle,
);

function shutdown() {
  service.close();
  setTimeout(() => Deno.exit(0), 3_000);
  void server.shutdown().then(() => Deno.exit(0));
}
Deno.addSignalListener('SIGINT', shutdown);
Deno.addSignalListener('SIGTERM', shutdown);
```

```sh
deno run --allow-net --allow-env --allow-read deno-server.ts
```

Both servers listen on `127.0.0.1` by default. If you deploy either server behind a reverse proxy, add your public application's authentication or request limits there.

## Request Hyperliquid perpetual, Spot and HIP-3 data {#routes}

```sh
curl --fail 'http://127.0.0.1:8787/markets?type=perp&limit=10'
curl --fail 'http://127.0.0.1:8787/markets?type=spot&search=HYPE'
curl --fail 'http://127.0.0.1:8787/markets?dex=xyz&search=AAPL'
curl --fail 'http://127.0.0.1:8787/market?market=BTC'
curl --fail -G 'http://127.0.0.1:8787/orderbook' --data-urlencode 'market=HYPE/USDC' --data-urlencode 'depth=5'
curl --fail 'http://127.0.0.1:8787/candles?market=xyz:AAPL&interval=1h&limit=24'
curl --fail -OJ 'http://127.0.0.1:8787/candles.csv?market=ETH&interval=1d&limit=30'
curl --fail 'http://127.0.0.1:8787/trades?market=BTC'
```

| Route | Response |
| --- | --- |
| `/markets` | Main perpetual markets by default. Set `type=spot` for Spot pairs or `dex` to a HIP-3 DEX name. Filter with `search` and return up to 500 rows with `limit`. |
| `/market` | Price, previous day price and 24-hour volume. Perpetual markets also include funding and open interest. |
| `/orderbook` | Up to 20 bid and ask levels per side, with the spread. |
| `/candles` | Up to 1,000 recent candles. Intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. The latest candle can still be open. |
| `/candles.csv` | The same candles as a downloadable CSV file. |
| `/trades` | Recent public trades, with the aggressor side. |
| `/stream` | Live trades and order book updates as Server-Sent Events. |
| `/health` | Server status, network and number of open streams. |

Encode Spot pair names because `/` and other characters in a query value must be valid URL characters. The server resolves a name such as `HYPE/USDC` to Hyperliquid's native identifier before requesting data or subscribing.

## Stream Hyperliquid trades and order books {#stream}

```sh
curl --no-buffer 'http://127.0.0.1:8787/stream?market=BTC'
```

Each connection opens one Hyperliquid WebSocket subscription group. It sends `open`, `trades`, `l2Book` and `heartbeat` events. The heartbeat runs every 15 seconds. A stream closes after five minutes, when the browser reconnects if it uses `EventSource`. Disconnecting the client closes the upstream WebSocket.

The default limit is 20 simultaneous streams per server instance. The next connection receives HTTP 503 until a stream closes.

## Call the server from a browser {#cors}

Set `ALLOWED_ORIGIN` to the origin of your frontend, for example `ALLOWED_ORIGIN=http://localhost:5173`, and restart the server. That origin can read responses and open an `EventSource`:

```javascript
const updates = new EventSource('http://127.0.0.1:8787/stream?market=BTC');
updates.addEventListener('l2Book', (event) => {
  const book = JSON.parse(event.data);
  console.log(book.coin, book.levels[0][0], book.levels[1][0]);
});
```

## Cache requests and use Hyperliquid Testnet {#cache}

Public REST responses are cached for five seconds by default. Set `cacheMs` when calling `createHyperliquidService()` to change this duration. Concurrent requests share the same pending call, failed calls are removed from the cache, and the cache stores at most 200 entries.

Start either server with `HYPERLIQUID_TESTNET=true` to read Hyperliquid Testnet. Both REST requests and WebSocket subscriptions then use Testnet. Use a separate server for each network.

| Status | Cause |
| --- | --- |
| 400 | Invalid, repeated or unsupported query parameter. |
| 403 | Browser preflight request from an origin that is not allowed. |
| 404 | Unknown route, market or HIP-3 DEX. |
| 405 | Method other than GET, HEAD or OPTIONS. |
| 502 | Hyperliquid rejected the request or could not be reached. |
| 503 | Stream limit reached or server shutting down. |

## Hyperliquid Bun and Deno questions {#faq}

### Can I use the Hyperliquid TypeScript SDK with Bun?

Yes. Install @siebly/hyperliquid-api with bun add and run TypeScript modules directly with Bun. This guide passes the same request handler to Bun.serve.

### Can I use the Hyperliquid TypeScript SDK with Deno?

Yes. Add the SDK to a Deno 2 project with deno add npm:@siebly/hyperliquid-api, then serve the request handler with Deno.serve.

### Does this Hyperliquid server need a private key?

No. Every route reads public market data. The server does not load a wallet or submit orders.

## Complete Hyperliquid Bun and Deno module {#complete-program}

<<< @/../examples/hyperliquid-bun-deno.ts

## Related guides {#related}

- [Hyperliquid API in Next.js and React](/guides/hyperliquid-nextjs)
- [Hyperliquid REST API](/guides/hyperliquid-rest-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid WebSocket API](https://docs.siebly.com/hyperliquid/guides/websockets.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
