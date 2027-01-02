---
title: "Coinbase API in Next.js and React with TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Coinbase Advanced Trade API in Next.js with TypeScript. Build App Router routes for Spot prices, candles and order books, stream live prices to React and read private account balances."
---

# Coinbase API in Next.js and React with TypeScript

Use [coinbase-api](https://www.npmjs.com/package/coinbase-api) from [Siebly](https://siebly.io/) in Next.js App Router Route Handlers to serve Coinbase Advanced Trade Spot data. The [complete server module](#complete-program) caches market requests, streams live prices to React, downloads candles as CSV and protects account data with a bearer token.

## Create a Coinbase Next.js project {#install}

Use Node.js 24 or later.

```sh
npx create-next-app@latest coinbase-web --ts --app --eslint --no-src-dir --no-tailwind --use-npm --import-alias '@/*'
cd coinbase-web
npm install coinbase-api
mkdir -p lib 'app/api/coinbase/[...path]'
```

Save the [complete server module](#complete-program) as `lib/coinbase.ts`. Create `app/api/coinbase/[...path]/route.ts`:

```typescript
export { GET } from '../../../../lib/coinbase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
```

The module uses Node.js crypto and the SDK's WebSocket client, so set the route runtime to `nodejs`. Keep helper functions in `lib/coinbase.ts` because a Next.js route file accepts only route handlers and route configuration exports.

## Request Coinbase market data {#routes}

Run `npm run dev` and use another terminal:

```sh
curl --fail 'http://localhost:3000/api/coinbase/markets?search=BTC'
curl --fail 'http://localhost:3000/api/coinbase/markets?sort=gainers'
curl --fail 'http://localhost:3000/api/coinbase/market?symbol=BTC-USD&interval=1h&limit=48'
curl --fail 'http://localhost:3000/api/coinbase/market?market=spot&symbol=BTC-USDC'
curl --fail -OJ 'http://localhost:3000/api/coinbase/candles.csv?symbol=ETH-USD&interval=1d&limit=30'
curl --no-buffer 'http://localhost:3000/api/coinbase/stream?market=spot&symbol=BTC-USDC'
```

| Route | Response |
| --- | --- |
| `GET /api/coinbase/markets` | Up to 100 online USD products sorted by approximate 24-hour quote volume. Search filters symbols; sort lists gainers or losers. |
| `GET /api/coinbase/market` | Product price, 24-hour statistics, ten order book levels per side, spread, candles and product trading increments. |
| `GET /api/coinbase/candles.csv` | Candles as a downloadable CSV file. |
| `GET /api/coinbase/stream` | Server-Sent Events with live last, bid and ask prices. |
| `GET /api/coinbase/account` | Non-zero Coinbase balances across account pages, protected by an application token. |

Use product IDs such as `BTC-USD` or `BTC-USDC`. The product list contains USD products, but the other public routes accept other Spot pairs too. Candle intervals are `1m`, `5m`, `15m`, `1h`, `6h` and `1d`. `limit` accepts 1 to 300 candles and defaults to 100. Coinbase may omit intervals in which no trades occurred. Public market data requires no API key.

Public responses are cached for five seconds, and concurrent requests for the same data share one pending request. The cache is held separately by each server module instance and stores at most 200 entries. The stream limits described below also apply to a single server instance.

## Render Coinbase data in a Next.js Server Component {#server-component}

Create `app/coinbase/page.tsx`:

```tsx
import { GET } from '../../lib/coinbase';
import CoinbaseLiveQuote from './live-quote';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string | string[]; market?: string | string[] }>;
}) {
  const params = await searchParams;
  const symbol = typeof params.symbol === 'string' ? params.symbol : 'BTC-USD';
  const market = params.market === 'spot' ? 'spot' : 'spot';
  const query = new URLSearchParams({ symbol, market, interval: '1h', limit: '12' });
  const response = await GET(
    new Request('http://localhost/api/coinbase/market?' + query),
    { params: Promise.resolve({ path: ['market'] }) },
  );
  const data = await response.json();
  if (!response.ok) return <main><p>{data.error}</p></main>;

  return (
    <main>
      <h1>{data.symbol}</h1>
      <p>Last price: {data.ticker.lastPrice}</p>
      <p>24-hour change: {data.ticker.changePercent === null ? 'Unavailable' : data.ticker.changePercent.toFixed(2) + '%'}</p>
      <CoinbaseLiveQuote key={market + data.symbol} symbol={data.symbol} market={market} />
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
      <a href={'/api/coinbase/candles.csv?' + query}>Download candles as CSV</a>
    </main>
  );
}
```

The page calls `GET` directly. The URL is only used to construct the `Request` object.

## Stream live Coinbase prices to a React component {#react-stream}

Create `app/coinbase/live-quote.tsx` and open `http://localhost:3000/coinbase`. Add `?symbol=SOL-USD&market=spot` to view another market.

```tsx
'use client';

import { useEffect, useState } from 'react';

interface Quote {
  price: string;
  bid: string | null;
  ask: string | null;
}

export default function CoinbaseLiveQuote({
  symbol,
  market,
}: {
  symbol: string;
  market: 'spot';
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState('Connecting');

  useEffect(() => {
    const query = new URLSearchParams({ symbol, market });
    const source = new EventSource('/api/coinbase/stream?' + query);
    source.addEventListener('ready', () => setStatus('Live'));
    source.addEventListener('quote', (event) => {
      setQuote(JSON.parse((event as MessageEvent<string>).data) as Quote);
      setStatus('Live');
    });
    source.onerror = () => setStatus('Reconnecting');
    source.addEventListener('stream-error', () => setStatus('Coinbase stream error'));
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

The server subscribes to the Coinbase Advanced Trade `ticker` and `heartbeats` channels and sends the last price, best bid and best ask to the browser. The server sends at most four quote updates per second and closes the Coinbase WebSocket when the browser disconnects. It also closes each stream after five minutes, and the browser's `EventSource` reconnects automatically. After an HTTP 503 response, close and recreate the connection when retrying. Each module instance allows 50 concurrent streams. Configure reverse proxies to disable response buffering for this route.

## Read private Coinbase balances from Next.js {#account}

Create `.env.local` and keep it out of version control:

```dotenv
COINBASE_API_KEY=your_api_key
COINBASE_API_SECRET="your_api_secret"
# If your CDP secret is a PEM key, keep its line breaks or use \n in the quoted value.
COINBASE_APP_TOKEN=replace_with_a_random_token_of_at_least_32_characters
```

Use a strict IP whitelist on the Coinbase API key and grant only the minimum read permissions required. Disable trading and withdrawals. Do not prefix these variables with `NEXT_PUBLIC_`. Generate an application token with `openssl rand -hex 32`, then restart the development server.

```sh
curl --fail http://localhost:3000/api/coinbase/account -H "Authorization: Bearer $COINBASE_APP_TOKEN"
```

Set `COINBASE_APP_TOKEN` in that terminal as well before running the command. The account route remains disabled unless the application token contains at least 32 characters. Account responses are never cached. For a multi-user application, replace the shared token with your application's user authentication. The route reads up to 20 pages of 250 accounts. If more pages remain, `complete` is false.

## Resolve Coinbase Next.js errors {#errors}

| Status | Cause |
| --- | --- |
| 400 | Invalid market, symbol, interval or candle limit. |
| 401 | Missing or incorrect application token for the account route. |
| 404 | Unknown route, unknown market, or account access is disabled. |
| 502 | Coinbase rejected the request or could not be reached. Check the server log and the requested symbol. |
| 503 | Coinbase credentials are missing, or the server has reached its stream limit. |

Deploy to a Node.js server or a hosting platform that supports Node.js streaming responses. Restarting the server clears the public data cache.

## Frequently asked questions {#faq}

### Can I use the Coinbase TypeScript SDK with Next.js?

Yes. Call `CBAdvancedTradeClient` from Server Components or Route Handlers to read public Coinbase products, candles and order books, and return the resulting data to React components.

### Should a React component call the Coinbase private API directly?

Keep private Coinbase requests on your Next.js server so the CDP API key and secret are never sent to the browser.

## Complete Coinbase Next.js server module {#complete-program}

<<< @/../examples/coinbase-nextjs.ts

## Related guides {#related}

- [Coinbase React API](/guides/coinbase-react)
- [Coinbase Spot API](/guides/coinbase-spot-api)
- [Coinbase account balance API](/guides/coinbase-account-balance-api)
- [Coinbase authentication](/guides/authentication)
- [Crypto market data API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-market-data-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
