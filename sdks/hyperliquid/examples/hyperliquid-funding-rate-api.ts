import { writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClient,
  WebsocketClient,
  type FundingHistory,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    help: { type: 'boolean', short: 'h' },
    testnet: { type: 'boolean' },
    dex: { type: 'string' },
    coins: { type: 'string' },
    user: { type: 'string' },
    days: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    group: { type: 'string' },
    sort: { type: 'string' },
    sign: { type: 'string' },
    'min-volume': { type: 'string' },
    limit: { type: 'string' },
    side: { type: 'string' },
    value: { type: 'string' },
    hours: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    count: { type: 'string' },
    port: { type: 'string' },
    threshold: { type: 'string' },
  },
});

type Row = Record<string, string | number | boolean | null>;
const command = positionals[0] ?? 'help';
const testnet = Boolean(o.testnet);
const client = new RestClient({ testnet });

function help() {
  console.log(`Usage: node dist/hyperliquid-funding-rate-api.js <command> [options]

Commands:
  rates       Current funding rates across perpetual markets
  predicted   Predicted funding rates normalised to hourly values
  history     Settled funding history for one or more markets
  summary     Daily, weekly, monthly or whole-period funding summaries
  account     Funding payments for one or more public account addresses
  positions   Current positions and estimated funding payments
  estimate    Estimate funding for a long or short position
  watch       Stream live funding rates and account funding payments
  serve       Start a local funding dashboard and JSON API

Options:
  --coins BTC,ETH       Comma-separated perpetual markets
  --dex xyz             HIP-3 perpetual DEX
  --user 0x...          Public account address; comma-separated for account history
  --days 7              Lookback in days (default 7, maximum 365)
  --from 2026-12-01     Inclusive UTC start date or ISO timestamp
  --to 2026-12-07       Exclusive UTC end date, or exact ISO timestamp
  --group day|week|month|all
  --sort absolute|high|low|volume|interest
  --sign positive|negative|all
  --min-volume 1000000  Minimum 24-hour trading volume
  --limit 20            Maximum rows displayed in tables
  --side long|short     Position direction for estimate
  --value 1000          Position value for estimate
  --hours 24            Holding period for estimate
  --format table|json|csv
  --out funding.csv     New export file (.csv ends in CSV, otherwise JSON)
  --count 10            Number of market updates or snapshots
  --port 8787           Local dashboard port
  --threshold 0.005     Absolute hourly funding alert threshold, in percent
  --testnet             Use Hyperliquid Testnet`);
}

function numeric(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  integer = false,
): number {
  const n = raw === undefined ? fallback : Number(raw);
  if (
    (raw !== undefined && raw.trim() === '') ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      '--' +
        name +
        ' must be ' +
        (integer ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max +
        '.',
    );
  }
  return n;
}

function list(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const items = raw.split(',').map((s) => s.trim());
  if (items.some((s) => !s)) throw new Error('Empty item in list: ' + raw);
  return [...new Set(items)];
}

function choice(name: string, value: string, allowed: string[]): string {
  if (!allowed.includes(value))
    throw new Error(
      '--' + name + ' must be one of: ' + allowed.join(', ') + '.',
    );
  return value;
}

function date(name: string, raw: string): number {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const isTime =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(
      raw,
    );
  if (!isDay && !isTime)
    throw new Error(
      '--' +
        name +
        ' must be a YYYY-MM-DD date or an ISO timestamp with a time zone.',
    );
  const day = raw.slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00Z');
  const n = isDay ? midnight : Date.parse(raw);
  if (
    !Number.isFinite(midnight) ||
    !Number.isFinite(n) ||
    new Date(midnight).toISOString().slice(0, 10) !== day
  ) {
    throw new Error('Invalid date for --' + name + ': ' + raw);
  }
  return n;
}

