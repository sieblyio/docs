import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type PerpAccountSummaryResponse,
  type SendAssetRequest,
  type SpotBalancesResponse,
  type SubmitLimitOrderRequest,
  type TransferSpotToOrFromSubAccountRequest,
  type TransferUsdToOrFromSubAccountRequest,
  type UserFill,
} from "@siebly/hyperliquid-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function positive(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isFinite(n) || n <= 0)
    throw new Error("--" + name + " must be a positive number.");
  return n;
}

function integer(
  value: string | undefined,
  name: string,
  fallback?: number,
  min = 0,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isSafeInteger(n) || n < min)
    throw new Error(
      "--" + name + " must be an integer of at least " + min + ".",
    );
  return n;
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") {
    if (!columns.length) return "";
    return (
      [columns, ...rows.map((r) => columns.map((c) => r[c]))]
        .map((r) => r.map(csvCell).join(","))
        .join("\n") + "\n"
    );
  }
  if (format === "table") {
    if (!rows.length) return "No results.\n";
    const table = [
      columns,
      ...rows.map((r) => columns.map((c) => String(r[c] ?? ""))),
    ];
    const widths = columns.map((_, i) =>
      Math.max(...table.map((r) => (r[i] ?? "").length)),
    );
    return (
      table
        .map((r) =>
          r
            .map((c, i) => c.padEnd(widths[i] ?? 0))
            .join("  ")
            .trimEnd(),
        )
        .join("\n") + "\n"
    );
  }
  throw new Error("Format must be table, json, jsonl or csv.");
}

const round = (n: number): number => Number(n.toFixed(8));
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function need(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing --" + name + ".");
  return value.trim();
}

interface Account {
  name: string;
  address: string;
  kind: "main" | "subaccount";
  mode: string;
  perps: Map<string, PerpAccountSummaryResponse>;
  spot: SpotBalancesResponse;
}

interface Group {
  master: string;
  accounts: Account[];
}

const same = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();
const dexName = (dex: string): string => dex || "main";
const iso = (time: number): string => new Date(time).toISOString();

function address(value: string | undefined): string {
  const a = value ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!a || !/^0x[0-9a-fA-F]{40}$/.test(a))
    throw new Error(
      "Set --wallet or HYPERLIQUID_ACCOUNT_ADDRESS to a public wallet address.",
    );
  return a.toLowerCase();
}

async function loadGroup(
  client: RestClient,
  input: string | undefined,
  includeHip3 = false,
): Promise<Group> {
  const user = address(input);
  const role = await client.getUserRole({ user });
  if (role.role === "agent")
    throw new Error(
      "This is an API wallet. Use its main account: " + role.data.user,
    );
  const master =
    role.role === "subAccount" ? role.data.master.toLowerCase() : user;
  const [subs, mode, spot, main] = await Promise.all([
    client.getSubAccountsWithAllDexStates({ user: master }),
    client.getUserAbstraction({ user: master }),
    client.getSpotBalances({ user: master }),
    client.getPerpAccountSummary({ user: master }),
  ]);
  const perps = new Map<string, PerpAccountSummaryResponse>([["", main]]);
  const dexes = new Set<string>();
  for (const s of subs ?? [])
    for (const [dex] of s.dexToClearinghouseState) if (dex) dexes.add(dex);
  if (includeHip3)
    for (const d of await client.getPerpDexs()) if (d) dexes.add(d.name);
  const list = [...dexes];
  for (let i = 0; i < list.length; i += 3) {
    await Promise.all(
      list.slice(i, i + 3).map(async (dex) => {
        perps.set(
          dex,
          await client.getPerpAccountSummary({ user: master, dex }),
        );
      }),
    );
  }
  const accounts: Account[] = [
    { name: "main", address: master, kind: "main", mode, perps, spot },
  ];
  for (const s of subs ?? []) {
    accounts.push({
      name: s.name,
      address: s.subAccountUser.toLowerCase(),
      kind: "subaccount",
      mode: s.abstraction ?? "default",
      perps: new Map(s.dexToClearinghouseState),
      spot: s.spotState,
    });
  }
  return { master, accounts };
}

