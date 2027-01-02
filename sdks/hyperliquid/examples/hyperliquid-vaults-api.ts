import {
  appendFile,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  type ExchangeResponse,
  type PortfolioPeriod,
  type TransferVaultFundsRequest,
  type UserNonFundingLedgerUpdate,
  type VaultDetails,
} from "@siebly/hyperliquid-api";

const DAY = 86_400_000;
const HLP = "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303";
type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function required<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null || value === "")
    throw new Error("Missing " + label + ".");
  return value;
}

export function address(value: string | undefined, label = "address"): string {
  const v = required(value, label).trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(v))
    throw new Error("Invalid " + label + ": " + v);
  return v.toLowerCase();
}

const list = (value: string | undefined): string[] => [
  ...new Set(
    (value ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

const addresses = (value: string | undefined, label: string): string[] => [
  ...new Set(list(value).map((v) => address(v, label))),
];

function numeric(
  value: string | undefined,
  fallback: number,
  label: string,
  min = 0,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && value.trim() === "") ||
    !Number.isFinite(n) ||
    n < min
  )
    throw new Error(
      "--" + label + " must be a number of at least " + min + ".",
    );
  return n;
}

function integer(
  value: string | undefined,
  fallback: number,
  label: string,
): number {
  const n = numeric(value, fallback, label, 1);
  if (!Number.isSafeInteger(n))
    throw new Error("--" + label + " must be an integer.");
  return n;
}

const iso = (time: number): string => new Date(time).toISOString();
const round = (n: number): number => Number(n.toFixed(6));
const errText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

async function mapLimit<T, R>(
  items: T[],
  fn: (item: T, index: number) => Promise<R>,
  limit = 3,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

export async function details(
  client: RestClient,
  vault: string,
  user?: string,
): Promise<VaultDetails> {
  const d = await client.getVaultDetails(
    user ? { vaultAddress: vault, user } : { vaultAddress: vault },
  );
  if (!d) throw new Error("No vault found at " + vault + " on this network.");
  return d;
}

async function groups(client: RestClient, vault: string): Promise<string[]> {
  const d = await details(client, vault);
  const children =
    d.relationship.type === "parent" ? d.relationship.data.childAddresses : [];
  return [...new Set([vault, ...children.map((c) => c.toLowerCase())])];
}

// The vault's own ledger records deposits and distributions without an account field here.
export interface FlowRow {
  [key: string]: Value;
  time: string;
  hash: string;
  account: string;
  vault: string | null;
  type: string;
  user: string | null;
  amount: string;
  commission: string | null;
  closingCost: string | null;
}

export function flowRow(
  entry: UserNonFundingLedgerUpdate,
  account: string,
): FlowRow | null {
  const d = entry.delta;
  const base = {
    time: iso(entry.time),
    hash: entry.hash,
    account,
    vault: null as string | null,
    type: d.type,
    user: null as string | null,
    amount: "0",
    commission: null as string | null,
    closingCost: null as string | null,
  };
  switch (d.type) {
    case "vaultCreate":
    case "vaultDeposit":
    case "vaultDistribution":
      return { ...base, vault: d.vault.toLowerCase(), amount: d.usdc };
    case "vaultWithdraw":
      return {
        ...base,
        vault: d.vault.toLowerCase(),
        user: d.user.toLowerCase(),
        amount: d.netWithdrawnUsd,
        commission: d.commission,
        closingCost: d.closingCost,
      };
    case "vaultLeaderCommission":
      return { ...base, user: d.user.toLowerCase(), amount: d.usdc };
    default:
      return null;
  }
}

const FLOW_TYPES = [
  "vaultCreate",
  "vaultDeposit",
  "vaultWithdraw",
  "vaultDistribution",
  "vaultLeaderCommission",
];

// Exact sums of decimal strings.
export function exact(value: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m || (m[3]?.length ?? 0) > 18)
    throw new Error("Invalid decimal value: " + value);
  const n = BigInt(m[2]) * 10n ** 18n + BigInt((m[3] ?? "").padEnd(18, "0"));
  return m[1] ? -n : n;
}

export function formatExact(n: bigint): string {
  const negative = n < 0n;
  const a = negative ? -n : n;
  const fraction = (a % 10n ** 18n)
    .toString()
    .padStart(18, "0")
    .replace(/0+$/, "");
  return (
    (negative ? "-" : "") +
    (a / 10n ** 18n).toString() +
    (fraction ? "." + fraction : "")
  );
}

export async function vaultHistory(
  client: RestClient,
  accounts: string[],
  start: number,
  end: number,
  maxPages = 30,
) {
  const rows: FlowRow[] = [];
  const warnings: string[] = [];
  for (const account of accounts) {
    const seen = new Map<string, UserNonFundingLedgerUpdate>();
    let cursor = start;
    try {
      for (let page = 0; page < maxPages; page++) {
        const batch = await client.getUserNonFundingLedgerUpdates({
          user: account,
          startTime: cursor,
          endTime: end,
        });
        // Count identical entries within a page so that two equal deposits are both retained.
        const counts = new Map<string, number>();
        for (const e of batch) {
          if (e.time < start || e.time > end) continue;
          const key = JSON.stringify(e);
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          seen.set(key + "#" + count, e);
        }
        if (batch.length < 500) break;
        const latest = Math.max(...batch.map((e) => e.time));
        if (latest <= cursor) {
          warnings.push(
            account +
              ": a full page shares one timestamp; some entries may be missing.",
          );
          if (cursor >= end) break;
          cursor += 1;
        } else cursor = latest;
        if (page === maxPages - 1)
          warnings.push(account + ": reached the page limit.");
        await sleep(200);
      }
    } catch (e) {
      warnings.push(account + ": " + errText(e));
    }
    for (const e of seen.values()) {
      const row = flowRow(e, account);
      if (row) rows.push(row);
    }
  }
  rows.sort(
    (a, b) => a.time.localeCompare(b.time) || a.hash.localeCompare(b.hash),
  );
  return { rows, warnings };
}

export function summariseFlows(
  rows: FlowRow[],
  group: "type" | "vault" | "day" | "account",
): Row[] {
  const result = new Map<string, Record<string, bigint>>();
  for (const r of rows) {
    const key =
      group === "type"
        ? r.type
        : group === "day"
          ? r.time.slice(0, 10)
          : group === "account"
            ? r.account
            : r.vault ?? "unknown";
    let sums = result.get(key);
    if (!sums) {
      sums = {
        entries: 0n,
        deposits: 0n,
        withdrawals: 0n,
        distributions: 0n,
        commissionDeducted: 0n,
        leaderCommissionEntries: 0n,
      };
      result.set(key, sums);
    }
    sums.entries += 1n;
    if (r.type === "vaultDeposit" || r.type === "vaultCreate")
      sums.deposits += exact(r.amount);
    if (r.type === "vaultWithdraw") {
      sums.withdrawals += exact(r.amount);
      sums.commissionDeducted += exact(r.commission ?? "0");
    }
    if (r.type === "vaultDistribution") sums.distributions += exact(r.amount);
    if (r.type === "vaultLeaderCommission")
      sums.leaderCommissionEntries += exact(r.amount);
  }
  return [...result]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, s]) => ({
      group: key,
      entries: Number(s.entries),
      deposits: formatExact(s.deposits),
      withdrawals: formatExact(s.withdrawals),
      netDeposits: formatExact(s.deposits - s.withdrawals),
      distributions: formatExact(s.distributions),
      commissionDeducted: formatExact(s.commissionDeducted),
      leaderCommissionEntries: formatExact(s.leaderCommissionEntries),
    }));
}