function range() {
  const now = Date.now();
  if (o.days !== undefined && o.from !== undefined)
    throw new Error('Use either --days or --from, not both.');
  const endExclusive = o.to ? date('to', o.to) : now + 1;
  const days = numeric('days', o.days, 7, 1, 365, true);
  const start = o.from ? date('from', o.from) : endExclusive - days * DAY;
  const end = Math.min(endExclusive - 1, now);
  if (start > end)
    throw new Error(
      'The start of the date range must be before its end and cannot be in the future.',
    );
  if (end - start > 365 * DAY)
    throw new Error('Choose a date range of at most 365 days.');
  return { start, end };
}

function addresses(): string[] {
  const users = list(o.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS);
  if (!users.length)
    throw new Error(
      'Set --user or HYPERLIQUID_ACCOUNT_ADDRESS to a public account address.',
    );
  for (const user of users) {
    if (!/^0x[a-fA-F0-9]{40}$/.test(user))
      throw new Error('Invalid account address: ' + user);
  }
  if (users.length > 10) throw new Error('Use at most 10 account addresses.');
  return [...new Set(users.map((u) => u.toLowerCase()))];
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const iso = (n: number) => new Date(n).toISOString();

async function paginate<T extends { time: number }>(
  fetchPage: (startTime: number, endTime: number) => Promise<T[]>,
  key: (item: T) => string,
  start: number,
  end: number,
): Promise<T[]> {
  const found = new Map<string, T>();
  let cursor = start;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    if (cursor > end)
      return [...found.values()].sort((a, b) => a.time - b.time);
    if (pageNumber > 0) await sleep(150);
    const page = await fetchPage(cursor, end);
    if (!page.length)
      return [...found.values()].sort((a, b) => a.time - b.time);
    let last = cursor;
    for (const item of page) {
      if (item.time > last) last = item.time;
      if (item.time >= start && item.time <= end) found.set(key(item), item);
    }
    if (last >= end) break;
    if (last === cursor) {
      if (page.length >= 500)
        throw new Error(
          'Too many funding records share one timestamp. Narrow the date range.',
        );
      break;
    }
    if (page.length < 500) break;
    // Re-read the boundary timestamp so records sharing it are not lost.
    cursor = last;
    if (pageNumber === 99)
      throw new Error('Pagination limit reached. Narrow the date range.');
  }
  return [...found.values()].sort((a, b) => a.time - b.time);
}

type Market = {
  coin: string;
  fundingRate: number;
  fundingPercent: number;
  eightHourPercent: number;
  annualisedPercent: number;
  premiumPercent: number | null;
  markPrice: number;
  oraclePrice: number;
  basisPercent: number | null;
  openInterest: number;
  openInterestValue: number;
  volume24h: number;
};

async function checkDex(): Promise<{ dex?: string }> {
  if (!o.dex) return {};
  const dexes = await client.getPerpDexs();
  if (!dexes.some((d) => d?.name === o.dex)) {
    throw new Error(
      'Unknown perpetual DEX. Available DEXs: ' +
        dexes.flatMap((d) => (d ? [d.name] : [])).join(', '),
    );
  }
  return { dex: o.dex };
}

async function markets(): Promise<Market[]> {
  const [meta, contexts]: PerpMetaAndAssetContexts =
    await client.getPerpAssetContexts(await checkDex());
  return meta.universe.flatMap((asset, i): Market[] => {
    const c = contexts[i];
    if (!c || asset.isDelisted) return [];
    const rate = Number(c.funding);
    const mark = Number(c.markPx);
    const oracle = Number(c.oraclePx);
    return [
      {
        coin: asset.name,
        fundingRate: rate,
        fundingPercent: rate * 100,
        eightHourPercent: rate * 800,
        annualisedPercent: rate * 24 * 365 * 100,
        premiumPercent: c.premium === null ? null : Number(c.premium) * 100,
        markPrice: mark,
        oraclePrice: oracle,
        basisPercent: oracle ? ((mark - oracle) / oracle) * 100 : null,
        openInterest: Number(c.openInterest),
        openInterestValue: Number(c.openInterest) * mark,
        volume24h: Number(c.dayNtlVlm),
      },
    ];
  });
}

