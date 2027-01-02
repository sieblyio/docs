import {
  appendFile,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  WebsocketClient,
  type ExchangeResponse,
  type SendAssetRequest,
  type SpotToken,
  type UserNonFundingLedgerUpdate,
} from "@siebly/hyperliquid-api";

const DAY = 86_400_000;
const SCALE = 18;

export type Direction = "in" | "out" | "internal" | "other";

export interface LedgerRow {
  id: string;
  time: string;
  account: string;
  hash: string;
  type: string;
  direction: Direction;
  token: string | null;
  amount: string | null;
  from: string | null;
  to: string | null;
  source: string | null;
  destination: string | null;
}

export interface History {
  version: 1;
  network: "mainnet" | "testnet";
  start: string;
  end: string;
  accounts: string[];
  complete: boolean;
  warnings: string[];
  rows: LedgerRow[];
}

function required<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null || value === "") {
    throw new Error("Missing " + label + ".");
  }
  return value;
}

export function address(value: string | undefined, label = "address"): string {
  const v = required(value, label).trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(v)) {
    throw new Error(
      label + " must be a 0x address with 40 hexadecimal characters.",
    );
  }
  return v.toLowerCase();
}

const list = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

// Exact decimal arithmetic keeps exported ledger values precise.
export function units(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error("Invalid decimal amount: " + value);
  const fraction = match[3] ?? "";
  if (fraction.length > SCALE)
    throw new Error("Too many decimal places: " + value);
  const n =
    BigInt(match[2]) * 10n ** BigInt(SCALE) +
    BigInt(fraction.padEnd(SCALE, "0"));
  return match[1] ? -n : n;
}

export function decimal(value: bigint): string {
  const negative = value < 0n;
  const raw = (negative ? -value : value).toString().padStart(SCALE + 1, "0");
  const whole = raw.slice(0, -SCALE);
  const fraction = raw.slice(-SCALE).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}

function amount(value: string | undefined, precision = SCALE): string {
  const raw = required(value, "--amount");
  if (!/^\d+(\.\d+)?$/.test(raw))
    throw new Error("--amount must be a positive decimal number.");
  const n = units(raw);
  if (n <= 0n) throw new Error("--amount must be greater than zero.");
  if ((raw.split(".")[1] ?? "").replace(/0+$/, "").length > precision) {
    throw new Error(
      "The amount supports at most " + precision + " decimal places here.",
    );
  }
  return decimal(n);
}

function positiveInteger(
  value: string | undefined,
  fallback: number,
  label: string,
  max = 100_000,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(
      "--" + label + " must be an integer between 1 and " + max + ".",
    );
  }
  return n;
}

function date(value: string, label: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) {
    throw new Error(
      "--" +
        label +
        " must be a UTC date such as 2026-12-01 or an ISO timestamp.",
    );
  }
  const zoned =
    value.includes("T") && !/(Z|[+-]\d{2}:?\d{2})$/.test(value)
      ? value + "Z"
      : value;
  const n = Date.parse(zoned);
  if (!Number.isFinite(n)) throw new Error("Invalid --" + label + ": " + value);
  return n;
}

const lower = (value: string | undefined | null): string | null =>
  value ? value.toLowerCase() : null;
const dexName = (value: string): string => (value === "" ? "main" : value);

export function normalize(
  entry: UserNonFundingLedgerUpdate,
  account: string,
): LedgerRow {
  const d = entry.delta;
  const row: LedgerRow = {
    id: entry.hash + ":" + entry.time + ":" + JSON.stringify(d),
    time: new Date(entry.time).toISOString(),
    account,
    hash: entry.hash,
    type: d.type,
    direction: "other",
    token: null,
    amount: null,
    from: null,
    to: null,
    source: null,
    destination: null,
  };
  if ("token" in d && d.token) row.token = d.token;
  if ("amount" in d) row.amount = d.amount;
  else if ("usdc" in d) {
    row.token = "USDC";
    row.amount = d.usdc;
  }

  switch (d.type) {
    case "deposit":
    case "rewardsClaim":
    case "spotGenesis":
    case "vaultLeaderCommission":
      row.direction = "in";
      break;
    case "withdraw":
    case "vaultCreate":
    case "deployGasAuction":
    case "gossipPriorityGasAuction":
    case "accountActivationGas":
    case "reserveRequestWeight":
    case "activateDexAbstraction":
      row.direction = "out";
      break;
    case "internalTransfer":
    case "subAccountTransfer":
    case "spotTransfer":
    case "send":
      row.from = lower(d.user);
      row.to = lower(d.destination);
      row.direction =
        row.from === account && row.to === account
          ? "internal"
          : row.from === account
            ? "out"
            : row.to === account
              ? "in"
              : "other";
      if (d.type === "send") {
        row.source = dexName(d.sourceDex);
        row.destination = dexName(d.destinationDex);
      } else if (d.type === "spotTransfer") {
        row.source = "spot";
        row.destination = "spot";
      } else {
        row.source = "main";
        row.destination = "main";
      }
      break;
    case "accountClassTransfer":
      row.direction = "internal";
      row.source = d.toPerp ? "spot" : "main";
      row.destination = d.toPerp ? "main" : "spot";
      break;
    case "vaultDeposit":
      row.to = lower(d.vault);
      row.direction = row.to === account ? "in" : "out";
      break;
    case "vaultWithdraw":
      row.from = lower(d.vault);
      row.to = lower(d.user);
      row.token = "USDC";
      row.amount = d.netWithdrawnUsd;
      row.direction =
        row.from === account ? "out" : row.to === account ? "in" : "other";
      break;
    case "vaultDistribution":
      row.from = lower(d.vault);
      row.direction = row.from === account ? "out" : "in";
      break;
    case "cStakingTransfer":
      row.direction = "internal";
      row.source = d.isDeposit ? "spot" : "staking";
      row.destination = d.isDeposit ? "staking" : "spot";
      break;
    default:
      break;
  }
  return row;
}

