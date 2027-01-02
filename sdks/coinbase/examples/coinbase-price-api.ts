import { open, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  CBAdvancedTradeClient as Client,
  type GetAdvTradePublicProductsRequest,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';

type Numeric = string | number | null | undefined;
const INTERVAL_MS = { '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };
type Interval = keyof typeof INTERVAL_MS;
const QUOTE = 'USD';

interface RawTicker {
  symbol: string;
  asset?: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}

interface Ticker {
  asset: string;
  symbol: string;
  quote: typeof QUOTE;
  price: number;
  changePercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
}

interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? 'Unknown error';
  } catch {
    return 'Unknown error';
  }
}

function assetOf(symbol: string): string | null {
  const suffix = '-' + QUOTE;
  if (!symbol.endsWith(suffix)) return null;
  const asset = symbol.slice(0, -suffix.length);
  return /^[A-Z0-9]+$/.test(asset) ? asset : null;
}

function symbolFor(asset: string): string {
  return asset + '-' + QUOTE;
}

const tickerCache: { at: number; data: Promise<Ticker[]> } = {
  at: 0,
  data: Promise.resolve([]),
};

async function tickers(): Promise<Ticker[]> {
  const now = Date.now();
  if (tickerCache.at === 0 || now - tickerCache.at > 10_000) {
    tickerCache.at = now;
    tickerCache.data = readAll().then((rows) => {
      const result = new Map<string, Ticker>();
      for (const row of rows) {
        const asset = row.asset ?? assetOf(row.symbol);
        const price = num(row.price);
        if (!asset || price === null || price <= 0) continue;
        const open = num(row.open);
        const change =
          row.change !== undefined
            ? num(row.change)
            : open !== null && open > 0
              ? ((price - open) / open) * 100
              : null;
        result.set(asset, {
          asset,
          symbol: row.symbol,
          quote: QUOTE,
          price,
          changePercent: change,
          high24h: num(row.high),
          low24h: num(row.low),
          volume24h: num(row.volume),
          quoteVolume24h: num(row.quoteVolume),
        });
      }
      return [...result.values()];
    });
  }
  try {
    return await tickerCache.data;
  } catch (error) {
    tickerCache.at = 0;
    throw error;
  }
}

const client = new Client();
function extraNumber(record: object, key: string): number | null {
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

async function readAll(): Promise<RawTicker[]> {
  const out: RawTicker[] = [];
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    out.push({ symbol, ...raw });
  };
  const params: GetAdvTradePublicProductsRequest = {
    product_type: 'SPOT',
    get_all_products: true,
  };
  const res = await client.getPublicProducts(params);
  check(
    res.num_products <= res.products.length,
    'Coinbase returned an incomplete product list',
  );
  for (const t of res.products) {
    if (t.quote_currency_id !== 'USD' || t.is_disabled) continue;
    add(t.product_id, {
      price: t.price,
      change: t.price_percentage_change_24h,
      high: extraNumber(t, 'high_24h'),
      low: extraNumber(t, 'low_24h'),
      volume: t.volume_24h,
      quoteVolume: t.approximate_quote_24h_volume,
    });
  }
  return out;
}

type Mapping<T> = Record<Interval, T>;
const INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1h': 'ONE_HOUR',
  '4h': 'FOUR_HOUR',
  '1d': 'ONE_DAY',
};

function candle(
  timestamp: number | string | undefined,
  open: number | string | undefined,
  high: number | string | undefined,
  low: number | string | undefined,
  close: number | string | undefined,
  volume: number | string | undefined,
): Candle {
  return {
    time: '',
    timestamp: num(timestamp) ?? NaN,
    open: num(open) ?? NaN,
    high: num(high) ?? NaN,
    low: num(low) ?? NaN,
    close: num(close) ?? NaN,
    volume: num(volume) ?? NaN,
    closed: false,
  };
}
function rowsOrThrow<T>(rows: T[] | undefined | null): T[] {
  if (!Array.isArray(rows))
    throw new Error('Coinbase returned an invalid candle response');
  return rows;
}

async function readCandles(
  asset: string,
  interval: Interval,
  start: number,
  end: number,
  limit: number,
): Promise<Candle[]> {
  const last = end - 1;
  const sec = (ms: number): number => Math.floor(ms / 1000);
  const symbol = symbolFor(asset);
  const params: GetAdvTradePublicProductCandlesRequest = {
    product_id: symbol,
    start: String(sec(start)),
    end: String(sec(last)),
    granularity: INTERVALS[interval],
    limit,
  };
  const res = await client.getPublicProductCandles(params);
  return rowsOrThrow(res.candles).map((k) =>
    candle(Number(k.start) * 1000, k.open, k.high, k.low, k.close, k.volume),
  );
}

