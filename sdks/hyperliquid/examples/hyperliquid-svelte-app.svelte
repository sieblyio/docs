<script lang="ts">
  import { onMount } from 'svelte';

  interface Ticker {
    asset: string;
    exchange: string;
    symbol: string;
    quote: string;
    market: string;
    price: number;
    change24hPercent: number | null;
  }
  interface ExchangeResult {
    exchange: string;
    fetchedAt: string | null;
    tickers: Ticker[];
    missing: string[];
    error: string | null;
  }
  interface Market {
    asset: string;
    hyperliquid: Ticker | null;
    medianChangePercent: number | null;
    advancing: number;
    declining: number;
    measured: number;
    exchangesReporting: number;
  }
  interface Breadth {
    exchange: string;
    advancing: number;
    declining: number;
    unchanged: number;
    measured: number;
    medianChangePercent: number | null;
  }
  interface Snapshot {
    assets: string[];
    generatedAt: string;
    exchanges: ExchangeResult[];
    breadth: Breadth[];
    markets: Market[];
  }

  const names: Record<string, string> = {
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
  const defaults = 'BTC,ETH,SOL,XRP,DOGE,ADA,AVAX,LINK,LTC,BCH,DOT,HYPE';
  const storageKey = 'hyperliquid-svelte-markets';

  let input = $state(defaults);
  let assets = $state(defaults);
  let enabled = $state<string[]>(Object.keys(names));
  let data = $state<Snapshot | null>(null);
  let selected = $state('BTC');
  let search = $state('');
  let view = $state('all');
  let sort = $state('gainers');
  let threshold = $state(1);
  let paused = $state(false);
  let hidden = $state(false);
  let loading = $state(false);
  let error = $state('');
  let revision = $state(0);

  const visibleMarkets = $derived.by(() => {
    const rows = (data?.markets ?? []).filter((m) => {
      if (!m.asset.includes(search.trim().toUpperCase())) return false;
      const change = m.medianChangePercent;
      if (view === 'gainers') return change !== null && change > 0;
      if (view === 'losers') return change !== null && change < 0;
      if (view === 'large') return change !== null && Math.abs(change) >= threshold;
      if (view === 'divergent') return m.advancing > 0 && m.declining > 0;
      return true;
    });
    return rows.sort((a, b) => {
      if (sort === 'asset') return a.asset.localeCompare(b.asset);
      const x = sort === 'exchanges' ? a.exchangesReporting : a.medianChangePercent;
      const y = sort === 'exchanges' ? b.exchangesReporting : b.medianChangePercent;
      if (x === null) return y === null ? a.asset.localeCompare(b.asset) : 1;
      if (y === null) return -1;
      return (sort === 'losers' ? x - y : y - x) || a.asset.localeCompare(b.asset);
    });
  });

  const totals = $derived.by(() => {
    const rows = data?.markets ?? [];
    return {
      up: rows.filter((m) => m.medianChangePercent !== null && m.medianChangePercent > 0).length,
      down: rows.filter((m) => m.medianChangePercent !== null && m.medianChangePercent < 0).length,
      available: (data?.exchanges ?? []).filter((e) => e.error === null).length,
    };
  });

  function price(value: number | undefined): string {
    if (value === undefined) return 'Unavailable';
    return new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 7 }).format(value);
  }
  function percent(value: number | null | undefined): string {
    if (value === null || value === undefined) return 'Unavailable';
    return (value > 0 ? '+' : '') + value.toFixed(2) + '%';
  }
  function direction(value: number | null | undefined): string {
    if (value === null || value === undefined || value === 0) return '';
    return value > 0 ? 'up' : 'down';
  }

  function parse(value: string): string[] | null {
    const list = value.split(',').map((s) => s.trim().toUpperCase());
    if (
      list.length < 1 ||
      list.length > 20 ||
      new Set(list).size !== list.length ||
      list.some((s) => !/^[A-Z0-9]{1,20}$/.test(s))
    ) return null;
    return list;
  }

  function persist(nextAssets: string, nextEnabled: string[]): void {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ assets: nextAssets, enabled: nextEnabled }));
    } catch {
      // The application still works when browser storage is unavailable.
    }
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    const list = parse(input);
    if (!list) {
      error = 'Enter between one and twenty distinct asset symbols, separated by commas.';
      return;
    }
    if (!enabled.length) {
      error = 'Select at least one exchange.';
      return;
    }
    error = '';
    assets = list.join(',');
    input = assets;
    selected = list[0] ?? 'BTC';
    revision += 1;
    persist(assets, enabled);
  }

  function toggle(exchange: string): void {
    if (enabled.includes(exchange)) {
      if (enabled.length === 1) {
        error = 'Select at least one exchange.';
        return;
      }
      enabled = enabled.filter((e) => e !== exchange);
    } else {
      enabled = Object.keys(names).filter((e) => e === exchange || enabled.includes(e));
    }
    persist(assets, enabled);
  }

  let ready = $state(false);
  let lastQuery = '';
  onMount(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (saved && typeof saved === 'object') {
        const s = saved as { assets?: unknown; enabled?: unknown };
        if (typeof s.assets === 'string') {
          const list = parse(s.assets);
          if (list) {
            assets = list.join(',');
            input = assets;
            selected = list[0] ?? 'BTC';
          }
        }
        if (Array.isArray(s.enabled)) {
          const list = Object.keys(names).filter((e) => (s.enabled as unknown[]).includes(e));
          if (list.length) enabled = list;
        }
      }
    } catch {
      // Use the default assets and exchanges.
    }
    const visibility = () => { hidden = document.hidden; };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    ready = true;
    return () => document.removeEventListener('visibilitychange', visibility);
  });

  $effect(() => {
    if (!ready) return;
    const query = new URLSearchParams({ assets, exchanges: enabled.join(',') });
    void revision;
    if (paused || hidden) return;
    if (lastQuery !== query.toString()) {
      lastQuery = query.toString();
      data = null;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function refresh(): Promise<void> {
      loading = true;
      try {
        const response = await fetch('/api/markets?' + query, { signal: controller.signal });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok || (response.status === 502 && Array.isArray(body.exchanges))) {
          data = body as Snapshot;
          error = response.ok ? '' : 'No current market data is available for this selection.';
        } else {
          throw new Error(typeof body.error === 'string' ? body.error : 'Unable to load market data.');
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          error = e instanceof Error ? e.message : 'Unable to load market data.';
        }
      } finally {
        if (!controller.signal.aborted) {
          loading = false;
          timer = setTimeout(() => void refresh(), 30_000);
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      loading = false;
    };
  });

  function download(): void {
    const cell = (v: string | number | null): string => {
      const text = v === null ? '' : String(v);
      return '"' + text.replaceAll('"', '""') + '"';
    };
    const rows: (string | number | null)[][] = [
      ['asset', 'hyperliquid_usdc', 'median_change_percent', 'advancing_exchanges', 'declining_exchanges', 'exchanges_reporting'],
      ...visibleMarkets.map((m) => [
        m.asset,
        m.hyperliquid?.price ?? null,
        m.medianChangePercent,
        m.advancing,
        m.declining,
        m.exchangesReporting,
      ]),
    ];
    const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'crypto-market-movers.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  function tickerFor(exchange: ExchangeResult): Ticker | undefined {
    return exchange.tickers.find((t) => t.asset === selected);
  }
  function exchangeError(name: string): string | null {
    return data?.exchanges.find((e) => e.exchange === name)?.error ?? null;
  }
</script>

<main>
  <h1>Hyperliquid and crypto market movers</h1>
  <p>Compare percentage changes across Hyperliquid perpetuals and Spot markets on nine other exchanges.</p>

  <form onsubmit={submit}>
    <label>
      Assets, separated by commas
      <input bind:value={input} maxlength="419" required />
    </label>
    <button type="submit">Apply assets</button>
    <button type="button" onclick={() => (paused = !paused)}>{paused ? 'Resume' : 'Pause'}</button>
    <button type="button" onclick={() => (revision += 1)} disabled={loading || paused}>Refresh</button>
  </form>

  <fieldset>
    <legend>Exchanges</legend>
    <div class="choices">
      {#each Object.entries(names) as [id, name] (id)}
        <label class="inline">
          <input type="checkbox" checked={enabled.includes(id)} onchange={() => toggle(id)} />
          {name}
        </label>
      {/each}
    </div>
  </fieldset>

  {#if error}<p role="alert" class="error">{error}</p>{/if}
  <p aria-live="polite">
    {loading ? 'Loading market data. ' : ''}
    {paused ? 'Updates paused. ' : ''}
    {#if data}
      Snapshot: {new Date(data.generatedAt).toLocaleTimeString('en-GB')}.
    {/if}
  </p>

  {#if data}
    <section class="summary" aria-label="Market breadth">
      <div><strong class="up">{totals.up}</strong><span>Rising assets</span></div>
      <div><strong class="down">{totals.down}</strong><span>Falling assets</span></div>
      <div><strong>{totals.available}/{data.exchanges.length}</strong><span>Exchanges responding</span></div>
    </section>

    <div class="filters">
      <label>Search asset <input bind:value={search} placeholder="BTC" /></label>
      <label>
        Show
        <select bind:value={view}>
          <option value="all">All assets</option>
          <option value="gainers">Gainers</option>
          <option value="losers">Losers</option>
          <option value="large">Large movements</option>
          <option value="divergent">Different directions across exchanges</option>
        </select>
      </label>
      {#if view === 'large'}
        <label>Minimum absolute change (%) <input type="number" min="0" step="0.1" bind:value={threshold} /></label>
      {/if}
      <label>
        Sort by
        <select bind:value={sort}>
          <option value="gainers">Highest percentage change</option>
          <option value="losers">Lowest percentage change</option>
          <option value="exchanges">Most exchanges reporting</option>
          <option value="asset">Asset name</option>
        </select>
      </label>
      <button type="button" onclick={download}>Export CSV</button>
    </div>

    <div class="scroll">
      <table>
        <caption>Crypto market movers</caption>
        <thead>
          <tr>
            <th>Asset</th><th>Hyperliquid (USDC)</th><th>Median change</th>
            <th>Rising / falling</th><th>Exchanges reporting</th>
          </tr>
        </thead>
        <tbody>
          {#each visibleMarkets as market (market.asset)}
            <tr class={{ selected: selected === market.asset }}>
              <td><button type="button" class="asset" onclick={() => (selected = market.asset)} aria-pressed={selected === market.asset}>{market.asset}</button></td>
              <td>{price(market.hyperliquid?.price)}</td>
              <td class={direction(market.medianChangePercent)}>{percent(market.medianChangePercent)}</td>
              <td>{market.advancing} / {market.declining} ({market.measured} measured)</td>
              <td>{market.exchangesReporting}</td>
            </tr>
          {:else}
            <tr><td colspan="5">No assets match these filters.</td></tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="scroll">
      <table>
        <caption>{selected} prices by exchange</caption>
        <thead>
          <tr><th>Exchange</th><th>Market</th><th>Price</th><th>Change</th><th>Status</th></tr>
        </thead>
        <tbody>
          {#each data.exchanges as exchange (exchange.exchange)}
            <tr>
              <td>{names[exchange.exchange] ?? exchange.exchange}</td>
              <td>{tickerFor(exchange) ? tickerFor(exchange)?.symbol + ' (' + tickerFor(exchange)?.market + ')' : 'Unavailable'}</td>
              <td>{tickerFor(exchange) ? price(tickerFor(exchange)?.price) + ' ' + tickerFor(exchange)?.quote : 'Unavailable'}</td>
              <td class={direction(tickerFor(exchange)?.change24hPercent)}>{percent(tickerFor(exchange)?.change24hPercent)}</td>
              <td>
                {exchange.error ?? 'Current'}
                {#if exchange.fetchedAt}
                  <small>{new Date(exchange.fetchedAt).toLocaleTimeString('en-GB')}</small>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="scroll">
      <table>
        <caption>Breadth by exchange for the selected assets</caption>
        <thead>
          <tr><th>Exchange</th><th>Rising</th><th>Falling</th><th>Unchanged</th><th>Median change</th></tr>
        </thead>
        <tbody>
          {#each data.breadth as row (row.exchange)}
            <tr>
              <td>{names[row.exchange] ?? row.exchange}</td>
              {#if exchangeError(row.exchange)}
                <td colspan="4">{exchangeError(row.exchange)}</td>
              {:else}
                <td>{row.advancing}</td><td>{row.declining}</td><td>{row.unchanged}</td>
                <td class={direction(row.medianChangePercent)}>{percent(row.medianChangePercent)}</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p>Kraken prices are included, but its ticker does not provide a rolling 24-hour percentage change. Failed exchange requests are excluded from breadth calculations.</p>
  {/if}
</main>

<style>
  :global(body) { margin: 0; background: #f5f7fa; color: #17202a; font-family: system-ui, sans-serif; }
  main { max-width: 1200px; margin: auto; padding: 24px; }
  form, .filters, .choices { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; margin: 16px 0; }
  .choices { align-items: center; }
  label { display: grid; gap: 6px; font-size: 14px; }
  .inline { display: flex; align-items: center; }
  form label { flex: 1; min-width: 220px; }
  input, select, button { font: inherit; padding: 8px; border: 1px solid #b8c1cc; border-radius: 5px; background: white; color: inherit; }
  button { cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  fieldset { border: 1px solid #d2d9e1; border-radius: 6px; }
  fieldset .choices { margin: 6px 0; }
  .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .summary div { background: white; padding: 16px; border-radius: 6px; }
  .summary strong { display: block; font-size: 28px; }
  .scroll { overflow-x: auto; margin-top: 24px; background: white; }
  table { width: 100%; border-collapse: collapse; text-align: left; }
  caption { text-align: left; font-weight: 700; font-size: 20px; padding: 12px; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #e1e6ec; white-space: nowrap; }
  tr.selected { background: #edf5ff; }
  .asset { padding: 3px 8px; font-weight: 600; }
  .up { color: #087443; }
  .down, .error { color: #b42318; }
  small { display: block; color: #52606d; }
</style>