function rowKey(row: LedgerRow): string {
  return row.account + ":" + row.id;
}

// Preserve identical entries within a page, but do not duplicate entries
// repeated by overlapping pages.
function mergeEntries(
  target: Map<string, LedgerRow>,
  entries: UserNonFundingLedgerUpdate[],
  account: string,
): LedgerRow[] {
  const counts = new Map<string, number>();
  const added: LedgerRow[] = [];
  for (const entry of entries) {
    const row = normalize(entry, account);
    const base = rowKey(row);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    const key = base + "#" + n;
    if (!target.has(key)) {
      row.id =
        String(entry.time) +
        ":" +
        entry.hash +
        ":" +
        simpleHash(JSON.stringify(entry.delta)) +
        ":" +
        n;
      target.set(key, row);
      added.push(row);
    }
  }
  return added;
}

function simpleHash(value: string): string {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return (a >>> 0).toString(16) + (b >>> 0).toString(16);
}

function collect(
  entries: UserNonFundingLedgerUpdate[],
  account: string,
): LedgerRow[] {
  const rows = new Map<string, LedgerRow>();
  return mergeEntries(rows, entries, account);
}

const sortRows = (rows: Iterable<LedgerRow>): LedgerRow[] =>
  [...rows].sort(
    (a, b) =>
      a.time.localeCompare(b.time) || a.account.localeCompare(b.account),
  );

export async function readLedger(
  client: RestClient,
  account: string,
  startTime: number,
  endTime: number,
  maxPages = 30,
): Promise<{ rows: LedgerRow[]; warnings: string[] }> {
  const rows = new Map<string, LedgerRow>();
  const warnings: string[] = [];
  let cursor = startTime;
  try {
    for (let page = 0; ; page++) {
      if (page >= maxPages) {
        warnings.push(
          account +
            ": reached the page limit; narrow the date range or raise --max-pages.",
        );
        break;
      }
      const batch = await client.getUserNonFundingLedgerUpdates({
        user: account,
        startTime: cursor,
        endTime,
      });
      mergeEntries(
        rows,
        batch.filter(
          (entry) => entry.time >= startTime && entry.time <= endTime,
        ),
        account,
      );
      if (batch.length < 500) break;
      const latest = Math.max(...batch.map((entry) => entry.time));
      if (latest <= cursor) {
        // Finish this timestamp and continue. The report is marked incomplete
        // only if a full page still consists of a single timestamp.
        warnings.push(
          account +
            ": a full page shares one timestamp; some entries may be missing.",
        );
        if (cursor >= endTime) break;
        cursor += 1;
      } else {
        cursor = latest;
      }
      await sleep(200);
    }
  } catch (error) {
    warnings.push(
      account + ": " + (error instanceof Error ? error.message : String(error)),
    );
  }
  return { rows: sortRows(rows.values()), warnings };
}

interface Filters {
  type?: string;
  token?: string;
  direction?: string;
  counterparty?: string;
  min?: string;
}

function filterRows(rows: LedgerRow[], f: Filters): LedgerRow[] {
  const types = list(f.type);
  const tokens = list(f.token).map((t) => t.toUpperCase());
  const directions = list(f.direction);
  for (const d of directions) {
    if (!["in", "out", "internal", "other"].includes(d)) {
      throw new Error("--direction must be in, out, internal or other.");
    }
  }
  const counterparty = f.counterparty
    ? address(f.counterparty, "--counterparty")
    : null;
  const min = f.min === undefined ? null : units(f.min);
  return rows.filter(
    (r) =>
      (!types.length || types.includes(r.type)) &&
      (!tokens.length ||
        (r.token !== null && tokens.includes(r.token.toUpperCase()))) &&
      (!directions.length || directions.includes(r.direction)) &&
      (!counterparty || r.from === counterparty || r.to === counterparty) &&
      (min === null || (r.amount !== null && units(r.amount) >= min)),
  );
}

export interface SummaryRow {
  group: string;
  token: string;
  count: number;
  incoming: string;
  outgoing: string;
  net: string;
  internal: string;
  other: string;
}

export function summarise(rows: LedgerRow[], groupBy = "type"): SummaryRow[] {
  if (!["type", "day", "month", "account", "token"].includes(groupBy)) {
    throw new Error("--group must be type, day, month, account or token.");
  }
  const groups = new Map<
    string,
    {
      group: string;
      token: string;
      count: number;
      values: Record<Direction, bigint>;
    }
  >();
  for (const r of rows) {
    if (r.amount === null || r.token === null) continue;
    const group =
      groupBy === "day"
        ? r.time.slice(0, 10)
        : groupBy === "month"
          ? r.time.slice(0, 7)
          : groupBy === "account"
            ? r.account
            : groupBy === "token"
              ? r.token
              : r.type;
    const key = JSON.stringify([group, r.token]);
    let g = groups.get(key);
    if (!g) {
      g = {
        group,
        token: r.token,
        count: 0,
        values: { in: 0n, out: 0n, internal: 0n, other: 0n },
      };
      groups.set(key, g);
    }
    g.count++;
    g.values[r.direction] += units(r.amount);
  }
  return [...groups.values()]
    .map((g) => ({
      group: g.group,
      token: g.token,
      count: g.count,
      incoming: decimal(g.values.in),
      outgoing: decimal(g.values.out),
      net: decimal(g.values.in - g.values.out),
      internal: decimal(g.values.internal),
      other: decimal(g.values.other),
    }))
    .sort(
      (a, b) =>
        a.group.localeCompare(b.group) || a.token.localeCompare(b.token),
    );
}

export interface ExpectedTransfer {
  reference: string;
  direction: "in" | "out";
  token: string;
  amount: string;
  counterparty?: string;
  hash?: string;
  from?: string;
  to?: string;
}