export function summary(d: VaultDetails, period: PortfolioPeriod): Row {
  const p = d.portfolio.find(([name]) => name === period)?.[1];
  const values = p?.accountValueHistory ?? [];
  const pnl = p?.pnlHistory ?? [];
  return {
    vault: d.vaultAddress,
    name: d.name,
    type: d.relationship.type,
    childVaults:
      d.relationship.type === "parent"
        ? d.relationship.data.childAddresses.length
        : 0,
    leader: d.leader,
    closed: d.isClosed,
    allowsDeposits: d.allowDeposits && !d.isClosed,
    accountValue: values.length ? values[values.length - 1][1] : null,
    period,
    pnl:
      pnl.length && pnl.length > 1
        ? round(Number(pnl[pnl.length - 1][1]) - Number(pnl[0][1]))
        : pnl.length === 1
          ? Number(pnl[0][1])
          : null,
    aprPercent: round(d.apr * 100),
    leaderCommissionPercent: round(d.leaderCommission * 100),
    leaderSharePercent: round(d.leaderFraction * 100),
    maxWithdrawable: d.maxWithdrawable,
    followerEquity: d.followerState?.vaultEquity ?? null,
    followerPnl: d.followerState?.pnl ?? null,
  };
}

export async function accountVaults(
  client: RestClient,
  users: string[],
  includeSubaccounts: boolean,
): Promise<Row[]> {
  const accounts = new Map<string, string>();
  for (const u of users) {
    accounts.set(u, "account");
    if (includeSubaccounts) {
      for (const s of (await client.getSubAccounts({ user: u })) ?? []) {
        const a = s.subAccountUser.toLowerCase();
        if (!accounts.has(a)) accounts.set(a, s.name);
      }
    }
  }
  const all = await mapLimit([...accounts], async ([user, label]) => {
    const [deposits, leading] = await Promise.all([
      client.getUserVaultDeposits({ user }),
      client.getLeadingVaults({ user }),
    ]);
    const rows: Row[] = [];
    const now = Date.now();
    for (const dep of deposits) {
      const d = await details(client, dep.vaultAddress, user);
      rows.push({
        account: user,
        accountName: label,
        relationship: "depositor",
        vault: dep.vaultAddress.toLowerCase(),
        name: d.name,
        equity: dep.equity,
        pnl: d.followerState?.pnl ?? null,
        allTimePnl: d.followerState?.allTimePnl ?? null,
        unlockTime:
          dep.lockedUntilTimestamp > 0 ? iso(dep.lockedUntilTimestamp) : null,
        status: dep.lockedUntilTimestamp > now ? "locked" : "unlocked",
        maxWithdrawable: d.maxWithdrawable,
        closed: d.isClosed,
      });
    }
    for (const l of leading) {
      rows.push({
        account: user,
        accountName: label,
        relationship: "leader",
        vault: l.address.toLowerCase(),
        name: l.name,
        equity: null,
        pnl: null,
        allTimePnl: null,
        unlockTime: null,
        status: null,
        maxWithdrawable: null,
        closed: null,
      });
    }
    return rows;
  });
  return all.flat();
}

