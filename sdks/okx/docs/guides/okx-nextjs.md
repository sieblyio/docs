---
title: "OKX API in Next.js and React with TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the OKX API in Next.js with TypeScript. Build App Router routes for Spot and perpetual swaps, stream live prices to React, export candles and read private balances and positions."
---

# OKX API in Next.js and React with TypeScript

Use [okx-api](https://www.npmjs.com/package/okx-api) from [Siebly](https://siebly.com/) in Next.js App Router Route Handlers to serve OKX Spot and USDT perpetual swap data. The [complete server module](#complete-program) caches market requests, streams live prices to React, downloads candles as CSV and protects account data with a bearer token.

## Create a OKX Next.js project {#install}

Use Node.js 24 or later.

```sh
npx create-next-app@latest okx-web --ts --app --eslint --no-src-dir --no-tailwind --use-npm --import-alias '@/*'
cd okx-web
npm install okx-api
mkdir -p lib 'app/api/okx/[...path]'
```

Save the [complete server module](#complete-program) as `lib/okx.ts`. Create `app/api/okx/[...path]/route.ts`:

```typescript
export { GET } from '../../../../lib/okx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
```

The module uses Node.js crypto and the SDK's WebSocket client, so set the route runtime to `nodejs`. Keep helper functions in `lib/okx.ts` because a Next.js route file accepts only route handlers and route configuration exports.

## Request OKX Spot and perpetual swap data {#routes}

Run `npm run dev` and use another terminal:

```sh
curl --fail 'http://localhost:3000/api/okx/markets?search=BTC'
curl --fail 'http://localhost:3000/api/okx/markets?sort=gainers'
curl --fail 'http://localhost:3000/api/okx/market?symbol=BTC-USDT&interval=1h&limit=48'
curl --fail 'http://localhost:3000/api/okx/market?market=swap&symbol=BTC-USDT-SWAP'
curl --fail -OJ 'http://localhost:3000/api/okx/candles.csv?symbol=ETH-USDT&interval=1d&limit=30'
curl --no-buffer 'http://localhost:3000/api/okx/stream?market=swap&symbol=BTC-USDT-SWAP'
```

| Route | Response |
| --- | --- |
| `GET /api/okx/markets` | Up to 100 USDT markets sorted by 24-hour quote volume. Swap volumes are estimated from base currency volume and the last price. |
| `GET /api/okx/market` | 24-hour ticker, ten order book levels per side, spread and candles. Swap responses also include the funding rate and funding times. |
| `GET /api/okx/candles.csv` | Candles as a downloadable CSV file. |
| `GET /api/okx/stream` | Server-Sent Events with live last, bid and ask prices. |
| `GET /api/okx/account` | Trading account balances and open perpetual swap positions, protected by an application token. |

Set `market=swap` for USDT perpetual swaps such as `BTC-USDT-SWAP`; Spot is the default. Candle intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`; daily candles start at midnight UTC. `limit` accepts 1 to 300 candles and defaults to 100. Candle volume for swaps is measured in contracts. Public market data requires no API key.

Public responses are cached for five seconds, and concurrent requests for the same data share one pending request. The cache is held separately by each server module instance and stores at most 200 entries. The stream limits described below also apply to a single server instance.

## Render OKX data in a Next.js Server Component {#server-component}

Create `app/okx/page.tsx`:

```tsx
import { GET } from '../../lib/okx';
import OKXLiveQuote from './live-quote';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string | string[]; market?: string | string[] }>;
}) {
  const params = await searchParams;
  const symbol = typeof params.symbol === 'string' ? params.symbol : 'BTC-USDT';
  const market = params.market === 'swap' ? 'swap' : 'spot';
  const query = new URLSearchParams({ symbol, market, interval: '1h', limit: '12' });
  const response = await GET(
    new Request('http://localhost/api/okx/market?' + query),
    { params: Promise.resolve({ path: ['market'] }) },
  );
  const data = await response.json();
  if (!response.ok) return <main><p>{data.error}</p></main>;

  return (
    <main>
      <h1>{data.symbol}</h1>
      <p>Last price: {data.ticker.lastPrice}</p>
      <p>24-hour change: {data.ticker.changePercent === null ? 'Unavailable' : data.ticker.changePercent.toFixed(2) + '%'}</p>
      <OKXLiveQuote key={market + data.symbol} symbol={data.symbol} market={market} />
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
      <a href={'/api/okx/candles.csv?' + query}>Download candles as CSV</a>
    </main>
  );
}
```

The page calls `GET` directly. The URL is only used to construct the `Request` object.

## Stream live OKX prices to a React component {#react-stream}

Create `app/okx/live-quote.tsx` and open `http://localhost:3000/okx`. Add `?symbol=SOL-USDT-SWAP&market=swap` to view another market.

