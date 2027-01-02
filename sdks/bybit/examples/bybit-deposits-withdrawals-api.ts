import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClientV5,
  type CoinInfoV5,
  type DepositRecordV5,
  type GetDepositRecordParamsV5,
  type InternalDepositRecordV5,
  type WithdrawalRecordV5,
} from "bybit-api";

const DAY = 86_400_000;
const KINDS = ["deposit", "internal-deposit", "withdrawal"] as const;
export type Kind = (typeof KINDS)[number];
type Status = "completed" | "pending" | "failed" | "cancelled";

export interface Transfer {
  key: string;
  id: string;
  type: Kind;
  time: string | null;
  coin: string;
  amount: string;
  network: string | null;
  address: string | null;
  tag: string | null;
  txId: string | null;
  confirmations: string | null;
  status: Status;
  exchangeStatus: string;
}

export interface Archive {
  version: 1;
  userId: string;
  account: string;
  updatedAt: string;
  transfers: Transfer[];
}

interface Change {
  key: string;
  change: "added" | "updated";
  previousStatus: string | null;
  transfer: Transfer;
}

interface Page<T> {
  rows: T[];
  nextPageCursor: string;
}

const nullable = (v: string | null | undefined): string | null =>
  v === undefined || v === null || v === "" ? null : v;

function iso(v: string | undefined): string | null {
  if (!v || v === "0") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const date = new Date(n);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function deposit(d: DepositRecordV5): Transfer {
  const s = String(d.status);
  return {
    key: "deposit:" + d.id,
    id: d.id,
    type: "deposit",
    time: iso(d.successAt),
    coin: d.coin,
    amount: d.amount,
    network: nullable(d.chain),
    address: nullable(d.toAddress),
    tag: nullable(d.tag),
    txId: nullable(d.txID),
    confirmations: nullable(d.confirmations),
    status:
      s === "3" || s === "70012"
        ? "completed"
        : s === "4"
          ? "failed"
          : "pending",
    exchangeStatus: s,
  };
}

export function internalDeposit(d: InternalDepositRecordV5): Transfer {
  return {
    key: "internal-deposit:" + d.id,
    id: d.id,
    type: "internal-deposit",
    time: iso(d.createdTime),
    coin: d.coin,
    amount: d.amount,
    network: null,
    address: nullable(d.address),
    tag: null,
    txId: nullable(d.txID),
    confirmations: null,
    status:
      d.status === 2 ? "completed" : d.status === 3 ? "failed" : "pending",
    exchangeStatus: String(d.status),
  };
}

export function withdrawal(d: WithdrawalRecordV5): Transfer {
  const s = d.status;
  return {
    key: "withdrawal:" + d.withdrawId,
    id: d.withdrawId,
    type: "withdrawal",
    time: iso(d.createTime),
    coin: d.coin,
    amount: d.amount,
    network: nullable(d.chain),
    address: nullable(d.toAddress),
    tag: nullable(d.tag),
    txId: nullable(d.txID),
    confirmations: null,
    status:
      s === "success"
        ? "completed"
        : s === "Fail" || s === "Reject"
          ? "failed"
          : s === "CancelByUser"
            ? "cancelled"
            : "pending",
    exchangeStatus: s,
  };
}

async function result<T>(
  request: Promise<{ retCode: number; retMsg: string; result: T }>,
): Promise<T> {
  const response = await request;
  if (response.retCode !== 0)
    throw new Error("Bybit " + response.retCode + ": " + response.retMsg);
  if (response.result === null || response.result === undefined)
    throw new Error("Bybit returned no result.");
  return response.result;
}

const message = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

export function windows(
  start: number,
  end: number,
): { startTime: number; endTime: number }[] {
  const first = Math.floor(start / 1000) * 1000;
  const last = Math.floor(end / 1000) * 1000;
  if (first > last)
    throw new Error("The start of the period must not be after its end.");
  const out: { startTime: number; endTime: number }[] = [];
  // Deposit queries work at whole-second precision. Keep adjacent windows separate.
  for (let from = first; from <= last; from += 29 * DAY) {
    out.push({
      startTime: from,
      endTime: Math.min(last, from + 29 * DAY - 1000),
    });
  }
  return out;
}

export async function paginate<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
  maxPages: number,
  onRow: (row: T) => void,
): Promise<boolean> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const data = await fetchPage(cursor);
    if (!Array.isArray(data.rows))
      throw new Error("Bybit returned an invalid list.");
    for (const row of data.rows) onRow(row);
    if (!data.nextPageCursor) return true;
    if (seen.has(data.nextPageCursor))
      throw new Error("Bybit repeated a pagination cursor.");
    seen.add(data.nextPageCursor);
    cursor = data.nextPageCursor;
  }
  return false;
}

