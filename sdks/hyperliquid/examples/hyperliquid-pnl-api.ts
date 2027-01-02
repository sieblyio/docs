import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type PortfolioEntry,
  type UserFill,
  type UserFunding,
} from '@siebly/hyperliquid-api';

const DAY = 86_400_000;

type Group = {
  account: string;
  group: string;
  collateral: string;
  fills: number;
  closedPnl: number;
  funding: number;
  closedPnlAndFunding: number;
};

type MarketReport = {
  account: string;
  coin: string;
  dex: string;
  collateral: string;
  fills: number;
  tradedValue: number;
  closedPnl: number;
  funding: number;
  closedPnlAndFunding: number;
  currentSize: number;
  currentUnrealisedPnl: number;
};

type PortfolioReport = {
  period: PortfolioEntry[0];
  from: string | null;
  to: string | null;
  startAccountValue: number | null;
  endAccountValue: number | null;
  pnlChange: number | null;
  largestPnlDecline: number | null;
  tradedVolume: number;
};

interface AccountReport {
  account: string;
  role: string;
  warnings: string[];
  totals: Group[];
  markets: MarketReport[];
  daily: Group[];
  monthly: Group[];
  portfolio: PortfolioReport[];
}

interface Report {
  from: string;
  to: string;
  generatedAt: string;
  dex: string;
  accounts: AccountReport[];
}

function numeric(value: string | number): number {
  const n = Number(value);
  if (value === '' || !Number.isFinite(n))
    throw new Error('Hyperliquid returned an invalid number');
  return n;
}

function clean(value: number): number {
  return Number(value.toFixed(8));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseTime(value: string, name: string): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const iso =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(
      value,
    );
  const time = Date.parse(value);
  if ((!dateOnly && !iso) || !Number.isFinite(time))
    throw new Error(
      name + ' must be a UTC date or an ISO timestamp with a time zone',
    );
  if (dateOnly && new Date(time).toISOString().slice(0, 10) !== value)
    throw new Error(name + ' is not a valid date');
  return time;
}

async function paginate<T extends { time: number }>(
  load: (start: number, end: number) => Promise<T[]>,
  key: (item: T) => string,
  pageSize: number,
  start: number,
  end: number,
  maxPages: number,
  label: string,
  warnings: string[],
): Promise<T[]> {
  const found = new Map<string, T>();
  let cursor = start;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    if (pageNumber > 0) await sleep(250);
    const page = await load(cursor, end - 1);
    for (const item of page) {
      if (item.time >= start && item.time < end) found.set(key(item), item);
    }
    if (page.length < pageSize)
      return [...found.values()].sort((a, b) => a.time - b.time);
    const last = Math.max(...page.map((item) => item.time));
    if (last <= cursor) {
      warnings.push(label + ': too many records share one timestamp');
      return [...found.values()].sort((a, b) => a.time - b.time);
    }
    cursor = last;
  }
  warnings.push(label + ': pagination limit reached; shorten the time range');
  return [...found.values()].sort((a, b) => a.time - b.time);
}

type MarketKind = { kind: 'perpetual'; dex: string } | { kind: 'other' };

function classify(fillCoin: string): MarketKind {
  const colon = fillCoin.indexOf(':');
  if (colon > 0) return { kind: 'perpetual', dex: fillCoin.slice(0, colon) };
  if (
    fillCoin.startsWith('@') ||
    fillCoin.startsWith('#') ||
    fillCoin.includes('/')
  )
    return { kind: 'other' };
  return { kind: 'perpetual', dex: 'native' };
}

function portfolioReport(entries: PortfolioEntry[]): PortfolioReport[] {
  return entries.map(([period, data]) => {
    const values = data.accountValueHistory;
    const pnl = [...data.pnlHistory].sort((a, b) => a[0] - b[0]);
    const first = pnl[0];
    const last = pnl[pnl.length - 1];
    let peak = -Infinity;
    let decline = 0;
    for (const [, value] of pnl) {
      const n = numeric(value);
      peak = Math.max(peak, n);
      decline = Math.max(decline, peak - n);
    }
    const accounts = [...values].sort((a, b) => a[0] - b[0]);
    const firstAccount = accounts[0];
    const lastAccount = accounts[accounts.length - 1];
    return {
      period,
      from: first ? new Date(first[0]).toISOString() : null,
      to: last ? new Date(last[0]).toISOString() : null,
      startAccountValue: firstAccount ? numeric(firstAccount[1]) : null,
      endAccountValue: lastAccount ? numeric(lastAccount[1]) : null,
      pnlChange:
        first && last ? clean(numeric(last[1]) - numeric(first[1])) : null,
      largestPnlDecline: pnl.length ? clean(decline) : null,
      tradedVolume: numeric(data.vlm),
    };
  });
}

