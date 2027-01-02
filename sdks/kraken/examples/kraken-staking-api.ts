import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  SpotClient,
  type SpotAPISuccessResponse,
  type SpotEarnAllocation,
  type SpotEarnStrategy,
  type SpotGetLedgersInfoParams,
  type SpotLedgerEntry,
  type SpotListEarnStrategiesParams,
} from "@siebly/kraken-api";

type LockType = SpotEarnStrategy["lock_type"]["type"];
type Value = string | number | boolean | null;
type Row = Record<string, Value>;

interface Snapshot {
  kind: "kraken-earn-allocations";
  recordedAt: string;
  convertedAsset: string;
  rows: Row[];
}

function unwrap<T>(response: SpotAPISuccessResponse<T>): T {
  if (response.error?.length) throw new Error(response.error.join(", "));
  if (response.result === undefined || response.result === null) {
    throw new Error("Kraken returned no result.");
  }
  return response.result;
}

const scale = 18;

export function decimal(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error("Invalid decimal amount: " + value);
  const fraction = match[3] ?? "";
  if (fraction.length > scale)
    throw new Error("Too many decimal places: " + value);
  const amount = BigInt(match[2]! + fraction.padEnd(scale, "0"));
  return match[1] ? -amount : amount;
}

export function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value)
    .toString()
    .padStart(scale + 1, "0");
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}

export async function listStrategies(
  client: SpotClient,
  filters: SpotListEarnStrategiesParams = {},
): Promise<SpotEarnStrategy[]> {
  const found = new Map<string, SpotEarnStrategy>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = unwrap(
      await client.getEarnStrategies({
        ...filters,
        ...(cursor ? { cursor } : {}),
      }),
    );
    for (const item of page.items) found.set(item.id, item);
    cursor = page.next_cursor || undefined;
    if (cursor) {
      if (seen.has(cursor))
        throw new Error("Kraken repeated a strategies cursor.");
      seen.add(cursor);
    }
  } while (cursor);
  return [...found.values()];
}

function days(seconds: number | undefined): number | null {
  return seconds === undefined
    ? null
    : Math.round((seconds / 86400) * 1000) / 1000;
}

export function strategyRow(strategy: SpotEarnStrategy): Row {
  const lock = strategy.lock_type;
  return {
    strategyId: strategy.id,
    asset: strategy.asset,
    lockType: lock.type,
    yieldSource: strategy.yield_source.type,
    aprLowPercent: strategy.apr_estimate?.low ?? null,
    aprHighPercent: strategy.apr_estimate?.high ?? null,
    bondingDays: days(lock.bonding_period),
    exitQueueDays: days(lock.exit_queue_period),
    unbondingDays: days(lock.unbonding_period),
    payoutEveryDays: days(lock.payout_frequency),
    minimumUsd: strategy.user_min_allocation ?? null,
    userCap: strategy.user_cap ?? null,
    autoCompound: strategy.auto_compound.type,
    canStake: strategy.can_allocate,
    canUnstake: strategy.can_deallocate,
    restrictions: strategy.allocation_restriction_info.join("; "),
  };
}

export function allocationRow(
  allocation: SpotEarnAllocation,
  strategy: SpotEarnStrategy | undefined,
  convertedAsset: string,
): Row {
  const amounts = allocation.amount_allocated;
  let earning: string | null = null;
  if (strategy) {
    let value = decimal(amounts.total.native);
    if (amounts.bonding && !strategy.lock_type.bonding_rewards) {
      value -= decimal(amounts.bonding.native);
    }
    if (amounts.unbonding && !strategy.lock_type.unbonding_rewards) {
      value -= decimal(amounts.unbonding.native);
    }
    if (amounts.pending) value -= decimal(amounts.pending.native);
    earning = formatDecimal(value < 0n ? 0n : value);
  }
  const exits = [
    ...(amounts.exit_queue?.allocations ?? []),
    ...(amounts.unbonding?.allocations ?? []),
  ]
    .map((entry) => entry.expires)
    .filter(Boolean)
    .sort();

  return {
    strategyId: allocation.strategy_id,
    asset: allocation.native_asset,
    lockType: strategy?.lock_type.type ?? null,
    allocated: amounts.total.native,
    estimatedEarning: earning,
    bonding: amounts.bonding?.native ?? "0",
    exitQueue: amounts.exit_queue?.native ?? "0",
    unbonding: amounts.unbonding?.native ?? "0",
    pending: amounts.pending?.native ?? "0",
    nextExitExpiry: exits[0] ?? null,
    totalRewarded: allocation.total_rewarded.native,
    currentPayout: allocation.payout?.accumulated_reward.native ?? null,
    estimatedPayout: allocation.payout?.estimated_reward.native ?? null,
    payoutPeriodEnd: allocation.payout?.period_end ?? null,
    convertedAsset,
    allocatedConverted: amounts.total.converted,
    rewardedConverted: allocation.total_rewarded.converted,
  };
}

export interface LedgerRow extends Row {
  id: string;
}

export async function downloadLedger(
  client: SpotClient,
  filters: SpotGetLedgersInfoParams,
  maxPages: number,
): Promise<{
  entries: Array<{ id: string } & SpotLedgerEntry>;
  complete: boolean;
}> {
  const entries = new Map<string, { id: string } & SpotLedgerEntry>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    if (pageNumber > 0) await sleep(1200);
    const page = unwrap(
      await client.getLedgersInfo({
        ...filters,
        with_cursor: true,
        ...(cursor ? { cursor } : {}),
      }),
    );
    for (const [id, entry] of Object.entries(page.ledger)) {
      entries.set(id, { id, ...entry });
    }
    cursor = page.cursor?.next || undefined;
    if (!cursor) {
      return {
        entries: [...entries.values()].sort((a, b) => a.time - b.time),
        complete: true,
      };
    }
    if (seen.has(cursor)) throw new Error("Kraken repeated a ledger cursor.");
    seen.add(cursor);
  }
  return {
    entries: [...entries.values()].sort((a, b) => a.time - b.time),
    complete: false,
  };
}

function csvCell(value: Value | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (
    typeof value === "string" &&
    /^[=+@\-\t\r]/.test(text) &&
    !/^-?\d+(\.\d+)?$/.test(text)
  ) {
    text = "'" + text;
  }
  return '"' + text.replaceAll('"', '""') + '"';
}

export function serialise(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((row) => JSON.stringify(row) + "\n").join("");
  if (format === "csv") {
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    if (!columns.length) return "";
    return (
      [
        columns.map(csvCell).join(","),
        ...rows.map((row) =>
          columns.map((column) => csvCell(row[column])).join(","),
        ),
      ].join("\n") + "\n"
    );
  }
  throw new Error("Format must be table, json, jsonl or csv.");
}

async function output(
  rows: Row[],
  format: string,
  file?: string,
): Promise<void> {
  if (!file) {
    if (format === "table") console.table(rows);
    else process.stdout.write(serialise(rows, format));
    return;
  }
  const extension = path.extname(file).slice(1).toLowerCase();
  const selected = format === "table" ? extension : format;
  const content = serialise(rows, selected);
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, content, { mode: 0o600 });
  console.error("Wrote " + rows.length + " rows to " + file);
}

function integer(
  value: string | undefined,
  fallback: number,
  name: string,
  max: number,
): number {
  const text = value ?? String(fallback);
  if (!/^\d+$/.test(text))
    throw new Error("--" + name + " must be a positive integer.");
  const number = Number(text);
  if (number < 1 || number > max)
    throw new Error("--" + name + " must be between 1 and " + max + ".");
  return number;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Missing " + name + ".");
  return value;
}

async function readSnapshot(file: string): Promise<Snapshot> {
  const data = JSON.parse(await readFile(file, "utf8")) as Partial<Snapshot>;
  if (
    data.kind !== "kraken-earn-allocations" ||
    !Array.isArray(data.rows) ||
    typeof data.convertedAsset !== "string" ||
    typeof data.recordedAt !== "string"
  ) {
    throw new Error(file + " is not a Kraken Earn allocation snapshot.");
  }
  return data as Snapshot;
}

export function compareSnapshots(before: Snapshot, after: Snapshot): Row[] {
  if (before.convertedAsset !== after.convertedAsset) {
    throw new Error("Snapshots must use the same converted asset.");
  }
  const a = new Map(before.rows.map((row) => [String(row.strategyId), row]));
  const b = new Map(after.rows.map((row) => [String(row.strategyId), row]));
  const rows: Row[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const previous = a.get(id);
    const current = b.get(id);
    const difference = (field: string): string =>
      formatDecimal(
        decimal(String(current?.[field] ?? "0")) -
          decimal(String(previous?.[field] ?? "0")),
      );
    rows.push({
      strategyId: id,
      asset: current?.asset ?? previous?.asset ?? null,
      status: !previous ? "added" : !current ? "removed" : "present",
      allocatedBefore: previous?.allocated ?? "0",
      allocatedAfter: current?.allocated ?? "0",
      allocatedChange: difference("allocated"),
      rewardedChange: difference("totalRewarded"),
    });
  }
  return rows;
}

const aliases: Record<string, string[]> = {
  BTC: ["BTC", "XBT", "XXBT"],
  XBT: ["BTC", "XBT", "XXBT"],
  XXBT: ["BTC", "XBT", "XXBT"],
  ETH: ["ETH", "XETH"],
  XETH: ["ETH", "XETH"],
  USD: ["USD", "ZUSD"],
  ZUSD: ["USD", "ZUSD"],
  EUR: ["EUR", "ZEUR"],
  ZEUR: ["EUR", "ZEUR"],
};

export async function moveFunds(
  client: SpotClient,
  action: "stake" | "unstake",
  strategyId: string,
  amount: string,
  execute: boolean,
): Promise<Row> {
  const requested = decimal(amount);
  if (requested <= 0n) throw new Error("--amount must be greater than zero.");

  const strategy = (await listStrategies(client)).find(
    (item) => item.id === strategyId,
  );
  if (!strategy) throw new Error("Strategy not found: " + strategyId);
  if (strategy.lock_type.type === "flex") {
    throw new Error(
      "Automatic Kraken rewards are managed for the whole account in the Kraken interface.",
    );
  }

  const allocations = unwrap(
    await client.getEarnAllocations({ hide_zero_allocations: true }),
  );
  const allocation = allocations.items.find(
    (item) => item.strategy_id === strategyId,
  );
  let available: bigint;

  if (action === "stake") {
    if (!strategy.can_allocate) {
      throw new Error(
        "Strategy does not accept allocations. " +
          strategy.allocation_restriction_info.join(", "),
      );
    }
    if (
      strategy.user_cap !== undefined &&
      strategy.user_cap !== null &&
      decimal(strategy.user_cap) === 0n
    ) {
      throw new Error("The account cap for this strategy is zero.");
    }
    const balances = unwrap(await client.getExtendedBalance());
    const names = aliases[strategy.asset] ?? [strategy.asset];
    const candidates = names.flatMap((name) =>
      balances[name] ? [balances[name]!] : [],
    );
    if (candidates.length > 1) {
      throw new Error(
        "Found several Spot balances for " +
          strategy.asset +
          ". Check them in Kraken.",
      );
    }
    const balance = candidates[0];
    available = balance
      ? decimal(balance.balance) -
        decimal(balance.hold_trade) -
        decimal(balance.credit_used || "0")
      : 0n;
  } else {
    if (!strategy.can_deallocate)
      throw new Error("Strategy does not currently allow deallocation.");
    if (!allocation) throw new Error("No allocation found for this strategy.");
    const amounts = allocation.amount_allocated;
    available = decimal(amounts.total.native);
    for (const part of [
      amounts.bonding,
      amounts.exit_queue,
      amounts.unbonding,
      amounts.pending,
    ]) {
      if (part) available -= decimal(part.native);
    }
  }

  if (requested > available) {
    throw new Error(
      "Requested " +
        amount +
        " " +
        strategy.asset +
        ", but only " +
        formatDecimal(available < 0n ? 0n : available) +
        " is available for this operation.",
    );
  }

  const status = unwrap(
    action === "stake"
      ? await client.getEarnAllocationStatus({ strategy_id: strategyId })
      : await client.getEarnDeallocationStatus({ strategy_id: strategyId }),
  );
  if (status.pending)
    throw new Error(
      "A previous " + action + " request is still pending for this strategy.",
    );

  const result: Row = {
    action,
    strategyId,
    asset: strategy.asset,
    amount,
    available: formatDecimal(available),
    lockType: strategy.lock_type.type,
    dryRun: !execute,
    status: "preview",
  };
  if (!execute) return result;

  const params = { amount, strategy_id: strategyId };
  const accepted = unwrap(
    action === "stake"
      ? await client.allocateEarnFunds(params)
      : await client.deallocateEarnFunds(params),
  );
  if (!accepted)
    throw new Error("Kraken did not accept the " + action + " request.");

  for (let attempt = 0; attempt < 10; attempt++) {
    await sleep(2000);
    try {
      const next = unwrap(
        action === "stake"
          ? await client.getEarnAllocationStatus({ strategy_id: strategyId })
          : await client.getEarnDeallocationStatus({ strategy_id: strategyId }),
      );
      if (!next.pending) {
        return { ...result, status: "not pending; check allocations" };
      }
    } catch (error) {
      throw new Error(
        "Kraken accepted the request, but checking its status failed. Do not resubmit it. " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return { ...result, status: "pending; check allocations later" };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string" },
      lock: { type: "string" },
      available: { type: "boolean" },
      strategy: { type: "string" },
      amount: { type: "string" },
      convert: { type: "string" },
      all: { type: "boolean" },
      days: { type: "string" },
      type: { type: "string" },
      "max-pages": { type: "string" },
      summary: { type: "boolean" },
      format: { type: "string" },
      out: { type: "string" },
      snapshot: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      execute: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "strategies";
  if (values.help) {
    console.log(
      [
        "Usage: node kraken-staking-api.mts <command> [options]",
        "  strategies  [--asset DOT] [--lock instant,bonded] [--available]",
        "  allocations [--asset DOT] [--convert USD] [--all] [--snapshot FILE]",
        "  ledger      [--days 30] [--asset DOT] [--type staking|all] [--summary] [--max-pages 20]",
        "  compare     --before FILE --after FILE",
        "  stake       --strategy ID --amount AMOUNT [--execute]",
        "  unstake     --strategy ID --amount AMOUNT [--execute]",
        "  status      --strategy ID",
        "Output: --format table|json|jsonl|csv [--out FILE]",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  const commands = [
    "strategies",
    "allocations",
    "ledger",
    "compare",
    "stake",
    "unstake",
    "status",
  ];
  if (!commands.includes(command))
    throw new Error("Unknown command: " + command);
  if (values.execute && command !== "stake" && command !== "unstake") {
    throw new Error("--execute is only valid with stake or unstake.");
  }
  if (values.snapshot && command !== "allocations") {
    throw new Error("--snapshot is only valid with allocations.");
  }

  const format = values.format ?? "table";
  if (!["table", "json", "jsonl", "csv"].includes(format)) {
    throw new Error("Format must be table, json, jsonl or csv.");
  }
  if (values.out) {
    const selected =
      format === "table"
        ? path.extname(values.out).slice(1).toLowerCase()
        : format;
    serialise([], selected);
  }

  if (command === "compare") {
    const before = await readSnapshot(required(values.before, "--before"));
    const after = await readSnapshot(required(values.after, "--after"));
    await output(compareSnapshots(before, after), format, values.out);
    return;
  }

  const client = new SpotClient({
    apiKey: required(process.env.KRAKEN_API_KEY, "KRAKEN_API_KEY"),
    apiSecret: required(process.env.KRAKEN_API_SECRET, "KRAKEN_API_SECRET"),
  });

  if (command === "strategies") {
    const locks = (values.lock ?? "").split(",").filter(Boolean);
    for (const lock of locks) {
      if (!["flex", "bonded", "timed", "instant"].includes(lock)) {
        throw new Error("Unknown lock type: " + lock);
      }
    }
    const strategies = await listStrategies(client, {
      ...(values.asset ? { asset: values.asset } : {}),
      ...(locks.length ? { lock_type: locks as LockType[] } : {}),
    });
    const rows = strategies
      .filter((strategy) => !values.available || strategy.can_allocate)
      .map(strategyRow);
    await output(rows, format, values.out);
    return;
  }

  if (command === "allocations") {
    if (
      values.snapshot &&
      values.out &&
      path.resolve(values.snapshot) === path.resolve(values.out)
    ) {
      throw new Error("--snapshot and --out must be different files.");
    }
    const strategies = await listStrategies(client);
    const allocations = unwrap(
      await client.getEarnAllocations({
        converted_asset: values.convert ?? "USD",
        hide_zero_allocations: !values.all,
      }),
    );
    const byId = new Map(strategies.map((strategy) => [strategy.id, strategy]));
    const asset = values.asset;
    const names = asset ? aliases[asset] ?? [asset] : undefined;
    const rows = allocations.items
      .filter(
        (item) =>
          !names ||
          names.includes(item.native_asset) ||
          names.includes(byId.get(item.strategy_id)?.asset ?? ""),
      )
      .map((item) =>
        allocationRow(
          item,
          byId.get(item.strategy_id),
          allocations.converted_asset,
        ),
      );
    if (values.snapshot) {
      const snapshot: Snapshot = {
        kind: "kraken-earn-allocations",
        recordedAt: new Date().toISOString(),
        convertedAsset: allocations.converted_asset,
        rows,
      };
      await mkdir(path.dirname(path.resolve(values.snapshot)), {
        recursive: true,
      });
      await writeFile(
        values.snapshot,
        JSON.stringify(snapshot, null, 2) + "\n",
        { mode: 0o600 },
      );
    }
    await output(rows, format, values.out);
    return;
  }

  if (command === "ledger") {
    const period = integer(values.days, 30, "days", 3650);
    const maxPages = integer(values["max-pages"], 20, "max-pages", 200);
    const type = values.type ?? "staking";
    if (type !== "staking" && type !== "all")
      throw new Error("--type must be staking or all.");
    const end = Math.floor(Date.now() / 1000);
    const ledger = await downloadLedger(
      client,
      {
        type,
        start: end - period * 86400,
        end,
        ...(values.asset ? { asset: values.asset } : {}),
      },
      maxPages,
    );
    if (!ledger.complete) {
      console.error(
        "Stopped at --max-pages. The result is incomplete; increase the limit or shorten --days.",
      );
      process.exitCode = 2;
    }
    const selected = ledger.entries.filter(
      (entry) => entry.type === "staking" || entry.type === "reward",
    );
    let rows: Row[];
    if (values.summary) {
      const groups = new Map<string, Row>();
      for (const entry of selected) {
        const day = new Date(entry.time * 1000).toISOString().slice(0, 10);
        const key = JSON.stringify([
          day,
          entry.asset,
          entry.type,
          entry.subtype,
        ]);
        const previous = groups.get(key);
        groups.set(key, {
          day,
          asset: entry.asset,
          type: entry.type,
          subtype: entry.subtype,
          entries: Number(previous?.entries ?? 0) + 1,
          amount: formatDecimal(
            decimal(String(previous?.amount ?? "0")) + decimal(entry.amount),
          ),
        });
      }
      rows = [...groups.values()];
    } else {
      rows = selected.map((entry) => ({
        id: entry.id,
        time: new Date(entry.time * 1000).toISOString(),
        reference: entry.refid,
        asset: entry.asset,
        type: entry.type,
        subtype: entry.subtype,
        amount: entry.amount,
        balance: entry.balance,
      }));
    }
    await output(rows, format, values.out);
    return;
  }

  const strategyId = required(values.strategy, "--strategy");
  if (command === "status") {
    const allocation = unwrap(
      await client.getEarnAllocationStatus({ strategy_id: strategyId }),
    );
    const deallocation = unwrap(
      await client.getEarnDeallocationStatus({ strategy_id: strategyId }),
    );
    await output(
      [
        {
          strategyId,
          allocationPending: allocation.pending,
          deallocationPending: deallocation.pending,
        },
      ],
      format,
      values.out,
    );
    return;
  }

  if (command === "stake" || command === "unstake") {
    const row = await moveFunds(
      client,
      command,
      strategyId,
      required(values.amount, "--amount"),
      values.execute === true,
    );
    await output([row], format, values.out);
  }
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