function normaliseAsset(value: string): string {
  const asset = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) {
    throw new Error('Use asset tickers such as BTC,ETH');
  }
  return asset;
}

function parseAssets(value = 'BTC,ETH,SOL'): string[] {
  const assets = [...new Set(value.split(',').map(normaliseAsset))];
  if (assets.length > 20) throw new Error('Use at most 20 assets');
  return assets;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

function positive(value: string, name: string, allowZero = false): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) {
    throw new Error(
      '--' +
        name +
        ' must be a ' +
        (allowZero ? 'non-negative' : 'positive') +
        ' number',
    );
  }
  return n;
}

function intervalOf(value = '1d'): Interval {
  if (value === '1h' || value === '4h' || value === '1d') return value;
  throw new Error('--interval must be 1h, 4h or 1d');
}

async function current(assets: string[]) {
  const all = await tickers();
  const selected: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const row = all.find((t) => t.asset === asset);
    if (row) selected.push(row);
    else missing.push(asset);
  }
  return {
    capturedAt: new Date().toISOString(),
    tickers: selected,
    missing,
  };
}

async function movers(sort = 'volume', limit = 20, minVolume = 100_000) {
  if (!['volume', 'gainers', 'losers'].includes(sort)) {
    throw new Error('--sort must be volume, gainers or losers');
  }
  const rows = (await tickers()).filter(
    (t) =>
      t.quoteVolume24h !== null &&
      t.quoteVolume24h >= minVolume &&
      (sort === 'volume' || t.changePercent !== null),
  );
  rows.sort((a, b) => {
    if (sort === 'gainers')
      return (b.changePercent ?? 0) - (a.changePercent ?? 0);
    if (sort === 'losers')
      return (a.changePercent ?? 0) - (b.changePercent ?? 0);
    return (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0);
  });
  return {
    capturedAt: new Date().toISOString(),
    sort,
    tickers: rows.slice(0, limit),
  };
}

async function history(asset: string, interval: Interval, limit: number) {
  const now = Date.now();
  const step = INTERVAL_MS[interval];
  const latest = Math.floor(now / step) * step;
  const start = latest - (limit - 1) * step;
  const rows = await readCandles(asset, interval, start, latest + step, limit);
  const unique = new Map<number, Candle>();
  for (const row of rows) {
    if (row.timestamp < start || row.timestamp > latest) continue;
    if (
      ![
        row.timestamp,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
      ].every(Number.isFinite)
    ) {
      throw new Error('Coinbase returned an invalid candle for ' + asset);
    }
    unique.set(row.timestamp, {
      ...row,
      time: new Date(row.timestamp).toISOString(),
      closed: row.timestamp + step <= now,
    });
  }
  const candles = [...unique.values()].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last)
    throw new Error('No historical prices found for ' + asset);
  const closed = candles.filter((c) => c.closed);
  const totalVolume = candles.reduce((sum, c) => sum + c.volume, 0);
  const weighted = candles.reduce(
    (sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volume,
    0,
  );
  let peak = first.open;
  let maxDrawdownPercent = 0;
  for (const c of closed) {
    if (peak > 0)
      maxDrawdownPercent = Math.min(
        maxDrawdownPercent,
        ((c.close - peak) / peak) * 100,
      );
    peak = Math.max(peak, c.close);
  }
  return {
    asset,
    interval,
    quote: QUOTE,
    summary: {
      firstOpen: first.open,
      lastClose: last.close,
      changePercent:
        first.open > 0 ? ((last.close - first.open) / first.open) * 100 : null,
      highest: Math.max(...candles.map((c) => c.high)),
      lowest: Math.min(...candles.map((c) => c.low)),
      totalVolume,
      approximateVwap: totalVolume > 0 ? weighted / totalVolume : null,
      maxClosingDrawdownPercent: maxDrawdownPercent,
      candles: candles.length,
    },
    candles,
  };
}

async function convert(from: string, to: string, amount: number) {
  const all = await tickers();
  const price = (asset: string): number => {
    if (asset === QUOTE) return 1;
    const row = all.find((t) => t.asset === asset);
    if (!row)
      throw new Error('No Coinbase price for ' + asset + ' in ' + QUOTE);
    return row.price;
  };
  const fromPrice = price(from);
  const toPrice = price(to);
  return {
    capturedAt: new Date().toISOString(),
    from,
    to,
    amount,
    result: (amount * fromPrice) / toPrice,
    rate: fromPrice / toPrice,
    quote: QUOTE,
  };
}