export async function vaultPositions(
  client: RestClient,
  vaults: string[],
  children: boolean,
  dexes: string[],
): Promise<Row[]> {
  const accounts = new Map<string, { parent: string; part: string }>();
  for (const v of vaults) {
    const members = children ? await groups(client, v) : [v];
    for (const m of members)
      if (!accounts.has(m))
        accounts.set(m, { parent: v, part: m === v ? "vault" : "child" });
  }
  const jobs = [...accounts].flatMap(([account, info]) =>
    dexes.map((dex) => ({ account, info, dex })),
  );
  const results = await mapLimit(jobs, async ({ account, info, dex }) => {
    const state = await client.getPerpAccountSummary(
      dex === "main" ? { user: account } : { user: account, dex },
    );
    return state.assetPositions.map(({ position: p }): Row => {
      const size = Number(p.szi);
      return {
        vault: info.parent,
        account,
        part: info.part,
        dex,
        coin: p.coin,
        side: size < 0 ? "short" : "long",
        size: p.szi,
        value: p.positionValue,
        signedValue: round(
          size < 0 ? -Number(p.positionValue) : Number(p.positionValue),
        ),
        entryPrice: p.entryPx,
        liquidationPrice: p.liquidationPx,
        leverage: p.leverage.value,
        unrealizedPnl: p.unrealizedPnl,
      };
    });
  });
  return results.flat().filter((r) => Number(r.size) !== 0);
}

export function aggregate(rows: Row[]): Row[] {
  const map = new Map<
    string,
    {
      dex: string;
      coin: string;
      size: number;
      long: number;
      short: number;
      pnl: number;
      positions: number;
    }
  >();
  for (const r of rows) {
    const dex = String(r.dex);
    const coin = String(r.coin);
    const key = dex + ":" + coin;
    const a = map.get(key) ?? {
      dex,
      coin,
      size: 0,
      long: 0,
      short: 0,
      pnl: 0,
      positions: 0,
    };
    a.size += Number(r.size);
    if (r.side === "long") a.long += Number(r.value);
    else a.short += Number(r.value);
    a.pnl += Number(r.unrealizedPnl);
    a.positions++;
    map.set(key, a);
  }
  return [...map.values()]
    .sort((a, b) => b.long + b.short - (a.long + a.short))
    .map((a) => ({
      dex: a.dex,
      coin: a.coin,
      netSize: Number(a.size.toFixed(10)),
      longValue: round(a.long),
      shortValue: round(a.short),
      netValue: round(a.long - a.short),
      grossValue: round(a.long + a.short),
      unrealizedPnl: round(a.pnl),
      positions: a.positions,
    }));
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: Value | undefined): string => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+@\t\r]/.test(s) || (s.startsWith("-") && Number.isNaN(Number(s))))
      s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

const HELP = [
  "Hyperliquid vaults API",
  "",
  "Read commands (no private key):",
  "  list                              List vault summaries, if returned",
  "  account --user ADDRESS            Vault deposits, lockups and led vaults",
  "  details --vault ADDRESS           Vault details and child vaults",
  "  compare --vault A,B,...           Compare vaults",
  "  followers --vault ADDRESS         List followers by equity",
  "  positions --vault ADDRESS         Positions, including child vaults",
  "  exposure --vault ADDRESS          Aggregate positions by market",
  "  history --vault ADDRESS           Deposits, withdrawals and distributions",
  "  flows --vault ADDRESS             Summarise vault capital flows",
  "  performance --vault ADDRESS       Account value and PnL history",
  "  watch --vault ADDRESS             Monitor vault and position changes",
  "  serve --vault ADDRESS             Local dashboard and JSON API",
  "",
  "Transfer commands (preview unless --send is supplied):",
  "  deposit --vault ADDRESS --amount 10",
  "  withdraw --vault ADDRESS --amount 10",
  "",
  "Common options: --format json|csv|table, --out FILE, --testnet, --period month",
].join("\n");