function select(
  group: Group,
  filter: string | undefined,
  subOnly = false,
): Account[] {
  if (filter === undefined) {
    return subOnly
      ? group.accounts.filter((a) => a.kind === "subaccount")
      : group.accounts;
  }
  const result: Account[] = [];
  for (const raw of filter.split(",")) {
    const key = raw.trim();
    if (!key) throw new Error("--sub contains an empty value.");
    const byAddress = group.accounts.filter((a) => same(a.address, key));
    const matches = byAddress.length
      ? byAddress
      : group.accounts.filter(
          (a) => a.name === key || (key === "main" && a.kind === "main"),
        );
    if (matches.length !== 1)
      throw new Error(
        "Cannot select exactly one account for " +
          key +
          ". Run list and use the account address.",
      );
    const a = matches[0]!;
    if (subOnly && a.kind !== "subaccount")
      throw new Error("Select a subaccount for this action.");
    if (!result.includes(a)) result.push(a);
  }
  return result;
}

function one(group: Group, filter: string | undefined): Account {
  const accounts = select(group, need(filter, "sub"), true);
  if (accounts.length !== 1 || !accounts[0])
    throw new Error("Select exactly one subaccount.");
  return accounts[0];
}

async function collateralMap(client: RestClient): Promise<Map<string, string>> {
  const [all, spot, dexes] = await Promise.all([
    client.getAllPerpMetadata(),
    client.getSpotMetadata(),
    client.getPerpDexs(),
  ]);
  const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
  const result = new Map<string, string>();
  dexes.forEach((d, i) => {
    const meta = all[i];
    if (meta)
      result.set(
        d?.name ?? "",
        tokens.get(meta.collateralToken) ?? String(meta.collateralToken),
      );
  });
  return result;
}

function balanceRows(
  accounts: Account[],
  collateral: Map<string, string>,
  showEmpty = false,
): Row[] {
  const rows: Row[] = [];
  for (const a of accounts) {
    for (const b of a.spot.balances) {
      const total = Number(b.total);
      const hold = Number(b.hold);
      if (!showEmpty && total === 0) continue;
      rows.push({
        account: a.name,
        address: a.address,
        mode: a.mode,
        location: "spot",
        asset: b.coin,
        amount: total,
        available: round(total - hold),
        marginUsed: hold,
      });
    }
    for (const [dex, p] of a.perps) {
      const value = Number(p.marginSummary.accountValue);
      if (
        !showEmpty &&
        value === 0 &&
        p.assetPositions.length === 0 &&
        Number(p.marginSummary.totalMarginUsed) === 0
      )
        continue;
      rows.push({
        account: a.name,
        address: a.address,
        mode: a.mode,
        location: dexName(dex),
        asset: collateral.get(dex) ?? "unknown",
        amount: value,
        available: Number(p.withdrawable),
        marginUsed: Number(p.marginSummary.totalMarginUsed),
      });
    }
  }
  return rows;
}

function listRows(group: Group): Row[] {
  return group.accounts.map((a) => ({
    account: a.name,
    kind: a.kind,
    address: a.address,
    master: group.master,
    mode: a.mode,
    spotTokens: a.spot.balances.filter((b) => Number(b.total) !== 0).length,
    positions: [...a.perps.values()].reduce(
      (n, p) => n + p.assetPositions.length,
      0,
    ),
    activeDexes: [...a.perps]
      .filter(
        ([, p]) =>
          p.assetPositions.length > 0 ||
          Number(p.marginSummary.accountValue) !== 0,
      )
      .map(([d]) => dexName(d))
      .join(","),
  }));
}

function positionRows(accounts: Account[], coin?: string): Row[] {
  const rows: Row[] = [];
  for (const a of accounts)
    for (const [dex, p] of a.perps)
      for (const { position: x } of p.assetPositions) {
        if (coin && x.coin !== coin) continue;
        const size = Number(x.szi);
        rows.push({
          account: a.name,
          address: a.address,
          dex: dexName(dex),
          coin: x.coin,
          side: size < 0 ? "short" : "long",
          size,
          entryPrice: x.entryPx === null ? null : Number(x.entryPx),
          positionValue: Number(x.positionValue),
          unrealizedPnl: Number(x.unrealizedPnl),
          leverage: x.leverage.value,
          marginMode: x.leverage.type,
          liquidationPrice:
            x.liquidationPx === null ? null : Number(x.liquidationPx),
        });
      }
  return rows;
}

