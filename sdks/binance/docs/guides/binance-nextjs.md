---
title: "Binance API in Next.js and React with TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance API in Next.js with TypeScript. Build App Router routes for Spot and USD-M Futures, stream live prices to React, export candles and read private balances."
---

# Binance API in Next.js and React with TypeScript

Use [binance](https://www.npmjs.com/package/binance) from [Siebly](https://siebly.io/) in Next.js App Router Route Handlers to serve Binance Spot and USD-M Futures data. The [complete server module](#complete-program) caches market requests, streams live bid and ask prices to React, downloads candles as CSV and protects account data with a bearer token.

## Create a Binance Next.js project {#install}

Use Node.js 24 or later.

```sh
npx create-next-app@latest binance-web --ts --app --eslint --no-src-dir --no-tailwind --use-npm --import-alias '@/*'
cd binance-web
npm install binance
mkdir -p lib 'app/api/binance/[...path]'
```

Save the [complete server module](#complete-program) as `lib/binance.ts`. Create `app/api/binance/[...path]/route.ts`:

```typescript
export { GET } from '../../../../lib/binance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
```

The module uses Node.js crypto and the SDK's WebSocket client, so set the route runtime to `nodejs`. Keep helper functions in `lib/binance.ts` because a Next.js route file accepts only route handlers and route configuration exports.

## Request Binance Spot and Futures data {#routes}

Run `npm run dev` and use another terminal:

```sh
curl --fail 'http://localhost:3000/api/binance/markets?search=BTC'
curl --fail 'http://localhost:3000/api/binance/market?symbol=BTCUSDT&interval=1h&limit=48'
curl --fail 'http://localhost:3000/api/binance/market?market=usdm&symbol=BTCUSDT'
curl --fail -OJ 'http://localhost:3000/api/binance/candles.csv?symbol=ETHUSDT&interval=1d&limit=30'
curl --no-buffer 'http://localhost:3000/api/binance/stream?market=usdm&symbol=BTCUSDT'
```

| Route | Response |
| --- | --- |
| `GET /api/binance/markets` | Up to 100 USDT markets sorted by 24-hour quote volume. `search` filters symbols. |
| `GET /api/binance/market` | 24-hour ticker, ten order book levels per side, spread and candles. USD-M responses also include mark price, index price and funding rate. |
| `GET /api/binance/candles.csv` | Candles as a downloadable CSV file. |
| `GET /api/binance/stream` | Server-Sent Events with live best bid and ask prices. |
| `GET /api/binance/account` | Non-zero Spot balances, protected by an application token. |

Set `market=usdm` for USD-M Futures; Spot is the default. Candle intervals are `1m`, `5m`, `15m`, `1h`, `4h`, `1d` and `1w`. `limit` accepts 1 to 1,000 candles and defaults to 100. Public market data requires no API key.

Public responses are cached for five seconds, and concurrent requests for the same data share one pending request. The cache is held separately by each server module instance and stores at most 200 entries. The stream limits described below also apply to a single server instance.

## Render Binance data in a Next.js Server Component {#server-component}

Create `app/binance/page.tsx`:

```tsx
import { GET } from '../../lib/binance';
import BinanceLiveQuote from './live-quote';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string | string[]; market?: string | string[] }>;
}) {
  const params = await searchParams;
  const symbol = typeof params.symbol === 'string' ? params.symbol : 'BTCUSDT';
  const market = params.market === 'usdm' ? 'usdm' : 'spot';
  const query = new URLSearchParams({ symbol, market, interval: '1h', limit: '12' });
  const response = await GET(
    new Request('http://localhost/api/binance/market?' + query),
    { params: Promise.resolve({ path: ['market'] }) },
  );
  const data = await response.json();
  if (!response.ok) return <main><p>{data.error}</p></main>;

  return (
    <main>
      <h1>{data.symbol}</h1>
      <p>Last price: {data.ticker.lastPrice}</p>
      <p>24-hour change: {data.ticker.changePercent}%</p>
      <BinanceLiveQuote key={market + data.symbol} symbol={data.symbol} market={market} />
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
      <a href={'/api/binance/candles.csv?' + query}>Download candles as CSV</a>
    </main>
  );
}
```

The page calls `GET` directly. The URL is only used to construct the `Request` object.

## Stream live Binance prices to a React component {#react-stream}

Create `app/binance/live-quote.tsx` and open `http://localhost:3000/binance`. Add `?symbol=ETHUSDT&market=usdm` to view another market.

```tsx
'use client';

import { useEffect, useState } from 'react';

interface Quote {
  bid: number;
  bidSize: number;
  ask: number;
  askSize: number;
}

export default function BinanceLiveQuote({
  symbol,
  market,
}: {
  symbol: string;
  market: 'spot' | 'usdm';
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState('Connecting');

  useEffect(() => {
    const query = new URLSearchParams({ symbol, market });
    const source = new EventSource('/api/binance/stream?' + query);
    source.addEventListener('ready', () => setStatus('Live'));
    source.addEventListener('quote', (event) => {
      setQuote(JSON.parse((event as MessageEvent<string>).data) as Quote);
      setStatus('Live');
    });
    source.onerror = () => setStatus('Reconnecting');
    source.addEventListener('stream-error', () => setStatus('Binance stream error'));
    return () => source.close();
  }, [symbol, market]);

  return (
    <section>
      <p role="status">{status}</p>
      {quote && <p>Bid {quote.bid} / Ask {quote.ask}</p>}
    </section>
  );
}
```

The server sends at most four quote updates per second and closes the Binance WebSocket when the browser disconnects. It also closes each stream after five minutes, and the browser's `EventSource` reconnects automatically. After an HTTP 503 response, close and recreate the connection when retrying. Each module instance allows 50 concurrent streams. Configure reverse proxies to disable response buffering for this route.

## Read private Binance balances from Next.js {#account}

Create `.env.local` and keep it out of version control:

```dotenv
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_api_secret
BINANCE_APP_TOKEN=replace_with_a_random_token_of_at_least_32_characters
```

Use a strict IP whitelist on the Binance API key and grant only the minimum read permissions required. Disable trading and withdrawals. Do not prefix these variables with `NEXT_PUBLIC_`. Generate an application token with `openssl rand -hex 32`, then restart the development server.

```sh
curl --fail http://localhost:3000/api/binance/account -H "Authorization: Bearer $BINANCE_APP_TOKEN"
```

Set `BINANCE_APP_TOKEN` in that terminal as well before running the command. The account route remains disabled unless the application token contains at least 32 characters. Account responses are never cached. For a multi-user application, replace the shared token with your application's user authentication.

## Resolve Binance Next.js errors {#errors}

| Status | Cause |
| --- | --- |
| 400 | Invalid market, symbol, interval or candle limit. |
| 401 | Missing or incorrect application token for the account route. |
| 404 | Unknown route, or account access is disabled. |
| 502 | Binance rejected the request or could not be reached. Check the server log and the requested symbol. |
| 503 | Binance credentials are missing, or the server has reached its stream limit. |

Deploy to a Node.js server or a hosting platform that supports Node.js streaming responses. Restarting the server clears the public data cache.

## Frequently asked questions {#faq}

### Can I use the Binance TypeScript SDK with Next.js?

Yes. Call `MainClient` for Spot and `USDMClient` for USD-M Futures from Server Components or Route Handlers, and return the resulting data to React components.

### Should a React component call the Binance private API directly?

Keep private Binance requests on your Next.js server so the API key and secret are never sent to the browser.

## Complete Binance Next.js server module {#complete-program}

<<< @/../examples/binance-nextjs.ts

## Related guides {#related}

- [Binance React API](/guides/binance-react)
- [Binance Spot API](/guides/binance-spot-api)
- [Binance Futures API](/guides/futures-api)
- [Binance authentication](/guides/authentication)
- [Crypto market data API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-market-data-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
