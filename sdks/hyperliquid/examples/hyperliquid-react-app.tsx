import { useEffect, useState, type FormEvent } from 'react';

export type Interval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketData {
  asset: string;
  interval: Interval;
  exchange: string;
  fetchedAt: string;
  candles: Candle[];
}

interface ResponseData {
  markets: MarketData[];
  errors: { asset: string; error: string }[];
}

const intervals: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];
const initialAssets = ['BTC', 'ETH', 'SOL'];
const storageKey = 'hyperliquid-react-watchlist';

function readWatchlist(): string[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? 'null',
    );
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 6 &&
      value.every(
        (v) => typeof v === 'string' && /^[A-Za-z0-9_@#/.:-]{1,64}$/.test(v),
      ) &&
      new Set(value).size === value.length
    ) {
      return value as string[];
    }
  } catch {
    // Use the default watchlist when browser storage is unavailable.
  }
  return initialAssets;
}

function format(value: number): string {
  return value.toLocaleString('en-GB', { maximumSignificantDigits: 7 });
}

function PriceChart({ market }: { market: MarketData }) {
  const candles = market.candles;
  if (candles.length === 0) return null;
  const width = 800;
  const height = 300;
  const high = Math.max(...candles.map((c) => c.high));
  const low = Math.min(...candles.map((c) => c.low));
  const range = high - low || Math.max(Math.abs(high) * 0.001, 1);
  const y = (price: number) => 12 + ((high - price) / range) * (height - 24);
  const slot = (width - 90) / candles.length;

  return (
    <svg
      viewBox={'0 0 ' + width + ' ' + height}
      role="img"
      aria-label={market.asset + ' candlestick chart'}
      style={{ width: '100%', height: 'auto', background: '#111827' }}
    >
      {[high, (high + low) / 2, low].map((price, i) => (
        <g key={i}>
          <line
            x1="0"
            x2={width - 90}
            y1={y(price)}
            y2={y(price)}
            stroke="#374151"
          />
          <text
            x={width - 82}
            y={Math.min(height - 4, Math.max(12, y(price) + 4))}
            fill="#d1d5db"
            fontSize="12"
          >
            {format(price)}
          </text>
        </g>
      ))}
      {candles.map((c, i) => {
        const x = slot * (i + 0.5);
        const colour = c.close >= c.open ? '#22c55e' : '#f87171';
        return (
          <g key={c.timestamp}>
            <title>
              {new Date(c.timestamp).toISOString() +
                ': open ' +
                format(c.open) +
                ', high ' +
                format(c.high) +
                ', low ' +
                format(c.low) +
                ', close ' +
                format(c.close)}
            </title>
            <line x1={x} x2={x} y1={y(c.high)} y2={y(c.low)} stroke={colour} />
            <rect
              x={x - Math.max(1, slot * 0.7) / 2}
              y={Math.min(y(c.open), y(c.close))}
              width={Math.max(1, slot * 0.7)}
              height={Math.max(1, Math.abs(y(c.open) - y(c.close)))}
              fill={colour}
            />
          </g>
        );
      })}
    </svg>
  );
}

