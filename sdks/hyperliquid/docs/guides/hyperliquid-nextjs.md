---
title: "Hyperliquid API in Next.js and React with TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid web app with Next.js, React and @siebly/hyperliquid-api. Serve perpetual and HIP-3 market data, render Server Components, stream live order books, read wallets and send protected Testnet orders."
---

# Hyperliquid API in Next.js and React with TypeScript

Use [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) in Next.js Route Handlers to give a React application Hyperliquid market data, live order books and wallet details. The [complete server module](#complete-program) below supports native perpetuals and HIP-3 markets, caches repeated requests and includes an optional route for Testnet orders. Market and wallet queries need no private key.

## Create the Next.js project {#install}

Use Node.js 24 or later. Create an App Router project with TypeScript and install the SDK:

```sh
npx create-next-app@latest hyperliquid-web --ts --app --eslint --no-src-dir --no-tailwind --use-npm --import-alias '@/*'
cd hyperliquid-web
npm install @siebly/hyperliquid-api
mkdir -p lib 'app/api/hyperliquid/[...path]'
```

Save the [complete server module](#complete-program) as `lib/hyperliquid.ts`. Then create `app/api/hyperliquid/[...path]/route.ts`:

```typescript
export { GET, POST } from '../../../../lib/hyperliquid';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
```

Next.js only permits route handlers and route configuration exports in a route file, which is why the helper code stays in `lib/hyperliquid.ts`. Use the Node.js runtime because the module imports `node:crypto` and `node:http`.

Start the application with `npm run dev` and request some data from another terminal:

```sh
curl --fail 'http://localhost:3000/api/hyperliquid/markets?search=BTC'
curl --fail 'http://localhost:3000/api/hyperliquid/market?coin=BTC&interval=1h'
curl --fail 'http://localhost:3000/api/hyperliquid/markets?dex=xyz'
```

| Route | Response |
| --- | --- |
| `GET /api/hyperliquid/markets` | Up to 100 perpetual markets, sorted by 24-hour volume. Optional `search` and `dex` parameters filter the list. |
| `GET /api/hyperliquid/market?coin=BTC&interval=1h` | Mark, mid and oracle prices, funding, open interest, 10 order book levels per side and recent candles. |
| `GET /api/hyperliquid/stream?coin=BTC` | Server-Sent Events containing order book snapshots and trades. |
| `GET /api/hyperliquid/account?user=0x...` | Perpetual positions, Spot balances and open orders for a public address. |
| `GET` or `POST /api/hyperliquid/orders` | Protected order status, placement and cancellation on Testnet. Disabled by default. |

Coin names are case-sensitive. `BTC` is the main perpetual market; an encoded `xyz%3ATSLA` selects a HIP-3 market if that coin is listed. For Spot pairs, see the [Hyperliquid Spot API guide](/guides/hyperliquid-spot-api).

## Render Hyperliquid data in a Server Component {#server-component}

A Server Component can call the SDK directly. Create `app/hyperliquid/page.tsx` to render the first response on the server and pass it to the interactive component:

```tsx
import { GET } from '../../lib/hyperliquid';
import HyperliquidTerminal from './terminal';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ coin?: string | string[] }>;
}) {
  const params = await searchParams;
  const coin = typeof params.coin === 'string' ? params.coin : 'BTC';
  const response = await GET(
    new Request('http://localhost/api/hyperliquid/market?coin=' + encodeURIComponent(coin)),
    { params: Promise.resolve({ path: ['market'] }) },
  );
  const data = await response.json();

  if (!response.ok) {
    return <main><h1>Hyperliquid</h1><p>{data.error}</p></main>;
  }

  return (
    <main>
      <h1>Hyperliquid {data.market.coin}</h1>
      <p>Mark price: {data.market.markPrice}</p>
      <HyperliquidTerminal
        key={data.market.coin}
        coin={data.market.coin}
        initialCandles={data.candles}
        initialBook={data.book}
      />
    </main>
  );
}
```

The URL passed to `GET` is only used to construct the request object; the page calls the function directly and sends no HTTP request to localhost. The page and the Route Handler share the same cache when they run in the same module instance.

## Stream Hyperliquid order books and trades to React {#react-stream}

Create `app/hyperliquid/terminal.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import type { OrderBookLevel, Trade } from '@siebly/hyperliquid-api';

interface Candle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

interface Book {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

interface Account {
  accountValue: string;
  positions: Array<{
    coin: string;
    size: string;
    entryPrice: string | null;
    unrealisedPnl: string;
  }>;
}

export default function HyperliquidTerminal({
  coin,
  initialCandles,
  initialBook,
}: {
  coin: string;
  initialCandles: Candle[];
  initialBook: Book;
}) {
  const [book, setBook] = useState(initialBook);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [status, setStatus] = useState('Connecting');
  const [live, setLive] = useState(true);
  const [candles, setCandles] = useState(initialCandles);
  const [interval, setInterval] = useState('1h');
  const [address, setAddress] = useState('');
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!live) {
      setStatus('Paused');
      return;
    }
    const source = new EventSource(
      '/api/hyperliquid/stream?coin=' + encodeURIComponent(coin),
    );
    setStatus('Connecting');
    source.addEventListener('ready', () => setStatus('Live'));
    source.addEventListener('book', (event) => {
      setBook(JSON.parse((event as MessageEvent<string>).data) as Book);
    });
    source.addEventListener('trades', (event) => {
      const incoming = JSON.parse((event as MessageEvent<string>).data) as Trade[];
      setTrades((previous) => {
        const seen = new Set<number>();
        return [...incoming.slice().reverse(), ...previous]
          .filter((trade) => {
            if (seen.has(trade.tid)) return false;
            seen.add(trade.tid);
            return true;
          })
          .slice(0, 20);
      });
    });
    source.addEventListener('reconnected', () => setStatus('Live'));
    source.addEventListener('stream-error', () => setStatus('Live data error'));
    source.onerror = () => setStatus('Reconnecting');
    return () => source.close();
  }, [coin, live]);

  useEffect(() => {
    setCandles(initialCandles);
    if (interval === '1h') return;
    const controller = new AbortController();
    const query = new URLSearchParams({ coin, interval });
    fetch('/api/hyperliquid/market?' + query, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setCandles(data.candles);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'Could not load candles.');
        }
      });
    return () => controller.abort();
  }, [coin, interval, initialCandles]);

  useEffect(() => {
    setAccount(null);
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) return;
    const controller = new AbortController();
    const dex = coin.includes(':') ? coin.split(':')[0] : '';
    const query = new URLSearchParams({ user: address });
    if (dex) query.set('dex', dex);
    fetch('/api/hyperliquid/account?' + query, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setAccount(data.data);
        setError('');
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'Could not load account.');
        }
      });
    return () => controller.abort();
  }, [address, coin]);

  return (
    <section>
      <form action="/hyperliquid">
        <label>
          Market <input name="coin" defaultValue={coin} />
        </label>{' '}
        <button type="submit">Open market</button>{' '}
        <button type="button" onClick={() => setLive(!live)}>
          {live ? 'Pause stream' : 'Resume stream'}
        </button>
      </form>
      <p role="status">{status}</p>
      <p role="alert">{error}</p>

      <h2>Order book</h2>
      <div style={{ display: 'flex', gap: '2rem' }}>
        <table>
          <thead><tr><th>Bid</th><th>Size</th></tr></thead>
          <tbody>
            {book.bids.map((level) => (
              <tr key={level.px}><td>{level.px}</td><td>{level.sz}</td></tr>
            ))}
          </tbody>
        </table>
        <table>
          <thead><tr><th>Ask</th><th>Size</th></tr></thead>
          <tbody>
            {book.asks.map((level) => (
              <tr key={level.px}><td>{level.px}</td><td>{level.sz}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Recent trades</h2>
      <ul>
        {trades.map((trade) => (
          <li key={trade.tid}>
            {trade.side === 'B' ? 'Buy' : 'Sell'} {trade.sz} at {trade.px}
          </li>
        ))}
      </ul>

      <h2>Candles</h2>
      <label>
        Interval{' '}
        <select value={interval} onChange={(event) => setInterval(event.target.value)}>
          {['1m', '5m', '15m', '1h', '4h', '1d'].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <table>
        <thead><tr><th>Opened (UTC)</th><th>Open</th><th>High</th><th>Low</th><th>Close</th></tr></thead>
        <tbody>
          {candles.slice(-12).reverse().map((candle) => (
            <tr key={candle.time}>
              <td>{new Date(candle.time).toISOString()}</td>
              <td>{candle.open}</td><td>{candle.high}</td>
              <td>{candle.low}</td><td>{candle.close}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Public wallet</h2>
      <label>
        Address <input value={address} onChange={(event) => setAddress(event.target.value.trim())} />
      </label>
      {account && (
        <>
          <p>Perpetual account value: {account.accountValue}</p>
          <ul>
            {account.positions.map((position) => (
              <li key={position.coin}>
                {position.coin}: {position.size}, unrealised PnL {position.unrealisedPnl}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
```

Open `http://localhost:3000/hyperliquid?coin=ETH`. The React component imports only types from the SDK, so the SDK remains on the server. Each open stream creates one Hyperliquid WebSocket with two subscriptions. Closing `EventSource` aborts the HTTP request and closes that WebSocket. The server ends each stream after 55 seconds, and the browser reconnects automatically to receive a new order book snapshot.

The SDK reconnects the Hyperliquid WebSocket if the exchange connection drops. Trades missed during a gap are not replayed by this route; use the [Hyperliquid Trades API](/guides/hyperliquid-trades-api) if you need to recover them.

## Cache Hyperliquid requests and limit server load {#caching}

The handlers store pending promises as well as completed responses. When several visitors request the same market at once, they share one call to Hyperliquid.

| Data | Cache lifetime |
| --- | --- |
| Order book | 2 seconds |
| Perpetual metadata, market context and account data | 5 seconds |
| Candles | 15 seconds |
| List of HIP-3 DEXs | 60 seconds |

Failed requests are removed from the cache immediately. The cache holds at most 200 entries per process, and each process accepts up to 50 live streams. Next.js development reloads, restarts and additional server instances create separate caches. Add a shared cache and a rate limit at your reverse proxy if you deploy more than one instance or expose the routes publicly. See [Hyperliquid API rate limits](/guides/rate-limits).

## Send protected Hyperliquid Testnet orders from Next.js {#testnet-orders}

Orders are disabled until you explicitly enable them on Testnet. Approve a separate API wallet on Testnet and add these server-side variables to `.env.local`:

```sh
HYPERLIQUID_TESTNET=true
HYPERLIQUID_ENABLE_TESTNET_ORDERS=true
HYPERLIQUID_ACCOUNT_ADDRESS=0xYourMainAccountAddress
HYPERLIQUID_API_WALLET_KEY=your_testnet_api_wallet_key
HYPERLIQUID_APP_TOKEN=replace_with_at_least_32_random_characters
```

Keep `.env.local` out of version control. Do not add a `NEXT_PUBLIC_` prefix to any of these variables. Use an API wallet with only the minimum permissions needed for trading, never the main account's private key. Hyperliquid API wallets do not provide an exchange-side IP whitelist, so restrict access to the order route with a strict IP whitelist on your firewall or reverse proxy. Setting `HYPERLIQUID_TESTNET=true` switches all routes in this module to Testnet.

Restart the development server. This single-user route expects `HYPERLIQUID_APP_TOKEN` as a bearer token; call it from curl or from an authenticated backend, and do not send the token to public visitors:

```sh
ID=$(node -e "console.log('0x' + require('node:crypto').randomBytes(16).toString('hex'))")
curl -sS http://localhost:3000/api/hyperliquid/orders \
  -H "Authorization: Bearer $HYPERLIQUID_APP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"place\",\"coin\":\"BTC\",\"side\":\"buy\",\"price\":\"10000\",\"size\":\"0.002\",\"clientOrderId\":\"$ID\"}"

curl -sS "http://localhost:3000/api/hyperliquid/orders?clientOrderId=$ID" \
  -H "Authorization: Bearer $HYPERLIQUID_APP_TOKEN"

curl -sS http://localhost:3000/api/hyperliquid/orders \
  -H "Authorization: Bearer $HYPERLIQUID_APP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"cancel\",\"coin\":\"BTC\",\"clientOrderId\":\"$ID\"}"
```

Export `HYPERLIQUID_APP_TOKEN` in your shell with the same value first, or use the value from your secret manager. Adjust the price and size to the current Testnet market. The route accepts post-only limit orders worth 10 to 100 USDC and never retries an order automatically.

A duplicate client order ID receives HTTP 409 within the same server process. This record is lost on restart and is not shared between instances. For a multi-user application, replace the shared token with your application's user authentication, store client order IDs in a database and give each user control over their own account. If an order request times out with HTTP 502, check its status using the returned `clientOrderId`. See [Hyperliquid API orders](/guides/orders) for price and size precision.

## Build and deploy the Hyperliquid Next.js app {#deploy}

```sh
npm run build
npm start
```

Configure the same environment variables on the host and restart it after changing them, because the module reads the network setting when it loads. Disable response buffering on any reverse proxy in front of the stream route. If your hosting platform limits response duration, set the stream lifetime below that limit. Add rate limiting to public market and account routes to prevent visitors from exhausting your Hyperliquid request allowance.

To run the API without Next.js, for example behind a separate React or Vite frontend, save the module as `hyperliquid-nextjs.mts` and run:

```sh
node hyperliquid-nextjs.mts
```

This starts a local server on `http://127.0.0.1:3001`. In Vite, proxy `/api` to that server to keep browser requests on the same origin. For a browser that connects directly to Hyperliquid instead, see the [React quickstart](/environments/react).

## Hyperliquid Next.js questions {#faq}

### Can I use the Hyperliquid API in Next.js without an API key?

Yes. The market list, market details, live stream and public account routes read public Hyperliquid data. Only the order route needs an API wallet.

### Should the Hyperliquid SDK run in a React Client Component?

Either approach works for public market data, subject to browser CORS rules. Server-side routes let several visitors share cached requests and keep signing keys out of the browser. The React component in this guide only uses type imports from the SDK.

### Can these Hyperliquid routes run on the Edge runtime?

Run this module with `runtime = 'nodejs'`. It uses Node.js modules for authentication and the standalone HTTP server.

## Complete Hyperliquid Next.js server module {#complete-program}

<<< @/../examples/hyperliquid-nextjs.ts

## Related Hyperliquid guides {#next-steps}

- [Next.js server quickstart](/environments/next)
- [Hyperliquid browser trading app with a connected wallet](/guides/hyperliquid-browser-trading)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid WebSocket API](/guides/websockets)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