function resolveCoins(all: Market[], fallback: string | null): Market[] {
  const requested = list(o.coins);
  if (!requested.length && fallback === null) return all;
  const names = requested.length
    ? requested
    : [o.dex ? all[0]?.coin ?? '' : fallback ?? ''];
  if (names.length > 10)
    throw new Error('Use at most 10 markets for this command.');
  const selected = names.map((name) => {
    const full = o.dex && !name.includes(':') ? o.dex + ':' + name : name;
    const market = all.find((m) => m.coin === full);
    if (!market)
      throw new Error(
        'Unknown active perpetual market: ' +
          full +
          '. For a HIP-3 market, also set --dex.',
      );
    return market;
  });
  return [...new Map(selected.map((m) => [m.coin, m])).values()];
}

async function currentRates(): Promise<Market[]> {
  const all = await markets();
  const selected = resolveCoins(all, null);
  const sign = choice('sign', o.sign ?? 'all', ['all', 'positive', 'negative']);
  const minVolume = numeric(
    'min-volume',
    o['min-volume'],
    0,
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const sort = choice('sort', o.sort ?? 'absolute', [
    'absolute',
    'high',
    'low',
    'volume',
    'interest',
  ]);
  return selected
    .filter((m) => m.volume24h >= minVolume)
    .filter(
      (m) =>
        sign === 'all' ||
        (sign === 'positive' ? m.fundingRate > 0 : m.fundingRate < 0),
    )
    .sort((a, b) => {
      if (sort === 'high') return b.fundingRate - a.fundingRate;
      if (sort === 'low') return a.fundingRate - b.fundingRate;
      if (sort === 'volume') return b.volume24h - a.volume24h;
      if (sort === 'interest') return b.openInterestValue - a.openInterestValue;
      return Math.abs(b.fundingRate) - Math.abs(a.fundingRate);
    });
}

async function predicted(): Promise<Row[]> {
  const all = await markets();
  const names = new Set(resolveCoins(all, 'BTC').map((m) => m.coin));
  const data = await client.getPredictedFundingRates();
  return data.flatMap(([coin, venues]) => {
    if (!names.has(coin)) return [];
    return venues.map(([venue, quote]): Row => {
      const interval =
        quote?.fundingIntervalHours ?? (venue === 'HlPerp' ? 1 : null);
      const rate = quote ? Number(quote.fundingRate) : null;
      return {
        coin,
        venue,
        fundingPercent: rate === null ? null : rate * 100,
        intervalHours: interval,
        hourlyPercent:
          rate !== null && interval ? (rate * 100) / interval : null,
        nextFunding: quote ? iso(quote.nextFundingTime) : null,
      };
    });
  });
}

async function history(): Promise<FundingHistory[]> {
  const selected = resolveCoins(await markets(), 'BTC');
  const { start, end } = range();
  const result: FundingHistory[] = [];
  for (const m of selected) {
    result.push(
      ...(await paginate(
        (startTime, endTime) =>
          client.getFundingHistory({ coin: m.coin, startTime, endTime }),
        (r) => r.coin + ':' + r.time,
        start,
        end,
      )),
    );
  }
  return result.sort((a, b) => a.time - b.time || a.coin.localeCompare(b.coin));
}

function period(time: number, group: string): string {
  const d = new Date(time);
  if (group === 'all') return 'all';
  if (group === 'month') return d.toISOString().slice(0, 7);
  if (group === 'week')
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function summary(): Promise<Row[]> {
  const group = choice('group', o.group ?? 'all', [
    'day',
    'week',
    'month',
    'all',
  ]);
  const groups = new Map<string, FundingHistory[]>();
  for (const r of await history()) {
    const key = r.coin + '|' + period(r.time, group);
    const rows = groups.get(key) ?? [];
    rows.push(r);
    groups.set(key, rows);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rows]) => {
      const [coin, p] = key.split('|');
      const rates = rows.map((r) => Number(r.fundingRate) * 100);
      const total = sum(rates);
      const average = total / rates.length;
      let gaps = 0;
      for (let i = 1; i < rows.length; i++) {
        if (Math.round((rows[i].time - rows[i - 1].time) / HOUR) > 1) gaps++;
      }
      return {
        coin,
        period: p,
        settlements: rates.length,
        cumulativePercent: total,
        averageHourlyPercent: average,
        medianHourlyPercent: median(rates),
        minimumHourlyPercent: Math.min(...rates),
        maximumHourlyPercent: Math.max(...rates),
        positive: rates.filter((r) => r > 0).length,
        negative: rates.filter((r) => r < 0).length,
        zero: rates.filter((r) => r === 0).length,
        internalGaps: gaps,
      };
    });
}

