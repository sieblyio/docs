<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';

type Exchange =
  | 'hyperliquid' | 'binance' | 'bybit' | 'okx' | 'bitget'
  | 'kucoin' | 'gateio' | 'coinbase' | 'kraken' | 'htx';

interface Ticker {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  price: number;
  change24hPercent: number | null;
  quoteVolume24h: number | null;
}

interface ExchangeUpdate {
  exchange: Exchange;
  fetchedAt: string | null;
  tickers: Ticker[];
  missing: string[];
  error: string | null;
}

const exchangeNames: Record<Exchange, string> = {
  hyperliquid: 'Hyperliquid',
  binance: 'Binance',
  bybit: 'Bybit',
  okx: 'OKX',
  bitget: 'Bitget',
  kucoin: 'KuCoin',
  gateio: 'Gate.io',
  coinbase: 'Coinbase',
  kraken: 'Kraken',
  htx: 'HTX',
};
const exchanges = Object.keys(exchangeNames) as Exchange[];
const storageKey = 'crypto-vue-watchlist';

function validAssets(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 6 &&
    new Set(value).size === value.length &&
    value.every((v) => typeof v === 'string' && /^[A-Z0-9]{1,20}$/.test(v));
}

const assets = ref<string[]>(['BTC', 'ETH', 'SOL']);
const selected = ref('BTC');
const input = ref('');
const formError = ref('');
const connection = ref<'connecting' | 'connected' | 'reconnecting' | 'paused'>('paused');
const paused = ref(false);
const hidden = ref(false);
const updates = ref<Partial<Record<Exchange, ExchangeUpdate>>>({});
const hideErrors = ref(false);
const sort = ref<'default' | 'price-asc' | 'price-desc'>('default');
const history = ref<{ time: string; price: number }[]>([]);
let source: EventSource | undefined;

const hyperliquid = computed(() => {
  const update = updates.value.hyperliquid;
  if (!update || update.error) return undefined;
  return update.tickers.find((t) => t.asset === selected.value);
});

const rows = computed(() => {
  const result = exchanges
    .filter((exchange) => !hideErrors.value || (updates.value[exchange] && !updates.value[exchange]?.error))
    .map((exchange) => {
      const update = updates.value[exchange];
      return {
        exchange,
        name: exchangeNames[exchange],
        update,
        ticker: update?.tickers.find((t) => t.asset === selected.value),
      };
    });
  if (sort.value !== 'default') {
    result.sort((a, b) => {
      if (!a.ticker) return b.ticker ? 1 : 0;
      if (!b.ticker) return -1;
      return sort.value === 'price-asc'
        ? a.ticker.price - b.ticker.price
        : b.ticker.price - a.ticker.price;
    });
  }
  return result;
});

function price(value: number): string {
  return new Intl.NumberFormat('en-GB', {
    maximumSignificantDigits: 8,
  }).format(value);
}

function difference(ticker: Ticker): string {
  const base = hyperliquid.value;
  if (!base || base.quote !== ticker.quote) return 'n/a';
  return (((ticker.price - base.price) / base.price) * 100).toFixed(3) + '%';
}

function disconnect(): void {
  source?.close();
  source = undefined;
}

function connect(): void {
  disconnect();
  if (paused.value || hidden.value) {
    connection.value = 'paused';
    return;
  }
  connection.value = 'connecting';
  const current = new EventSource('/api/stream?assets=' + encodeURIComponent(assets.value.join(',')));
  source = current;
  current.onopen = () => {
    if (source === current) connection.value = 'connected';
  };
  current.addEventListener('prices', (event: MessageEvent<string>) => {
    if (source !== current) return;
    try {
      const data = JSON.parse(event.data) as ExchangeUpdate;
      updates.value = { ...updates.value, [data.exchange]: data };
      connection.value = 'connected';
      recordHistory();
    } catch {
      formError.value = 'The server returned an unreadable update.';
    }
  });
  current.onerror = () => {
    if (source === current) connection.value = 'reconnecting';
  };
}

function recordHistory(): void {
  const update = updates.value.hyperliquid;
  const ticker = hyperliquid.value;
  if (!update?.fetchedAt || !ticker) return;
  if (history.value.at(-1)?.time === update.fetchedAt) return;
  history.value = [...history.value, { time: update.fetchedAt, price: ticker.price }].slice(-60);
}

const chart = computed(() => {
  const points = history.value;
  if (points.length === 0) return '';
  const values = points.map((p) => p.price);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return points.map((point, index) => {
    const x = points.length === 1 ? 300 : (index / (points.length - 1)) * 600;
    const y = max === min ? 60 : 110 - ((point.price - min) / (max - min)) * 100;
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
});

function addAsset(): void {
  const value = input.value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(value)) {
    formError.value = 'Enter an asset symbol such as HYPE or DOGE.';
    return;
  }
  if (assets.value.includes(value)) {
    selected.value = value;
    input.value = '';
    formError.value = '';
    return;
  }
  if (assets.value.length >= 6) {
    formError.value = 'Remove an asset before adding another. The limit is six.';
    return;
  }
  assets.value = [...assets.value, value];
  selected.value = value;
  input.value = '';
  formError.value = '';
}

function removeAsset(): void {
  if (assets.value.length <= 1) return;
  assets.value = assets.value.filter((asset) => asset !== selected.value);
  selected.value = assets.value[0]!;
}

function exportCsv(): void {
  const cell = (value: string | number | null | undefined): string => {
    const text = value === null || value === undefined ? '' : String(value);
    const safe = /^[=+@-]/.test(text) && typeof value !== 'number' ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const data: (string | number | null | undefined)[][] = [
    ['exchange', 'asset', 'symbol', 'market', 'quote', 'price', 'change24hPercent', 'fetchedAt', 'status'],
  ];
  for (const exchange of exchanges) {
    const update = updates.value[exchange];
    if (!update) continue;
    for (const ticker of update.tickers) {
      data.push([
        exchange, ticker.asset, ticker.symbol, ticker.market, ticker.quote,
        ticker.price, ticker.change24hPercent, update.fetchedAt,
        update.error ? 'stale' : 'current',
      ]);
    }
  }
  const blob = new Blob([data.map((row) => row.map(cell).join(',')).join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'crypto-prices.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function visibilityChanged(): void {
  hidden.value = document.hidden;
}

onMounted(() => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (validAssets(saved)) {
      assets.value = saved;
      selected.value = saved[0]!;
    }
  } catch {
    // Use the default watchlist when browser storage is unavailable.
  }
  hidden.value = document.hidden;
  document.addEventListener('visibilitychange', visibilityChanged);

  watch(assets, (value) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // The watchlist still works for the current session.
    }
    updates.value = {};
    history.value = [];
  });

  watch([assets, paused, hidden], connect, { immediate: true });
  watch(selected, () => {
    history.value = [];
    recordHistory();
  });
});