interface Options {
  start: number;
  end: number;
  dex: string;
  coins: Set<string>;
}

async function collect(
  client: RestClient,
  user: string,
  options: Options,
  metadata: {
    collaterals: Map<string, string>;
  },
): Promise<AccountReport> {
  const role = await client.getUserRole({ user });
  if (role.role === 'agent')
    throw new Error(
      user +
        ' is an API wallet. Use its main account address ' +
        role.data.user,
    );
  const warnings: string[] = [];
  if (role.role === 'missing')
    warnings.push('Hyperliquid has no account record for this address');

  const fills = await paginate<UserFill>(
    (startTime, endTime) =>
      client.getUserFillsByTime({
        user,
        startTime,
        endTime,
        aggregateByTime: false,
      }),
    (f) => [f.coin, f.time, f.tid, f.oid].join('|'),
    2000,
    options.start,
    options.end,
    10,
    'Fills',
    warnings,
  );
  const funding = await paginate<UserFunding>(
    (startTime, endTime) =>
      client.getUserFundingHistory({ user, startTime, endTime }),
    (f) => [f.time, f.delta.coin, f.hash].join('|'),
    500,
    options.start,
    options.end,
    30,
    'Funding',
    warnings,
  );
  const portfolio = await client.getPortfolio({ user });

  const selected = (coin: string): string | null => {
    const kind = classify(coin);
    if (kind.kind !== 'perpetual') return null;
    if (options.dex !== 'all' && options.dex !== kind.dex) return null;
    if (options.coins.size && !options.coins.has(coin)) return null;
    return kind.dex;
  };
  const collateralFor = (dex: string): string =>
    metadata.collaterals.get(dex) ?? 'unknown (' + dex + ')';

  const markets = new Map<string, MarketReport>();
  const groups = {
    totals: new Map<string, Group>(),
    daily: new Map<string, Group>(),
    monthly: new Map<string, Group>(),
  };

  function market(coin: string, dex: string): MarketReport {
    let row = markets.get(coin);
    if (!row) {
      row = {
        account: user,
        coin,
        dex,
        collateral: collateralFor(dex),
        fills: 0,
        tradedValue: 0,
        closedPnl: 0,
        funding: 0,
        closedPnlAndFunding: 0,
        currentSize: 0,
        currentUnrealisedPnl: 0,
      };
      markets.set(coin, row);
    }
    return row;
  }

  function addGroup(
    map: Map<string, Group>,
    name: string,
    collateral: string,
    fillsCount: number,
    closed: number,
    paid: number,
  ): void {
    const key = name + '|' + collateral;
    let row = map.get(key);
    if (!row) {
      row = {
        account: user,
        group: name,
        collateral,
        fills: 0,
        closedPnl: 0,
        funding: 0,
        closedPnlAndFunding: 0,
      };
      map.set(key, row);
    }
    row.fills += fillsCount;
    row.closedPnl = clean(row.closedPnl + closed);
    row.funding = clean(row.funding + paid);
    row.closedPnlAndFunding = clean(row.closedPnl + row.funding);
  }

  function add(
    coin: string,
    time: number,
    count: number,
    traded: number,
    closed: number,
    paid: number,
  ): void {
    const dex = selected(coin);
    if (dex === null) return;
    const row = market(coin, dex);
    row.fills += count;
    row.tradedValue = clean(row.tradedValue + traded);
    row.closedPnl = clean(row.closedPnl + closed);
    row.funding = clean(row.funding + paid);
    row.closedPnlAndFunding = clean(row.closedPnl + row.funding);
    const day = new Date(time).toISOString().slice(0, 10);
    addGroup(
      groups.totals,
      'selected period',
      row.collateral,
      count,
      closed,
      paid,
    );
    addGroup(groups.daily, day, row.collateral, count, closed, paid);
    addGroup(
      groups.monthly,
      day.slice(0, 7),
      row.collateral,
      count,
      closed,
      paid,
    );
  }

  for (const f of fills)
    add(
      f.coin,
      f.time,
      1,
      numeric(f.px) * numeric(f.sz),
      numeric(f.closedPnl),
      0,
    );
  for (const f of funding)
    add(f.delta.coin, f.time, 0, 0, 0, numeric(f.delta.usdc));

  const dexes =
    options.dex === 'all' ? [...metadata.collaterals.keys()] : [options.dex];
  // Read current positions separately; they are not part of the historical totals.
  for (let i = 0; i < dexes.length; i += 4) {
    await Promise.all(
      dexes.slice(i, i + 4).map(async (dex) => {
        try {
          const summary = await client.getPerpAccountSummary(
            dex === 'native' ? { user } : { user, dex },
          );
          for (const { position } of summary.assetPositions) {
            if (selected(position.coin) === null) continue;
            const row = market(position.coin, dex);
            row.currentSize = numeric(position.szi);
            row.currentUnrealisedPnl = numeric(position.unrealizedPnl);
          }
        } catch (error) {
          warnings.push('Current positions on ' + dex + ': ' + message(error));
        }
      }),
    );
  }

  const sorted = (map: Map<string, Group>) =>
    [...map.values()].sort(
      (a, b) =>
        a.group.localeCompare(b.group) ||
        a.collateral.localeCompare(b.collateral),
    );
  return {
    account: user,
    role: role.role,
    warnings,
    totals: sorted(groups.totals),
    markets: [...markets.values()].sort(
      (a, b) =>
        Math.abs(b.closedPnlAndFunding) - Math.abs(a.closedPnlAndFunding) ||
        a.coin.localeCompare(b.coin),
    ),
    daily: sorted(groups.daily),
    monthly: sorted(groups.monthly),
    portfolio: portfolioReport(portfolio),
  };
}