async function account() {
  const users = addresses();
  const { start, end } = range();
  const group = choice('group', o.group ?? 'all', [
    'day',
    'week',
    'month',
    'all',
  ]);
  const coins = new Set(
    list(o.coins).map((c) => (o.dex && !c.includes(':') ? o.dex + ':' + c : c)),
  );
  const payments: {
    user: string;
    time: string;
    coin: string;
    size: number;
    fundingPercent: number;
    payment: number;
    hash: string;
  }[] = [];
  for (const user of users) {
    const rows = await paginate(
      (startTime, endTime) =>
        client.getUserFundingHistory({ user, startTime, endTime }),
      (r) => r.time + ':' + r.delta.coin,
      start,
      end,
    );
    for (const r of rows) {
      const coin = r.delta.coin;
      if (coins.size && !coins.has(coin)) continue;
      if (o.dex && !coin.startsWith(o.dex + ':')) continue;
      payments.push({
        user,
        time: iso(r.time),
        coin,
        size: Number(r.delta.szi),
        fundingPercent: Number(r.delta.fundingRate) * 100,
        payment: Number(r.delta.usdc),
        hash: r.hash,
      });
    }
  }
  payments.sort((a, b) => a.time.localeCompare(b.time));
  const grouped = new Map<
    string,
    {
      user: string;
      coin: string;
      period: string;
      settlements: number;
      received: number;
      paid: number;
      net: number;
    }
  >();
  for (const p of payments) {
    const per = period(Date.parse(p.time), group);
    const key = [p.user, p.coin, per].join('|');
    const row = grouped.get(key) ?? {
      user: p.user,
      coin: p.coin,
      period: per,
      settlements: 0,
      received: 0,
      paid: 0,
      net: 0,
    };
    row.settlements++;
    if (p.payment >= 0) row.received += p.payment;
    else row.paid -= p.payment;
    row.net += p.payment;
    grouped.set(key, row);
  }
  return {
    received: sum(payments.filter((p) => p.payment > 0).map((p) => p.payment)),
    paid: -sum(payments.filter((p) => p.payment < 0).map((p) => p.payment)),
    net: sum(payments.map((p) => p.payment)),
    summary: [...grouped.values()],
    payments,
  };
}