export default function App() {
  const [assets, setAssets] = useState<string[]>(readWatchlist);
  const [input, setInput] = useState('');
  const [interval, setInterval] = useState<Interval>('1h');
  const [selected, setSelected] = useState(assets[0] ?? 'BTC');
  const [data, setData] = useState<ResponseData>({ markets: [], errors: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inputError, setInputError] = useState('');
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(assets));
    } catch {
      // The watchlist still works for the current session.
    }
  }, [assets]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setData({ markets: [], errors: [] });
    setError('');
    setLoading(true);

    async function refresh() {
      try {
        if (!document.hidden) {
          const query = new URLSearchParams({
            assets: assets.join(','),
            interval,
            count: '100',
          });
          const response = await fetch('/api/markets?' + query, {
            signal: controller.signal,
          });
          const body = await response.json();
          if (!response.ok)
            throw new Error(body.error ?? 'Unable to load market data');
          if (!controller.signal.aborted) {
            setData(body as ResponseData);
            setError('');
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(
            err instanceof Error ? err.message : 'Unable to load market data',
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          if (!paused) timer = setTimeout(() => void refresh(), 15_000);
        }
      }
    }

    void refresh();
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [assets, interval, paused]);

  function addAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const asset =
      input.trim() === input.trim().toLowerCase()
        ? input.trim().toUpperCase()
        : input.trim();
    if (!/^[A-Za-z0-9_@#/.:-]{1,64}$/.test(asset)) {
      setInputError('Enter a valid market name.');
      return;
    }
    if (assets.includes(asset)) {
      setSelected(asset);
      setInput('');
      setInputError('');
      return;
    }
    if (assets.length >= 6) {
      setInputError('Remove a market before adding another. The limit is six.');
      return;
    }
    setAssets([...assets, asset]);
    setSelected(asset);
    setInput('');
    setInputError('');
  }

  function removeAsset(asset: string) {
    if (assets.length === 1) return;
    const next = assets.filter((a) => a !== asset);
    setAssets(next);
    if (selected === asset) setSelected(next[0]!);
  }

  const active =
    data.markets.find((m) => m.asset === selected) ?? data.markets[0];

  return (
    <main
      style={{
        maxWidth: 1000,
        margin: '0 auto',
        padding: 20,
        textAlign: 'left',
      }}
    >
      <h1>Hyperliquid market dashboard</h1>
      <p>Perpetual futures data from Hyperliquid.</p>
      <form onSubmit={addAsset}>
        <label>
          Market{' '}
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="HYPE/USDC or xyz:TSLA"
            maxLength={64}
            required
          />
        </label>{' '}
        <button type="submit">Add market</button>{' '}
        <label>
          Interval{' '}
          <select
            value={interval}
            onChange={(e) => setInterval(e.target.value as Interval)}
          >
            {intervals.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>{' '}
        <button type="button" onClick={() => setPaused(!paused)}>
          {paused ? 'Resume updates' : 'Pause updates'}
        </button>
      </form>
      {inputError && <p role="alert">{inputError}</p>}
      {loading && <p role="status">Loading market data...</p>}
      {error && (
        <p role="alert">
          {error}
          {data.markets.length > 0 ? ' Showing previously loaded data.' : ''}
        </p>
      )}
      {data.errors.map((e) => (
        <p key={e.asset} role="alert">
          {e.error}
        </p>
      ))}
      {active && (
        <section>
          <h2>
            {active.asset} ({active.interval})
          </h2>
          <PriceChart market={active} />
          <p>Data retrieved at {new Date(active.fetchedAt).toUTCString()}</p>
        </section>
      )}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', textAlign: 'left' }}>
          <thead>
            <tr>
              <th>Market</th>
              <th>Latest close</th>
              <th>Change over loaded candles</th>
              <th>Watchlist</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((asset) => {
              const market = data.markets.find((m) => m.asset === asset);
              const first = market?.candles[0];
              const last = market?.candles[market.candles.length - 1];
              const change =
                first && last && first.open !== 0
                  ? (last.close / first.open - 1) * 100
                  : null;
              return (
                <tr key={asset}>
                  <td>
                    <button
                      type="button"
                      aria-pressed={active?.asset === asset}
                      onClick={() => setSelected(asset)}
                    >
                      {asset}
                    </button>
                  </td>
                  <td>{last ? format(last.close) : 'Unavailable'}</td>
                  <td>
                    {change === null ? 'Unavailable' : change.toFixed(2) + '%'}
                  </td>
                  <td>
                    <button
                      type="button"
                      disabled={assets.length === 1}
                      aria-label={'Remove ' + asset}
                      onClick={() => removeAsset(asset)}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