const VIEWS = ['summary', 'markets', 'daily', 'monthly', 'portfolio'] as const;
type View = (typeof VIEWS)[number];

function isView(value: string): value is View {
  return VIEWS.some((v) => v === value);
}

type CsvValue = string | number | boolean | null;

function csvCell(value: CsvValue): string {
  let text = value === null ? '' : String(value);
  if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function csv(
  rows: Array<Record<string, CsvValue>>,
  emptyHeader: string,
): string {
  const first = rows[0];
  if (!first) return emptyHeader + '\n';
  const columns = Object.keys(first);
  return (
    [
      columns.join(','),
      ...rows.map((row) =>
        columns.map((c) => csvCell(row[c] ?? null)).join(','),
      ),
    ].join('\n') + '\n'
  );
}

function viewCsv(report: Report, view: View): string {
  switch (view) {
    case 'summary':
      return csv(
        report.accounts.flatMap((a) => a.totals),
        'account,group,collateral,fills,closedPnl,funding,closedPnlAndFunding',
      );
    case 'daily':
      return csv(
        report.accounts.flatMap((a) => a.daily),
        'account,group,collateral,fills,closedPnl,funding,closedPnlAndFunding',
      );
    case 'monthly':
      return csv(
        report.accounts.flatMap((a) => a.monthly),
        'account,group,collateral,fills,closedPnl,funding,closedPnlAndFunding',
      );
    case 'markets':
      return csv(
        report.accounts.flatMap((a) => a.markets),
        'account,coin,dex,collateral,fills,tradedValue,closedPnl,funding,closedPnlAndFunding,currentSize,currentUnrealisedPnl',
      );
    case 'portfolio':
      return csv(
        report.accounts.flatMap((a) =>
          a.portfolio.map((p) => ({ account: a.account, ...p })),
        ),
        'account,period,from,to,startAccountValue,endAccountValue,pnlChange,largestPnlDecline,tradedVolume',
      );
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function htmlTable(rows: Array<Record<string, CsvValue>>): string {
  const first = rows[0];
  if (!first) return '<p>No records in this period.</p>';
  const columns = Object.keys(first).filter((c) => c !== 'account');
  return (
    '<div class="scroll"><table><thead><tr>' +
    columns.map((c) => '<th>' + escapeHtml(c) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          columns
            .map((c) => {
              const value = row[c];
              return (
                '<td>' +
                escapeHtml(
                  typeof value === 'number'
                    ? value.toLocaleString('en-GB', {
                        maximumFractionDigits: 4,
                      })
                    : value,
                ) +
                '</td>'
              );
            })
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}

function chart(account: AccountReport): string {
  let html = '';
  const tokens = [...new Set(account.daily.map((d) => d.collateral))];
  for (const token of tokens) {
    let cumulative = 0;
    const series = account.daily
      .filter((d) => d.collateral === token)
      .map((d) => {
        cumulative += d.closedPnlAndFunding;
        return { day: d.group, value: cumulative };
      });
    const values = [0, ...series.map((s) => s.value)];
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const y = (v: number) => 190 - ((v - min) / range) * 170;
    const points = series
      .map(
        (s, i) =>
          (20 + (i * 760) / Math.max(1, series.length - 1)).toFixed(1) +
          ',' +
          y(s.value).toFixed(1),
      )
      .join(' ');
    html +=
      '<h3>Cumulative closed PnL and funding (' +
      escapeHtml(token) +
      ')</h3><svg viewBox="0 0 800 210" role="img" aria-label="Cumulative PnL chart" style="width:100%;max-width:800px">' +
      '<line x1="20" x2="780" y1="' +
      y(0) +
      '" y2="' +
      y(0) +
      '" stroke="#aaa"/><polyline fill="none" stroke="#1261a0" stroke-width="2" points="' +
      points +
      '"/></svg>';
  }
  return html;
}

function dashboard(report: Report): string {
  let body =
    '<h1>Hyperliquid PnL</h1><p>' +
    escapeHtml(report.from) +
    ' to ' +
    escapeHtml(report.to) +
    ' (end excluded)</p>';
  for (const a of report.accounts) {
    body += '<h2>' + escapeHtml(a.account) + '</h2>';
    for (const warning of a.warnings)
      body += '<p><strong>' + escapeHtml(warning) + '</strong></p>';
    body +=
      htmlTable(a.totals) +
      chart(a) +
      '<h3>Markets</h3>' +
      htmlTable(a.markets) +
      '<h3>Daily PnL</h3>' +
      htmlTable(a.daily) +
      '<h3>Monthly PnL</h3>' +
      htmlTable(a.monthly) +
      '<h3>Portfolio history reported by Hyperliquid</h3>' +
      htmlTable(a.portfolio);
  }
  body +=
    '<p>' +
    VIEWS.map((v) => '<a href="/export/' + v + '.csv">' + v + ' CSV</a>').join(
      ' · ',
    ) +
    '</p>';
  return (
    '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Hyperliquid PnL</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}.scroll{overflow:auto}</style>' +
    body +
    '</html>'
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      dex: { type: 'string', default: 'native' },
      coins: { type: 'string', default: '' },
      subaccounts: { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      out: { type: 'string' },
      format: { type: 'string', default: 'table' },
      port: { type: 'string', default: '3000' },
    },
  });
  const command = positionals[0] ?? 'summary';
  if (command !== 'serve' && !isView(command))
    throw new Error('Use summary, markets, daily, monthly, portfolio or serve');
  if (!['table', 'json'].includes(values.format))
    throw new Error('--format must be table or json');

  const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim();
  if (!user || !/^0x[0-9a-fA-F]{40}$/.test(user))
    throw new Error('Set HYPERLIQUID_ACCOUNT_ADDRESS to a 0x account address');

  const now = Date.now();
  const end = values.end ? parseTime(values.end, '--end') : now;
  if (values.days !== undefined && values.start !== undefined)
    throw new Error('Pass either --days or --start');
  const days = Number(values.days ?? '30');
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new Error('--days must be an integer from 1 to 365');
  const start = values.start
    ? parseTime(values.start, '--start')
    : end - days * DAY;
  if (start >= end || end > now)
    throw new Error(
      'The start must precede the end, and the end cannot be in the future',
    );
  if (end - start > 365 * DAY)
    throw new Error('Select a time range of at most 365 days');

  const client = new RestClient({ testnet: values.testnet });
  const [dexes, spot] = await Promise.all([
    client.getPerpDexs(),
    client.getSpotMetadata(),
  ]);
  const dexNames = [
    'native',
    ...dexes.flatMap((d) => (d && d.name ? [d.name] : [])),
  ];
  if (values.dex !== 'all' && !dexNames.includes(values.dex))
    throw new Error(
      'Unknown --dex ' + values.dex + '. Use all, ' + dexNames.join(', '),
    );
  const wantedDexes = values.dex === 'all' ? dexNames : [values.dex];
  const collaterals = new Map<string, string>();
  for (let i = 0; i < wantedDexes.length; i += 4) {
    await Promise.all(
      wantedDexes.slice(i, i + 4).map(async (dex) => {
        const meta = await client.getPerpMetadata(
          dex === 'native' ? {} : { dex },
        );
        const token = spot.tokens.find((t) => t.index === meta.collateralToken);
        collaterals.set(dex, token?.name ?? 'token ' + meta.collateralToken);
      }),
    );
  }
  const users = [user.toLowerCase()];
  if (values.subaccounts) {
    const subs = await client.getSubAccounts({ user });
    for (const sub of subs ?? []) {
      const address = sub.subAccountUser.toLowerCase();
      if (!users.includes(address)) users.push(address);
    }
  }
  const options: Options = {
    start,
    end,
    dex: values.dex,
    coins: new Set(
      values.coins
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  };

  async function build(): Promise<Report> {
    const accounts: AccountReport[] = [];
    for (const account of users)
      accounts.push(await collect(client, account, options, { collaterals }));
    return {
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      generatedAt: new Date().toISOString(),
      dex: values.dex,
      accounts,
    };
  }

  if (command === 'serve') {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('Invalid --port');
    let cached: { at: number; report: Promise<Report> } | undefined;
    const get = () => {
      if (!cached || Date.now() - cached.at > 60_000) {
        const report = build();
        cached = { at: Date.now(), report };
        report.catch(() => {
          if (cached?.report === report) cached = undefined;
        });
      }
      return cached.report;
    };
    await get();
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== 'GET') {
          res.writeHead(405).end('Method not allowed');
          return;
        }
        const host = req.headers.host;
        if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
          res.writeHead(403).end('Forbidden');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
        if (url.pathname === '/') {
          const report = await get();
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(dashboard(report));
        } else if (url.pathname === '/api/pnl') {
          const report = await get();
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(report));
        } else {
          const view = /^\/export\/([a-z]+)\.csv$/.exec(url.pathname)?.[1];
          if (!view || !isView(view)) {
            res.writeHead(404).end('Not found');
            return;
          }
          const report = await get();
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition':
              'attachment; filename="hyperliquid-pnl-' + view + '.csv"',
          });
          res.end(viewCsv(report, view));
        }
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(message(error));
      }
    });
    server.listen(port, '127.0.0.1', () =>
      console.log('Hyperliquid PnL dashboard: http://127.0.0.1:' + port),
    );
    return;
  }

  if (!isView(command)) throw new Error('Unknown command');
  const report = await build();
  if (values.out) {
    const out = resolve(values.out);
    if (!out.endsWith('.json') && !out.endsWith('.csv'))
      throw new Error('--out must end in .json or .csv');
    await mkdir(dirname(out), { recursive: true });
    await writeFile(
      out,
      out.endsWith('.json')
        ? JSON.stringify(report, null, 2) + '\n'
        : viewCsv(report, command),
      { mode: 0o600 },
    );
    console.error('Saved ' + out);
  }
  if (values.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else if (!values.out) {
    console.log(report.from + ' to ' + report.to + ' (end excluded)');
    for (const a of report.accounts) {
      console.log('Account ' + a.account + ' (' + a.role + ')');
      const rows: Record<string, CsvValue>[] =
        command === 'summary'
          ? a.totals
          : command === 'markets'
            ? a.markets
            : command === 'daily'
              ? a.daily
              : command === 'monthly'
                ? a.monthly
                : a.portfolio;
      console.table(rows);
    }
  }
  for (const a of report.accounts)
    for (const warning of a.warnings) {
      console.error(a.account + ': ' + warning);
      process.exitCode = 2;
    }
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
