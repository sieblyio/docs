import { open, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  FuturesClient,
  type FuturesAPISuccessResponse,
  type FuturesContractType,
  type FuturesOpenInterestPeriod,
} from "@siebly/htx-api";

const MARKETS = [
  "linear",
  "linear-futures",
  "coin-perpetual",
  "coin-futures",
] as const;
type Market = (typeof MARKETS)[number];
const PERIODS: readonly FuturesOpenInterestPeriod[] = [
  "60min",
  "4hour",
  "12hour",
  "1day",
];
const CONTRACT_TYPES: readonly FuturesContractType[] = [
  "this_week",
  "next_week",
  "quarter",
  "next_quarter",
];

export type HtxSource = Pick<
  FuturesClient,
  | "getLinearSwapOpenInterest"
  | "getCoinMPerpOpenInterest"
  | "getCoinMDeliveryOpenInterest"
  | "getLinearSwapHistoricalOpenInterest"
  | "getCoinMPerpHistoricalOpenInterest"
  | "getCoinMDeliveryHistoricalOpenInterest"
>;

export interface CurrentRow {
  market: Market;
  asset: string;
  contract: string;
  contracts: number;
  coins: number;
  reportedValue: number | null;
  contractsTraded24h: number;
  coinsTraded24h: number;
  turnover24h: number;
}

export interface Snapshot {
  exchange: "HTX";
  kind: "open-interest";
  retrievedAt: string;
  selection: string;
  data: CurrentRow[];
}

export interface HistoryRow {
  market: Market;
  instrument: string;
  time: string;
  period: FuturesOpenInterestPeriod;
  openInterest: number;
  unit: string;
  reportedValue: number | null;
  change: number | null;
  changePercent: number | null;
}

export interface Filters {
  market: Market | "all";
  asset?: string;
  contract?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function num(value: unknown, field: string): number {
  const n =
    typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "")
      ? Number(value)
      : NaN;
  if (!Number.isFinite(n)) throw new Error("Invalid HTX value for " + field);
  return n;
}

function unwrap<T>(response: FuturesAPISuccessResponse<T>): T {
  if (
    (response.status !== undefined && response.status !== "ok") ||
    (response.code !== undefined &&
      response.code !== 200 &&
      response.code !== 0)
  ) {
    throw new Error(
      "HTX error: " +
        (response.msg ?? response.status ?? String(response.code)),
    );
  }
  if (response.data === undefined || response.data === null)
    throw new Error("HTX returned no data");
  return response.data;
}

function choice<T extends string>(
  value: string,
  choices: readonly T[],
  name: string,
): T {
  if ((choices as readonly string[]).includes(value)) return value as T;
  throw new Error(name + " must be one of " + choices.join(", "));
}

function integer(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  }
  return value;
}

function symbol(raw: string, name: string): string {
  const value = raw.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,40}$/.test(value)) throw new Error("Invalid --" + name);
  return value;
}

function percent(change: number, previous: number): number | null {
  return previous === 0 ? null : (change / previous) * 100;
}

export async function current(
  client: HtxSource,
  filters: Filters,
): Promise<Snapshot> {
  const markets: readonly Market[] =
    filters.market === "all" ? MARKETS : [filters.market];
  const data: CurrentRow[] = [];
  for (const market of markets) {
    let rows: Array<{
      symbol: string;
      contract_code: string;
      volume: number;
      amount: number;
      value?: number;
      trade_amount: number;
      trade_volume: number;
      trade_turnover: number;
    }>;
    if (market === "linear") {
      rows = unwrap(
        await client.getLinearSwapOpenInterest({ business_type: "swap" }),
      );
    } else if (market === "linear-futures") {
      rows = unwrap(
        await client.getLinearSwapOpenInterest({ business_type: "futures" }),
      );
    } else if (market === "coin-perpetual") {
      rows = unwrap(await client.getCoinMPerpOpenInterest());
    } else {
      rows = unwrap(
        await client.getCoinMDeliveryOpenInterest(
          filters.asset ? { symbol: filters.asset } : {},
        ),
      );
    }
    if (!Array.isArray(rows))
      throw new Error("HTX returned an unexpected open interest response");
    for (const row of rows) {
      const asset = row.symbol.toUpperCase();
      const contract = row.contract_code.toUpperCase();
      if (filters.asset && asset !== filters.asset) continue;
      if (filters.contract && contract !== filters.contract) continue;
      data.push({
        market,
        asset,
        contract,
        contracts: num(row.volume, "volume"),
        coins: num(row.amount, "amount"),
        reportedValue:
          row.value === undefined || row.value === null
            ? null
            : num(row.value, "value"),
        contractsTraded24h: num(row.trade_volume, "trade_volume"),
        coinsTraded24h: num(row.trade_amount, "trade_amount"),
        turnover24h: num(row.trade_turnover, "trade_turnover"),
      });
    }
  }
  return {
    exchange: "HTX",
    kind: "open-interest",
    retrievedAt: new Date().toISOString(),
    selection: JSON.stringify(filters),
    data,
  };
}