export interface Query {
  start: number;
  end: number;
  kinds: Kind[];
  pages: number;
  coin?: string;
  sub?: string;
}

export async function history(client: RestClientV5, q: Query) {
  const records = new Map<string, Transfer>();
  const warnings: string[] = [];
  const add = (t: Transfer) => {
    records.set(t.key, t);
  };
  for (const range of windows(q.start, q.end)) {
    for (const kind of q.kinds) {
      const base = { ...range, limit: 50, ...(q.coin ? { coin: q.coin } : {}) };
      try {
        const complete = await paginate<Transfer>(
          async (cursor) => {
            const params: GetDepositRecordParamsV5 = {
              ...base,
              ...(cursor ? { cursor } : {}),
            };
            if (kind === "deposit") {
              const data = q.sub
                ? await result(
                    client.getSubAccountDepositRecords({
                      ...params,
                      subMemberId: q.sub,
                    }),
                  )
                : await result(client.getDepositRecords(params));
              return {
                rows: data.rows.map(deposit),
                nextPageCursor: data.nextPageCursor,
              };
            }
            if (kind === "internal-deposit") {
              const data = await result(
                client.getInternalDepositRecords(params),
              );
              return {
                rows: data.rows.map(internalDeposit),
                nextPageCursor: data.nextPageCursor,
              };
            }
            const data = await result(
              client.getWithdrawalRecords({ ...params, withdrawType: 2 }),
            );
            return {
              rows: data.rows.map(withdrawal),
              nextPageCursor: data.nextPageCursor,
            };
          },
          q.pages,
          add,
        );
        if (!complete) {
          warnings.push(
            kind +
              " " +
              new Date(range.startTime).toISOString() +
              ": page limit reached; increase --pages or shorten the period.",
          );
        }
      } catch (e) {
        warnings.push(
          kind +
            " " +
            new Date(range.startTime).toISOString() +
            ": " +
            message(e),
        );
      }
    }
  }
  return { transfers: sort([...records.values()]), warnings };
}

function sort(rows: Transfer[]): Transfer[] {
  return rows.sort((a, b) => {
    if (a.time === null && b.time !== null) return -1;
    if (b.time === null && a.time !== null) return 1;
    return (
      (b.time ?? "").localeCompare(a.time ?? "") || a.key.localeCompare(b.key)
    );
  });
}

const SCALE = 18;
function decimal(value: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(value);
  if (!match) throw new Error("Unsupported decimal amount: " + value);
  return (
    BigInt(match[1]!) * 10n ** BigInt(SCALE) +
    BigInt((match[2] ?? "").padEnd(SCALE, "0"))
  );
}

function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const factor = 10n ** BigInt(SCALE);
  const fraction = (absolute % factor)
    .toString()
    .padStart(SCALE, "0")
    .replace(/0+$/, "");
  return (
    (negative ? "-" : "") +
    (absolute / factor).toString() +
    (fraction ? "." + fraction : "")
  );
}

export function summarise(rows: Transfer[]) {
  const totals = new Map<
    string,
    { deposits: bigint; withdrawals: bigint; completed: number; other: number }
  >();
  for (const row of rows) {
    const total = totals.get(row.coin) ?? {
      deposits: 0n,
      withdrawals: 0n,
      completed: 0,
      other: 0,
    };
    if (row.status === "completed") {
      if (row.type === "withdrawal") total.withdrawals += decimal(row.amount);
      else total.deposits += decimal(row.amount);
      total.completed++;
    } else total.other++;
    totals.set(row.coin, total);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([coin, t]) => ({
      coin,
      completedDeposits: formatDecimal(t.deposits),
      completedWithdrawals: formatDecimal(t.withdrawals),
      net: formatDecimal(t.deposits - t.withdrawals),
      completedCount: t.completed,
      otherCount: t.other,
    }));
}