async function positions(): Promise<Row[]> {
  const users = addresses();
  const hours = numeric('hours', o.hours, 24, 1, 8760, true);
  const dex = await checkDex();
  const all = await markets();
  const selected = o.coins
    ? new Set(resolveCoins(all, null).map((m) => m.coin))
    : null;
  const byCoin = new Map(all.map((m) => [m.coin, m]));
  const result: Row[] = [];
  for (const user of users) {
    const state = await client.getPerpAccountSummary({ user, ...dex });
    for (const { position: p } of state.assetPositions) {
      if (selected && !selected.has(p.coin)) continue;
      const size = Number(p.szi);
      if (!size) continue;
      const m = byCoin.get(p.coin);
      const hourly = m ? -size * m.oraclePrice * m.fundingRate : null;
      result.push({
        user,
        coin: p.coin,
        side: size > 0 ? 'long' : 'short',
        size: Math.abs(size),
        fundingPercent: m ? m.fundingPercent : null,
        estimatedNextPayment: hourly,
        estimatedHours: hours,
        estimatedTotal: hourly === null ? null : hourly * hours,
        cumulativeFundingSinceOpen: Number(p.cumFunding.sinceOpen),
        cumulativeFundingAllTime: Number(p.cumFunding.allTime),
      });
    }
  }
  return result;
}

async function estimate(): Promise<Row[]> {
  const side = choice('side', o.side ?? 'long', ['long', 'short']);
  const value = numeric('value', o.value, 1000, Number.EPSILON, 1e12);
  const hours = numeric('hours', o.hours, 24, 1, 8760, true);
  const selected = resolveCoins(await markets(), 'BTC');
  const past = await history();
  const direction = side === 'long' ? -1 : 1;
  return selected.map((m) => {
    const rows = past.filter((r) => r.coin === m.coin);
    const average = rows.length
      ? sum(rows.map((r) => Number(r.fundingRate))) / rows.length
      : null;
    const current = direction * value * m.fundingRate;
    return {
      coin: m.coin,
      side,
      positionValue: value,
      hours,
      currentHourlyPercent: m.fundingPercent,
      estimatedNextPayment: current,
      estimatedAtCurrentRate: current * hours,
      historicalSettlements: rows.length,
      historicalAverageHourlyPercent: average === null ? null : average * 100,
      estimatedAtHistoricalAverage:
        average === null ? null : direction * value * average * hours,
    };
  });
}

function csv(rows: object[]): string {
  const records = rows as Row[];
  if (!records.length) return '';
  const columns = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const cell = (v: Row[string] | undefined) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.join(','),
      ...records.map((r) => columns.map((c) => cell(r[c])).join(',')),
    ].join('\n') + '\n'
  );
}

function historyRows(rows: FundingHistory[]): Row[] {
  return rows.map((r) => ({
    time: iso(r.time),
    coin: r.coin,
    fundingPercent: Number(r.fundingRate) * 100,
    premiumPercent: Number(r.premium) * 100,
  }));
}

function print(data: unknown, rows: object[]) {
  const format = choice('format', o.format ?? 'table', [
    'table',
    'json',
    'csv',
  ]);
  if (o.out) {
    const content = o.out.toLowerCase().endsWith('.csv')
      ? csv(rows)
      : JSON.stringify(data, null, 2) + '\n';
    writeFileSync(o.out, content, { flag: 'wx' });
    console.log('Saved ' + rows.length + ' rows to ' + o.out);
    return;
  }
  if (format === 'json') console.log(JSON.stringify(data, null, 2));
  else if (format === 'csv') process.stdout.write(csv(rows));
  else {
    const limit = numeric('limit', o.limit, 20, 1, 10000, true);
    if (rows.length && ['history', 'account'].includes(command))
      console.table(rows.slice(-limit));
    else console.table(rows.slice(0, limit));
  }
}