export async function history(
  client: HtxSource,
  options: {
    market: Market;
    contract?: string;
    asset?: string;
    contractType: FuturesContractType;
    period: FuturesOpenInterestPeriod;
    limit: number;
    unit: "contracts" | "coins";
  },
): Promise<HistoryRow[]> {
  const { market, period, limit } = options;
  const common = {
    period,
    size: limit,
    amount_type: options.unit === "contracts" ? (1 as const) : (2 as const),
  };
  let ticks: Array<{
    volume: number | string;
    amount_type: number;
    ts: number;
    value?: number;
  }>;
  let instrument: string;
  let asset: string;
  if (market === "coin-futures") {
    asset = options.asset ?? "BTC";
    instrument = asset + ":" + options.contractType;
    const data = unwrap(
      await client.getCoinMDeliveryHistoricalOpenInterest({
        symbol: asset,
        contract_type: options.contractType,
        ...common,
      }),
    );
    ticks = data.tick;
  } else if (market === "linear-futures") {
    asset = options.asset ?? "BTC";
    const pair = asset + "-USDT";
    instrument = pair + ":" + options.contractType;
    const data = unwrap(
      await client.getLinearSwapHistoricalOpenInterest({
        pair,
        contract_type: options.contractType,
        ...common,
      }),
    );
    ticks = data.tick;
  } else {
    const contract =
      options.contract ??
      (options.asset ?? "BTC") + (market === "linear" ? "-USDT" : "-USD");
    const pattern =
      market === "linear" ? /^[A-Z0-9_]+-USDT$/ : /^[A-Z0-9_]+-USD$/;
    if (!pattern.test(contract)) {
      throw new Error(
        "Use a contract such as " +
          (market === "linear" ? "BTC-USDT" : "BTC-USD") +
          " for " +
          market,
      );
    }
    asset = contract.split("-")[0] ?? "";
    instrument = contract;
    const data =
      market === "linear"
        ? unwrap(
            await client.getLinearSwapHistoricalOpenInterest({
              contract_code: contract,
              ...common,
            }),
          )
        : unwrap(
            await client.getCoinMPerpHistoricalOpenInterest({
              contract_code: contract,
              ...common,
            }),
          );
    ticks = data.tick;
  }
  if (!Array.isArray(ticks))
    throw new Error("HTX returned an unexpected history response");
  const unique = new Map<number, (typeof ticks)[number]>();
  for (const tick of ticks) {
    if (tick.amount_type !== common.amount_type)
      throw new Error("HTX returned a different open interest unit");
    unique.set(num(tick.ts, "ts"), tick);
  }
  const sorted = [...unique.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-limit);
  let previous: number | undefined;
  return sorted.map(([time, tick]) => {
    const value = num(tick.volume, "volume");
    const change = previous === undefined ? null : value - previous;
    const row: HistoryRow = {
      market,
      instrument,
      time: new Date(time).toISOString(),
      period,
      openInterest: value,
      unit: options.unit === "contracts" ? "contracts" : asset,
      reportedValue:
        tick.value === undefined || tick.value === null
          ? null
          : num(tick.value, "value"),
      change,
      changePercent:
        change === null || previous === undefined
          ? null
          : percent(change, previous),
    };
    previous = value;
    return row;
  });
}

function key(row: CurrentRow): string {
  return row.market + ":" + row.contract;
}