export function merge(previous: Transfer[], current: Transfer[]) {
  const records = new Map(previous.map((t) => [t.key, t]));
  const changes: Change[] = [];
  for (const t of current) {
    const old = records.get(t.key);
    if (!old || JSON.stringify(old) !== JSON.stringify(t)) {
      changes.push({
        key: t.key,
        change: old ? "updated" : "added",
        previousStatus: old?.exchangeStatus ?? null,
        transfer: t,
      });
    }
    records.set(t.key, t);
  }
  return { transfers: sort([...records.values()]), changes };
}

async function loadArchive(
  file: string,
  userId: string,
  account: string,
): Promise<Archive | null> {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const data = JSON.parse(content) as Archive;
  if (data.version !== 1 || !Array.isArray(data.transfers))
    throw new Error("Invalid archive: " + file);
  if (data.userId !== userId || data.account !== account) {
    throw new Error(
      "This archive belongs to another Bybit account. Use a separate archive file.",
    );
  }
  return data;
}

async function save(
  file: string,
  content: string,
  exclusive = false,
): Promise<void> {
  const target = path.resolve(file);
  await mkdir(path.dirname(target), { recursive: true });
  if (exclusive) {
    await writeFile(target, content, { flag: "wx", mode: 0o600 });
    return;
  }
  const temp = target + "." + process.pid + ".tmp";
  await writeFile(temp, content, { flag: "wx", mode: 0o600 });
  try {
    await rename(temp, target);
  } catch (e) {
    await unlink(temp).catch(() => undefined);
    throw e;
  }
}

function redact(t: Transfer, hide: boolean): Transfer {
  return hide ? { ...t, address: null, tag: null } : t;
}