async function watch() {
  const selected = resolveCoins(await markets(), 'BTC');
  const names = new Set(selected.map((m) => m.coin));
  const count = numeric('count', o.count, 10, 1, 10000, true);
  const threshold = numeric('threshold', o.threshold, 0.005, 0, 100);
  const user =
    o.user || process.env.HYPERLIQUID_ACCOUNT_ADDRESS ? addresses() : [];
  if (user.length > 1) throw new Error('Watch one account at a time.');
  if (o.out) writeFileSync(o.out, '', { flag: 'wx' });
  const ws = new WebsocketClient({ testnet });
  let received = 0;
  const seen = new Set<string>();
  const record = (data: object) => {
    const line = JSON.stringify({ receivedAt: iso(Date.now()), ...data });
    console.log(line);
    if (o.out) appendFileSync(o.out, line + '\n');
  };
  await new Promise<void>((resolve, reject) => {
    let stopped = false;
    const finish = (error?: unknown) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      ws.closeAll();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      if (error) reject(error);
      else resolve();
    };
    const stop = () => finish();
    const timer = setTimeout(
      () => {
        if (!received)
          finish(
            new Error('No Hyperliquid WebSocket market updates received.'),
          );
        else finish();
      },
      Math.max(60_000, count * 1000),
    );
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    ws.on('exception', (error) =>
      console.error(
        'WebSocket error:',
        error instanceof Error ? error.message : error,
      ),
    );
    ws.on('message', (event) => {
      if (stopped) return;
      try {
        if (event.channel === 'userFundings') {
          for (const f of event.data.fundings) {
            if (o.coins && !names.has(f.coin)) continue;
            const key = f.time + ':' + f.coin;
            if (seen.has(key)) continue;
            seen.add(key);
            record({
              type: 'payment',
              snapshot: Boolean(event.data.isSnapshot),
              time: iso(f.time),
              coin: f.coin,
              payment: Number(f.usdc),
              fundingPercent: Number(f.fundingRate) * 100,
            });
          }
          return;
        }
        if (event.channel !== 'activeAssetCtx' || !names.has(event.data.coin))
          return;
        const c = event.data.ctx;
        if (!('funding' in c)) return;
        const fundingPercent = Number(c.funding) * 100;
        received++;
        record({
          type: 'funding',
          coin: event.data.coin,
          fundingPercent,
          annualisedPercent: fundingPercent * 24 * 365,
          markPrice: Number(c.markPx),
          openInterest: Number(c.openInterest),
          thresholdExceeded: Math.abs(fundingPercent) >= threshold,
        });
        if (received >= count) finish();
      } catch (error) {
        finish(error);
      }
    });
    const subscriptions = selected.map((m) =>
      ws.subscribe({ type: 'activeAssetCtx', coin: m.coin }),
    );
    if (user[0])
      subscriptions.push(ws.subscribe({ type: 'userFundings', user: user[0] }));
    Promise.all(subscriptions).catch(finish);
  });
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid funding rates</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
input{padding:.5rem;margin-bottom:1rem;width:min(100%,24rem)}
table{border-collapse:collapse;width:100%}
th,td{padding:.5rem;border-bottom:1px solid #ddd;text-align:right}
th:first-child,td:first-child{text-align:left}
button{background:none;border:0;padding:0;color:#0645ad;cursor:pointer;font:inherit}
pre{white-space:pre-wrap}
</style>
</head>
<body>
<h1>Hyperliquid funding rates</h1>
<p id="status">Loading...</p>
<input id="search" placeholder="Search markets" aria-label="Search markets">
<table><thead><tr><th>Market</th><th>Hourly %</th><th>8-hour %</th><th>Annualised %</th><th>Open interest value</th><th>24-hour volume</th></tr></thead><tbody id="rows"></tbody></table>
<h2 id="detail-title"></h2>
<pre id="detail"></pre>
<script>
let markets=[];
const fmt=n=>Number(n).toLocaleString('en-GB',{maximumFractionDigits:6});
async function detail(coin){
 document.getElementById('detail-title').textContent=coin+' funding history';
 const target=document.getElementById('detail');
 target.textContent='Loading...';
 try{
  const r=await fetch('/api/history?'+new URLSearchParams({coin}));
  const data=await r.json();
  if(!r.ok)throw new Error(data.error);
  target.textContent=data.slice(-24).map(x=>x.time+'  '+fmt(x.fundingPercent)+'%').join('\n');
 }catch(e){target.textContent=e.message;}
}
function render(){
 const q=document.getElementById('search').value.toLowerCase();
 const body=document.getElementById('rows');
 body.replaceChildren();
 for(const m of markets.filter(m=>m.coin.toLowerCase().includes(q))){
  const tr=document.createElement('tr');
  const first=document.createElement('td');
  const b=document.createElement('button');
  b.textContent=m.coin;b.onclick=()=>detail(m.coin);first.append(b);tr.append(first);
  for(const v of [m.fundingPercent,m.eightHourPercent,m.annualisedPercent,m.openInterestValue,m.volume24h]){
   const td=document.createElement('td');td.textContent=fmt(v);tr.append(td);
  }
  body.append(tr);
 }
}
async function load(){
 try{
  const r=await fetch('/api/rates');const data=await r.json();
  if(!r.ok)throw new Error(data.error);
  markets=data.markets;render();
  document.getElementById('status').textContent='Updated '+data.updatedAt;
 }catch(e){document.getElementById('status').textContent=e.message;}
}
document.getElementById('search').oninput=render;
load();setInterval(load,30000);
</script>
</body></html>`;

async function serve() {
  const port = numeric('port', o.port, 8787, 1024, 65535, true);
  const initial = await currentRates();
  let cache = { at: Date.now(), data: initial };
  let pending: Promise<void> | null = null;
  const historyCache = new Map<string, { at: number; data: Row[] }>();
  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method !== 'GET')
        return json(405, { error: 'Method not allowed' });
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(dashboard);
        return;
      }
      if (url.pathname === '/api/rates') {
        if (Date.now() - cache.at > 15000) {
          pending ??= currentRates()
            .then((data) => {
              cache = { at: Date.now(), data };
            })
            .finally(() => {
              pending = null;
            });
          await pending;
        }
        return json(200, { updatedAt: iso(cache.at), markets: cache.data });
      }
      if (url.pathname === '/api/history') {
        const coin = url.searchParams.get('coin') ?? '';
        if (!cache.data.some((m) => m.coin === coin))
          return json(404, { error: 'Unknown market' });
        const cached = historyCache.get(coin);
        if (cached && Date.now() - cached.at < 60000)
          return json(200, cached.data);
        const now = Date.now();
        const data = historyRows(
          await client.getFundingHistory({
            coin,
            startTime: now - DAY,
            endTime: now,
          }),
        );
        historyCache.set(coin, { at: now, data });
        return json(200, data);
      }
      return json(404, { error: 'Not found' });
    } catch (error) {
      return json(502, {
        error: error instanceof Error ? error.message : 'Request failed',
      });
    }
  });
  server.listen(port, '127.0.0.1', () =>
    console.log('Funding dashboard: http://127.0.0.1:' + port),
  );
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

async function main() {
  if (o.help || command === 'help') return help();
  if (positionals.length > 1)
    throw new Error('Unexpected argument: ' + positionals[1]);
  switch (command) {
    case 'rates': {
      const rows = await currentRates();
      return print(rows, rows);
    }
    case 'predicted': {
      const rows = await predicted();
      return print(rows, rows);
    }
    case 'history': {
      const rows = historyRows(await history());
      return print(rows, rows);
    }
    case 'summary': {
      const rows = await summary();
      return print(rows, rows);
    }
    case 'account': {
      const data = await account();
      if (!o.out && (!o.format || o.format === 'table')) {
        console.table(data.summary);
        console.log({
          received: data.received,
          paid: data.paid,
          net: data.net,
          settlements: data.payments.length,
        });
        return;
      }
      return print(data, data.payments);
    }
    case 'positions': {
      const rows = await positions();
      return print(rows, rows);
    }
    case 'estimate': {
      const rows = await estimate();
      return print(rows, rows);
    }
    case 'watch':
      return watch();
    case 'serve':
      return serve();
    default:
      throw new Error('Unknown command: ' + command + '. Use --help.');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