function exposureRows(accounts: Account[], coin?: string): Row[] {
  const groups = new Map<
    string,
    {
      dex: string;
      coin: string;
      long: number;
      short: number;
      longValue: number;
      shortValue: number;
      pnl: number;
      accounts: number;
    }
  >();
  for (const a of accounts)
    for (const [dex, p] of a.perps)
      for (const { position: x } of p.assetPositions) {
        if (coin && x.coin !== coin) continue;
        const key = JSON.stringify([dex, x.coin]);
        let g = groups.get(key);
        if (!g) {
          g = {
            dex: dexName(dex),
            coin: x.coin,
            long: 0,
            short: 0,
            longValue: 0,
            shortValue: 0,
            pnl: 0,
            accounts: 0,
          };
          groups.set(key, g);
        }
        const size = Number(x.szi);
        if (size >= 0) {
          g.long += size;
          g.longValue += Math.abs(Number(x.positionValue));
        } else {
          g.short -= size;
          g.shortValue += Math.abs(Number(x.positionValue));
        }
        g.pnl += Number(x.unrealizedPnl);
        g.accounts++;
      }
  return [...groups.values()]
    .sort((a, b) => b.longValue + b.shortValue - (a.longValue + a.shortValue))
    .map((g) => ({
      dex: g.dex,
      coin: g.coin,
      accounts: g.accounts,
      longSize: round(g.long),
      shortSize: round(g.short),
      netSize: round(g.long - g.short),
      grossValue: round(g.longValue + g.shortValue),
      netValue: round(g.longValue - g.shortValue),
      unrealizedPnl: round(g.pnl),
      opposingPositions: g.long > 0 && g.short > 0,
    }));
}

function scaled(raw: string, decimals: number): bigint {
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(raw))
    throw new Error("--amount must be a positive decimal number.");
  const [whole = "0", fraction = ""] = raw.split(".");
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals)))
    throw new Error(
      "--amount supports at most " +
        decimals +
        " decimal places for this asset.",
    );
  const value =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.slice(0, decimals).padEnd(decimals, "0") || "0");
  if (value <= 0n) throw new Error("--amount must be greater than zero.");
  return value;
}