onBeforeUnmount(() => {
  disconnect();
  document.removeEventListener('visibilitychange', visibilityChanged);
});
</script>

<template>
  <main class="dashboard">
    <header>
      <div>
        <h1>Crypto prices</h1>
        <p>Hyperliquid perpetuals and Spot markets on nine other exchanges</p>
      </div>
      <div class="controls">
        <span role="status">{{ connection }}</span>
        <button type="button" @click="paused = !paused">
          {{ paused ? 'Resume' : 'Pause' }}
        </button>
        <button type="button" @click="exportCsv">Export CSV</button>
      </div>
    </header>

    <nav aria-label="Watchlist" class="controls">
      <button
        v-for="asset in assets"
        :key="asset"
        type="button"
        :aria-pressed="selected === asset"
        :class="{ active: selected === asset }"
        @click="selected = asset"
      >
        {{ asset }}
      </button>
    </nav>

    <form class="controls" @submit.prevent="addAsset">
      <label for="asset">Add an asset</label>
      <input id="asset" v-model="input" maxlength="20" placeholder="For example, HYPE" />
      <button type="submit">Add</button>
      <button type="button" :disabled="assets.length === 1" @click="removeAsset">
        Remove {{ selected }}
      </button>
    </form>
    <p v-if="formError" role="alert" class="error">{{ formError }}</p>

    <section>
      <h2>{{ selected }} on Hyperliquid</h2>
      <svg
        v-if="history.length"
        viewBox="0 0 600 120"
        role="img"
        :aria-label="'Recent Hyperliquid prices for ' + selected"
      >
        <polyline v-if="history.length > 1" :points="chart" fill="none" stroke="#147d64" stroke-width="2" />
        <circle v-else cx="300" cy="60" r="3" fill="#147d64" />
      </svg>
      <p v-else>No Hyperliquid price available for this asset yet.</p>
    </section>

    <div class="controls filters">
      <label>
        Sort by
        <select v-model="sort">
          <option value="default">Exchange</option>
          <option value="price-asc">Lowest price</option>
          <option value="price-desc">Highest price</option>
        </select>
      </label>
      <label><input v-model="hideErrors" type="checkbox" /> Only current responses</label>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Exchange</th>
            <th>Market</th>
            <th>Price</th>
            <th>24-hour change</th>
            <th>Difference from Hyperliquid</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.exchange">
            <th scope="row">{{ row.name }}</th>
            <td v-if="row.ticker">{{ row.ticker.symbol }} ({{ row.ticker.market }})</td>
            <td v-else>-</td>
            <td v-if="row.ticker">{{ price(row.ticker.price) }} {{ row.ticker.quote }}</td>
            <td v-else>-</td>
            <td>
              {{
                row.ticker?.change24hPercent != null
                  ? row.ticker.change24hPercent.toFixed(2) + '%'
                  : '-'
              }}
            </td>
            <td>{{ row.ticker && !row.update?.error ? difference(row.ticker) : '-' }}</td>
            <td>
              <span v-if="!row.update">Loading</span>
              <template v-else>
                <span v-if="row.update.error" class="error">
                  {{ row.ticker ? 'Stale: ' : 'Unavailable' }}
                </span>
                <span v-else-if="!row.ticker">No market data</span>
                <span v-if="row.update.fetchedAt">
                  {{ new Date(row.update.fetchedAt).toLocaleTimeString('en-GB') }}
                </span>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="note">
      USD, USDT and USDC prices are displayed in their original quote currencies.
      Differences are calculated only when both markets use the same quote currency.
    </p>
  </main>
</template>

<style scoped>
.dashboard {
  max-width: 1100px;
  margin: 0 auto;
  padding: 24px;
  font-family: system-ui, sans-serif;
  color: #17211f;
  text-align: left;
}
header {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 16px 0;
}
button, input, select {
  font: inherit;
  padding: 8px 12px;
  border: 1px solid #b8c5c1;
  border-radius: 6px;
  background: white;
  color: inherit;
}
button { cursor: pointer; }
button:disabled { cursor: default; opacity: 0.5; }
button.active { background: #147d64; color: white; border-color: #147d64; }
svg { width: 100%; max-height: 180px; background: #f3f7f5; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 12px 8px; border-bottom: 1px solid #dce3e0; text-align: left; }
.error { color: #b42318; }
.note { color: #46534f; font-size: 0.9rem; }
</style>
