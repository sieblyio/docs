---
title: "Hyperliquid Angular API: markets, order books and accounts in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API with Angular and TypeScript. Build an application for perpetual and HIP-3 markets, order books, public positions and Spot balances."
faq:
  - q: "Can I use the Hyperliquid API with Angular?"
    a: "Yes. Run @siebly/hyperliquid-api on a Node.js server and request JSON from that server with Angular's `HttpClient`."
  - q: "Does the Angular app need a Hyperliquid private key?"
    a: "No. Market data, positions and balances are read without a private key. The account view needs only a public address."
  - q: "Where does the Angular component store the watchlist?"
    a: "In the browser's `localStorage` under hyperliquid-angular-watchlist. It remains available after reloading the page."
  - q: "Can the Angular app display Hyperliquid Testnet markets?"
    a: "Yes. Start the backend with HYPERLIQUID_TESTNET=true and reload the application."
---

# Hyperliquid Angular API: markets, order books and accounts

Use [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), to build an Angular application for perpetual markets. The application lists markets on the default exchange and HIP-3 DEXs, displays order books, saves a watchlist and reads positions and Spot balances for a public address.

## Create the Angular project {#install}

Use Node.js 24 or later and Angular 22.

```sh
npx @angular/cli@22 new hyperliquid-angular --style css --ssr false --defaults
cd hyperliquid-angular
npm install @siebly/hyperliquid-api
```

