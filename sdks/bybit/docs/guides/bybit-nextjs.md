---
title: "Bybit API in Next.js and React with TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit V5 API in Next.js with TypeScript. Build App Router routes for Spot and linear perpetual markets, stream live prices to React, and read unified wallet balances and positions."
---

# Bybit API in Next.js and React with TypeScript

Use [bybit-api](https://www.npmjs.com/package/bybit-api) from [Siebly](https://siebly.io/) in Next.js App Router Route Handlers to serve Bybit Spot and linear perpetual futures data. The [complete server module](#complete-program) caches market requests, streams live prices to React, downloads candles as CSV and protects account data with a bearer token.

## Create a Bybit Next.js project {#install}

Use Node.js 24 or later.

```sh
npx create-next-app@latest bybit-web --ts --app --eslint --no-src-dir --no-tailwind --use-npm --import-alias '@/*'
cd bybit-web
npm install bybit-api
mkdir -p lib 'app/api/bybit/[...path]'
```

Save the [complete server module](#complete-program) as `lib/bybit.ts`. Create `app/api/bybit/[...path]/route.ts`:

```typescript
export { GET } from '../../../../lib/bybit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
```

The module uses Node.js crypto and the SDK's WebSocket client, so set the route runtime to `nodejs`. Keep helper functions in `lib/bybit.ts` because a Next.js route file accepts only route handlers and route configuration exports.

## Request Bybit Spot and linear futures data {#routes}

Run `npm run dev` and use another terminal:

```sh
curl --fail 'http://localhost:3000/api/bybit/markets?search=BTC'
curl --fail 'http://localhost:3000/api/bybit/markets?sort=gainers'
curl --fail 'http://localhost:3000/api/bybit/market?symbol=BTCUSDT&interval=1h&limit=48'
curl --fail 'http://localhost:3000/api/bybit/market?market=linear&symbol=BTCUSDT'
curl --fail -OJ 'http://localhost:3000/api/bybit/candles.csv?symbol=ETHUSDT&interval=1d&limit=30'
curl --no-buffer 'http://localhost:3000/api/bybit/stream?market=linear&symbol=BTCUSDT'
```

| Route | Response |
| --- | --- |
| `GET /api/bybit/markets` | Up to 100 USDT markets sorted by 24-hour turnover. Search filters symbols; sort lists gainers or losers. |
| `GET /api/bybit/market` | 24-hour ticker, five order book levels per side, spread and candles. Linear responses also include mark price, index price, funding rate and open interest. |
| `GET /api/bybit/candles.csv` | Candles as a downloadable CSV file. |
| `GET /api/bybit/stream` | Server-Sent Events with live last, bid and ask prices. |
| `GET /api/bybit/account` | Unified wallet balances and the first page of USDT-settled linear positions, protected by an application token. |

Set `market=linear` for linear perpetual futures; Spot is the default. Candle intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. `limit` accepts 1 to 1,000 candles and defaults to 100. Public market data requires no API key.

Public responses are cached for five seconds, and concurrent requests for the same data share one pending request. The cache is held separately by each server module instance and stores at most 200 entries. The stream limits described below also apply to a single server instance.

## Render Bybit data in a Next.js Server Component {#server-component}

Create `app/bybit/page.tsx`:

```tsx
import { GET } from '../../lib/bybit';
import BybitLiveQuote from './live-quote';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string | string[]; market?: string | string[] }>;
}) {
  const params = await searchParams;
  const symbol = typeof params.symbol === 'string' ? params.symbol : 'BTCUSDT';
  const market = params.market === 'linear' ? 'linear' : 'spot';
  const query = new URLSearchParams({ symbol, market, interval: '1h', limit: '12' });
  const response = await GET(
    new Request('http://localhost/api/bybit/market?' + query),
    { params: Promise.resolve({ path: ['market'] }) },
  );
  const data = await response.json();
  if (!response.ok) return <main><p>{data.error}</p></main>;

  return (
    <main>
      <h1>{data.symbol}</h1>
      <p>Last price: {data.ticker.lastPrice}</p>
      <p>24-hour change: {data.ticker.changePercent === null ? 'Unavailable' : data.ticker.changePercent.toFixed(2) + '%'}</p>
      <BybitLiveQuote key={market + data.symbol} symbol={data.symbol} market={market} />
      <table>
        <thead><tr><th>Time (UTC)</th><th>Open</th><th>High</th><th>Low</th><th>Close</th></tr></thead>
        <tbody>
          {data.candles.map((candle: { time: number; open: string; high: string; low: string; close: string }) => (
            <tr key={candle.time}>
              <td>{new Date(candle.time).toISOString()}</td>
              <td>{candle.open}</td><td>{candle.high}</td>
              <td>{candle.low}</td><td>{candle.close}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <a href={'/api/bybit/candles.csv?' + query}>Download candles as CSV</a>
    </main>
  );
}
```

The page calls `GET` directly. The URL is only used to construct the `Request` object.

## Stream live Bybit prices to a React component {#react-stream}

Create `app/bybit/live-quote.tsx` and open `http://localhost:3000/bybit`. Add `?symbol=SOLUSDT&market=linear` to view another market.

```tsx
'use client';

import { useEffect, useState } from 'react';

interface Quote {
  price: string;
  bid: string | null;
  ask: string | null;
}

export default function BybitLiveQuote({
  symbol,
  market,
}: {
  symbol: string;
  market: 'spot' | 'linear';
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState('Connecting');

  useEffect(() => {
    const query = new URLSearchParams({ symbol, market });
    const source = new EventSource('/api/bybit/stream?' + query);
    source.addEventListener('ready', () => setStatus('Live'));
    source.addEventListener('quote', (event) => {
      setQuote(JSON.parse((event as MessageEvent<string>).data) as Quote);
      setStatus('Live');
    });
    source.onerror = () => setStatus('Reconnecting');
    source.addEventListener('stream-error', () => setStatus('Bybit stream error'));
    return () => source.close();
  }, [symbol, market]);

  return (
    <section>
      <p role="status">{status}</p>
      {quote && <p>Last {quote.price} / Bid {quote.bid ?? 'Unavailable'} / Ask {quote.ask ?? 'Unavailable'}</p>}
    </section>
  );
}
```

Linear ticker updates can contain only the fields that changed. The server merges each delta into the latest snapshot before sending a quote, so the browser still receives the last price. The server sends at most four quote updates per second and closes the Bybit WebSocket when the browser disconnects. It also closes each stream after five minutes, and the browser's `EventSource` reconnects automatically. After an HTTP 503 response, close and recreate the connection when retrying. Each module instance allows 50 concurrent streams. Configure reverse proxies to disable response buffering for this route.

## Read private Bybit balances from Next.js {#account}

Create `.env.local` and keep it out of version control:

```dotenv
BYBIT_API_KEY=your_api_key
BYBIT_API_SECRET=your_api_secret
BYBIT_APP_TOKEN=replace_with_a_random_token_of_at_least_32_characters
```

Use a strict IP whitelist on the Bybit API key and grant only the minimum read permissions required. Disable trading and withdrawals. Do not prefix these variables with `NEXT_PUBLIC_`. Generate an application token with `openssl rand -hex 32`, then restart the development server.

```sh
curl --fail http://localhost:3000/api/bybit/account -H "Authorization: Bearer $BYBIT_APP_TOKEN"
```

Set `BYBIT_APP_TOKEN` in that terminal as well before running the command. The account route remains disabled unless the application token contains at least 32 characters. Account responses are never cached. For a multi-user application, replace the shared token with your application's user authentication. If `nextPositionsCursor` is not null, the account has more positions than the 200 returned by this route.

## Resolve Bybit Next.js errors {#errors}

| Status | Cause |
| --- | --- |
| 400 | Invalid market, symbol, interval or candle limit. |
| 401 | Missing or incorrect application token for the account route. |
| 404 | Unknown route, unknown market, or account access is disabled. |
| 502 | Bybit rejected the request or could not be reached. Check the server log and the requested symbol. |
| 503 | Bybit credentials are missing, or the server has reached its stream limit. |

Deploy to a Node.js server or a hosting platform that supports Node.js streaming responses. Restarting the server clears the public data cache.

## Frequently asked questions {#faq}

### Can I use the Bybit TypeScript SDK with Next.js?

Yes. Call `RestClientV5` from Server Components or Route Handlers with category `spot` or `linear`, and return the resulting data to React components.

### Should a React component call the Bybit private API directly?

Keep private Bybit requests on your Next.js server so the API key and secret are never sent to the browser.

## Complete Bybit Next.js server module {#complete-program}

<<< @/../examples/bybit-nextjs.ts

## Related guides {#related}

- [Bybit React API](/guides/bybit-react)
- [Bybit Spot API](/guides/bybit-spot-api)
- [Bybit Futures API](/guides/bybit-futures-api)
- [Bybit authentication](/guides/authentication)
- [Crypto market data API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-market-data-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