export function compare(before: Snapshot, after: Snapshot) {
  if (before.selection === "limited" || after.selection === "limited") {
    throw new Error("Save snapshots without --limit before comparing them");
  }
  if (before.selection !== after.selection) {
    throw new Error(
      "Snapshots must use the same market, asset and contract filters",
    );
  }
  if (Date.parse(before.retrievedAt) > Date.parse(after.retrievedAt)) {
    throw new Error("The first snapshot must be older than the second");
  }
  const old = new Map(before.data.map((row) => [key(row), row]));
  const latest = new Map(after.data.map((row) => [key(row), row]));
  return [...new Set([...old.keys(), ...latest.keys()])].map((id) => {
    const a = old.get(id);
    const b = latest.get(id);
    const row = b ?? a;
    if (!row) throw new Error("Missing snapshot row");
    const change = a && b ? b.contracts - a.contracts : null;
    return {
      market: row.market,
      asset: row.asset,
      contract: row.contract,
      status: a && b ? "present" : a ? "removed" : "added",
      previousContracts: a?.contracts ?? null,
      currentContracts: b?.contracts ?? null,
      change,
      changePercent: a && change !== null ? percent(change, a.contracts) : null,
    };
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readSnapshot(file: string): Promise<Snapshot> {
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !isObject(value) ||
    value.exchange !== "HTX" ||
    value.kind !== "open-interest" ||
    typeof value.retrievedAt !== "string" ||
    !Number.isFinite(Date.parse(value.retrievedAt)) ||
    typeof value.selection !== "string" ||
    !Array.isArray(value.data)
  ) {
    throw new Error("Not an HTX open interest JSON snapshot: " + file);
  }
  const data: CurrentRow[] = value.data.map((row: unknown) => {
    if (
      !isObject(row) ||
      typeof row.market !== "string" ||
      typeof row.asset !== "string" ||
      typeof row.contract !== "string"
    ) {
      throw new Error("Invalid snapshot row in " + file);
    }
    return {
      market: choice(row.market, MARKETS, "market"),
      asset: row.asset,
      contract: row.contract,
      contracts: num(row.contracts, "contracts"),
      coins: num(row.coins, "coins"),
      reportedValue:
        row.reportedValue === null
          ? null
          : num(row.reportedValue, "reportedValue"),
      contractsTraded24h: num(row.contractsTraded24h, "contractsTraded24h"),
      coinsTraded24h: num(row.coinsTraded24h, "coinsTraded24h"),
      turnover24h: num(row.turnover24h, "turnover24h"),
    };
  });
  if (new Set(data.map(key)).size !== data.length)
    throw new Error("Duplicate contracts in " + file);
  return {
    exchange: "HTX",
    kind: "open-interest",
    retrievedAt: value.retrievedAt,
    selection: value.selection,
    data,
  };
}

function cell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function toCsv<T extends object>(
  rows: T[],
  columns: readonly (keyof T & string)[],
): string {
  return (
    [
      columns.join(","),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

const CURRENT_COLUMNS = [
  "market",
  "asset",
  "contract",
  "contracts",
  "coins",
  "reportedValue",
  "contractsTraded24h",
  "coinsTraded24h",
  "turnover24h",
] as const;
const HISTORY_COLUMNS = [
  "market",
  "instrument",
  "time",
  "period",
  "openInterest",
  "unit",
  "reportedValue",
  "change",
  "changePercent",
] as const;
const CHANGE_COLUMNS = [
  "market",
  "asset",
  "contract",
  "status",
  "previousContracts",
  "currentContracts",
  "change",
  "changePercent",
] as const;

async function output(text: string, file?: string): Promise<void> {
  if (file) await writeFile(file, text, { flag: "wx" });
  else process.stdout.write(text);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      market: { type: "string" },
      asset: { type: "string" },
      contract: { type: "string" },
      "contract-type": { type: "string" },
      period: { type: "string" },
      unit: { type: "string" },
      limit: { type: "string" },
      sort: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      count: { type: "string" },
      every: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command = "current", ...args] = positionals;
  if (values.help) {
    console.log(`Usage: node htx-open-interest-api.ts <current|history|monitor|compare> [options]
Markets: linear, linear-futures, coin-perpetual, coin-futures. Current and monitor also accept all.
Options: --market, --asset, --contract, --contract-type, --period, --unit,
--limit, --sort, --format json|csv, --out, --count, --every
Compare: node htx-open-interest-api.ts compare before.json after.json`);
    return;
  }
  const common = ["format", "out"];
  const filtersAllowed = ["market", "asset", "contract"];
  const allowed: Record<string, string[]> = {
    current: [...common, ...filtersAllowed, "sort", "limit"],
    history: [
      ...common,
      ...filtersAllowed,
      "contract-type",
      "period",
      "unit",
      "limit",
    ],
    monitor: [...filtersAllowed, "out", "count", "every"],
    compare: common,
  };
  if (!Object.prototype.hasOwnProperty.call(allowed, command))
    throw new Error("Unknown command: " + command);
  for (const name of Object.keys(values)) {
    if (!allowed[command]?.includes(name))
      throw new Error("--" + name + " is not supported by " + command);
  }
  if (args.length !== (command === "compare" ? 2 : 0))
    throw new Error("Unexpected arguments for " + command);
  const format = choice(
    values.format ?? "json",
    ["json", "csv"] as const,
    "--format",
  );
  const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

  if (command === "compare") {
    const [first, second] = args;
    if (!first || !second) throw new Error("Pass two JSON snapshot files");
    const before = await readSnapshot(first);
    const after = await readSnapshot(second);
    const data = compare(before, after);
    await output(
      format === "csv"
        ? toCsv(data, CHANGE_COLUMNS)
        : json({
            from: before.retrievedAt,
            to: after.retrievedAt,
            data,
          }),
      values.out,
    );
    return;
  }

  const asset =
    values.asset === undefined ? undefined : symbol(values.asset, "asset");
  const contract =
    values.contract === undefined
      ? undefined
      : symbol(values.contract, "contract");
  if (asset && contract && contract.split("-")[0] !== asset) {
    throw new Error("--asset and --contract refer to different assets");
  }
  const client = new FuturesClient();

  if (command === "history") {
    const market = choice(values.market ?? "linear", MARKETS, "--market");
    const dated = market === "linear-futures" || market === "coin-futures";
    if (dated && contract)
      throw new Error(
        "For dated futures history, use --asset and --contract-type instead of --contract",
      );
    if (!dated && values["contract-type"])
      throw new Error("--contract-type is only used for dated futures");
    const data = await history(client, {
      market,
      asset,
      contract,
      contractType: choice(
        values["contract-type"] ?? "this_week",
        CONTRACT_TYPES,
        "--contract-type",
      ),
      period: choice(values.period ?? "60min", PERIODS, "--period"),
      limit: integer(values.limit, "limit", 24, 1, 200),
      unit: choice(
        values.unit ?? "contracts",
        ["contracts", "coins"] as const,
        "--unit",
      ),
    });
    const first = data[0];
    const last = data[data.length - 1];
    const change =
      first && last ? last.openInterest - first.openInterest : null;
    const summary = {
      points: data.length,
      change,
      changePercent:
        first && change !== null ? percent(change, first.openInterest) : null,
      minimum: data.length
        ? Math.min(...data.map((row) => row.openInterest))
        : null,
      maximum: data.length
        ? Math.max(...data.map((row) => row.openInterest))
        : null,
    };
    await output(
      format === "csv" ? toCsv(data, HISTORY_COLUMNS) : json({ summary, data }),
      values.out,
    );
    return;
  }

  const market = choice(
    values.market ?? "linear",
    [...MARKETS, "all"] as const,
    "--market",
  );
  const filters: Filters = { market };
  if (asset) filters.asset = asset;
  if (contract) filters.contract = contract;

  if (command === "current") {
    const sort = choice(
      values.sort ?? "contracts",
      ["contracts", "coins", "contract"] as const,
      "--sort",
    );
    const snapshot = await current(client, filters);
    snapshot.data.sort((a, b) => {
      const order = sort === "contract" ? 0 : b[sort] - a[sort];
      return order || key(a).localeCompare(key(b));
    });
    if (values.limit !== undefined) {
      snapshot.data = snapshot.data.slice(
        0,
        integer(values.limit, "limit", 20, 1, 10000),
      );
      snapshot.selection = "limited";
    }
    await output(
      format === "csv" ? toCsv(snapshot.data, CURRENT_COLUMNS) : json(snapshot),
      values.out,
    );
    return;
  }

  const count = integer(values.count, "count", 10, 1, 1000);
  const every = integer(values.every, "every", 60, 5, 86400);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (values.out) file = await open(values.out, "wx");
    let previous: Snapshot | undefined;
    for (let i = 0; i < count && !controller.signal.aborted; i++) {
      const snapshot = await current(client, filters);
      const line =
        JSON.stringify({
          ...snapshot,
          changes: previous
            ? compare(previous, snapshot).filter(
                (row) => row.status !== "present" || row.change !== 0,
              )
            : [],
        }) + "\n";
      if (file) await file.writeFile(line);
      else process.stdout.write(line);
      previous = snapshot;
      if (i + 1 < count) {
        try {
          await sleep(every * 1000, undefined, { signal: controller.signal });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      }
    }
  } finally {
    await file?.close();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