```tsx
'use client';

import { useEffect, useState } from 'react';

interface Quote {
  price: string;
  bid: string | null;
  ask: string | null;
}

export default function OKXLiveQuote({
  symbol,
  market,
}: {
  symbol: string;
  market: 'spot' | 'swap';
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState('Connecting');

  useEffect(() => {
    const query = new URLSearchParams({ symbol, market });
    const source = new EventSource('/api/okx/stream?' + query);
    source.addEventListener('ready', () => setStatus('Live'));
    source.addEventListener('quote', (event) => {
      setQuote(JSON.parse((event as MessageEvent<string>).data) as Quote);
      setStatus('Live');
    });
    source.onerror = () => setStatus('Reconnecting');
    source.addEventListener('stream-error', () => setStatus('OKX stream error'));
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

The server subscribes to the OKX `tickers` channel and sends the last price, best bid and best ask to the browser. The server sends at most four quote updates per second and closes the OKX WebSocket when the browser disconnects. It also closes each stream after five minutes, and the browser's `EventSource` reconnects automatically. After an HTTP 503 response, close and recreate the connection when retrying. Each module instance allows 50 concurrent streams. Configure reverse proxies to disable response buffering for this route.

## Read private OKX balances from Next.js {#account}

Create `.env.local` and keep it out of version control:

```dotenv
OKX_API_KEY=your_api_key
OKX_API_SECRET=your_api_secret
OKX_API_PASSPHRASE=your_api_passphrase
OKX_APP_TOKEN=replace_with_a_random_token_of_at_least_32_characters
```

Use a strict IP whitelist on the OKX API key and grant only the minimum read permissions required. Disable trading and withdrawals. Do not prefix these variables with `NEXT_PUBLIC_`. Generate an application token with `openssl rand -hex 32`, then restart the development server.

```sh
curl --fail http://localhost:3000/api/okx/account -H "Authorization: Bearer $OKX_APP_TOKEN"
```

Set `OKX_APP_TOKEN` in that terminal as well before running the command. The account route remains disabled unless the application token contains at least 32 characters. Account responses are never cached. For a multi-user application, replace the shared token with your application's user authentication.

## Resolve OKX Next.js errors {#errors}

| Status | Cause |
| --- | --- |
| 400 | Invalid market, symbol, interval or candle limit. |
| 401 | Missing or incorrect application token for the account route. |
| 404 | Unknown route, unknown market, or account access is disabled. |
| 502 | OKX rejected the request or could not be reached. Check the server log and the requested symbol. |
| 503 | OKX credentials are missing, or the server has reached its stream limit. |

Deploy to a Node.js server or a hosting platform that supports Node.js streaming responses. Restarting the server clears the public data cache.

## Frequently asked questions {#faq}

### Can I use the OKX TypeScript SDK with Next.js?

Yes. Call the OKX `RestClient` from Server Components or Route Handlers, using instruments such as `BTC-USDT` for Spot and `BTC-USDT-SWAP` for perpetual swaps.

### Should a React component call the OKX private API directly?

Keep private OKX requests on your Next.js server so the API key, secret and passphrase are never sent to the browser.

## Complete OKX Next.js server module {#complete-program}

<<< @/../examples/okx-nextjs.ts

## Related guides {#related}

- [OKX React API](/guides/okx-react)
- [OKX Spot API](/guides/okx-spot-api)
- [OKX Futures API](/guides/okx-futures-api)
- [OKX authentication](/guides/authentication)
- [Crypto market data API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-market-data-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