export function reconcile(expected: ExpectedTransfer[], rows: LedgerRow[]) {
  const used = new Set<number>();
  const results = expected.map((e, index) => {
    if (
      !e ||
      typeof e.reference !== "string" ||
      !["in", "out"].includes(e.direction)
    ) {
      throw new Error(
        "Expected transfer " +
          (index + 1) +
          " needs a reference and direction in or out.",
      );
    }
    if (typeof e.token !== "string" || typeof e.amount !== "string") {
      throw new Error(
        "Expected transfer " +
          e.reference +
          " needs a token and a decimal amount string.",
      );
    }
    const value = units(e.amount);
    const from = e.from ? date(e.from, "from") : -Infinity;
    const to = e.to ? date(e.to, "to") : Infinity;
    const candidates = rows
      .map((r, i) => ({ r, i }))
      .filter(({ r, i }) => {
        if (used.has(i) || r.direction !== e.direction || r.amount === null)
          return false;
        if (
          r.token?.toUpperCase() !== e.token.toUpperCase() ||
          units(r.amount) !== value
        )
          return false;
        const t = Date.parse(r.time);
        if (t < from || t > to) return false;
        if (e.hash && r.hash.toLowerCase() !== e.hash.toLowerCase())
          return false;
        if (e.counterparty) {
          const other = e.direction === "in" ? r.from : r.to;
          if (other !== address(e.counterparty, "counterparty")) return false;
        }
        return true;
      });
    if (!candidates.length) {
      return {
        reference: e.reference,
        status: "missing",
        candidates: 0,
        match: null,
      };
    }
    used.add(candidates[0].i);
    return {
      reference: e.reference,
      status: candidates.length === 1 ? "matched" : "matched-ambiguous",
      candidates: candidates.length,
      match: candidates[0].r,
    };
  });
  return { results, unmatched: rows.filter((_, i) => !used.has(i)) };
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

type RecordValue = Record<string, unknown>;

function isRecords(data: unknown): data is RecordValue[] {
  return (
    Array.isArray(data) &&
    data.every((x) => x !== null && typeof x === "object" && !Array.isArray(x))
  );
}

function csvCell(value: unknown): string {
  let s =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (/^[=+@\t\r]/.test(s) || (s.startsWith("-") && !/^-\d+(\.\d+)?$/.test(s)))
    s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(rows: RecordValue[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

interface OutputOptions {
  format?: string;
  out?: string;
}

async function output(data: unknown, options: OutputOptions): Promise<void> {
  const format = options.format ?? "json";
  if (!["json", "csv", "table"].includes(format))
    throw new Error("--format must be json, csv or table.");
  if (format === "csv") {
    if (!isRecords(data))
      throw new Error("CSV output is available for list commands.");
    const text = toCsv(data);
    if (options.out) await save(options.out, text);
    else process.stdout.write(text);
    return;
  }
  if (options.out) {
    await save(options.out, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  if (format === "table" && isRecords(data)) console.table(data);
  else console.log(JSON.stringify(data, null, 2));
}

interface BalanceRow extends RecordValue {
  account: string;
  location: string;
  token: string;
  total: string;
  available: string;
}

async function balances(
  client: RestClient,
  account: string,
  dexes: string[],
): Promise<BalanceRow[]> {
  const rows: BalanceRow[] = [];
  const spot = await client.getSpotBalances({ user: account });
  for (const b of spot.balances) {
    rows.push({
      account,
      location: "spot",
      token: b.coin,
      total: decimal(units(b.total)),
      available: decimal(units(b.total) - units(b.hold)),
    });
  }
  const metas = await client.getAllPerpMetadata();
  const known = await client.getPerpDexs();
  const tokens = (await client.getSpotMetadata()).tokens;
  for (const dex of new Set(["", ...dexes])) {
    const index = dex === "" ? 0 : known.findIndex((d) => d?.name === dex);
    if (index < 0) throw new Error("Unknown perpetual DEX: " + dex);
    const state = await client.getPerpAccountSummary(
      dex ? { user: account, dex } : { user: account },
    );
    const collateral = tokens.find(
      (t) => t.index === metas[index]?.collateralToken,
    );
    rows.push({
      account,
      location: dexName(dex),
      token: collateral?.name ?? "unknown",
      total: state.marginSummary.accountValue,
      available: state.withdrawable,
    });
  }
  return rows;
}

const HELP = `Hyperliquid transfers API

Read commands (no private key):
  balances                         Spot, perpetual and selected DEX balances
  subaccounts                      List subaccounts of the main account
  dexes                            List perpetual DEXs and collateral tokens
  history                          Paginated deposits, withdrawals and transfers
  summary --group day              Totals by type, day, month, account or token
  check --to ADDRESS               Check a transfer recipient
  reconcile --expected FILE        Match ledger entries to expected transfers
  watch --count 10                 Stream and recover new ledger entries
  serve --port 3000                Local dashboard, JSON API and live events

Transfer commands (preview unless --send is supplied):
  move --from-location spot --to-location main --amount 10
  send-usd --to ADDRESS --amount 10
  send-spot --to ADDRESS --token HYPE --amount 1
  subaccount --sub ADDRESS         Transfer to or from a subaccount
  withdraw --to ADDRESS --amount 10

Options:
  --user ADDRESS[,ADDRESS]         Public accounts; defaults to HYPERLIQUID_ACCOUNT_ADDRESS
  --subaccounts                    Include all subaccounts in balance and history reads
  --dexes xyz,flx                  Include HIP-3 DEXs in balances
  --days 30                        Lookback period; or use --since and --until
  --input FILE                     Read a saved history without requesting it again
  --type deposit,withdraw          Filter by ledger event type
  --token USDC,HYPE                Filter by token or resolve a transfer token
  --direction in,out               Filter by direction
  --counterparty ADDRESS           Filter by sender or recipient
  --min 10                         Minimum amount in the selected token
  --format json|csv|table          Output format
  --out FILE                       Save the result
  --max-pages 30                   Maximum ledger pages per account
  --interval 30                    watch recovery polling interval in seconds
  --count 10                       Stop watch after this many polling cycles
  --port 3000                      Local dashboard port
  --to ADDRESS                     Recipient or subaccount (--sub is an alternative)
  --sub ADDRESS                    Subaccount name or address
  --from-location spot             spot, main or a HIP-3 DEX
  --to-location main               spot, main or a HIP-3 DEX
  --return                         Move subaccount funds back to the main account
  --amount 10                      Transfer amount
  --max-transfer 100               Maximum amount allowed for a signed transfer
  --send                           Submit a transfer after reviewing its preview
  --testnet                        Use Hyperliquid Testnet
  --help                           Show this help
`;

const html = `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid transfers</title><style>
body{font:15px system-ui,sans-serif;margin:24px;color:#17202a}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:7px;text-align:left;overflow-wrap:anywhere}
input,select,button{margin:4px 4px 12px 0;padding:7px}.wrap{overflow:auto}
</style></head><body>
<h1>Hyperliquid deposits, withdrawals and transfers</h1>
<p id="status">Loading...</p>
<input id="q" aria-label="Search" placeholder="Search hash, token or address">
<select id="direction" aria-label="Direction"><option value="">All directions</option><option>in</option><option>out</option><option>internal</option><option>other</option></select>
<button id="refresh">Refresh</button><button id="csv">Download CSV</button>
<h2>Balances</h2><div class="wrap" id="balances"></div>
<h2>Totals by token</h2><div class="wrap" id="summary"></div>
<h2>Ledger</h2><div class="wrap" id="ledger"></div>
<script>
let rows=[];
function table(id,data,cols){
 const t=document.createElement('table'),h=document.createElement('tr');
 for(const c of cols){const e=document.createElement('th');e.textContent=c;h.appendChild(e);}t.appendChild(h);
 for(const r of data){const tr=document.createElement('tr');for(const c of cols){const td=document.createElement('td');td.textContent=r[c]==null?'':String(r[c]);tr.appendChild(td);}t.appendChild(tr);}
 document.getElementById(id).replaceChildren(t);
}
function selected(){const q=document.getElementById('q').value.toLowerCase(),d=document.getElementById('direction').value;
 return rows.filter(r=>(!d||r.direction===d)&&(!q||JSON.stringify(r).toLowerCase().includes(q)));}
const cols=['time','account','type','direction','token','amount','from','to','source','destination','hash'];
function render(){table('ledger',selected().slice().reverse(),cols);}
async function get(path){const r=await fetch(path);if(!r.ok)throw new Error(await r.text());return r.json();}
async function refresh(){try{const data=await Promise.all([get('/api/balances'),get('/api/history'),get('/api/summary')]);
 rows=data[1].rows;table('balances',data[0],['account','location','token','total','available']);
 table('summary',data[2],['token','count','incoming','outgoing','net','internal','other']);
 document.getElementById('status').textContent=data[1].network+' | '+data[1].start+' to '+data[1].end+(data[1].complete?'':' | Incomplete: '+data[1].warnings.join('; '));
 render();}catch(e){document.getElementById('status').textContent=String(e);}}
document.getElementById('q').oninput=render;document.getElementById('direction').onchange=render;
document.getElementById('refresh').onclick=refresh;
document.getElementById('csv').onclick=()=>{
 const cell=v=>{let s=v==null?'':String(v);if(/^[=+@-]/.test(s)&&!/^-?\\d+(\\.\\d+)?$/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
 const text=[cols.join(','),...selected().map(r=>cols.map(c=>cell(r[c])).join(','))].join('\\n');
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download='hyperliquid-transfers.csv';a.click();URL.revokeObjectURL(a.href);};
let timer;new EventSource('/events').onmessage=()=>{clearTimeout(timer);timer=setTimeout(refresh,1000);};
refresh();
</script></body></html>`;

async function main(): Promise<void> {
  const stringOptions = [
    "user",
    "dexes",
    "days",
    "since",
    "until",
    "input",
    "type",
    "token",
    "direction",
    "counterparty",
    "min",
    "format",
    "out",
    "max-pages",
    "interval",
    "count",
    "port",
    "to",
    "sub",
    "from-location",
    "to-location",
    "amount",
    "max-transfer",
    "group",
    "expected",
  ] as const;
  const options: Record<string, { type: "string" | "boolean" }> = {};
  for (const name of stringOptions) options[name] = { type: "string" };
  for (const name of ["testnet", "subaccounts", "send", "return", "help"])
    options[name] = { type: "boolean" };
  const parsed = parseArgs({ allowPositionals: true, strict: true, options });
  const v = (name: string): string | undefined => {
    const value = parsed.values[name];
    return typeof value === "string" ? value : undefined;
  };
  const flag = (name: string): boolean => parsed.values[name] === true;
  const command = parsed.positionals[0] ?? "help";
  if (flag("help") || command === "help") {
    console.log(HELP);
    return;
  }
  if (parsed.positionals.length > 1)
    throw new Error("Unexpected argument: " + parsed.positionals[1]);

  const testnet = flag("testnet");
  const network = testnet ? "testnet" : "mainnet";
  const client = new RestClient({ testnet }, { timeout: 20_000 });
  const out: OutputOptions = { format: v("format"), out: v("out") };
  const filters: Filters = {
    type: v("type"),
    token: v("token"),
    direction: v("direction"),
    counterparty: v("counterparty"),
    min: v("min"),
  };
  const transfers = ["move", "send-usd", "send-spot", "subaccount", "withdraw"];
  const reads = [
    "balances",
    "subaccounts",
    "dexes",
    "history",
    "summary",
    "check",
    "reconcile",
    "watch",
    "serve",
  ];
  if (![...reads, ...transfers].includes(command))
    throw new Error("Unknown command: " + command + ". Use --help.");
  if (flag("send") && !transfers.includes(command))
    throw new Error("--send applies only to transfer commands.");

  if (command === "dexes") {
    const [dexes, metas, spot] = await Promise.all([
      client.getPerpDexs(),
      client.getAllPerpMetadata(),
      client.getSpotMetadata(),
    ]);
    await output(
      dexes
        .map((d, i) => ({
          location: i === 0 ? "main" : d?.name ?? null,
          name: i === 0 ? "Main perpetual DEX" : d?.fullName ?? null,
          collateral:
            spot.tokens.find((t) => t.index === metas[i]?.collateralToken)
              ?.name ?? null,
        }))
        .filter((d) => d.location !== null),
      out,
    );
    return;
  }

  let saved: History | null = null;
  if (v("input")) {
    if (!["history", "summary", "reconcile"].includes(command)) {
      throw new Error("--input applies to history, summary and reconcile.");
    }
    const data = JSON.parse(
      await readFile(required(v("input"), "--input"), "utf8"),
    ) as History;
    if (
      data.version !== 1 ||
      !Array.isArray(data.rows) ||
      !Array.isArray(data.accounts)
    ) {
      throw new Error(
        "The input file is not a saved history. Create one with history --format json --out FILE.",
      );
    }
    saved = data;
  }

  const requested = list(v("user") ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS);
  const primary = saved
    ? saved.accounts.map((a) => address(a))
    : requested.map((a) => address(a, "--user"));
  if (!primary.length)
    throw new Error("Set --user or HYPERLIQUID_ACCOUNT_ADDRESS.");
  const accounts = new Set(primary);
  if (flag("subaccounts") && !saved) {
    for (const user of primary) {
      for (const sub of (await client.getSubAccounts({ user })) ?? []) {
        accounts.add(address(sub.subAccountUser));
      }
    }
  }
  const users = [...accounts];
  const user = users[0];
  const dexes = list(v("dexes")).map((d) => (d === "main" ? "" : d));

  if (command === "balances") {
    const rows: BalanceRow[] = [];
    for (const account of users)
      rows.push(...(await balances(client, account, dexes)));
    await output(
      rows.filter(
        (r) =>
          !v("token") ||
          list(v("token")).some(
            (t) => t.toUpperCase() === r.token.toUpperCase(),
          ),
      ),
      out,
    );
    return;
  }

  if (command === "subaccounts") {
    const result: RecordValue[] = [];
    for (const account of primary) {
      for (const sub of (await client.getSubAccounts({ user: account })) ??
        []) {
        result.push({
          master: account,
          name: sub.name,
          address: sub.subAccountUser,
          perpAccountValue: sub.clearinghouseState.marginSummary.accountValue,
          withdrawable: sub.clearinghouseState.withdrawable,
          spotBalances: sub.spotState.balances
            .filter((b) => units(b.total) !== 0n)
            .map((b) => b.total + " " + b.coin)
            .join("; "),
        });
      }
    }
    await output(result, out);
    return;
  }

  if (command === "check") {
    const to = address(v("to"), "--to");
    const [role, check] = await Promise.all([
      client.getUserRole({ user: to }),
      client.getPreTransferCheck({ user: to, source: user }),
    ]);
    await output(
      {
        network,
        recipient: to,
        role,
        exists: check.userExists,
        restricted: check.isSanctioned,
        hasSentTransaction: check.userHasSentTx,
      },
      out,
    );
    return;
  }

  const days = positiveInteger(v("days"), 30, "days", 3650);
  const maxPages = positiveInteger(v("max-pages"), 30, "max-pages", 1000);
  function range(): { start: number; end: number } {
    const end = v("until")
      ? date(required(v("until"), "--until"), "until")
      : Date.now();
    const start = v("since")
      ? date(required(v("since"), "--since"), "since")
      : end - days * DAY;
    if (start > end)
      throw new Error("The start of the date range must not be after its end.");
    return { start, end };
  }

  async function history(): Promise<History> {
    if (saved) return saved;
    const { start, end } = range();
    const result: History = {
      version: 1,
      network,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      accounts: users,
      complete: true,
      warnings: [],
      rows: [],
    };
    for (const account of users) {
      const data = await readLedger(client, account, start, end, maxPages);
      result.rows.push(...data.rows);
      result.warnings.push(...data.warnings);
    }
    result.rows = sortRows(result.rows);
    result.complete = result.warnings.length === 0;
    return result;
  }

  if (
    command === "history" ||
    command === "summary" ||
    command === "reconcile"
  ) {
    const data = await history();
    if (!data.complete) {
      for (const warning of data.warnings) console.error("Warning: " + warning);
      process.exitCode = 1;
    }
    const rows = filterRows(data.rows, filters);
    if (command === "history") {
      const limited = v("count")
        ? rows.slice(-positiveInteger(v("count"), 1, "count"))
        : rows;
      const filtered =
        Object.values(filters).some((x) => x !== undefined) ||
        v("count") !== undefined;
      if ((v("format") ?? "json") === "json") {
        if (filtered && v("out")) {
          throw new Error(
            "Save unfiltered JSON history so the file remains a complete record; use CSV for filtered exports.",
          );
        }
        await output({ ...data, rows: limited }, out);
      } else {
        await output(limited, out);
      }
    } else if (command === "summary") {
      await output(summarise(rows, v("group") ?? "type"), out);
    } else {
      const expected: unknown = JSON.parse(
        await readFile(required(v("expected"), "--expected"), "utf8"),
      );
      if (!Array.isArray(expected))
        throw new Error("--expected must contain a JSON array of transfers.");
      const result = reconcile(expected as ExpectedTransfer[], rows);
      await output({ complete: data.complete, ...result }, out);
      if (result.results.some((r) => r.status !== "matched"))
        process.exitCode = 2;
    }
    return;
  }

  if (command === "watch" || command === "serve") {
    const interval = positiveInteger(v("interval"), 30, "interval", 86_400);
    const cycles = v("count")
      ? positiveInteger(v("count"), 1, "count")
      : Infinity;
    const port = positiveInteger(v("port"), 3000, "port", 65_535);
    if (command === "watch" && v("format") && v("format") !== "json") {
      throw new Error("watch writes JSON Lines; omit --format.");
    }
    filterRows([], filters);

    const started = Date.now();
    const seen = new Set<string>();
    const clients = new Set<ServerResponse>();
    const record = command === "watch" ? v("out") : undefined;
    let baseline = started;
    let ready = false;
    let stopped = false;
    let queue = Promise.resolve();
    let cursor = started;
    const resumeFile = record ? record + ".state.json" : undefined;

    const identity = (r: LedgerRow): string => r.account + ":" + r.id;
    const notify = (data: unknown): void => {
      for (const response of clients)
        response.write("data: " + JSON.stringify(data) + "\n");
    };

    if (record && resumeFile) {
      await mkdir(dirname(record), { recursive: true });
      try {
        const state = JSON.parse(await readFile(resumeFile, "utf8")) as {
          network: string;
          accounts: string[];
          cursor: number;
        };
        if (
          state.network !== network ||
          JSON.stringify(state.accounts) !== JSON.stringify(users)
        ) {
          throw new Error(
            "The recording belongs to a different network or set of accounts. Choose another --out file.",
          );
        }
        baseline = state.cursor;
        const content = await readFile(record, "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return "";
            throw error;
          },
        );
        for (const line of content.split("\n").filter(Boolean)) {
          seen.add(identity(JSON.parse(line) as LedgerRow));
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const existing = await readFile(record, "utf8").catch(
          (e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return null;
            throw e;
          },
        );
        if (existing !== null)
          throw new Error(
            "The output file already exists without recording state. Choose another --out file.",
          );
      }
    }

    let historyCache: { at: number; value: Promise<History> } | null = null;
    let balanceCache: { at: number; value: Promise<BalanceRow[]> } | null =
      null;

    async function processEntries(
      account: string,
      rows: LedgerRow[],
    ): Promise<void> {
      for (const row of rows) {
        const key = identity(row);
        if (seen.has(key)) continue;
        seen.add(key);
        if (Date.parse(row.time) < baseline) continue;
        if (!filterRows([row], filters).length) continue;
        historyCache = null;
        balanceCache = null;
        if (record)
          await appendFile(record, JSON.stringify(row) + "\n", { mode: 0o600 });
        if (command === "watch") console.log(JSON.stringify(row));
        notify({ account, entry: row });
      }
    }

    function enqueue(task: () => Promise<void>): Promise<void> {
      queue = queue.then(task).catch((error: unknown) => {
        console.error(
          "Monitor error:",
          error instanceof Error ? error.message : String(error),
        );
      });
      return queue;
    }

    const pending: Array<{ account: string; rows: LedgerRow[] }> = [];
    const ws = new WebsocketClient({ testnet });
    ws.on("exception", (error) => console.error("WebSocket exception:", error));
    ws.on("message", (event) => {
      if (stopped || event.channel !== "userNonFundingLedgerUpdates") return;
      const account = event.data.user.toLowerCase();
      if (!accounts.has(account)) return;
      const rows = collect(event.data.nonFundingLedgerUpdates, account);
      if (!ready) pending.push({ account, rows });
      else void enqueue(() => processEntries(account, rows));
    });

    async function poll(): Promise<void> {
      const end = Date.now();
      // Overlap the previous poll to collect entries that arrived late.
      const start = Math.max(0, Math.min(cursor, end) - 60_000);
      let ok = true;
      for (const account of users) {
        const data = await readLedger(
          client,
          account,
          ready ? start : Math.min(start, baseline - 60_000),
          end,
          maxPages,
        );
        for (const warning of data.warnings) {
          ok = false;
          console.error("Warning: " + warning);
        }
        await processEntries(account, data.rows);
      }
      if (ok) {
        cursor = end;
        if (resumeFile)
          await save(
            resumeFile,
            JSON.stringify({ network, accounts: users, cursor: end - 60_000 }) +
              "\n",
          );
      }
    }

    ws.on("reconnected", () => {
      if (!stopped && ready) void enqueue(poll);
    });

    const timerState: { timer?: ReturnType<typeof setTimeout> } = {};
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    function cachedHistory(): Promise<History> {
      if (!historyCache || Date.now() - historyCache.at > 15_000) {
        const value = history();
        historyCache = { at: Date.now(), value };
        value.catch(() => {
          if (historyCache?.value === value) historyCache = null;
        });
      }
      return historyCache.value;
    }

    const server =
      command === "serve"
        ? createServer((req, res) => {
            void (async () => {
              const host = req.headers.host;
              if (
                host !== "127.0.0.1:" + port &&
                host !== "localhost:" + port
              ) {
                res.writeHead(403).end("Forbidden");
                return;
              }
              if (req.method !== "GET") {
                res.writeHead(405).end("Method not allowed");
                return;
              }
              const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
              const json = (data: unknown): void => {
                res.writeHead(200, {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store",
                });
                res.end(JSON.stringify(data));
              };
              try {
                const requestedFilters: Filters = {
                  ...filters,
                  ...(url.searchParams.get("type")
                    ? { type: url.searchParams.get("type") ?? "" }
                    : {}),
                  ...(url.searchParams.get("token")
                    ? { token: url.searchParams.get("token") ?? "" }
                    : {}),
                  ...(url.searchParams.get("direction")
                    ? { direction: url.searchParams.get("direction") ?? "" }
                    : {}),
                };
                if (url.pathname === "/") {
                  res
                    .writeHead(200, {
                      "content-type": "text/html; charset=utf-8",
                    })
                    .end(html);
                } else if (url.pathname === "/api/history") {
                  const data = await cachedHistory();
                  json({
                    ...data,
                    rows: filterRows(data.rows, requestedFilters),
                  });
                } else if (url.pathname === "/api/summary") {
                  const data = await cachedHistory();
                  json(
                    summarise(
                      filterRows(data.rows, requestedFilters),
                      url.searchParams.get("group") ?? "token",
                    ),
                  );
                } else if (url.pathname === "/api/balances") {
                  if (!balanceCache || Date.now() - balanceCache.at > 15_000) {
                    const value = (async () => {
                      const rows: BalanceRow[] = [];
                      for (const account of users)
                        rows.push(...(await balances(client, account, dexes)));
                      return rows;
                    })();
                    balanceCache = { at: Date.now(), value };
                    value.catch(() => {
                      if (balanceCache?.value === value) balanceCache = null;
                    });
                  }
                  json(await balanceCache.value);
                } else if (url.pathname === "/events") {
                  res.writeHead(200, {
                    "content-type": "text/event-stream",
                    "cache-control": "no-cache",
                    connection: "keep-alive",
                  });
                  res.write(": connected\n\n");
                  clients.add(res);
                  req.on("close", () => clients.delete(res));
                } else {
                  res.writeHead(404).end("Not found");
                }
              } catch (error) {
                res.writeHead(500, {
                  "content-type": "text/plain; charset=utf-8",
                });
                res.end(error instanceof Error ? error.message : String(error));
              }
            })();
          })
        : null;

    const stop = (): void => {
      stopped = true;
      finish();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    try {
      try {
        await ws.subscribe(
          users.map((account) => ({
            type: "userNonFundingLedgerUpdates" as const,
            user: account,
          })),
        );
      } catch (error) {
        console.error(
          "Subscription failed; REST recovery remains active:",
          error,
        );
      }
      cursor = Math.min(cursor, baseline);
      await poll();
      for (const item of pending.splice(0))
        await processEntries(item.account, item.rows);
      ready = true;

      if (server) {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, "127.0.0.1", () => resolve());
        });
        console.error("Dashboard: http://127.0.0.1:" + port);
      }

      let completed = 0;
      const schedule = (): void => {
        if (stopped) return;
        timerState.timer = setTimeout(() => {
          void enqueue(async () => {
            await poll();
            completed++;
            if (command === "watch" && completed >= cycles) stop();
          }).finally(schedule);
        }, interval * 1000);
      };
      schedule();
      await finished;
    } finally {
      stopped = true;
      if (timerState.timer) clearTimeout(timerState.timer);
      ws.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      for (const response of clients) response.end();
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server?.close(() => resolve()));
      }
      await queue;
    }
    return;
  }

  if (users.length !== 1 || flag("subaccounts")) {
    throw new Error("A transfer requires exactly one owner account.");
  }
  const rawAmount = required(v("amount"), "--amount");
  let value = amount(rawAmount);
  const max = v("max-transfer");
  if (max !== undefined && units(value) > units(amount(max))) {
    throw new Error("The transfer exceeds --max-transfer.");
  }
  const abstraction = await client.getUserAbstraction({ user });
  const unified =
    abstraction === "unifiedAccount" || abstraction === "portfolioMargin";
  const warnings: string[] = [];
  const metadata = await client.getSpotMetadata();

  function resolveToken(name: string): SpotToken {
    const exact = metadata.tokens.filter(
      (t) => (t.name + ":" + t.tokenId).toLowerCase() === name.toLowerCase(),
    );
    const matches = exact.length
      ? exact
      : metadata.tokens.filter(
          (t) => t.name.toUpperCase() === name.toUpperCase(),
        );
    if (matches.length !== 1) {
      throw new Error(
        matches.length
          ? "Ambiguous token; use one of: " +
            matches.map((t) => t.name + ":" + t.tokenId).join(", ")
          : "Unknown token: " + name,
      );
    }
    return matches[0];
  }
  const tokenId = (t: SpotToken): string => t.name + ":" + t.tokenId;

  async function checkBalance(
    account: string,
    location: string,
    token: SpotToken,
  ): Promise<string | null> {
    if (unified) {
      warnings.push(
        "This account uses unified or portfolio margin. Check the final transferable amount in Hyperliquid; the exchange validates the signed request.",
      );
      return null;
    }
    let available: string;
    if (location === "spot") {
      const spot = await client.getSpotBalances({ user: account });
      const balance = spot.balances.find((b) => b.token === token.index);
      available = balance
        ? decimal(units(balance.total) - units(balance.hold))
        : "0";
    } else {
      const dex = location === "main" ? "" : location;
      const meta = await client.getPerpMetadata(dex ? { dex } : {});
      if (meta.collateralToken !== token.index) {
        throw new Error(
          token.name + " is not the collateral token of " + location + ".",
        );
      }
      const state = await client.getPerpAccountSummary(
        dex ? { user: account, dex } : { user: account },
      );
      available = state.withdrawable;
    }
    if (units(available) < units(value)) {
      throw new Error(
        "Insufficient available " +
          token.name +
          " in " +
          location +
          ": " +
          available +
          ".",
      );
    }
    return available;
  }

  async function recipient(valueTo: string | undefined): Promise<string> {
    const to = address(valueTo, "--to");
    if (/^0x0{40}$/.test(to))
      throw new Error("The zero address cannot receive a transfer.");
    const check = await client.getPreTransferCheck({ user: to, source: user });
    if (check.isSanctioned)
      throw new Error("The exchange reports the recipient as restricted.");
    if (!check.userExists)
      warnings.push(
        "The recipient has not been used on Hyperliquid. Verify the address before sending.",
      );
    return to;
  }

  const usdc = resolveToken("USDC");
  let method = "";
  let request: object = {};
  let available: string | null = null;
  let execute: (signer: RestClient) => Promise<ExchangeResponse>;

  if (command === "send-usd" || command === "withdraw") {
    value = amount(rawAmount, 6);
    const to =
      command === "withdraw"
        ? address(v("to") ?? user, "--to")
        : await recipient(v("to"));
    if (/^0x0{40}$/.test(to))
      throw new Error("The zero address cannot receive a transfer.");
    available = await checkBalance(user, "main", usdc);
    const params = { amount: value, destination: to };
    request = params;
    if (command === "send-usd") {
      method = "sendUsd";
      execute = (s) => s.sendUsd(params);
    } else {
      method = "withdrawUsd";
      execute = (s) => s.withdrawUsd(params);
      warnings.push(
        "The withdrawal goes through the Hyperliquid bridge to Arbitrum. Confirm that the recipient can receive USDC there.",
      );
    }
  } else if (command === "send-spot") {
    const token = resolveToken(required(v("token"), "--token"));
    value = amount(rawAmount, token.weiDecimals);
    const to = await recipient(v("to"));
    available = await checkBalance(user, "spot", token);
    const params = { amount: value, destination: to, token: tokenId(token) };
    method = "sendSpotAsset";
    request = params;
    execute = (s) => s.sendSpotAsset(params);
  } else if (command === "move") {
    const fromLocation = required(v("from-location"), "--from-location");
    const toLocation = required(v("to-location"), "--to-location");
    if (fromLocation === toLocation)
      throw new Error("Source and destination locations must differ.");
    const [known, metas] = await Promise.all([
      client.getPerpDexs(),
      client.getAllPerpMetadata(),
    ]);
    const indexOf = (location: string): number => {
      if (location === "main") return 0;
      const i = known.findIndex((d) => d?.name === location);
      if (location === "spot" || i < 0) {
        if (location === "spot") return -1;
        throw new Error(
          "Unknown location: " +
            location +
            ". Run dexes to list available locations.",
        );
      }
      return i;
    };
    const sourceIndex = indexOf(fromLocation);
    const targetIndex = indexOf(toLocation);
    const collateralIndex =
      sourceIndex >= 0
        ? metas[sourceIndex]?.collateralToken
        : metas[targetIndex]?.collateralToken;
    const collateral = metadata.tokens.find((t) => t.index === collateralIndex);
    const token = v("token")
      ? resolveToken(required(v("token"), "--token"))
      : required(collateral, "collateral token");
    value = amount(rawAmount, token.weiDecimals);
    for (const i of [sourceIndex, targetIndex]) {
      if (i >= 0 && metas[i]?.collateralToken !== token.index) {
        throw new Error(
          token.name +
            " is not collateral for both selected perpetual accounts.",
        );
      }
    }
    available = await checkBalance(user, fromLocation, token);
    const simple =
      token.index === usdc.index &&
      [fromLocation, toLocation].includes("spot") &&
      [fromLocation, toLocation].includes("main");
    if (simple) {
      value = amount(rawAmount, 6);
      const params = { amount: value, toPerp: toLocation === "main" };
      method = "transferUsdBetweenSpotAndPerp";
      request = params;
      execute = (s) => s.transferUsdBetweenSpotAndPerp(params);
    } else {
      const params: SendAssetRequest = {
        amount: value,
        destination: user,
        sourceDex: fromLocation === "main" ? "" : fromLocation,
        destinationDex: toLocation === "main" ? "" : toLocation,
        token: tokenId(token),
      };
      method = "sendAsset";
      request = params;
      execute = (s) => s.sendAsset(params);
    }
  } else {
    const selected = required(v("sub") ?? v("to"), "--sub");
    const subs = (await client.getSubAccounts({ user })) ?? [];
    const matches = subs.filter(
      (s) =>
        s.subAccountUser.toLowerCase() === selected.toLowerCase() ||
        s.name === selected,
    );
    if (matches.length !== 1)
      throw new Error(
        "Choose one subaccount belonging to the main account. Run subaccounts to list them.",
      );
    const sub = address(matches[0].subAccountUser);
    const isDeposit = !flag("return");
    const location = v("from-location") ?? "main";
    if (location !== "main" && location !== "spot") {
      throw new Error("Subaccount transfers use --from-location main or spot.");
    }
    const token =
      location === "spot"
        ? resolveToken(required(v("token"), "--token"))
        : usdc;
    if (
      location === "main" &&
      v("token") &&
      v("token")?.toUpperCase() !== "USDC"
    ) {
      throw new Error("Add --from-location spot to transfer a Spot token.");
    }
    value = amount(rawAmount, location === "main" ? 6 : token.weiDecimals);
    available = await checkBalance(isDeposit ? user : sub, location, token);
    if (location === "main") {
      const micro = units(value) / 10n ** BigInt(SCALE - 6);
      if (micro > BigInt(Number.MAX_SAFE_INTEGER))
        throw new Error("The amount is outside the supported range.");
      const params = { isDeposit, subAccountUser: sub, usd: Number(micro) };
      method = "transferUsdToOrFromSubAccount";
      request = params;
      execute = (s) => s.transferUsdToOrFromSubAccount(params);
    } else {
      const params = {
        isDeposit,
        subAccountUser: sub,
        amount: value,
        token: tokenId(token),
      };
      method = "transferSpotToOrFromSubAccount";
      request = params;
      execute = (s) => s.transferSpotToOrFromSubAccount(params);
    }
  }

  const preview = {
    network,
    account: user,
    method,
    amount: value,
    request,
    available,
    warnings: [...new Set(warnings)],
  };
  if (!flag("send")) {
    await output({ dryRun: true, ...preview }, out);
    return;
  }
  const privateKey = required(
    process.env.HYPERLIQUID_OWNER_PRIVATE_KEY,
    "HYPERLIQUID_OWNER_PRIVATE_KEY environment variable",
  );
  const signer = new RestClient({ testnet, privateKey }, { timeout: 20_000 });
  if ((await signer.getAccountAddress()).toLowerCase() !== user) {
    throw new Error(
      "The signing wallet must be the owner of the requested account.",
    );
  }
  let result: ExchangeResponse;
  try {
    result = await execute(signer);
  } catch (error) {
    throw new Error(
      "Transfer failed or its result is unknown. Check the ledger before retrying. " +
        (error instanceof Error ? error.message : String(error)),
    );
  }
  await output({ dryRun: false, ...preview, result }, out);
  if (result.status !== "ok") process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