const stringOption = { type: "string" } as const;
const boolOption = { type: "boolean" } as const;

async function main(): Promise<void> {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      vault: stringOption,
      user: stringOption,
      format: stringOption,
      out: stringOption,
      period: stringOption,
      days: stringOption,
      since: stringOption,
      until: stringOption,
      "max-pages": stringOption,
      type: stringOption,
      group: stringOption,
      search: stringOption,
      dexes: stringOption,
      coin: stringOption,
      limit: stringOption,
      sort: stringOption,
      min: stringOption,
      interval: stringOption,
      count: stringOption,
      threshold: stringOption,
      port: stringOption,
      amount: stringOption,
      "max-transfer": stringOption,
      input: stringOption,
      testnet: boolOption,
      subaccounts: boolOption,
      children: boolOption,
      all: boolOption,
      send: boolOption,
      help: boolOption,
    },
  });
  const command = positionals[0];
  if (o.help || !command || command === "help") {
    console.log(HELP);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  const commands = [
    "list",
    "account",
    "details",
    "compare",
    "followers",
    "positions",
    "exposure",
    "history",
    "flows",
    "performance",
    "watch",
    "serve",
    "deposit",
    "withdraw",
  ];
  if (!commands.includes(command))
    throw new Error("Unknown command: " + command);
  const testnet = Boolean(o.testnet);
  const client = new RestClient({ testnet }, { timeout: 20_000 });
  const format = o.format ?? "json";
  if (!["json", "csv", "table"].includes(format))
    throw new Error("--format must be json, csv or table.");
  const explicitUsers = addresses(o.user, "--user");
  const envUser = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const accountUsers = () =>
    explicitUsers.length
      ? explicitUsers
      : [address(envUser, "--user or HYPERLIQUID_ACCOUNT_ADDRESS")];
  const optionalUser = () => {
    if (explicitUsers.length > 1)
      throw new Error("This command accepts one --user.");
    return (
      explicitUsers[0] ??
      (envUser ? address(envUser, "HYPERLIQUID_ACCOUNT_ADDRESS") : undefined)
    );
  };
  const vaults = () => {
    const v = addresses(o.vault, "--vault");
    if (v.length) return v;
    if (testnet) throw new Error("Pass --vault with a Testnet vault address.");
    return [HLP];
  };
  const oneVault = () => {
    const v = vaults();
    if (v.length !== 1) throw new Error(command + " accepts one --vault.");
    return v[0];
  };
  const periods: PortfolioPeriod[] = [
    "day",
    "week",
    "month",
    "allTime",
    "perpDay",
    "perpWeek",
    "perpMonth",
    "perpAllTime",
  ];
  const period = periods.find((p) => p === (o.period ?? "month"));
  if (!period)
    throw new Error("--period must be one of " + periods.join(", ") + ".");
  const limit =
    o.limit === undefined ? undefined : integer(o.limit, 1, "limit");
  const limited = <T>(rows: T[]): T[] =>
    limit === undefined ? rows : rows.slice(0, limit);
  const dexes = o.dexes ? [...new Set(["main", ...list(o.dexes)])] : ["main"];
  const output = async <T>(data: T | T[]): Promise<void> => {
    let text: string;
    if (format === "csv") {
      if (!isRows(data))
        throw new Error("CSV output is available for list commands.");
      text = csv(data);
    } else if (format === "table" && !o.out && isRows(data)) {
      console.table(data);
      return;
    } else text = JSON.stringify(data, null, 2) + "\n";
    if (o.out) await save(o.out, text);
    else process.stdout.write(text);
  };
  const filterPositions = (rows: Row[]): Row[] => {
    const coins = new Set(list(o.coin).map((c) => c.toUpperCase()));
    return coins.size
      ? rows.filter((r) => coins.has(String(r.coin).toUpperCase()))
      : rows;
  };

  if (o.send && command !== "deposit" && command !== "withdraw")
    throw new Error("--send applies only to deposit and withdraw.");

  if (command === "list") {
    const summaries = await client.getVaultSummaries();
    if (!summaries.length)
      console.error(
        "The exchange returned no vault summaries. Use account --user ADDRESS to find vaults associated with a wallet, or pass a known vault address.",
      );
    const search = o.search?.toLowerCase();
    const min = numeric(o.min, 0, "min");
    const sort = o.sort ?? "tvl";
    if (sort !== "tvl" && sort !== "created" && sort !== "name")
      throw new Error("--sort must be tvl, created or name.");
    const rows = summaries
      .filter((v) => (o.all || !v.isClosed) && Number(v.tvl) >= min)
      .filter(
        (v) =>
          !search ||
          [v.name, v.vaultAddress, v.leader].some((s) =>
            s.toLowerCase().includes(search),
          ),
      )
      .sort((a, b) =>
        sort === "name"
          ? a.name.localeCompare(b.name)
          : sort === "created"
            ? b.createTimeMillis - a.createTimeMillis
            : Number(b.tvl) - Number(a.tvl),
      )
      .map(
        (v): Row => ({
          vault: v.vaultAddress,
          name: v.name,
          leader: v.leader,
          type: v.relationship.type,
          tvl: v.tvl,
          created: iso(v.createTimeMillis),
          closed: v.isClosed,
        }),
      );
    await output(limited(rows));
    return;
  }

  if (command === "account") {
    let rows = await accountVaults(
      client,
      accountUsers(),
      Boolean(o.subaccounts),
    );
    if (o.type) {
      if (o.type !== "leader" && o.type !== "depositor")
        throw new Error("--type for account must be leader or depositor.");
      rows = rows.filter((r) => r.relationship === o.type);
    }
    await output(limited(rows));
    return;
  }

  if (command === "details") {
    const d = await details(client, oneVault(), optionalUser());
    const childDetails =
      o.children && d.relationship.type === "parent"
        ? await mapLimit(d.relationship.data.childAddresses, async (c) =>
            summary(await details(client, c), period),
          )
        : [];
    if (format === "csv") {
      await output([summary(d, period), ...childDetails]);
      return;
    }
    if (format === "table") {
      await output([summary(d, period), ...childDetails]);
      return;
    }
    await output({
      network: testnet ? "testnet" : "mainnet",
      ...summary(d, period),
      description: d.description,
      alwaysCloseOnWithdraw: d.alwaysCloseOnWithdraw,
      maxDistributable: d.maxDistributable,
      returnedFollowers: d.followers.length,
      followerState: d.followerState,
      relationship: d.relationship,
      children: childDetails,
    });
    return;
  }

  if (command === "compare") {
    const user = optionalUser();
    const rows = await mapLimit(vaults(), async (v) =>
      summary(await details(client, v, user), period),
    );
    const sort = o.sort ?? "value";
    const fields: Record<string, string> = {
      value: "accountValue",
      pnl: "pnl",
      apr: "aprPercent",
    };
    const field = fields[sort];
    if (!field) throw new Error("--sort must be value, pnl or apr.");
    rows.sort((a, b) => Number(b[field] ?? 0) - Number(a[field] ?? 0));
    await output(limited(rows));
    return;
  }

  if (command === "followers") {
    const v = oneVault();
    const d = await details(client, v);
    const min = numeric(o.min, 0, "min");
    const total = d.followers.reduce((s, f) => s + Number(f.vaultEquity), 0);
    const rows = [...d.followers]
      .sort((a, b) => Number(b.vaultEquity) - Number(a.vaultEquity))
      .filter((f) => Number(f.vaultEquity) >= min)
      .map(
        (f): Row => ({
          vault: v,
          user: f.user,
          equity: f.vaultEquity,
          shareOfReturnedPercent: total
            ? round((Number(f.vaultEquity) / total) * 100)
            : 0,
          pnl: f.pnl,
          allTimePnl: f.allTimePnl,
          daysFollowing: f.daysFollowing,
          entered: f.vaultEntryTime ? iso(f.vaultEntryTime) : null,
          unlockTime: f.lockupUntil ? iso(f.lockupUntil) : null,
          locked: f.lockupUntil > Date.now(),
        }),
      );
    await output(limited(rows));
    return;
  }

  if (command === "positions" || command === "exposure") {
    const rows = filterPositions(
      await vaultPositions(
        client,
        vaults(),
        command === "exposure" ? true : Boolean(o.children),
        dexes,
      ),
    );
    rows.sort((a, b) => Number(b.value) - Number(a.value));
    await output(limited(command === "exposure" ? aggregate(rows) : rows));
    return;
  }

  if (command === "performance") {
    const rows: Row[] = [];
    for (const v of vaults()) {
      const d = await details(client, v);
      const p = d.portfolio.find(([name]) => name === period)?.[1];
      if (!p) throw new Error("No " + period + " history for " + v + ".");
      const pnl = new Map(p.pnlHistory);
      const values = new Map(p.accountValueHistory);
      const times = [...new Set([...pnl.keys(), ...values.keys()])].sort(
        (a, b) => a - b,
      );
      for (const t of times)
        rows.push({
          time: iso(t),
          vault: v,
          name: d.name,
          period,
          accountValue: values.get(t) ?? null,
          pnl: pnl.get(t) ?? null,
        });
    }
    await output(rows);
    return;
  }

  const parseDate = (s: string, label: string): number => {
    if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s))
      throw new Error("--" + label + " must be an ISO date.");
    const t = Date.parse(s.length === 10 ? s + "T00:00:00Z" : s);
    if (!Number.isFinite(t)) throw new Error("Invalid --" + label + ".");
    return t;
  };
  const end = o.until ? parseDate(o.until, "until") : Date.now();
  const days = numeric(o.days, 30, "days", 0.0001);
  const start = o.since
    ? parseDate(o.since, "since")
    : end - Math.round(days * DAY);

  if (command === "history" || command === "flows") {
    if (start > end)
      throw new Error("The start time must be before the end time.");
    let rows: FlowRow[];
    let warnings: string[] = [];
    if (o.input) {
      const data: unknown = JSON.parse(await readFile(o.input, "utf8"));
      if (
        !data ||
        typeof data !== "object" ||
        !("history" in data) ||
        !isFlows(data.history)
      )
        throw new Error(
          "--input must be a JSON file saved by the history command.",
        );
      rows = data.history;
      if (
        "network" in data &&
        data.network !== (testnet ? "testnet" : "mainnet")
      )
        throw new Error("The saved history is from a different network.");
      if ("warnings" in data && Array.isArray(data.warnings))
        warnings = data.warnings.map(String);
      if (o.since || o.until || o.days)
        rows = rows.filter(
          (r) => Date.parse(r.time) >= start && Date.parse(r.time) <= end,
        );
      if (o.vault) {
        const v = new Set(addresses(o.vault, "--vault"));
        rows = rows.filter(
          (r) => (r.vault !== null && v.has(r.vault)) || v.has(r.account),
        );
      }
      if (explicitUsers.length)
        rows = rows.filter((r) => explicitUsers.includes(r.account));
    } else {
      let accounts: string[];
      if (o.user) {
        accounts = [...explicitUsers];
        if (o.subaccounts) {
          for (const u of explicitUsers)
            for (const s of (await client.getSubAccounts({ user: u })) ?? [])
              accounts.push(s.subAccountUser.toLowerCase());
        }
      } else {
        accounts = [];
        for (const v of vaults())
          accounts.push(...(o.children ? await groups(client, v) : [v]));
      }
      const result = await vaultHistory(
        client,
        [...new Set(accounts)],
        start,
        end,
        integer(o["max-pages"], 30, "max-pages"),
      );
      rows = result.rows;
      warnings = result.warnings;
    }
    const types = list(o.type);
    for (const t of types)
      if (!FLOW_TYPES.includes(t))
        throw new Error("--type must contain " + FLOW_TYPES.join(", ") + ".");
    const min = numeric(o.min, 0, "min");
    rows = rows.filter(
      (r) =>
        (!types.length || types.includes(r.type)) &&
        Math.abs(Number(r.amount)) >= min,
    );
    for (const w of warnings) console.error("Incomplete: " + w);
    if (warnings.length) process.exitCode = 1;
    if (command === "flows") {
      const g = o.group ?? "type";
      if (g !== "type" && g !== "vault" && g !== "day" && g !== "account")
        throw new Error("--group must be type, vault, day or account.");
      await output(limited(summariseFlows(rows, g)));
    } else {
      const shown = limited(rows);
      if (format === "json")
        await output({
          network: testnet ? "testnet" : "mainnet",
          complete: warnings.length === 0,
          warnings,
          history: shown,
        });
      else await output(shown);
    }
    return;
  }

  const snapshot = async (selected: string[]) => {
    const vaultRows = await mapLimit(selected, async (v) =>
      summary(await details(client, v, optionalUser()), period),
    );
    const positions = filterPositions(
      await vaultPositions(client, selected, true, dexes),
    );
    return {
      time: iso(Date.now()),
      vaults: vaultRows,
      exposure: aggregate(positions),
    };
  };

  if (command === "watch") {
    const selected = vaults();
    const interval = integer(o.interval, 30, "interval");
    if (interval < 10)
      throw new Error("--interval must be at least 10 seconds.");
    const count =
      o.count === undefined ? Infinity : integer(o.count, 1, "count");
    const threshold = numeric(o.threshold, 0, "threshold");
    const stop = new AbortController();
    const abort = () => stop.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    let previous: Awaited<ReturnType<typeof snapshot>> | undefined;
    try {
      for (let i = 0; i < count && !stop.signal.aborted; i++) {
        let events: Row[] = [];
        try {
          const current = await snapshot(selected);
          if (!previous) {
            events.push({
              time: current.time,
              event: "snapshot",
              vault: selected.join(","),
              detail:
                current.vaults.length +
                " vaults, " +
                current.exposure.length +
                " markets",
            });
          } else {
            for (let j = 0; j < current.vaults.length; j++) {
              const a = previous.vaults[j];
              const b = current.vaults[j];
              for (const field of [
                "accountValue",
                "closed",
                "allowsDeposits",
                "followerEquity",
                "childVaults",
              ]) {
                if (a[field] === b[field]) continue;
                if (field === "accountValue" || field === "followerEquity") {
                  const change = Number(b[field] ?? 0) - Number(a[field] ?? 0);
                  if (change === 0 || Math.abs(change) < threshold) continue;
                }
                events.push({
                  time: current.time,
                  event: field,
                  vault: b.vault,
                  detail: String(a[field]) + " -> " + String(b[field]),
                });
              }
            }
            const key = (r: Row) => String(r.dex) + ":" + String(r.coin);
            const before = new Map(previous.exposure.map((r) => [key(r), r]));
            const after = new Map(current.exposure.map((r) => [key(r), r]));
            for (const k of new Set([...before.keys(), ...after.keys()])) {
              const a = before.get(k);
              const b = after.get(k);
              if (
                a &&
                b &&
                a.netSize === b.netSize &&
                a.positions === b.positions
              )
                continue;
              events.push({
                time: current.time,
                event: !a
                  ? "position opened"
                  : !b
                    ? "position closed"
                    : "position changed",
                vault: selected.join(","),
                detail:
                  k +
                  ": " +
                  String(a?.netSize ?? 0) +
                  " -> " +
                  String(b?.netSize ?? 0),
              });
            }
          }
          previous = current;
        } catch (e) {
          events = [
            {
              time: iso(Date.now()),
              event: "error",
              vault: selected.join(","),
              detail: errText(e),
            },
          ];
        }
        for (const e of events) {
          const line = JSON.stringify(e) + "\n";
          process.stdout.write(line);
          if (o.out) {
            await mkdir(dirname(o.out), { recursive: true });
            await appendFile(o.out, line, { mode: 0o600 });
          }
        }
        if (i < count - 1 && !stop.signal.aborted) {
          try {
            await sleep(interval * 1000, undefined, { signal: stop.signal });
          } catch (e) {
            if (!stop.signal.aborted) throw e;
          }
        }
      }
    } finally {
      process.removeListener("SIGINT", abort);
      process.removeListener("SIGTERM", abort);
    }
    return;
  }

  if (command === "serve") {
    const selected = vaults();
    const port = integer(o.port, 3000, "port");
    if (port > 65535) throw new Error("--port must be at most 65535.");
    const user = optionalUser();
    const cache = new Map<string, { expires: number; value: Promise<Row[]> }>();
    const loaders: Record<string, () => Promise<Row[]>> = {
      vaults: () =>
        mapLimit(selected, async (v) =>
          summary(await details(client, v, user), period),
        ),
      positions: async () =>
        filterPositions(await vaultPositions(client, selected, true, dexes)),
      exposure: async () =>
        aggregate(
          filterPositions(await vaultPositions(client, selected, true, dexes)),
        ),
      account: async () =>
        user ? accountVaults(client, [user], Boolean(o.subaccounts)) : [],
      flows: async () => {
        const r = await vaultHistory(
          client,
          selected,
          start,
          end,
          integer(o["max-pages"], 30, "max-pages"),
        );
        if (r.warnings.length)
          throw new Error("Incomplete history: " + r.warnings.join("; "));
        return summariseFlows(r.rows, "day");
      },
    };
    const server = createServer(async (req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end("Forbidden host");
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end("Method not allowed");
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
      if (url.pathname === "/") {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(dashboard);
        return;
      }
      const name = url.pathname.startsWith("/api/")
        ? url.pathname.slice(5)
        : "";
      if (!Object.prototype.hasOwnProperty.call(loaders, name)) {
        res.writeHead(404).end("Not found");
        return;
      }
      try {
        let entry = cache.get(name);
        if (!entry || entry.expires < Date.now()) {
          entry = { expires: Date.now() + 15_000, value: loaders[name]() };
          cache.set(name, entry);
        }
        const rows = await entry.value;
        if (url.searchParams.get("format") === "csv") {
          res
            .writeHead(200, { "content-type": "text/csv; charset=utf-8" })
            .end(csv(rows));
        } else {
          res
            .writeHead(200, {
              "content-type": "application/json; charset=utf-8",
            })
            .end(JSON.stringify(rows));
        }
      } catch (e) {
        cache.delete(name);
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  }

  if (command === "deposit" || command === "withdraw") {
    const v = oneVault();
    const users = accountUsers();
    if (users.length !== 1) throw new Error("Transfers require one account.");
    const user = users[0];
    const raw = required(o.amount, "--amount");
    if (!/^\d+(\.\d{1,6})?$/.test(raw))
      throw new Error("--amount must be USDC with at most six decimal places.");
    const [whole, fraction = ""] = raw.split(".");
    const micro = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
    if (micro <= 0n || micro > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error("Invalid transfer amount.");
    const usdc = Number(micro) / 1_000_000;
    const max = numeric(o["max-transfer"], 1000, "max-transfer");
    if (usdc > max)
      throw new Error("Amount exceeds --max-transfer (" + max + " USDC).");
    const d = await details(client, v, user);
    const notes: string[] = [];
    if (command === "deposit") {
      if (d.isClosed || !d.allowDeposits)
        throw new Error("This vault is not accepting deposits.");
    } else {
      const f = await client.getUserVaultDeposits({ user });
      const holding = f.find((x) => x.vaultAddress.toLowerCase() === v);
      if (!holding && !d.followerState)
        throw new Error("This account has no deposit in the vault.");
      const unlock = Math.max(
        d.followerState?.lockupUntil ?? 0,
        holding?.lockedUntilTimestamp ?? 0,
      );
      if (unlock > Date.now())
        throw new Error("Withdrawals are locked until " + iso(unlock) + ".");
      if (
        usdc >
        Math.min(
          Number(holding?.equity ?? d.followerState?.vaultEquity ?? 0),
          d.maxWithdrawable,
        )
      )
        throw new Error("Amount exceeds the withdrawable vault balance.");
    }
    if (d.alwaysCloseOnWithdraw && command === "withdraw")
      notes.push(
        "The vault is configured to close positions proportionally when funds are withdrawn.",
      );
    const request: TransferVaultFundsRequest = {
      vaultAddress: v,
      isDeposit: command === "deposit",
      usd: Number(micro),
    };
    const preview = {
      network: testnet ? "testnet" : "mainnet",
      account: user,
      vaultName: d.name,
      command,
      usdc: raw,
      request,
      notes,
    };
    if (!o.send) {
      await output({ dryRun: true, ...preview });
      return;
    }
    const privateKey = required(
      process.env.HYPERLIQUID_OWNER_PRIVATE_KEY,
      "HYPERLIQUID_OWNER_PRIVATE_KEY environment variable",
    );
    const signer = new RestClient({ testnet, privateKey }, { timeout: 20_000 });
    if ((await signer.getAccountAddress()).toLowerCase() !== user)
      throw new Error(
        "The signing wallet must be the owner of the requested account.",
      );
    let result: ExchangeResponse;
    try {
      result = await signer.transferVaultFunds(request);
    } catch (e) {
      throw new Error(
        "Transfer failed or its result is unknown. Check the vault history before retrying. " +
          errText(e),
      );
    }
    await output({ dryRun: false, ...preview, result });
    if (result.status !== "ok") process.exitCode = 1;
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isRows(x: unknown): x is Row[] {
  return (
    Array.isArray(x) &&
    x.every(
      (r) =>
        isRecord(r) &&
        Object.values(r).every(
          (v) =>
            v === null || ["string", "number", "boolean"].includes(typeof v),
        ),
    )
  );
}

function isFlows(x: unknown): x is FlowRow[] {
  return (
    isRows(x) &&
    x.every(
      (r) =>
        typeof r.time === "string" &&
        Number.isFinite(Date.parse(r.time)) &&
        typeof r.account === "string" &&
        typeof r.type === "string" &&
        FLOW_TYPES.includes(r.type) &&
        typeof r.amount === "string" &&
        (r.vault === null || typeof r.vault === "string"),
    )
  );
}

const dashboard = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Hyperliquid vaults</title>",
  "<style>body{font-family:system-ui;margin:2rem;color:#222}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}.wrap{overflow:auto}input{padding:8px;width:20rem;max-width:90%}</style>",
  '<h1>Hyperliquid vaults</h1><p><input id="q" aria-label="Filter rows" placeholder="Filter rows"> <button id="refresh">Refresh</button></p><main id="main"></main>',
  "<script>",
  "const titles={vaults:'Vaults',account:'Account vault holdings',exposure:'Combined market exposure',positions:'Positions',flows:'Daily capital flows'};",
  "const data={};const main=document.getElementById('main');const q=document.getElementById('q');",
  "function render(){main.replaceChildren();for(const [name,rows] of Object.entries(data)){const h=document.createElement('h2');h.textContent=titles[name];main.append(h);",
  "if(typeof rows==='string'){const p=document.createElement('p');p.textContent=rows;main.append(p);continue;}",
  "const a=document.createElement('a');a.href='/api/'+name+'?format=csv';a.textContent='Download CSV';a.download='hyperliquid-'+name+'.csv';main.append(a);",
  "const shown=rows.filter(r=>Object.values(r).some(v=>String(v??'').toLowerCase().includes(q.value.toLowerCase())));",
  "const cols=[...new Set(rows.flatMap(r=>Object.keys(r)))];const wrap=document.createElement('div');wrap.className='wrap';const t=document.createElement('table');",
  "function add(values,tag){const tr=document.createElement('tr');for(const v of values){const c=document.createElement(tag);c.textContent=String(v??'');tr.append(c);}t.append(tr);}add(cols,'th');for(const r of shown)add(cols.map(c=>r[c]),'td');wrap.append(t);main.append(wrap);}}",
  "async function refresh(){await Promise.all(Object.keys(titles).map(async name=>{try{const r=await fetch('/api/'+name);if(!r.ok)throw new Error(await r.text());data[name]=await r.json();}catch(e){data[name]=String(e);}render();}));}",
  "q.addEventListener('input',render);document.getElementById('refresh').addEventListener('click',refresh);refresh();setInterval(refresh,30000);",
  "</script></html>",
].join("\n");

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(errText(error));
    process.exitCode = 1;
  });
}