interface Limit {
  asset: string;
  value: number;
  condition: 'above' | 'below';
}

function parseLimits(
  values: string[] | undefined,
  condition: Limit['condition'],
  assets: string[],
): Limit[] {
  return (values ?? []).map((value) => {
    const parts = value.split(':');
    if (
      parts.length !== 2 ||
      parts[0] === undefined ||
      parts[1] === undefined
    ) {
      throw new Error(
        '--' + condition + ' expects ASSET:VALUE, for example BTC:50000',
      );
    }
    const asset = normaliseAsset(parts[0]);
    if (!assets.includes(asset))
      throw new Error(asset + ' is not included in --assets');
    return { asset, value: positive(parts[1], condition), condition };
  });
}

type Scalar = string | number | boolean | null;

function csvCell(value: Scalar): string {
  const text = value === null ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function csv(rows: Array<Record<string, Scalar>>): string {
  const first = rows[0];
  if (!first) return '';
  const keys = Object.keys(first);
  return (
    [
      keys.map(csvCell).join(','),
      ...rows.map((row) =>
        keys.map((key) => csvCell(row[key] ?? null)).join(','),
      ),
    ].join('\n') + '\n'
  );
}

interface Options {
  assets?: string;
  from?: string;
  to?: string;
  amount?: string;
  sort?: string;
  limit?: string;
  'min-volume'?: string;
  interval?: string;
}

async function execute(
  command: string,
  options: Options,
): Promise<{
  data: unknown;
  rows: Array<{ [key: string]: Scalar }>;
  missing?: string[];
}> {
  switch (command) {
    case 'current': {
      const data = await current(parseAssets(options.assets));
      return {
        data,
        rows: data.tickers.map((t) => ({ ...t })),
        missing: data.missing,
      };
    }
    case 'movers': {
      const data = await movers(
        options.sort,
        integer(options.limit ?? '20', 'limit', 1, 200),
        positive(options['min-volume'] ?? '100000', 'min-volume', true),
      );
      return { data, rows: data.tickers.map((t) => ({ ...t })) };
    }
    case 'history': {
      const assets = parseAssets(options.assets ?? 'BTC');
      if (assets.length !== 1 || !assets[0])
        throw new Error('history needs one asset');
      const data = await history(
        assets[0],
        intervalOf(options.interval),
        integer(options.limit ?? '30', 'limit', 1, 100),
      );
      return { data, rows: data.candles.map((c) => ({ ...c })) };
    }
    case 'convert': {
      if (!options.from || !options.to)
        throw new Error('convert needs --from and --to');
      const data = await convert(
        normaliseAsset(options.from),
        normaliseAsset(options.to),
        positive(options.amount ?? '1', 'amount', true),
      );
      return { data, rows: [{ ...data }] };
    }
    default:
      throw new Error(
        'Unknown command. Use current, movers, history, convert, watch or serve',
      );
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      amount: { type: 'string' },
      sort: { type: 'string' },
      limit: { type: 'string' },
      'min-volume': { type: 'string' },
      interval: { type: 'string' },
      above: { type: 'string', multiple: true },
      below: { type: 'string', multiple: true },
      every: { type: 'string', default: '10' },
      count: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      port: { type: 'string', default: '8787' },
      seconds: { type: 'string', default: '600' },
    },
  });
  const command = positionals[0] ?? 'current';
  if (positionals.length > 1) throw new Error('Use one command');
  if (!['json', 'csv', 'table'].includes(values.format)) {
    throw new Error('--format must be json, csv or table');
  }

  if (command === 'watch') {
    const assets = parseAssets(values.assets);
    const limits = [
      ...parseLimits(values.above, 'above', assets),
      ...parseLimits(values.below, 'below', assets),
    ];
    const every = integer(values.every, 'every', 10, 3600);
    const count =
      values.count === undefined
        ? Infinity
        : integer(values.count, 'count', 1, 100_000);
    const file = values.out ? await open(values.out, 'wx') : undefined;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const active = new Set<number>();
    const emit = async (data: unknown) => {
      const line = JSON.stringify(data) + '\n';
      process.stdout.write(line);
      if (file) await file.writeFile(line);
    };
    try {
      for (let i = 0; i < count && !controller.signal.aborted; i++) {
        const data = await current(assets);
        await emit({ type: 'prices', ...data });
        for (const [index, limit] of limits.entries()) {
          const row = data.tickers.find((t) => t.asset === limit.asset);
          if (!row) continue;
          const hit =
            limit.condition === 'above'
              ? row.price >= limit.value
              : row.price <= limit.value;
          if (hit && !active.has(index)) {
            active.add(index);
            await emit({
              type: 'alert',
              capturedAt: data.capturedAt,
              ...limit,
              price: row.price,
            });
          } else if (!hit) {
            active.delete(index);
          }
        }
        if (i + 1 < count) {
          try {
            await sleep(every * 1000, undefined, { signal: controller.signal });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      if (file) await file.close();
    }
    return;
  }

  if (command === 'serve') {
    const port = integer(values.port, 'port', 1, 65535);
    const seconds = integer(values.seconds, 'seconds', 1, 86400);
    const pending = new Map<string, Promise<unknown>>();
    const cache = new Map<string, { at: number; data: unknown }>();
    const allowed = [
      'assets',
      'from',
      'to',
      'amount',
      'sort',
      'limit',
      'min-volume',
      'interval',
    ];
    const server = createServer(async (req, res) => {
      const send = (status: number, data: unknown) => {
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(data));
      };
      if (req.method !== 'GET') {
        send(405, { error: 'Use GET' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const action = url.pathname.slice(1);
      if (!['current', 'movers', 'history', 'convert'].includes(action)) {
        send(404, { error: 'Not found' });
        return;
      }
      const options: Record<string, string> = {};
      for (const [key, value] of url.searchParams) {
        if (!allowed.includes(key)) {
          send(400, { error: 'Unknown parameter: ' + key });
          return;
        }
        options[key] = value;
      }
      const key = action + '?' + JSON.stringify(Object.entries(options).sort());
      try {
        // Validate input before contacting the exchange.
        validate(action, options);
      } catch (error) {
        send(400, { error: errorMessage(error) });
        return;
      }
      const cached = cache.get(key);
      if (cached && Date.now() - cached.at < 10_000) {
        send(200, cached.data);
        return;
      }
      let task = pending.get(key);
      if (!task) {
        if (pending.size >= 4) {
          send(429, { error: 'Too many concurrent requests' });
          return;
        }
        task = execute(action, options).then(({ data }) => {
          if (cache.size >= 200) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          cache.set(key, { at: Date.now(), data });
          return data;
        });
        pending.set(key, task);
      }
      try {
        send(200, await task);
      } catch (error) {
        send(502, { error: errorMessage(error) });
      } finally {
        pending.delete(key);
      }
    });
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        server.close();
        server.closeIdleConnections();
      };
      const timer = setTimeout(stop, seconds * 1000);
      server.once('error', (error) => {
        clearTimeout(timer);
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        reject(error);
      });
      server.listen(port, '127.0.0.1', () => {
        console.error(
          'Coinbase price server listening on http://127.0.0.1:' + port,
        );
      });
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      server.once('close', () => {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        resolve();
      });
    });
    return;
  }

  const result = await execute(command, values);
  const json = JSON.stringify(result.data, null, 2) + '\n';
  const output = values.format === 'csv' ? csv(result.rows) : json;
  if (values.out) {
    await writeFile(values.out, output, { flag: 'wx' });
    console.error('Saved ' + values.out);
  } else if (values.format === 'table') {
    const first = result.rows[0];
    console.table(first ? result.rows : []);
    if (!first) console.log('No results');
  } else {
    process.stdout.write(output);
  }
  if (result.missing?.length) {
    console.error('No Coinbase price for: ' + result.missing.join(', '));
    process.exitCode = 2;
  }
}

function validate(action: string, options: Options): void {
  if (action === 'current') parseAssets(options.assets);
  if (action === 'movers') {
    if (!['volume', 'gainers', 'losers'].includes(options.sort ?? 'volume')) {
      throw new Error('sort must be volume, gainers or losers');
    }
    integer(options.limit ?? '20', 'limit', 1, 200);
    positive(options['min-volume'] ?? '100000', 'min-volume', true);
  }
  if (action === 'history') {
    if (parseAssets(options.assets ?? 'BTC').length !== 1) {
      throw new Error('history needs one asset');
    }
    intervalOf(options.interval);
    integer(options.limit ?? '30', 'limit', 1, 100);
  }
  if (action === 'convert') {
    if (!options.from || !options.to)
      throw new Error('convert needs --from and --to');
    normaliseAsset(options.from);
    normaliseAsset(options.to);
    positive(options.amount ?? '1', 'amount', true);
  }
}

main()
  .catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  })
  .finally(() => {
    // Let pending output finish before closing SDK keep-alive connections.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100).unref();
    process.stdout.write('', () => {});
  });