function unscaled(value: bigint, decimals: number): string {
  const s = value.toString().padStart(decimals + 1, "0");
  if (decimals === 0) return s;
  const whole = s.slice(0, -decimals);
  const fraction = s.slice(-decimals).replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      wallet: { type: "string" },
      sub: { type: "string" },
      coin: { type: "string" },
      dex: { type: "string" },
      name: { type: "string" },
      amount: { type: "string" },
      token: { type: "string" },
      location: { type: "string" },
      direction: { type: "string" },
      side: { type: "string" },
      size: { type: "string" },
      price: { type: "string" },
      order: { type: "string" },
      days: { type: "string" },
      before: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      empty: { type: "boolean" },
      allDexes: { type: "boolean" },
      reduceOnly: { type: "boolean" },
      testnet: { type: "boolean" },
      execute: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  const usage =
    "Usage: node hyperliquid-subaccounts-api.mts <list|balances|holdings|positions|exposure|orders|fills|summary|ledger|agents|watch|compare|serve|create|rename|transfer|distribute|place|cancel> --wallet ADDRESS [options]";
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const testnet = v.testnet ?? false;
  const client = new RestClient({ testnet }, { timeout: 15_000 });
  const format =
    v.format ??
    (v.out
      ? extname(v.out) === ".csv"
        ? "csv"
        : extname(v.out) === ".jsonl"
          ? "jsonl"
          : "json"
      : "table");
  render([], format);
  const changes = new Set([
    "create",
    "rename",
    "transfer",
    "distribute",
    "place",
    "cancel",
  ]);
  if (v.execute && !changes.has(command))
    throw new Error("--execute is only valid for account changes or orders.");

  let rows: Row[] = [];
  const group = await loadGroup(client, v.wallet, v.allDexes ?? false);
  const accounts = select(group, v.sub);

  const recentFills = async (): Promise<
    Array<{ account: Account; fills: UserFill[] }>
  > => {
    const days = integer(v.days, "days", 7, 1);
    const endTime = Date.now();
    const startTime = endTime - days * 86_400_000;
    const result: Array<{ account: Account; fills: UserFill[] }> = [];
    for (const a of accounts) {
      const fills = new Map<string, UserFill>();
      let cursor = startTime;
      for (let page = 0; page < 5; page++) {
        const batch = await client.getUserFillsByTime({
          user: a.address,
          startTime: cursor,
          endTime,
        });
        let added = 0;
        for (const f of batch) {
          const key = f.coin + ":" + f.tid + ":" + f.oid + ":" + f.time;
          if (!fills.has(key)) {
            fills.set(key, f);
            added++;
          }
        }
        if (batch.length < 2000) break;
        const last = Math.max(...batch.map((f) => f.time));
        if (!added || page === 4 || last >= endTime) {
          console.error(
            "Fill history may be incomplete for " +
              a.name +
              ". Reduce --days or narrow the time range.",
          );
          break;
        }
        cursor = last;
      }
      result.push({
        account: a,
        fills: [...fills.values()].filter((f) => !v.coin || f.coin === v.coin),
      });
    }
    return result;
  };

  if (command === "list") {
    rows = listRows(group).filter((r) =>
      accounts.some((a) => a.address === r.address),
    );
  } else if (command === "balances" || command === "holdings") {
    const collateral = await collateralMap(client);
    rows = balanceRows(accounts, collateral, v.empty ?? false);
    if (v.token) rows = rows.filter((r) => r.asset === v.token);
    if (command === "holdings") {
      const totals = new Map<string, Row>();
      for (const r of rows) {
        // Unified balances are held in Spot; keep each location separate to avoid double counting.
        const key = JSON.stringify([r.location, r.asset]);
        const prev = totals.get(key);
        if (prev) {
          prev.accounts = Number(prev.accounts) + 1;
          prev.amount = round(Number(prev.amount) + Number(r.amount));
        } else {
          totals.set(key, {
            location: r.location ?? null,
            asset: r.asset ?? null,
            accounts: 1,
            amount: r.amount ?? null,
          });
        }
      }
      rows = [...totals.values()];
    }
  } else if (command === "positions") {
    rows = positionRows(accounts, v.coin);
  } else if (command === "exposure") {
    rows = exposureRows(accounts, v.coin);
  } else if (command === "orders") {
    let dexes: string[];
    if (v.dex) dexes = v.dex.split(",").map((d) => (d === "main" ? "" : d));
    else {
      const known = new Set<string>([""]);
      for (const a of group.accounts)
        for (const d of a.perps.keys()) known.add(d);
      dexes = [...known];
    }
    for (const a of accounts) {
      for (const dex of new Set(dexes)) {
        const orders = await client.getFrontendOpenOrders({
          user: a.address,
          ...(dex ? { dex } : {}),
        });
        for (const o of orders) {
          if (v.coin && o.coin !== v.coin) continue;
          rows.push({
            account: a.name,
            address: a.address,
            dex: dexName(dex),
            coin: o.coin,
            orderId: o.oid,
            clientOrderId: o.cloid ?? null,
            side: o.side === "B" ? "buy" : "sell",
            size: Number(o.sz),
            limitPrice: Number(o.limitPx),
            orderType: o.orderType,
            reduceOnly: o.reduceOnly,
            time: iso(o.timestamp),
          });
        }
      }
    }
  } else if (command === "fills" || command === "summary") {
    const data = await recentFills();
    for (const { account: a, fills } of data) {
      if (command === "fills") {
        for (const f of fills)
          rows.push({
            time: iso(f.time),
            account: a.name,
            address: a.address,
            coin: f.coin,
            side: f.side === "B" ? "buy" : "sell",
            direction: f.dir,
            price: Number(f.px),
            size: Number(f.sz),
            value: round(Number(f.px) * Number(f.sz)),
            closedPnl: Number(f.closedPnl),
            tradeId: f.tid,
          });
      } else {
        const coins = new Map<
          string,
          { count: number; buys: number; sells: number; pnl: number }
        >();
        for (const f of fills) {
          const c = coins.get(f.coin) ?? {
            count: 0,
            buys: 0,
            sells: 0,
            pnl: 0,
          };
          const value = Number(f.px) * Number(f.sz);
          c.count++;
          if (f.side === "B") c.buys += value;
          else c.sells += value;
          c.pnl += Number(f.closedPnl);
          coins.set(f.coin, c);
        }
        for (const [coin, c] of coins)
          rows.push({
            account: a.name,
            address: a.address,
            coin,
            fills: c.count,
            buyValue: round(c.buys),
            sellValue: round(c.sells),
            closedPnl: round(c.pnl),
          });
      }
    }
    if (command === "fills")
      rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  } else if (command === "ledger") {
    const days = integer(v.days, "days", 7, 1);
    const endTime = Date.now();
    const startTime = endTime - days * 86_400_000;
    const names = new Map(group.accounts.map((a) => [a.address, a.name]));
    const seen = new Set<string>();
    for (const a of accounts) {
      let cursor = startTime;
      for (let page = 0; page < 5; page++) {
        const batch = await client.getUserNonFundingLedgerUpdates({
          user: a.address,
          startTime: cursor,
          endTime,
        });
        for (const e of batch) {
          const key = e.hash + ":" + e.time + ":" + JSON.stringify(e.delta);
          if (seen.has(key)) continue;
          seen.add(key);
          const d = e.delta;
          let from: string | null = null;
          let to: string | null = null;
          let asset: string | null = null;
          let amount: string | null = null;
          if (
            d.type === "subAccountTransfer" ||
            d.type === "internalTransfer"
          ) {
            from = d.user.toLowerCase();
            to = d.destination.toLowerCase();
            asset = "USDC";
            amount = d.usdc;
          } else if (d.type === "spotTransfer" || d.type === "send") {
            from = d.user.toLowerCase();
            to = d.destination.toLowerCase();
            asset = d.token;
            amount = d.amount;
          } else if (
            d.type === "deposit" ||
            d.type === "withdraw" ||
            d.type === "accountClassTransfer"
          ) {
            asset = "USDC";
            amount = d.usdc;
          }
          rows.push({
            time: iso(e.time),
            type: d.type,
            from: from ? names.get(from) ?? from : null,
            to: to ? names.get(to) ?? to : null,
            asset,
            amount,
            reportedBy: a.name,
            hash: e.hash,
            details:
              asset === null || d.type === "send" ? JSON.stringify(d) : null,
          });
        }
        if (batch.length < 500) break;
        const last = Math.max(...batch.map((e) => e.time));
        if (page === 4 || last <= cursor) {
          console.error("Ledger history may be incomplete for " + a.name + ".");
          break;
        }
        cursor = last;
      }
    }
    rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  } else if (command === "agents") {
    const agents = await client.getExtraAgents({ user: group.master });
    for (const a of agents)
      rows.push({
        type: "API wallet",
        name: a.name,
        address: a.address,
        expires: a.validUntil === null ? null : iso(a.validUntil),
        expired: a.validUntil !== null && a.validUntil <= Date.now(),
      });
    const multi = await client.getMultiSigSigners({ user: group.master });
    if (multi)
      for (const s of multi.authorizedUsers)
        rows.push({
          type: "multisig signer",
          name: null,
          address: s,
          expires: null,
          expired: false,
          threshold: multi.threshold,
        });
  } else if (command === "watch") {
    const samples = integer(v.samples, "samples", 10, 1);
    const every = integer(v.every, "every", 30, 10);
    if (format !== "jsonl" && format !== "table")
      throw new Error("watch supports table or jsonl output.");
    if (v.out) await mkdir(dirname(v.out), { recursive: true });
    let previous: Map<string, Row> | undefined;
    for (let i = 0; i < samples; i++) {
      const current =
        i === 0
          ? group
          : await loadGroup(client, v.wallet, v.allDexes ?? false);
      const selected = select(current, v.sub);
      const snapshot = new Map<string, Row>();
      for (const r of positionRows(selected, v.coin))
        snapshot.set(
          String(r.address) + ":" + String(r.dex) + ":" + String(r.coin),
          r,
        );
      const emitted: Row[] = [];
      const time = iso(Date.now());
      for (const [key, r] of snapshot) {
        const before = previous?.get(key);
        if (!previous || !before || before.size !== r.size)
          emitted.push({
            time,
            event: !previous ? "initial" : before ? "changed" : "opened",
            account: r.account ?? null,
            address: r.address ?? null,
            coin: r.coin ?? null,
            previousSize: before ? before.size ?? null : 0,
            size: r.size ?? null,
          });
      }
      if (previous)
        for (const [key, r] of previous)
          if (!snapshot.has(key))
            emitted.push({
              time,
              event: "closed",
              account: r.account ?? null,
              address: r.address ?? null,
              coin: r.coin ?? null,
              previousSize: r.size ?? null,
              size: 0,
            });
      if (emitted.length) {
        const text = render(emitted, format);
        if (v.out) await appendFile(v.out, text);
        else process.stdout.write(text);
      }
      previous = snapshot;
      if (i + 1 < samples) await sleep(every * 1000);
    }
    return;
  } else if (command === "compare") {
    const saved: unknown = JSON.parse(
      await readFile(need(v.before, "before"), "utf8"),
    );
    if (!Array.isArray(saved))
      throw new Error(
        "--before must contain a balances export in JSON format.",
      );
    const index = (data: unknown[]): Map<string, Row> => {
      const result = new Map<string, Row>();
      for (const item of data) {
        if (!item || typeof item !== "object")
          throw new Error("Invalid balances export.");
        const r = item as Row;
        if (
          typeof r.address !== "string" ||
          typeof r.location !== "string" ||
          typeof r.asset !== "string" ||
          typeof r.amount !== "number"
        )
          throw new Error("Use a balances export created by this program.");
        result.set(JSON.stringify([r.address, r.location, r.asset]), r);
      }
      return result;
    };
    const before = index(saved);
    const current = index(
      balanceRows(accounts, await collateralMap(client), v.empty ?? false),
    );
    for (const key of new Set([...before.keys(), ...current.keys()])) {
      const a = before.get(key);
      const b = current.get(key);
      const r = b ?? a;
      if (!r) continue;
      const oldAmount = Number(a?.amount ?? 0);
      const newAmount = Number(b?.amount ?? 0);
      if (oldAmount === newAmount) continue;
      rows.push({
        account: r.account ?? null,
        address: r.address ?? null,
        location: r.location ?? null,
        asset: r.asset ?? null,
        before: oldAmount,
        after: newAmount,
        change: round(newAmount - oldAmount),
      });
    }
  } else if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    const collateral = await collateralMap(client);
    let cache = { time: Date.now(), data: Promise.resolve(group) };
    const load = async (): Promise<Group> => {
      if (Date.now() - cache.time > 30_000)
        cache = {
          time: Date.now(),
          data: loadGroup(client, v.wallet, v.allDexes ?? false),
        };
      return cache.data;
    };
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/") {
          res
            .writeHead(200, { "content-type": "text/html; charset=utf-8" })
            .end(dashboard);
          return;
        }
        if (url.pathname !== "/api/data") {
          res.writeHead(404).end("Not found");
          return;
        }
        const g = await load();
        const selected = select(g, url.searchParams.get("sub") || v.sub);
        const view = url.searchParams.get("view") ?? "list";
        let data: Row[];
        if (view === "list")
          data = listRows(g).filter((r) =>
            selected.some((a) => a.address === r.address),
          );
        else if (view === "balances") data = balanceRows(selected, collateral);
        else if (view === "positions") data = positionRows(selected);
        else if (view === "exposure") data = exposureRows(selected);
        else {
          res.writeHead(400).end("Unknown view");
          return;
        }
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(render(data, csv ? "csv" : "json"));
      } catch (e) {
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  } else if (changes.has(command)) {
    const ownerRole = await client.getUserRole({ user: group.master });
    if (ownerRole.role === "vault")
      throw new Error("Use a main account, not a vault.");
    type Action = {
      target: Account | null;
      description: string;
      send: (signer: RestClient) => Promise<{ status: string }>;
    };
    const actions: Action[] = [];
    const trading = command === "place" || command === "cancel";

    if (command === "create" || command === "rename") {
      const name = need(v.name, "name");
      if (
        group.accounts.some(
          (a) =>
            a.name === name &&
            (command === "create" || a.address !== one(group, v.sub).address),
        )
      )
        throw new Error("An account is already named " + name + ".");
      if (command === "create") {
        actions.push({
          target: null,
          description: "Create subaccount " + name,
          send: (s) => s.createSubAccount({ name }),
        });
      } else {
        const a = one(group, v.sub);
        actions.push({
          target: a,
          description: "Rename " + a.name + " to " + name,
          send: (s) => s.renameSubAccount({ name, subAccountUser: a.address }),
        });
      }
    } else if (command === "transfer" || command === "distribute") {
      const direction = v.direction ?? "to";
      if (direction !== "to" && direction !== "from")
        throw new Error("--direction must be to or from.");
      if (command === "distribute" && direction !== "to")
        throw new Error("distribute sends funds from the main account.");
      const targets =
        command === "distribute"
          ? select(group, v.sub, true)
          : [one(group, v.sub)];
      if (!targets.length) throw new Error("No subaccounts selected.");
      const location = v.location ?? "main";
      const spot = await client.getSpotMetadata();
      const hip3 = location !== "main" && location !== "spot";
      const collateral = await collateralMap(client);
      if (hip3 && !collateral.has(location))
        throw new Error("Unknown location " + location + ".");
      const tokenInput =
        v.token ??
        (location === "spot"
          ? need(v.token, "token")
          : hip3
            ? collateral.get(location)!
            : "USDC");
      const matches = spot.tokens.filter(
        (t) =>
          t.name === tokenInput ||
          t.name + ":" + t.tokenId === tokenInput ||
          t.tokenId === tokenInput,
      );
      if (matches.length !== 1)
        throw new Error(
          "Select one token by its unique name or by name:tokenId.",
        );
      const token = matches[0]!;
      if (location === "main" && token.name !== "USDC")
        throw new Error("Main perpetual transfers use USDC.");
      if (hip3 && collateral.get(location) !== token.name)
        throw new Error(
          location + " uses " + collateral.get(location) + " as collateral.",
        );
      const decimals =
        location === "main" ? 6 : Math.min(token.weiDecimals, 18);
      const total = scaled(need(v.amount, "amount"), decimals);
      const count = BigInt(targets.length);
      const each = total / count;
      const remainder = total % count;
      if (each === 0n) throw new Error("Amount is too small to distribute.");

      for (const [i, a] of targets.entries()) {
        const portion = each + (BigInt(i) < remainder ? 1n : 0n);
        const amount = unscaled(portion, decimals);
        const isDeposit = direction === "to";
        const source = isDeposit ? group.accounts[0]! : a;
        const destination = isDeposit ? a : group.accounts[0]!;
        const unified =
          source.mode === "unifiedAccount" ||
          source.mode === "portfolioMargin" ||
          source.mode === "dexAbstraction";
        let available: number;
        if (location === "spot") {
          const b = source.spot.balances.find((x) => x.token === token.index);
          available = b ? Number(b.total) - Number(b.hold) : 0;
        } else {
          const p = source.perps.get(location === "main" ? "" : location);
          available = p ? Number(p.withdrawable) : 0;
        }
        const required =
          command === "distribute"
            ? Number(total) / 10 ** decimals
            : Number(amount);
        if (!unified && available < required)
          throw new Error(
            "Insufficient available " +
              token.name +
              " in " +
              source.name +
              " (" +
              location +
              "): " +
              available +
              ".",
          );
        if (unified)
          console.error(
            source.name +
              " uses shared collateral. Hyperliquid will check transferable funds when the request is submitted.",
          );
        const tokenId = token.name + ":" + token.tokenId;
        let send: Action["send"];
        if (location === "main") {
          if (portion > BigInt(Number.MAX_SAFE_INTEGER))
            throw new Error("--amount is out of range.");
          const params: TransferUsdToOrFromSubAccountRequest = {
            isDeposit,
            subAccountUser: a.address,
            usd: Number(portion),
          };
          send = (s) => s.transferUsdToOrFromSubAccount(params);
        } else if (location === "spot") {
          const params: TransferSpotToOrFromSubAccountRequest = {
            isDeposit,
            subAccountUser: a.address,
            amount,
            token: tokenId,
          };
          send = (s) => s.transferSpotToOrFromSubAccount(params);
        } else {
          const params: SendAssetRequest = {
            amount,
            destination: destination.address,
            sourceDex: location,
            destinationDex: location,
            token: tokenId,
            ...(isDeposit ? {} : { fromSubAccount: a.address }),
          };
          send = (s) => s.sendAsset(params);
        }
        actions.push({
          target: a,
          description:
            "Transfer " +
            amount +
            " " +
            token.name +
            " on " +
            location +
            " from " +
            source.name +
            " to " +
            destination.name,
          send,
        });
      }
    } else if (command === "place") {
      const a = one(group, v.sub);
      const coin = need(v.coin, "coin");
      const side = need(v.side, "side");
      if (side !== "buy" && side !== "sell")
        throw new Error("--side must be buy or sell.");
      const price = need(v.price, "price");
      const size = need(v.size, "size");
      positive(price, "price");
      positive(size, "size");
      const dex = coin.includes(":") ? coin.split(":")[0]! : "";
      const [meta, contexts] = await client.getPerpAssetContexts(
        dex ? { dex } : {},
      );
      const index = meta.universe.findIndex((m) => m.name === coin);
      const asset = meta.universe[index];
      if (!asset || asset.isDelisted)
        throw new Error("No active perpetual market named " + coin + ".");
      const sizeUnits = scaled(size, asset.szDecimals);
      const numericPrice = Number(price);
      const decimals = (price.split(".")[1] ?? "").replace(/0+$/, "").length;
      const significant = price
        .replace(".", "")
        .replace(/^0+/, "")
        .replace(/0+$/, "");
      if (
        decimals > Math.max(0, 6 - asset.szDecimals) ||
        (!Number.isInteger(numericPrice) && significant.length > 5)
      )
        throw new Error(
          "Price has too much precision for " +
            coin +
            ": use at most five significant figures (integer prices are allowed) and " +
            Math.max(0, 6 - asset.szDecimals) +
            " decimal places.",
        );
      const mark = contexts[index]?.markPx;
      const params: SubmitLimitOrderRequest = {
        symbol: coin,
        side,
        size: unscaled(sizeUnits, asset.szDecimals),
        price,
        reduceOnly: v.reduceOnly ?? false,
        timeInForce: "GTC",
      };
      if (params.reduceOnly) {
        const state = await client.getPerpAccountSummary({
          user: a.address,
          ...(dex ? { dex } : {}),
        });
        const p = state.assetPositions.find(
          (x) => x.position.coin === coin,
        )?.position;
        const current = Number(p?.szi ?? 0);
        if (
          current === 0 ||
          (current > 0 && side !== "sell") ||
          (current < 0 && side !== "buy") ||
          Number(size) > Math.abs(current)
        )
          throw new Error(
            "The reduce-only order must reduce the selected subaccount's position.",
          );
      }
      actions.push({
        target: a,
        description:
          side +
          " " +
          params.size +
          " " +
          coin +
          " at " +
          price +
          " (mark " +
          (mark ?? "unavailable") +
          ")" +
          (params.reduceOnly ? ", reduce only" : ""),
        send: (s) => s.submitLimitOrder(params, { vaultAddress: a.address }),
      });
    } else if (command === "cancel") {
      const a = one(group, v.sub);
      const dex = v.dex && v.dex !== "main" ? v.dex : "";
      const orders = await client.getFrontendOpenOrders({
        user: a.address,
        ...(dex ? { dex } : {}),
      });
      if (v.order === undefined && v.coin === undefined)
        throw new Error("Set --order or --coin to choose orders to cancel.");
      const orderId =
        v.order === undefined
          ? undefined
          : integer(v.order, "order", undefined, 0);
      const matches = orders.filter(
        (o) =>
          (orderId === undefined || o.oid === orderId) &&
          (v.coin === undefined || o.coin === v.coin),
      );
      if (!matches.length) throw new Error("No matching open orders.");
      for (let i = 0; i < matches.length; i += 20) {
        const batch = matches.slice(i, i + 20);
        actions.push({
          target: a,
          description:
            "Cancel " + batch.map((o) => o.coin + " order " + o.oid).join(", "),
          send: (s) =>
            s.cancelOrders(
              { cancels: batch.map((o) => ({ a: o.coin, o: o.oid })) },
              { vaultAddress: a.address },
            ),
        });
      }
    }

    let signer: RestClient | undefined;
    if (v.execute) {
      const variable = trading
        ? "HYPERLIQUID_API_WALLET_KEY"
        : "HYPERLIQUID_OWNER_PRIVATE_KEY";
      const privateKey = process.env[variable];
      if (!privateKey) throw new Error("Set " + variable + ".");
      signer = new RestClient(
        { testnet, privateKey, accountAddress: group.master },
        { timeout: 15_000 },
      );
      if (!same(await signer.getAccountAddress(), group.master))
        throw new Error(
          "The signing wallet is not authorised for the requested main account.",
        );
    }

    let stopped = false;
    for (const action of actions) {
      let status = "preview";
      let response: string | null = null;
      if (stopped) status = "not submitted";
      else if (signer) {
        try {
          const result = await action.send(signer);
          response = JSON.stringify(result);
          status =
            result.status === "ok" && !hasOrderError(result)
              ? "submitted"
              : "failed";
        } catch (e) {
          status = "unknown";
          response =
            errorText(e) +
            ". Check the account and ledger before sending another request.";
        }
        if (status !== "submitted") {
          stopped = true;
          process.exitCode = 1;
        }
      }
      rows.push({
        status,
        network: testnet ? "testnet" : "mainnet",
        master: group.master,
        subaccount: action.target?.address ?? null,
        action: action.description,
        response,
      });
    }
  } else throw new Error(usage);

  const text = render(rows, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, text);
  } else process.stdout.write(text);
}

function hasOrderError(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasOrderError);
  if (value !== null && typeof value === "object") {
    if ("error" in value && value.error) return true;
    return Object.values(value).some(hasOrderError);
  }
  return false;
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hyperliquid subaccounts</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Hyperliquid subaccounts</h1><p><select id="view" aria-label="View"><option value="list">Accounts</option><option value="balances">Balances</option><option value="positions">Positions</option><option value="exposure">Combined exposure</option></select> <a id="csv" href="/api/data?view=list&format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>const view=document.getElementById("view");async function load(){try{const q="/api/data?view="+encodeURIComponent(view.value);document.getElementById("csv").href=q+"&format=csv";const r=await fetch(q);if(!r.ok)throw new Error(await r.text());const rows=await r.json();const cols=rows.length?Object.keys(rows[0]):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}document.getElementById("errors").textContent=""}catch(e){document.getElementById("errors").textContent=String(e)}}view.addEventListener("change",load);load();setInterval(load,30000);</script></html>';

if (
  /^hyperliquid-subaccounts-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