export function csv(rows: Transfer[]): string {
  const columns: (keyof Transfer)[] = [
    "key",
    "id",
    "type",
    "time",
    "coin",
    "amount",
    "network",
    "address",
    "tag",
    "txId",
    "confirmations",
    "status",
    "exchangeStatus",
  ];
  const cell = (v: unknown): string => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[\s]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return (
    [
      columns.join(","),
      ...rows.map((row) => columns.map((c) => cell(row[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  if (!/^\d+$/.test(value))
    throw new Error("--" + name + " must be an integer.");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be between " + min + " and " + max + ".",
    );
  }
  return n;
}

function date(name: string, value: string): number {
  const n = Date.parse(value + "T00:00:00Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(n) ||
    new Date(n).toISOString().slice(0, 10) !== value
  ) {
    throw new Error(
      "--" + name + " must be a valid UTC date in YYYY-MM-DD format.",
    );
  }
  return n;
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error("Set " + name + ".");
  return v;
}

const HELP =
  "Usage: node bybit-deposits-withdrawals-api.mts <networks|address|available|history|summary|monitor> [options]";

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      coin: { type: "string" },
      network: { type: "string" },
      sub: { type: "string" },
      type: { type: "string" },
      status: { type: "string" },
      tx: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pages: { type: "string" },
      out: { type: "string" },
      archive: { type: "string" },
      "hide-addresses": { type: "boolean" },
      seconds: { type: "string" },
      interval: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return;
  }
  const command = positionals[0];
  if (
    positionals.length !== 1 ||
    !command ||
    ![
      "networks",
      "address",
      "available",
      "history",
      "summary",
      "monitor",
    ].includes(command)
  ) {
    throw new Error(HELP);
  }
  const coin = values.coin?.toUpperCase();
  if (coin !== undefined && !/^[A-Z0-9]+$/.test(coin))
    throw new Error("Invalid --coin.");
  const sub = values.sub;
  if (sub !== undefined && !/^\d+$/.test(sub))
    throw new Error("--sub must be a numeric Bybit subaccount UID.");
  const hide = values["hide-addresses"] ?? false;
  const now = Date.now();
  let start: number;
  let end: number;
  if (values.from || values.to) {
    if (!values.from || !values.to || values.days)
      throw new Error("Use --from and --to together, without --days.");
    start = date("from", values.from);
    const endDay = date("to", values.to);
    // The --to date is inclusive.
    end = Math.min(endDay + DAY - 1000, now);
  } else {
    end = now;
    start =
      end -
      integer(
        "days",
        values.days ?? (command === "monitor" ? "7" : "30"),
        1,
        365,
      ) *
        DAY +
      1000;
  }
  windows(start, end);
  if (end - start > 365 * DAY)
    throw new Error("Choose a period of at most 365 days.");
  const pages = integer("pages", values.pages ?? "10", 1, 100);
  const kinds: Kind[] = values.type
    ? values.type.split(",").map((t) => {
        if (!(KINDS as readonly string[]).includes(t))
          throw new Error("Invalid --type: " + t);
        return t as Kind;
      })
    : sub
      ? ["deposit"]
      : [...KINDS];
  const statuses = values.status?.split(",");
  if (
    statuses?.some(
      (s) => !["completed", "pending", "failed", "cancelled"].includes(s),
    )
  ) {
    throw new Error(
      "--status must contain completed, pending, failed or cancelled.",
    );
  }
  const seconds = integer("seconds", values.seconds ?? "300", 1, 86_400);
  const interval = integer("interval", values.interval ?? "60", 15, 3600);
  if (["networks", "address", "available"].includes(command) && !coin) {
    throw new Error(command + " requires --coin.");
  }
  if (sub && command === "address" && !values.network) {
    throw new Error("A subaccount deposit address requires --network.");
  }
  if (sub && ["networks", "available"].includes(command)) {
    throw new Error(
      "--sub is supported by address, history, summary and monitor.",
    );
  }
  if (sub && kinds.some((k) => k !== "deposit")) {
    throw new Error(
      "--sub reads on-chain deposits only. For other subaccount history, run the program with that subaccount's own API key and omit --sub.",
    );
  }
  if (
    command === "monitor" &&
    (!values.archive || values.out || values.from || values.to)
  ) {
    throw new Error(
      "monitor requires --archive and uses a rolling period set by --days. It does not support --out.",
    );
  }
  const out = values.out;
  if (out && !/\.(csv|json)$/i.test(out))
    throw new Error("--out must end in .csv or .json.");
  if (
    out &&
    values.archive &&
    path.resolve(out) === path.resolve(values.archive)
  ) {
    throw new Error("--out and --archive must be different files.");
  }
  if (values.archive && !["history", "summary", "monitor"].includes(command)) {
    throw new Error("--archive is supported by history, summary and monitor.");
  }
  if (out && command !== "history" && out.toLowerCase().endsWith(".csv")) {
    throw new Error("CSV export is supported by the history command.");
  }

  const client = new RestClientV5(
    {
      key: env("BYBIT_API_KEY"),
      secret: env("BYBIT_API_SECRET"),
      throwExceptions: true,
    },
    { timeout: 15_000 },
  );
  const key = await result(client.getQueryApiKey());
  if (key.readOnly !== 1)
    throw new Error("Use a read-only Bybit API key with this program.");
  if (!key.ips?.length || key.ips.includes("*")) {
    console.error(
      "Warning: restrict this Bybit API key to specific IP addresses.",
    );
  }
  const userId = String(key.userID);
  const account = sub ?? userId;
  const print = async (data: unknown, csvRows?: Transfer[]): Promise<void> => {
    const json = JSON.stringify(data, null, 2) + "\n";
    if (out) {
      await save(
        out,
        csvRows && out.toLowerCase().endsWith(".csv") ? csv(csvRows) : json,
        true,
      );
      console.error("Saved " + out);
    } else process.stdout.write(json);
  };

  if (command === "networks" || command === "address") {
    const info = await result(client.getCoinInfo(coin!));
    const entry: CoinInfoV5 | undefined = info.rows.find(
      (c) => c.coin === coin,
    );
    if (!entry)
      throw new Error("Bybit returned no coin information for " + coin + ".");
    const networkInfo = entry.chains.map((c) => ({
      coin: entry.coin,
      network: c.chain,
      chainType: c.chainType,
      depositsEnabled: c.chainDeposit === "1",
      withdrawalsEnabled: c.chainWithdraw === "1",
      minimumDeposit: c.depositMin,
      minimumWithdrawal: c.withdrawMin,
      maximumWithdrawal: c.withdrawMax === "-1" ? null : c.withdrawMax,
      confirmations: c.confirmation,
      safeConfirmations: c.safeConfirmNumber,
      decimalPrecision: c.minAccuracy,
      contractAddress: nullable(c.contractAddress),
    }));
    if (command === "networks") {
      await print(
        networkInfo.filter(
          (c) =>
            !values.network ||
            c.network.toUpperCase() === values.network.toUpperCase() ||
            c.chainType.toUpperCase() === values.network.toUpperCase(),
        ),
      );
      return;
    }
    const addresses = sub
      ? [
          await result(
            client.getSubDepositAddress(coin!, values.network!, sub),
          ),
        ].flatMap((d) => (d.chains ? [d.chains] : []))
      : (await result(client.getMasterDepositAddress(coin!, values.network)))
          .chains;
    await print(
      addresses.map((a) => {
        const network = networkInfo.find((n) => n.network === a.chain);
        return {
          coin,
          account,
          network: a.chain,
          chainType: a.chainType,
          depositsEnabled: network?.depositsEnabled ?? null,
          minimumDeposit: network?.minimumDeposit ?? null,
          address: hide ? null : a.addressDeposit,
          tag: hide ? null : nullable(a.tagDeposit),
          contractAddress: nullable(a.contractAddress),
        };
      }),
    );
    return;
  }

  if (command === "available") {
    const data = await result(client.getWithdrawableAmount({ coin: coin! }));
    await print({ coin, ...data });
    return;
  }

  const filter = (rows: Transfer[]): Transfer[] =>
    rows.filter(
      (t) =>
        kinds.includes(t.type) &&
        (!coin || t.coin.toUpperCase() === coin) &&
        (!values.network ||
          t.network?.toUpperCase() === values.network.toUpperCase()) &&
        (!statuses || statuses.includes(t.status)) &&
        (!values.tx || t.txId === values.tx || t.id === values.tx),
    );

  let archive = values.archive
    ? await loadArchive(values.archive, userId, account)
    : null;
  const poll = async (queryStart: number, queryEnd: number) => {
    const data = await history(client, {
      start: queryStart,
      end: queryEnd,
      kinds: [...new Set(kinds)],
      pages,
      ...(coin ? { coin } : {}),
      ...(sub ? { sub } : {}),
    });
    for (const w of data.warnings) console.error(w);
    if (data.warnings.length) process.exitCode = 2;
    let changes: Change[] = [];
    if (values.archive) {
      const merged = merge(archive?.transfers ?? [], data.transfers);
      changes = merged.changes;
      archive = {
        version: 1,
        userId,
        account,
        updatedAt: new Date().toISOString(),
        transfers: merged.transfers,
      };
      await save(values.archive, JSON.stringify(archive, null, 2) + "\n");
    }
    return { ...data, changes };
  };

  if (command !== "monitor") {
    const data = await poll(start, end);
    const rows = filter(data.transfers).map((t) => redact(t, hide));
    if (command === "summary") {
      await print({
        complete: data.warnings.length === 0,
        warnings: data.warnings,
        totals: summarise(filter(data.transfers)),
      });
    } else {
      await print(
        {
          from: new Date(start).toISOString(),
          to: new Date(end).toISOString(),
          complete: data.warnings.length === 0,
          warnings: data.warnings,
          transfers: rows,
        },
        rows,
      );
    }
    return;
  }

  let stopped = false;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const deadline = Date.now() + seconds * 1000;
  const timer = setTimeout(stop, seconds * 1000);
  try {
    while (!stopped) {
      const current = Date.now();
      const data = await poll(current - (end - start), current);
      for (const change of data.changes) {
        if (filter([change.transfer]).length) {
          process.stdout.write(
            JSON.stringify({
              ...change,
              transfer: redact(change.transfer, hide),
            }) + "\n",
          );
        }
      }
      if (stopped) break;
      await new Promise<void>((resolve) => {
        const wait = setTimeout(
          () => {
            wake = undefined;
            resolve();
          },
          Math.min(interval * 1000, Math.max(0, deadline - Date.now())),
        );
        wake = () => {
          clearTimeout(wait);
          wake = undefined;
          resolve();
        };
      });
    }
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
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