Save the [complete server](#complete-server) as `server.mts` in the project root. Replace `src/app/app.ts` with the [complete Angular component](#complete-angular). The component uses the selector `app-root`.

Replace `src/main.ts` with:

```ts
import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { App } from './app/app';

bootstrapApplication(App, {
  providers: [provideHttpClient()],
}).catch((error: unknown) => console.error(error));
```

Create `proxy.conf.json` in the project root:

```json
{
  "/api": {
    "target": "http://127.0.0.1:3100",
    "secure": false
  }
}
```

Start the backend:

```sh
node server.mts
```

In a second terminal in the same directory, start Angular:

```sh
npx ng serve --proxy-config proxy.conf.json
```

Open `http://localhost:4200`.

## Request Hyperliquid markets from an Angular service {#service}

The injectable `HyperliquidService` uses Angular's `HttpClient`. The browser calls the local backend, and the backend calls Hyperliquid through the SDK.

| Backend endpoint | SDK methods | Result |
| --- | --- | --- |
| `GET /api/markets` | `getPerpAssetContexts()`, `getPerpDexs()` | Active perpetual markets, prices, 24-hour changes, volume, open interest and hourly funding |
| `GET /api/order-book?coin=BTC` | `getOrderBook()` | Bid and ask levels for one market |
| `GET /api/account?user=0x...` | `getPerpAccountSummary()`, `getSpotBalances()` | Perpetual account summary, positions and Spot balances |

You can inspect the backend responses with curl:

```sh
curl 'http://127.0.0.1:3100/api/markets'
curl 'http://127.0.0.1:3100/api/order-book?coin=BTC'
```

The server joins each entry in `meta.universe` to the asset context at the same array index and removes delisted markets. It calculates the 24-hour change from the mid price, falling back to the mark price, and multiplies open interest by the mark price to express it as a notional value.

## Switch between the default exchange and HIP-3 DEXs {#hip3}

The DEX selector is populated by `getPerpDexs()`. Selecting a HIP-3 DEX adds its name to the `dex` query parameter. The server accepts only DEX names returned by Hyperliquid. HIP-3 coin names include the DEX prefix, such as `xyz:XYZ100`, and the application passes those names unchanged to `getOrderBook()`.

## Use Angular signals for filters and the watchlist {#signals}

The component stores the DEX, search text, sorting options and API responses in `signal()`. A `computed()` value produces the visible market rows, so searching and sorting do not send requests to the exchange. You can sort ascending or descending by volume, 24-hour change, open interest or funding. Markets without the selected value appear last.

Tick the checkbox beside a market to save it in `localStorage`, then enable **Watchlist only** to filter the table. **Export CSV** downloads the visible rows in their current order.

Select a market name to show its ten best bids and asks. The spread is the difference between the best ask and best bid. The application also expresses that difference in basis points of the midpoint.

## Read Hyperliquid positions and Spot balances {#account}

Enter the public address of the main account and select **Read account**. Positive position sizes are long positions and negative sizes are short positions. Perpetual data belongs to the selected DEX; Spot balances are the same whichever DEX you select.

Under unified account or portfolio margin, the Spot balance represents the trading balance across Spot and perpetuals. See the [Hyperliquid unified account API](/guides/hyperliquid-unified-account-api). If you add private account functionality, authenticate the users of your application. If you add signing, use a dedicated API wallet with minimum permissions, keep its private key on the server and apply strict IP whitelists wherever supported.

## Refreshing and caching Hyperliquid data {#refresh}

The next refresh starts 30 seconds after the previous market request finishes. Polling stops while the tab is hidden, when you select **Pause**, or when the component is destroyed. If you change the DEX or select another market during a request, the component ignores the older response when it arrives.

The backend caches market lists and accounts for ten seconds, order books for five seconds and the DEX list for one minute. Concurrent requests for the same data share one pending request. If a market refresh fails, Angular displays the error and retains any previous market snapshot.

## Build and deploy the Angular app {#deploy}

```sh
npx ng build
```

Serve the generated browser files from `dist/hyperliquid-angular/browser` and forward /api/ to the Node.js backend. The backend binds to `127.0.0.1`; set `PORT` to change its default port of 3100.

To read Hyperliquid Testnet data, start the backend with:

```sh
HYPERLIQUID_TESTNET=true node server.mts
```

## Frequently asked questions {#faq}

### Can I use the Hyperliquid API with Angular?

Yes. Run @siebly/hyperliquid-api on a Node.js server and request JSON from that server with Angular's `HttpClient`.

### Does the Angular app need a Hyperliquid private key?

No. Market data, positions and balances are read without a private key. The account view needs only a public address.

### Where does the Angular component store the watchlist?

In the browser's `localStorage` under hyperliquid-angular-watchlist. It remains available after reloading the page.

### Can the Angular app display Hyperliquid Testnet markets?

Yes. Start the backend with HYPERLIQUID_TESTNET=true and reload the application.

## Complete Hyperliquid Angular server {#complete-server}

<<< @/../examples/hyperliquid-angular.ts

## Complete Angular component {#complete-angular}

```ts [src/app/app.ts]
import { ChangeDetectorRef, Component, Injectable, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DecimalPipe } from '@angular/common';
import { firstValueFrom } from 'rxjs';

interface Market {
  coin: string;
  mid: number | null;
  mark: number | null;
  changePercent: number | null;
  volume24h: number | null;
  openInterest: number | null;
  fundingPercent: number | null;
  maxLeverage: number;
}

interface MarketsResponse {
  network: 'mainnet' | 'testnet';
  dex: string;
  dexs: { name: string; fullName: string }[];
  retrievedAt: string;
  markets: Market[];
}

interface Level { px: string; sz: string; n: number; }
interface Book { coin: string; levels: [Level[], Level[]]; time: number; }
interface Position {
  coin: string;
  szi: string;
  entryPx: string | null;
  positionValue: string;
  unrealizedPnl: string;
  liquidationPx: string | null;
  leverage: { type: string; value: number };
}
interface Account {
  user: string;
  dex: string;
  perp: {
    marginSummary: { accountValue: string; totalMarginUsed: string };
    withdrawable: string;
    assetPositions: { position: Position }[];
  };
  spot: { balances: { coin: string; total: string; hold: string }[] };
}

const STORAGE_KEY = 'hyperliquid-angular-watchlist';

function readWatchlist(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

@Injectable({ providedIn: 'root' })
export class HyperliquidService {
  private readonly http = inject(HttpClient);

  private get<T>(path: string, params: Record<string, string>): Promise<T> {
    return firstValueFrom(this.http.get<T>('/api/' + path, { params, timeout: 15_000 })) as Promise<T>;
  }

  markets(dex: string): Promise<MarketsResponse> {
    return this.get('markets', { dex });
  }
  book(dex: string, coin: string): Promise<Book> {
    return this.get('order-book', { dex, coin });
  }
  account(dex: string, user: string): Promise<Account> {
    return this.get('account', { dex, user });
  }
}

type SortKey = 'volume24h' | 'changePercent' | 'openInterest' | 'fundingPercent';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [DecimalPipe],
  template: `
    <main>
      <h1>Hyperliquid markets <small>{{ snapshot()?.network }}</small></h1>
      <div class="controls">
        <label>DEX
          <select (change)="changeDex($any($event.target).value)">
            <option value="" [selected]="dex() === ''">Hyperliquid</option>
            @for (entry of snapshot()?.dexs ?? []; track entry.name) {
              @if (entry.name) {
                <option [value]="entry.name" [selected]="dex() === entry.name">{{ entry.fullName }} ({{ entry.name }})</option>
              }
            }
          </select>
        </label>
        <label>Search <input [value]="search()" (input)="search.set($any($event.target).value)" placeholder="BTC"></label>
        <label>Sort by
          <select (change)="sort.set($any($event.target).value)">
            <option value="volume24h">24h volume</option>
            <option value="changePercent">24h change</option>
            <option value="openInterest">Open interest</option>
            <option value="fundingPercent">Hourly funding</option>
          </select>
        </label>
        <label><input type="checkbox" [checked]="ascending()" (change)="ascending.set(!ascending())"> Ascending</label>
        <label><input type="checkbox" [checked]="onlyWatchlist()" (change)="onlyWatchlist.set(!onlyWatchlist())"> Watchlist only</label>
        <button (click)="togglePause()">{{ paused() ? 'Resume' : 'Pause' }}</button>
        <button (click)="download()">Export CSV</button>
      </div>
      @if (error()) { <p role="alert">{{ error() }}</p> }
      @if (loading()) { <p role="status">Loading markets...</p> }
      @if (snapshot(); as data) {
        <p>Updated {{ data.retrievedAt }}. Showing {{ visible().length }} of {{ data.markets.length }} markets.</p>
      }

      <section>
        <h2>Public account</h2>
        <form (submit)="loadAccount($event, address.value)">
          <input #address aria-label="Public account address" placeholder="0x..." maxlength="42" required>
          <button type="submit">Read account</button>
          <button type="button" (click)="clearAccount()">Clear</button>
        </form>
        @if (accountError()) { <p role="alert">{{ accountError() }}</p> }
        @if (account(); as current) {
          <p>{{ current.user }}</p>
          <p>Perpetual account value: {{ +current.perp.marginSummary.accountValue | number:'1.2-2' }}
             | Margin used: {{ +current.perp.marginSummary.totalMarginUsed | number:'1.2-2' }}
             | Withdrawable: {{ +current.perp.withdrawable | number:'1.2-2' }}</p>
          <table>
            <thead><tr><th>Position</th><th>Size</th><th>Entry price</th><th>Value</th><th>Unrealised PnL</th><th>Liquidation price</th><th>Leverage</th></tr></thead>
            <tbody>
              @for (entry of current.perp.assetPositions; track entry.position.coin) {
                <tr>
                  <td>{{ entry.position.coin }}</td><td>{{ entry.position.szi }}</td>
                  <td>{{ entry.position.entryPx ?? '-' }}</td><td>{{ entry.position.positionValue }}</td>
                  <td>{{ entry.position.unrealizedPnl }}</td><td>{{ entry.position.liquidationPx ?? '-' }}</td>
                  <td>{{ entry.position.leverage.value }}x {{ entry.position.leverage.type }}</td>
                </tr>
              } @empty { <tr><td colspan="7">No open positions on this DEX.</td></tr> }
            </tbody>
          </table>
          <h3>Spot balances</h3>
          <table>
            <thead><tr><th>Token</th><th>Total</th><th>On hold</th><th>Available</th></tr></thead>
            <tbody>
              @for (balance of current.spot.balances; track balance.coin) {
                <tr><td>{{ balance.coin }}</td><td>{{ balance.total }}</td><td>{{ balance.hold }}</td>
                <td>{{ +balance.total - +balance.hold }}</td></tr>
              } @empty { <tr><td colspan="4">No Spot balances.</td></tr> }
            </tbody>
          </table>
        }
      </section>

      @if (selected(); as coin) {
        <section>
          <h2>{{ coin }} order book</h2>
          @if (bookError()) { <p role="alert">{{ bookError() }}</p> }
          @if (spread(); as spreadValue) { <p>Spread: {{ spreadValue.absolute | number:'1.2-6' }} ({{ spreadValue.basisPoints | number:'1.2-2' }} basis points)</p> }
          @if (book(); as current) {
            <div class="book">
              <table>
                <caption>Bids</caption>
                <thead><tr><th>Price</th><th>Size</th><th>Orders</th></tr></thead>
                <tbody>@for (level of current.levels[0]; track level.px) {
                  <tr><td>{{ level.px }}</td><td>{{ level.sz }}</td><td>{{ level.n }}</td></tr>
                }</tbody>
              </table>
              <table>
                <caption>Asks</caption>
                <thead><tr><th>Price</th><th>Size</th><th>Orders</th></tr></thead>
                <tbody>@for (level of current.levels[1]; track level.px) {
                  <tr><td>{{ level.px }}</td><td>{{ level.sz }}</td><td>{{ level.n }}</td></tr>
                }</tbody>
              </table>
            </div>
          }
          <button (click)="closeBook()">Close order book</button>
        </section>
      }

      <table>
        <thead><tr><th>Watch</th><th>Market</th><th>Mid price</th><th>Mark price</th><th>24h change</th><th>24h volume</th><th>Open interest</th><th>Hourly funding</th><th>Max leverage</th></tr></thead>
        <tbody>
          @for (market of visible(); track market.coin) {
            <tr>
              <td><input type="checkbox" [attr.aria-label]="'Watch ' + market.coin" [checked]="watchlist().includes(market.coin)" (change)="toggleWatch(market.coin)"></td>
              <td><button (click)="selectMarket(market.coin)">{{ market.coin }}</button></td>
              <td>{{ market.mid === null ? '-' : (market.mid | number:'1.2-6') }}</td>
              <td>{{ market.mark === null ? '-' : (market.mark | number:'1.2-6') }}</td>
              <td>{{ market.changePercent === null ? '-' : (market.changePercent | number:'1.2-2') + '%' }}</td>
              <td>{{ market.volume24h === null ? '-' : (market.volume24h | number:'1.0-0') }}</td>
              <td>{{ market.openInterest === null ? '-' : (market.openInterest | number:'1.0-0') }}</td>
              <td>{{ market.fundingPercent === null ? '-' : (market.fundingPercent | number:'1.4-4') + '%' }}</td>
              <td>{{ market.maxLeverage }}x</td>
            </tr>
          } @empty {
            @if (!loading()) { <tr><td colspan="9">No matching markets.</td></tr> }
          }
        </tbody>
      </table>
    </main>
  `,
  styles: [`
    main { max-width: 1200px; margin: auto; padding: 20px; font-family: system-ui, sans-serif; }
    small { font-size: 14px; }
    .controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
    table { width: 100%; border-collapse: collapse; margin: 16px 0; }
    th, td { padding: 8px; border-bottom: 1px solid #ddd; text-align: left; }
    section { margin: 24px 0; }
    .book { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    [role="alert"] { color: #b00020; }
  `],
})
export class App implements OnInit, OnDestroy {
  private readonly api = inject(HyperliquidService);
  private readonly changes = inject(ChangeDetectorRef);
  readonly snapshot = signal<MarketsResponse | null>(null);
  readonly dex = signal('');
  readonly search = signal('');
  readonly sort = signal<SortKey>('volume24h');
  readonly ascending = signal(false);
  readonly watchlist = signal<string[]>([]);
  readonly onlyWatchlist = signal(false);
  readonly paused = signal(false);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly selected = signal('');
  readonly book = signal<Book | null>(null);
  readonly bookError = signal('');
  readonly account = signal<Account | null>(null);
  readonly accountError = signal('');

  readonly visible = computed(() => {
    const query = this.search().trim().toLowerCase();
    const key = this.sort();
    const direction = this.ascending() ? 1 : -1;
    return (this.snapshot()?.markets ?? [])
      .filter((market) => market.coin.toLowerCase().includes(query))
      .filter((market) => !this.onlyWatchlist() || this.watchlist().includes(market.coin))
      .sort((a, b) => {
        const left = a[key];
        const right = b[key];
        if (left === null) return right === null ? 0 : 1;
        if (right === null) return -1;
        return (left - right) * direction;
      });
  });

  readonly spread = computed(() => {
    const current = this.book();
    const bid = Number(current?.levels[0][0]?.px);
    const ask = Number(current?.levels[1][0]?.px);
    if (!bid || !ask) return null;
    return { absolute: ask - bid, basisPoints: (ask - bid) / ((ask + bid) / 2) * 10_000 };
  });

  private timer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private generation = 0;
  private bookGeneration = 0;
  private accountGeneration = 0;
  private user = '';

  private readonly visibility = () => {
    if (document.hidden) this.stop();
    else if (!this.paused()) void this.refresh();
  };

  ngOnInit(): void {
    this.watchlist.set(readWatchlist());
    document.addEventListener('visibilitychange', this.visibility);
    void this.refresh();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stop();
    this.bookGeneration++;
    this.accountGeneration++;
    document.removeEventListener('visibilitychange', this.visibility);
  }

  private stop(): void {
    clearTimeout(this.timer);
    this.generation++;
  }

  private message(error: unknown): string {
    if (typeof error === 'object' && error !== null && 'error' in error) {
      const body = (error as { error?: { error?: unknown } | null }).error;
      if (body && typeof body.error === 'string') return body.error;
    }
    return 'Request failed. Try again later.';
  }

  private update(): void {
    if (!this.destroyed) this.changes.markForCheck();
  }

  async refresh(): Promise<void> {
    this.stop();
    const generation = this.generation;
    this.loading.set(true);
    try {
      const data = await this.api.markets(this.dex());
      if (this.destroyed || generation !== this.generation) return;
      this.snapshot.set(data);
      this.error.set('');
      if (this.selected()) void this.fetchBook();
      if (this.user) void this.fetchAccount();
    } catch (error) {
      if (this.destroyed || generation !== this.generation) return;
      this.error.set(this.message(error) + (this.snapshot() ? ' Displaying the previous snapshot.' : ''));
    } finally {
      if (!this.destroyed && generation === this.generation) {
        this.loading.set(false);
        this.update();
        if (!this.paused() && !document.hidden) {
          this.timer = setTimeout(() => void this.refresh(), 30_000);
        }
      }
    }
  }

  changeDex(dex: string): void {
    const previous = this.snapshot();
    this.dex.set(dex);
    // Keep the selector options while the newly selected DEX loads.
    this.snapshot.set(previous ? { ...previous, dex, markets: [] } : null);
    this.closeBook();
    this.account.set(null);
    this.accountGeneration++;
    void this.refresh();
    if (this.user) void this.fetchAccount();
  }

  togglePause(): void {
    this.paused.set(!this.paused());
    if (this.paused()) {
      this.stop();
      this.loading.set(false);
    } else {
      void this.refresh();
    }
  }

  toggleWatch(coin: string): void {
    this.watchlist.update((list) => list.includes(coin) ? list.filter((item) => item !== coin) : [...list, coin]);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.watchlist()));
    } catch {
      this.error.set('The watchlist could not be saved in this browser.');
    }
  }

  selectMarket(coin: string): void {
    this.selected.set(coin);
    this.book.set(null);
    void this.fetchBook();
  }

  closeBook(): void {
    this.bookGeneration++;
    this.selected.set('');
    this.book.set(null);
    this.bookError.set('');
  }

  private async fetchBook(): Promise<void> {
    const generation = ++this.bookGeneration;
    const coin = this.selected();
    try {
      const book = await this.api.book(this.dex(), coin);
      if (this.destroyed || generation !== this.bookGeneration) return;
      this.book.set({ ...book, levels: [book.levels[0].slice(0, 10), book.levels[1].slice(0, 10)] });
      this.bookError.set('');
    } catch (error) {
      if (!this.destroyed && generation === this.bookGeneration) this.bookError.set(this.message(error));
    }
    this.update();
  }

  loadAccount(event: Event, address: string): void {
    event.preventDefault();
    const user = address.trim();
    this.accountGeneration++;
    this.account.set(null);
    if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
      this.user = '';
      this.accountError.set('Enter a 0x address followed by 40 hexadecimal characters.');
      return;
    }
    this.user = user;
    void this.fetchAccount();
  }

  clearAccount(): void {
    this.accountGeneration++;
    this.user = '';
    this.account.set(null);
    this.accountError.set('');
  }

  private async fetchAccount(): Promise<void> {
    const generation = ++this.accountGeneration;
    try {
      const account = await this.api.account(this.dex(), this.user);
      if (this.destroyed || generation !== this.accountGeneration) return;
      this.account.set(account);
      this.accountError.set('');
    } catch (error) {
      if (!this.destroyed && generation === this.accountGeneration) {
        this.account.set(null);
        this.accountError.set(this.message(error));
      }
    }
    this.update();
  }

  download(): void {
    const keys = ['coin', 'mid', 'mark', 'changePercent', 'volume24h', 'openInterest', 'fundingPercent', 'maxLeverage'] as const;
    const cell = (value: string | number | null): string => {
      let text = value === null ? '' : String(value);
      if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    const rows = [keys.join(','), ...this.visible().map((market) => keys.map((key) => cell(market[key])).join(','))];
    const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hyperliquid-markets.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
```

## Related guides {#related}

- [Hyperliquid API quickstart](/getting-started)
- [Hyperliquid React API](/guides/hyperliquid-react)
- [Hyperliquid Vue API](/guides/hyperliquid-vue)
- [Hyperliquid Svelte API](/guides/hyperliquid-svelte)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid JavaScript SDK on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Siebly exchange SDKs](https://siebly.com/)

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |
