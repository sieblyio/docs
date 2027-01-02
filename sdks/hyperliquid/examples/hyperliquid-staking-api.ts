import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  type ExchangeResponse,
  type StakingHistoryEntry,
  type StakingReward,
  type ValidatorSummary,
} from "@siebly/hyperliquid-api";

const DAY = 86_400_000;
const HYPE_UNIT = 100_000_000;

export type StatsPeriod = ValidatorSummary["stats"][number][0];

export interface Validator {
  validator: string;
  signer: string;
  name: string;
  description: string;
  active: boolean;
  jailed: boolean;
  unjailableAfter: string | null;
  stakeHype: number;
  stakeSharePercent: number;
  commissionPercent: number;
  predictedAprPercent: number | null;
  uptimePercent: number | null;
  samples: number;
  recentBlocks: number;
}

export interface HistoryRow {
  time: string;
  hash: string;
  type: "deposit" | "delegate" | "undelegate" | "withdrawal";
  amountHype: number;
  validator: string | null;
  phase: string | null;
}

export interface Snapshot {
  version: 1;
  network: "mainnet" | "testnet";
  capturedAt: string;
  hypePrice: number | null;
  validators: Validator[];
  accounts: Array<Awaited<ReturnType<HyperliquidStaking["account"]>>>;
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

function numeric(value: string | number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("Invalid numeric value: " + value);
  return n;
}

function optionalNumber(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positive(
  value: string | undefined,
  fallback: number | undefined,
  label: string,
): number {
  if (value === undefined && fallback !== undefined) return fallback;
  const raw = required(value, "--" + label);
  if (!/^\d+(\.\d+)?$/.test(raw))
    throw new Error("--" + label + " must be a positive number.");
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error("--" + label + " must be positive.");
  return n;
}

function integer(
  value: string | undefined,
  fallback: number,
  label: string,
  max = 100_000,
): number {
  const n = positive(value, fallback, label);
  if (!Number.isSafeInteger(n) || n > max) {
    throw new Error(
      "--" + label + " must be an integer between 1 and " + max + ".",
    );
  }
  return n;
}

export function toHypeUnits(amount: string): number {
  if (!/^\d+(\.\d{1,8})?$/.test(amount)) {
    throw new Error(
      "Enter a positive HYPE amount with at most 8 decimal places.",
    );
  }
  const [whole, fraction = ""] = amount.split(".");
  const units =
    BigInt(whole) * BigInt(HYPE_UNIT) + BigInt(fraction.padEnd(8, "0"));
  if (units <= 0n || units > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("HYPE amount is outside the supported range.");
  }
  return Number(units);
}

function iso(time: number): string {
  return new Date(time).toISOString();
}

export function historyRow(entry: StakingHistoryEntry): HistoryRow {
  const base = {
    time: iso(entry.time),
    hash: entry.hash,
    validator: null,
    phase: null,
  };
  const delta = entry.delta;
  if ("cDeposit" in delta) {
    return {
      ...base,
      type: "deposit",
      amountHype: numeric(delta.cDeposit.amount),
    };
  }
  if ("delegate" in delta) {
    return {
      ...base,
      type: delta.delegate.isUndelegate ? "undelegate" : "delegate",
      amountHype: numeric(delta.delegate.amount),
      validator: delta.delegate.validator,
    };
  }
  if ("withdrawal" in delta) {
    return {
      ...base,
      type: "withdrawal",
      amountHype: numeric(delta.withdrawal.amount),
      phase: delta.withdrawal.phase,
    };
  }
  throw new Error("Unsupported staking history entry at " + iso(entry.time));
}

export function findValidator(
  validators: Validator[],
  query: string,
): Validator {
  const q = query.trim().toLowerCase();
  const exact = validators.filter(
    (v) => v.validator.toLowerCase() === q || v.name.toLowerCase() === q,
  );
  if (exact.length === 1) return exact[0];
  if (exact.length > 1)
    throw new Error("Several validators have this name. Use an address.");
  throw new Error(
    "Unknown validator: " +
      query +
      ". Run the validators command to list them.",
  );
}

export function normaliseValidators(
  rows: ValidatorSummary[],
  period: StatsPeriod,
): Validator[] {
  const total = rows.reduce((sum, v) => sum + v.stake, 0);
  return rows.map((v) => {
    const stats = v.stats.find(([p]) => p === period)?.[1];
    const apr = stats ? optionalNumber(stats.predictedApr) : null;
    const uptime = stats ? optionalNumber(stats.uptimeFraction) : null;
    const commission = numeric(v.commission);
    return {
      validator: v.validator,
      signer: v.signer,
      name: v.name,
      description: v.description,
      active: v.isActive,
      jailed: v.isJailed,
      unjailableAfter:
        v.unjailableAfter === null ? null : iso(v.unjailableAfter),
      stakeHype: v.stake / HYPE_UNIT,
      stakeSharePercent: total > 0 ? (v.stake / total) * 100 : 0,
      commissionPercent: commission * 100,
      predictedAprPercent: apr === null ? null : apr * 100,
      uptimePercent: uptime === null ? null : uptime * 100,
      samples: stats?.nSamples ?? 0,
      recentBlocks: v.nRecentBlocks,
    };
  });
}

export function aggregateRewards(
  rewards: StakingReward[],
  group: "none" | "day" | "month",
) {
  if (group === "none") {
    return [...rewards]
      .sort((a, b) => b.time - a.time)
      .map((r) => ({
        time: iso(r.time),
        source: r.source,
        amountHype: numeric(r.totalAmount),
      }));
  }
  const groups = new Map<
    string,
    {
      time: string;
      delegationHype: number;
      commissionHype: number;
      otherHype: number;
      totalHype: number;
      entries: number;
    }
  >();
  for (const r of rewards) {
    const time = iso(r.time).slice(0, group === "day" ? 10 : 7);
    const row = groups.get(time) ?? {
      time,
      delegationHype: 0,
      commissionHype: 0,
      otherHype: 0,
      totalHype: 0,
      entries: 0,
    };
    const amount = numeric(r.totalAmount);
    if (r.source === "delegation") row.delegationHype += amount;
    else if (r.source === "commission") row.commissionHype += amount;
    else row.otherHype += amount;
    row.totalHype += amount;
    row.entries += 1;
    groups.set(time, row);
  }
  return [...groups.values()].sort((a, b) => b.time.localeCompare(a.time));
}

export class HyperliquidStaking {
  readonly client: RestClient;
  constructor(readonly testnet = false) {
    this.client = new RestClient({ testnet }, { timeout: 20_000 });
  }

  async validators(period: StatsPeriod = "month"): Promise<Validator[]> {
    return normaliseValidators(
      await this.client.getValidatorSummaries(),
      period,
    );
  }

  async price(): Promise<number | null> {
    const mids = await this.client.getAllMids();
    const price = optionalNumber(mids.HYPE);
    return price !== null && price > 0 ? price : null;
  }

  async account(user: string, validators: Validator[], price: number | null) {
    const [summary, delegations, spot] = await Promise.all([
      this.client.getStakingSummary({ user }),
      this.client.getStakingDelegations({ user }),
      this.client.getSpotBalances({ user }),
    ]);
    const now = Date.now();
    const byAddress = new Map(
      validators.map((v) => [v.validator.toLowerCase(), v]),
    );
    const delegated = numeric(summary.delegated);
    const undelegated = numeric(summary.undelegated);
    const pending = numeric(summary.totalPendingWithdrawal);
    const hype = spot.balances.find((b) => b.coin === "HYPE");
    const spotHype = hype ? numeric(hype.total) : 0;
    const heldHype = hype ? numeric(hype.hold) : 0;
    const warnings: string[] = [];
    const rows = delegations
      .map((d) => {
        const v = byAddress.get(d.validator.toLowerCase());
        const amount = numeric(d.amount);
        if (!v)
          warnings.push(
            "Delegated validator is absent from the validator list: " +
              d.validator,
          );
        else {
          if (v.jailed) warnings.push(v.name + " is jailed.");
          else if (!v.active) warnings.push(v.name + " is inactive.");
        }
        return {
          validator: d.validator,
          name: v?.name ?? d.validator,
          amountHype: amount,
          allocationPercent: delegated > 0 ? (amount / delegated) * 100 : 0,
          lockedUntil: iso(d.lockedUntilTimestamp),
          locked: d.lockedUntilTimestamp > now,
          active: v?.active ?? false,
          jailed: v?.jailed ?? false,
          predictedAprPercent: v?.predictedAprPercent ?? null,
        };
      })
      .sort((a, b) => b.amountHype - a.amountHype);
    const stakingHype = delegated + undelegated + pending;
    const estimatedAnnualHype = rows.reduce(
      (sum, d) =>
        sum +
        (d.active && !d.jailed && d.predictedAprPercent !== null
          ? (d.amountHype * d.predictedAprPercent) / 100
          : 0),
      0,
    );
    return {
      user,
      spotHype,
      heldSpotHype: heldHype,
      delegatedHype: delegated,
      undelegatedHype: undelegated,
      pendingWithdrawalHype: pending,
      pendingWithdrawals: summary.nPendingWithdrawals,
      stakingHype,
      totalHype: stakingHype + spotHype,
      hypePrice: price,
      stakingValueUsd: price === null ? null : stakingHype * price,
      totalValueUsd: price === null ? null : (stakingHype + spotHype) * price,
      estimatedAnnualHype,
      delegations: rows,
      warnings,
    };
  }

  async snapshot(users: string[], period: StatsPeriod): Promise<Snapshot> {
    const [validators, price] = await Promise.all([
      this.validators(period),
      this.price(),
    ]);
    const accounts: Snapshot["accounts"] = [];
    for (const user of users)
      accounts.push(await this.account(user, validators, price));
    return {
      version: 1,
      network: this.testnet ? "testnet" : "mainnet",
      capturedAt: new Date().toISOString(),
      hypePrice: price,
      validators,
      accounts,
    };
  }
}

export function compareSnapshots(before: Snapshot, after: Snapshot) {
  if (before.network !== after.network) {
    throw new Error("Cannot compare snapshots from different networks.");
  }
  const changes: Array<{
    subject: string;
    change: string;
    field: string;
    before: string | number | boolean | null;
    after: string | number | boolean | null;
  }> = [];
  const previous = new Map(
    before.validators.map((v) => [v.validator.toLowerCase(), v]),
  );
  const current = new Map(
    after.validators.map((v) => [v.validator.toLowerCase(), v]),
  );
  for (const [key, v] of current) {
    const old = previous.get(key);
    if (!old) {
      changes.push({
        subject: v.name,
        change: "validator added",
        field: "validator",
        before: null,
        after: v.validator,
      });
      continue;
    }
    for (const field of [
      "active",
      "jailed",
      "commissionPercent",
      "predictedAprPercent",
      "stakeHype",
    ] as const) {
      if (old[field] !== v[field]) {
        changes.push({
          subject: v.name,
          change: "validator changed",
          field,
          before: old[field],
          after: v[field],
        });
      }
    }
  }
  for (const [key, v] of previous) {
    if (!current.has(key)) {
      changes.push({
        subject: v.name,
        change: "validator removed",
        field: "validator",
        before: v.validator,
        after: null,
      });
    }
  }
  for (const account of after.accounts) {
    const old = before.accounts.find((a) => a.user === account.user);
    if (!old) continue;
    for (const field of [
      "spotHype",
      "delegatedHype",
      "undelegatedHype",
      "pendingWithdrawalHype",
      "pendingWithdrawals",
    ] as const) {
      if (old[field] !== account[field]) {
        changes.push({
          subject: account.user,
          change: "account changed",
          field,
          before: old[field],
          after: account[field],
        });
      }
    }
    const oldDelegations = new Map(
      old.delegations.map((d) => [d.validator.toLowerCase(), d]),
    );
    const newDelegations = new Map(
      account.delegations.map((d) => [d.validator.toLowerCase(), d]),
    );
    for (const key of new Set([
      ...oldDelegations.keys(),
      ...newDelegations.keys(),
    ])) {
      const a = oldDelegations.get(key);
      const b = newDelegations.get(key);
      if ((a?.amountHype ?? 0) !== (b?.amountHype ?? 0)) {
        changes.push({
          subject: account.user,
          change: "delegation changed",
          field: key,
          before: a?.amountHype ?? 0,
          after: b?.amountHype ?? 0,
        });
      }
      if (a?.locked && b && !b.locked) {
        changes.push({
          subject: account.user,
          change: "delegation unlocked",
          field: key,
          before: true,
          after: false,
        });
      }
    }
  }
  return changes;
}

async function readSnapshot(file: string): Promise<Snapshot> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    typeof data !== "object" ||
    data === null ||
    !("version" in data) ||
    data.version !== 1 ||
    !("network" in data) ||
    (data.network !== "mainnet" && data.network !== "testnet") ||
    !("validators" in data) ||
    !Array.isArray(data.validators) ||
    !("accounts" in data) ||
    !Array.isArray(data.accounts)
  ) {
    throw new Error("Not a staking snapshot: " + file);
  }
  return data as Snapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function csv(rows: unknown[]): string {
  const records = rows.filter(isRecord);
  const keys = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    let text = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      keys.map(cell).join(","),
      ...records.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}

function round(value: unknown): unknown {
  return typeof value === "number" && !Number.isInteger(value)
    ? Number(value.toFixed(6))
    : value;
}

const HELP = [
  "Usage: node hyperliquid-staking-api.mts <command> [options]",
  "Commands: validators, validator, account, rewards, history, estimate,",
  "          snapshot, diff, watch, serve, deposit, delegate, undelegate, withdraw",
  "Options: --user 0xADDRESS[,0xADDRESS] --validator NAME_OR_ADDRESS",
  "         --period day|week|month --sort stake|apr|commission|uptime",
  "         --search TEXT --all --max-commission PERCENT --min-uptime PERCENT",
  "         --limit 20 --days 30 --group none|day|month --source delegation|commission",
  "         --amount HYPE --compound --before FILE --after FILE",
  "         --interval 60 --count 5 --port 3000 --testnet --send",
  "         --format json|csv|table --out FILE",
  "Signed commands default to a preview. Add --send to submit an action.",
].join("\n");

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Hyperliquid staking dashboard</title><style>" +
  "body{font:16px system-ui;margin:2rem;color:#222}input{padding:.5rem;width:20rem}" +
  "table{border-collapse:collapse;width:100%;margin-top:1rem}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}" +
  '</style><h1>Hyperliquid staking dashboard</h1><p id="status"></p>' +
  '<input id="search" placeholder="Search validators" aria-label="Search validators">' +
  "<table><thead><tr><th>Validator</th><th>Stake (HYPE)</th><th>Share (%)</th>" +
  "<th>Commission (%)</th><th>Predicted APR (%)</th>" +
  '<th>Uptime (%)</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table>' +
  '<div id="accounts"></div><script>' +
  'const fmt=v=>v===null?"n/a":Number(v).toLocaleString("en-GB",{maximumFractionDigits:3});' +
  'async function load(){try{const r=await fetch("/api/validators?q="+encodeURIComponent(document.getElementById("search").value));' +
  'if(!r.ok)throw new Error(await r.text());const rows=await r.json();const body=document.getElementById("rows");body.replaceChildren();' +
  'for(const v of rows){const tr=document.createElement("tr");for(const value of [v.name,fmt(v.stakeHype),fmt(v.stakeSharePercent),fmt(v.commissionPercent),v.predictedAprPercent===null?"n/a":fmt(v.predictedAprPercent),v.uptimePercent===null?"n/a":fmt(v.uptimePercent),v.jailed?"Jailed":v.active?"Active":"Inactive"]){const td=document.createElement("td");td.textContent=value;tr.append(td);}' +
  'body.append(tr);}const a=await fetch("/api/accounts");if(!a.ok)throw new Error(await a.text());const accounts=await a.json();' +
  'const el=document.getElementById("accounts");el.replaceChildren();for(const x of accounts){const p=document.createElement("p");p.textContent=x.user+": "+fmt(x.delegatedHype)+" HYPE delegated, "+fmt(x.undelegatedHype)+" undelegated, "+fmt(x.pendingWithdrawalHype)+" pending withdrawal";el.append(p);}' +
  'document.getElementById("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");' +
  '}catch(e){document.getElementById("status").textContent=String(e);}}' +
  'document.getElementById("search").addEventListener("input",load);load();setInterval(load,30000);' +
  "</script></html>";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      user: { type: "string" },
      validator: { type: "string" },
      period: { type: "string", default: "month" },
      sort: { type: "string", default: "stake" },
      search: { type: "string" },
      all: { type: "boolean", default: false },
      "max-commission": { type: "string" },
      "min-uptime": { type: "string" },
      limit: { type: "string" },
      days: { type: "string" },
      group: { type: "string", default: "none" },
      source: { type: "string" },
      amount: { type: "string" },
      compound: { type: "boolean", default: false },
      before: { type: "string" },
      after: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      port: { type: "string" },
      testnet: { type: "boolean", default: false },
      send: { type: "boolean", default: false },
      format: { type: "string", default: "json" },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return;
  }
  if (positionals.length !== 1) throw new Error("Use one command. See --help.");
  const command = positionals[0];
  const period = values.period;
  if (period !== "day" && period !== "week" && period !== "month") {
    throw new Error("--period must be day, week or month.");
  }
  const format = values.format;
  if (format !== "json" && format !== "csv" && format !== "table") {
    throw new Error("--format must be json, csv or table.");
  }
  const staking = new HyperliquidStaking(values.testnet);
  const client = staking.client;

  function users(): string[] {
    const raw = required(
      values.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
      "--user",
    );
    return [...new Set(raw.split(",").map((u) => address(u, "--user")))];
  }
  function oneUser(): string {
    const list = users();
    if (list.length !== 1)
      throw new Error("This command accepts one account address.");
    return list[0];
  }
  async function output(data: unknown) {
    let text: string;
    if (format === "json") text = JSON.stringify(data, null, 2) + "\n";
    else {
      const rows = Array.isArray(data) ? data : [data];
      if (format === "csv") text = csv(rows);
      else {
        console.table(
          rows.map((row) =>
            isRecord(row)
              ? Object.fromEntries(
                  Object.entries(row).map(([k, v]) => [
                    k,
                    typeof v === "object" && v !== null
                      ? JSON.stringify(v)
                      : round(v),
                  ]),
                )
              : row,
          ),
        );
        if (!values.out) return;
        text = JSON.stringify(data, null, 2) + "\n";
      }
    }
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text);
      console.error("Saved " + values.out);
    } else process.stdout.write(text);
  }

  if (command === "validators") {
    let rows = await staking.validators(period);
    if (!values.all) rows = rows.filter((v) => v.active && !v.jailed);
    if (values.search) {
      const q = values.search.toLowerCase();
      rows = rows.filter((v) =>
        [v.name, v.validator, v.description].some((s) =>
          s.toLowerCase().includes(q),
        ),
      );
    }
    for (const option of ["max-commission", "min-uptime"] as const) {
      const raw = values[option];
      if (raw === undefined) continue;
      const n = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) {
        throw new Error("--" + option + " must be between 0 and 100.");
      }
      rows = rows.filter((v) =>
        option === "max-commission"
          ? v.commissionPercent <= n
          : v.uptimePercent !== null && v.uptimePercent >= n,
      );
    }
    switch (values.sort) {
      case "stake":
        rows.sort((a, b) => b.stakeHype - a.stakeHype);
        break;
      case "apr":
        rows.sort((a, b) => {
          if (a.predictedAprPercent === b.predictedAprPercent) return 0;
          return (b.predictedAprPercent ?? -Infinity) >
            (a.predictedAprPercent ?? -Infinity)
            ? 1
            : -1;
        });
        break;
      case "commission":
        rows.sort((a, b) => a.commissionPercent - b.commissionPercent);
        break;
      case "uptime":
        rows.sort((a, b) => (b.uptimePercent ?? -1) - (a.uptimePercent ?? -1));
        break;
      default:
        throw new Error("--sort must be stake, apr, commission or uptime.");
    }
    await output(rows.slice(0, integer(values.limit, 20, "limit")));
    return;
  }

  if (command === "validator") {
    const raw = await client.getValidatorSummaries();
    const v = findValidator(
      normaliseValidators(raw, period),
      required(values.validator, "--validator"),
    );
    const original = raw.find((r) => r.validator === v.validator);
    await output({
      ...v,
      periods:
        original?.stats.map(([p, stats]) => ({
          period: p,
          predictedAprPercent: numeric(stats.predictedApr) * 100,
          uptimePercent: numeric(stats.uptimeFraction) * 100,
          samples: stats.nSamples,
        })) ?? [],
    });
    return;
  }

  if (command === "account") {
    const snapshot = await staking.snapshot(users(), period);
    await output(snapshot.accounts);
    return;
  }

  if (command === "rewards" || command === "history") {
    const user = oneUser();
    const since =
      values.days === undefined
        ? 0
        : Date.now() - positive(values.days, undefined, "days") * DAY;
    const limit = integer(values.limit, 100_000, "limit");
    if (command === "rewards") {
      const group = values.group;
      if (group !== "none" && group !== "day" && group !== "month") {
        throw new Error("--group must be none, day or month.");
      }
      const rewards = (await client.getStakingRewards({ user })).filter(
        (r) =>
          r.time >= since && (!values.source || r.source === values.source),
      );
      await output(aggregateRewards(rewards, group).slice(0, limit));
    } else {
      let rows = (await client.getStakingHistory({ user }))
        .filter((h) => h.time >= since)
        .sort((a, b) => b.time - a.time)
        .map(historyRow);
      if (values.validator) {
        const v = /^0x[a-fA-F0-9]{40}$/.test(values.validator)
          ? values.validator.toLowerCase()
          : findValidator(
              await staking.validators(period),
              values.validator,
            ).validator.toLowerCase();
        rows = rows.filter((r) => r.validator?.toLowerCase() === v);
      }
      await output(rows.slice(0, limit));
    }
    return;
  }

  if (command === "estimate") {
    const amount = toHypeUnits(required(values.amount, "--amount")) / HYPE_UNIT;
    const days = integer(values.days, 30, "days", 3650);
    const [validators, price] = await Promise.all([
      staking.validators(period),
      staking.price(),
    ]);
    const list = values.validator
      ? [findValidator(validators, values.validator)]
      : validators.filter((v) => v.active && !v.jailed);
    const rows = list.map((v) => {
      const apr = v.predictedAprPercent;
      let balance: number | null = null;
      if (apr !== null && v.active && !v.jailed) {
        const annual = apr / 100;
        balance = values.compound
          ? amount * Math.pow(1 + annual / 365, days)
          : amount * (1 + (annual * days) / 365);
      }
      const reward = balance === null ? null : balance - amount;
      return {
        validator: v.validator,
        name: v.name,
        active: v.active,
        jailed: v.jailed,
        days,
        startingHype: amount,
        predictedAprPercent: apr,
        dailyCompounding: values.compound,
        estimatedRewardHype: reward,
        estimatedEndingHype: balance,
        estimatedRewardUsd:
          reward === null || price === null ? null : reward * price,
      };
    });
    await output(rows);
    return;
  }

  if (command === "snapshot") {
    const file = required(values.out, "--out");
    const snapshot = await staking.snapshot(
      values.user || process.env.HYPERLIQUID_ACCOUNT_ADDRESS ? users() : [],
      period,
    );
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(snapshot, null, 2) + "\n");
    console.error("Saved " + file);
    return;
  }

  if (command === "diff") {
    const before = await readSnapshot(required(values.before, "--before"));
    let after: Snapshot;
    if (values.after) after = await readSnapshot(values.after);
    else {
      const network = values.testnet ? "testnet" : "mainnet";
      if (before.network !== network)
        throw new Error(
          "The snapshot belongs to another network. Match --testnet.",
        );
      after = await staking.snapshot(
        before.accounts.map((a) => address(a.user)),
        period,
      );
    }
    await output(compareSnapshots(before, after));
    return;
  }

  if (command === "watch") {
    const interval = integer(values.interval, 60, "interval", 86_400);
    if (interval < 10)
      throw new Error("--interval must be at least 10 seconds.");
    const count =
      values.count === undefined ? Infinity : integer(values.count, 1, "count");
    const list =
      values.user || process.env.HYPERLIQUID_ACCOUNT_ADDRESS ? users() : [];
    let stopped = false;
    const controller = new AbortController();
    const stop = () => {
      stopped = true;
      controller.abort();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let previous: Snapshot | undefined;
    try {
      for (let i = 0; i < count && !stopped; i++) {
        let record: unknown;
        try {
          const current = await staking.snapshot(list, period);
          record = previous
            ? {
                time: current.capturedAt,
                network: current.network,
                changes: compareSnapshots(previous, current),
              }
            : {
                time: current.capturedAt,
                network: current.network,
                initial: current,
              };
          previous = current;
        } catch (error) {
          record = {
            time: new Date().toISOString(),
            error: error instanceof Error ? error.message : String(error),
          };
        }
        const line = JSON.stringify(record) + "\n";
        process.stdout.write(line);
        if (values.out) {
          await mkdir(dirname(values.out), { recursive: true });
          await appendFile(values.out, line);
        }
        if (i + 1 < count && !stopped) {
          try {
            await sleep(interval * 1000, undefined, {
              signal: controller.signal,
            });
          } catch (error) {
            if (!stopped) throw error;
          }
        }
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }

  if (command === "serve") {
    const port = integer(values.port, 3000, "port", 65535);
    const selectedPeriod: StatsPeriod = period;
    const list =
      values.user || process.env.HYPERLIQUID_ACCOUNT_ADDRESS ? users() : [];
    let cached: { at: number; data: Promise<Snapshot> } | undefined;
    function getSnapshot(): Promise<Snapshot> {
      if (!cached || Date.now() - cached.at > 15_000) {
        const data = staking.snapshot(list, selectedPeriod);
        cached = { at: Date.now(), data };
        data.catch(() => {
          if (cached?.data === data) cached = undefined;
        });
      }
      return cached.data;
    }
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405, { Allow: "GET" }).end("Method not allowed");
          return;
        }
        const host = req.headers.host ?? "";
        if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
          res.writeHead(403).end("Forbidden host");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname === "/") {
          res
            .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            .end(dashboard);
          return;
        }
        let data: unknown;
        if (url.pathname === "/api/validators") {
          const q = (url.searchParams.get("q") ?? "").toLowerCase();
          data = (await getSnapshot()).validators
            .filter(
              (v) =>
                v.name.toLowerCase().includes(q) ||
                v.validator.toLowerCase().includes(q),
            )
            .sort((a, b) => b.stakeHype - a.stakeHype);
        } else if (url.pathname === "/api/accounts")
          data = (await getSnapshot()).accounts;
        else if (url.pathname === "/api/snapshot") data = await getSnapshot();
        else {
          res.writeHead(404).end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(data));
      } catch (error) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(error instanceof Error ? error.message : "Request failed");
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    console.error("Hyperliquid staking dashboard: http://127.0.0.1:" + port);
    return;
  }

  if (
    command === "deposit" ||
    command === "delegate" ||
    command === "undelegate" ||
    command === "withdraw"
  ) {
    const user = oneUser();
    const amount = required(values.amount, "--amount");
    const wei = toHypeUnits(amount);
    const hype = wei / HYPE_UNIT;
    const [validators, summary, delegations, spot] = await Promise.all([
      staking.validators(period),
      client.getStakingSummary({ user }),
      client.getStakingDelegations({ user }),
      client.getSpotBalances({ user }),
    ]);
    let validator: Validator | undefined;
    let available: number;
    if (command === "deposit") {
      const balance = spot.balances.find((b) => b.coin === "HYPE");
      available = balance ? numeric(balance.total) - numeric(balance.hold) : 0;
    } else if (command === "delegate" || command === "withdraw") {
      available = numeric(summary.undelegated);
    } else {
      available = 0;
    }
    if (command === "delegate" || command === "undelegate") {
      validator = findValidator(
        validators,
        required(values.validator, "--validator"),
      );
    }
    if (command === "delegate" && validator) {
      if (!validator.active || validator.jailed)
        throw new Error("The selected validator is inactive or jailed.");
    }
    if (command === "undelegate" && validator) {
      const delegation = delegations.find(
        (d) => d.validator.toLowerCase() === validator!.validator.toLowerCase(),
      );
      if (!delegation) throw new Error("No delegation to this validator.");
      if (delegation.lockedUntilTimestamp > Date.now()) {
        throw new Error(
          "This delegation is locked until " +
            iso(delegation.lockedUntilTimestamp) +
            ".",
        );
      }
      available = numeric(delegation.amount);
    }
    if (hype > available) {
      throw new Error(
        "Insufficient available HYPE: " +
          available +
          " available, " +
          amount +
          " requested.",
      );
    }
    const preview = {
      network: values.testnet ? "testnet" : "mainnet",
      user,
      action: command,
      amountHype: amount,
      wei,
      validator: validator?.validator ?? null,
    };
    if (!values.send) {
      await output({ dryRun: true, ...preview });
      return;
    }
    const privateKey = required(
      process.env.HYPERLIQUID_OWNER_PRIVATE_KEY,
      "HYPERLIQUID_OWNER_PRIVATE_KEY environment variable",
    );
    const signer = new RestClient(
      { testnet: values.testnet, privateKey },
      { timeout: 20_000 },
    );
    if ((await signer.getAccountAddress()).toLowerCase() !== user) {
      throw new Error(
        "The signing wallet must be the owner of the requested account.",
      );
    }
    let result: ExchangeResponse;
    try {
      if (command === "deposit")
        result = await signer.depositIntoStaking({ wei });
      else if (command === "withdraw")
        result = await signer.withdrawFromStaking({ wei });
      else {
        result = await signer.delegateOrUndelegateStake({
          isUndelegate: command === "undelegate",
          validator: required(validator, "--validator").validator,
          wei,
        });
      }
    } catch (error) {
      throw new Error(
        "The request outcome is unknown. Check the staking summary and history before retrying. " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    await output(result);
    if (result.status !== "ok") process.exitCode = 1;
    return;
  }

  throw new Error("Unknown command: " + command + ". Use --help.");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
