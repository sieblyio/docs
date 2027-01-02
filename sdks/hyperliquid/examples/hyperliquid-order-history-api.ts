import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type FrontendOpenOrder,
  type HistoricalOrder,
  type OrderState,
  type SpotMeta,
  type UserFill,
} from "@siebly/hyperliquid-api";

const usage = `Usage: node hyperliquid-order-history-api.mts <history|open|status|archive|summary|watch> [options]
  --wallet <address>   Public main account, subaccount or vault address
  --subaccounts        Include the main account's subaccounts
  --dex <name|all>     Include open orders for one HIP-3 DEX or all HIP-3 DEXs
  --coin <market>      Filter by one or more comma-separated markets
  --side <buy|sell>    Filter by order side
  --status <status>    open, filled, cancelled, rejected or an exact exchange status
  --from <date>        First UTC date of the last status change, inclusive
  --to <date>          Last UTC date of the last status change, inclusive
  --events             Include every recorded status change
  --id <id>            Order ID or client order ID for status
  --fills              Include recent fills for the order returned by status
  --archive <file>     JSON archive for archive, summary and watch
  --out <file>         Export to .csv, .json or .jsonl
  --seconds <n>        Watch duration, default 60
  --testnet            Use Hyperliquid Testnet`;

export interface OrderRecord {
  account: string;
  event: HistoricalOrder;
}

export interface Archive {
  version: 1;
  network: "mainnet" | "testnet";
  account: string;
  spotNames: Record<string, string>;
  records: OrderRecord[];
}

const SCALE = 18;

export function decimal(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Error("Invalid decimal value: " + value);
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > SCALE)
    throw new Error("Too many decimal places: " + value);
  return (
    BigInt(whole) * 10n ** BigInt(SCALE) + BigInt(fraction.padEnd(SCALE, "0"))
  );
}

export function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const base = 10n ** BigInt(SCALE);
  const fraction = (absolute % base)
    .toString()
    .padStart(SCALE, "0")
    .replace(/0+$/, "");
  return (
    (negative ? "-" : "") +
    (absolute / base).toString() +
    (fraction ? "." + fraction : "")
  );
}

export function category(status: OrderState): string {
  if (status === "open" || status === "filled") return status;
  if (status.toLowerCase().endsWith("canceled") || status === "scheduledCancel")
    return "cancelled";
  if (status.toLowerCase().endsWith("rejected")) return "rejected";
  return status;
}

function orderKey(record: OrderRecord): string {
  return record.account.toLowerCase() + ":" + record.event.order.oid;
}

function eventKey(record: OrderRecord): string {
  const { order, status, statusTimestamp } = record.event;
  return [orderKey(record), status, statusTimestamp, order.sz].join(":");
}

export function mergeEvents(
  existing: OrderRecord[],
  incoming: OrderRecord[],
): OrderRecord[] {
  const records = new Map(existing.map((record) => [eventKey(record), record]));
  for (const record of incoming) records.set(eventKey(record), record);
  return [...records.values()].sort(
    (a, b) => b.event.statusTimestamp - a.event.statusTimestamp,
  );
}

export function latestOrders(records: OrderRecord[]): OrderRecord[] {
  const latest = new Map<string, OrderRecord>();
  for (const record of records) {
    const key = orderKey(record);
    const previous = latest.get(key);
    if (
      !previous ||
      record.event.statusTimestamp > previous.event.statusTimestamp
    ) {
      latest.set(key, record);
    } else if (
      record.event.statusTimestamp === previous.event.statusTimestamp
    ) {
      // Prefer a terminal state when two states share the same timestamp.
      const terminal = (r: OrderRecord) =>
        r.event.status !== "open" && r.event.status !== "triggered";
      if (
        (terminal(record) && !terminal(previous)) ||
        (terminal(record) === terminal(previous) &&
          decimal(record.event.order.sz) < decimal(previous.event.order.sz))
      ) {
        latest.set(key, record);
      }
    }
  }
  return [...latest.values()].sort(
    (a, b) => b.event.statusTimestamp - a.event.statusTimestamp,
  );
}

export interface OrderRow {
  account: string;
  orderId: number;
  clientOrderId: string | null;
  coin: string;
  market: string;
  marketType: string;
  side: "buy" | "sell";
  orderType: string;
  status: OrderState;
  state: string;
  limitPrice: string;
  triggerPrice: string | null;
  triggerCondition: string | null;
  timeInForce: string | null;
  reduceOnly: boolean;
  originalSize: string;
  remainingSize: string;
  filledSize: string;
  fillPercent: number | null;
  createdAt: string;
  updatedAt: string;
  parentOrderId: number | null;
}

export function toRow(
  record: OrderRecord,
  spotNames: Record<string, string>,
): OrderRow {
  const { order, status, statusTimestamp } = record.event;
  const original = decimal(order.origSz);
  const remaining = decimal(order.sz);
  const filled =
    status === "filled"
      ? original
      : original > remaining
        ? original - remaining
        : 0n;
  const spot =
    order.coin in spotNames ||
    order.coin.startsWith("@") ||
    order.coin.includes("/");
  return {
    account: record.account,
    orderId: order.oid,
    clientOrderId: order.cloid ?? null,
    coin: order.coin,
    market: spotNames[order.coin] ?? order.coin,
    marketType: spot
      ? "spot"
      : order.coin.includes(":")
        ? "hip3"
        : order.coin.startsWith("#")
          ? "outcome"
          : "perpetual",
    side: order.side === "B" ? "buy" : "sell",
    orderType: order.orderType,
    status,
    state: category(status),
    limitPrice: order.limitPx,
    triggerPrice: order.isTrigger ? order.triggerPx : null,
    triggerCondition: order.isTrigger ? order.triggerCondition : null,
    timeInForce: order.tif ?? null,
    reduceOnly: order.reduceOnly,
    originalSize: order.origSz,
    remainingSize: order.sz,
    filledSize: formatDecimal(filled),
    fillPercent:
      original === 0n ? null : Number((filled * 10000n) / original) / 100,
    createdAt: new Date(order.timestamp).toISOString(),
    updatedAt: new Date(statusTimestamp).toISOString(),
    parentOrderId: null,
  };
}

export function flattenOpen(
  account: string,
  orders: FrontendOpenOrder[],
  spotNames: Record<string, string>,
): OrderRow[] {
  const rows: OrderRow[] = [];
  function add(list: FrontendOpenOrder[], parent: number | null) {
    for (const order of list) {
      const row = toRow(
        {
          account,
          event: { order, status: "open", statusTimestamp: order.timestamp },
        },
        spotNames,
      );
      row.parentOrderId = parent;
      rows.push(row);
      if (order.children) add(order.children, order.oid);
    }
  }
  add(orders, null);
  return rows;
}

export function summarise(rows: OrderRow[]) {
  const groups = new Map<string, OrderRow[]>();
  for (const row of rows) {
    const key = row.account + ":" + row.market;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const count = (state: string) =>
      group.filter((row) => row.state === state).length;
    const sum = (field: "filledSize" | "remainingSize") =>
      formatDecimal(
        group.reduce((total, row) => total + decimal(row[field]), 0n),
      );
    return {
      account: first.account,
      market: first.market,
      orders: group.length,
      open: count("open"),
      filled: count("filled"),
      cancelled: count("cancelled"),
      rejected: count("rejected"),
      other: group.filter(
        (row) =>
          !["open", "filled", "cancelled", "rejected"].includes(row.state),
      ).length,
      partiallyFilled: group.filter(
        (row) => row.state !== "filled" && decimal(row.filledSize) > 0n,
      ).length,
      filledSize: sum("filledSize"),
      remainingOpenSize: formatDecimal(
        group
          .filter((row) => row.state === "open")
          .reduce((total, row) => total + decimal(row.remainingSize), 0n),
      ),
    };
  });
}

export function toCsv<T extends object>(rows: T[]): string {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]!) as (keyof T)[];
  const escape = (value: unknown): string => {
    let text = value == null ? "" : String(value);
    if (
      /^[=+\-\t\r]/.test(text) ||
      (text.startsWith("@") && !/^@\d+$/.test(text))
    )
      text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return (
    [
      keys.join(","),
      ...rows.map((row) => keys.map((key) => escape(row[key])).join(",")),
    ].join("\n") + "\n"
  );
}

async function save(file: string, content: string) {
  const target = resolve(file);
  await mkdir(dirname(target), { recursive: true });
  const temporary = target + "." + process.pid + ".tmp";
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, target);
}

function integer(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error("--" + name + " must be an integer from 1 to " + max);
  }
  return n;
}

export function dateBoundary(value: string, end: boolean): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error("Use YYYY-MM-DD for --from and --to.");
  const time = Date.parse(value + "T00:00:00Z");
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Invalid date: " + value);
  }
  return end ? time + 86400000 : time;
}

function spotMapping(meta: SpotMeta): Record<string, string> {
  const tokens = new Map(meta.tokens.map((token) => [token.index, token.name]));
  const names: Record<string, string> = {};
  for (const pair of meta.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (base && quote) names[pair.name] = base + "/" + quote;
  }
  return names;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      wallet: { type: "string" },
      subaccounts: { type: "boolean", default: false },
      dex: { type: "string" },
      coin: { type: "string" },
      side: { type: "string" },
      status: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      events: { type: "boolean", default: false },
      id: { type: "string" },
      fills: { type: "boolean", default: false },
      archive: { type: "string" },
      out: { type: "string" },
      seconds: { type: "string" },
      testnet: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0];
  if (
    positionals.length !== 1 ||
    !command ||
    !["history", "open", "status", "archive", "summary", "watch"].includes(
      command,
    )
  ) {
    throw new Error(usage);
  }
  const account = (
    values.wallet ??
    process.env.HYPERLIQUID_ACCOUNT ??
    ""
  ).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(account)) {
    throw new Error(
      "Set --wallet or HYPERLIQUID_ACCOUNT to a public address: 0x followed by 40 hex digits.",
    );
  }
  if (values.side && values.side !== "buy" && values.side !== "sell") {
    throw new Error("--side must be buy or sell.");
  }
  if ((command === "archive" || command === "summary") && !values.archive) {
    throw new Error(command + " requires --archive <file>.");
  }
  if (values.archive && !["archive", "summary", "watch"].includes(command)) {
    throw new Error("--archive is available for archive, summary and watch.");
  }
  if (values.out) {
    if (
      ![".csv", ".json", ".jsonl"].includes(extname(values.out).toLowerCase())
    ) {
      throw new Error("--out must end in .csv, .json or .jsonl.");
    }
    if (values.archive && resolve(values.out) === resolve(values.archive)) {
      throw new Error("Use different files for --archive and --out.");
    }
  }
  const from = values.from ? dateBoundary(values.from, false) : -Infinity;
  const to = values.to ? dateBoundary(values.to, true) : Infinity;
  if (from >= to) throw new Error("--from must not be after --to.");
  const seconds = integer(values.seconds ?? "60", "seconds", 86400);
  const network = values.testnet ? "testnet" : "mainnet";
  const rest = new RestClient({ testnet: values.testnet }, { timeout: 10000 });

  let archive: Archive = {
    version: 1,
    network,
    account,
    spotNames: {},
    records: [],
  };
  if (values.archive) {
    try {
      const parsed = JSON.parse(
        await readFile(values.archive, "utf8"),
      ) as Partial<Archive>;
      if (
        parsed.version !== 1 ||
        !Array.isArray(parsed.records) ||
        !parsed.spotNames ||
        typeof parsed.spotNames !== "object"
      ) {
        throw new Error("Invalid order archive: " + values.archive);
      }
      if (parsed.network !== network || parsed.account !== account) {
        throw new Error(
          "The archive belongs to a different account or network.",
        );
      }
      archive = parsed as Archive;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        command === "summary"
      )
        throw error;
    }
  }

  const coins = values.coin
    ? new Set(
        values.coin
          .split(",")
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean),
      )
    : null;
  const statuses = values.status
    ? new Set(
        values.status
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .map((s) => (s === "canceled" ? "cancelled" : s)),
      )
    : null;
  function filter<
    T extends {
      coin: string;
      market: string;
      side: "buy" | "sell";
      status: OrderState;
      updatedAt: string;
    },
  >(rows: T[], byTime = true): T[] {
    return rows.filter((row) => {
      const time = Date.parse(row.updatedAt);
      return (
        (!coins ||
          coins.has(row.coin.toLowerCase()) ||
          coins.has(row.market.toLowerCase())) &&
        (!values.side || row.side === values.side) &&
        (!statuses ||
          statuses.has(category(row.status).toLowerCase()) ||
          statuses.has(row.status.toLowerCase())) &&
        (!byTime || (time >= from && time < to))
      );
    });
  }

  async function output(rows: OrderRow[], summary = false): Promise<void> {
    const selected = filter(rows, command !== "open");
    const data: object[] = summary ? summarise(selected) : selected;
    if (values.out) {
      await saveRows(values.out, data, summary);
    }
    if (summary) {
      console.table(data);
    } else {
      console.table(
        selected.slice(0, 50).map((row) => ({
          orderId: row.orderId,
          account: row.account,
          market: row.market,
          side: row.side,
          type: row.orderType,
          status: row.status,
          price: row.limitPrice,
          filled: row.filledSize,
          remaining: row.remainingSize,
          updatedAt: row.updatedAt,
        })),
      );
      if (selected.length > 50)
        console.error(
          "Showing 50 of " +
            selected.length +
            " rows. Use --out to save every row.",
        );
    }
  }

  if (command === "summary") {
    const selected = values.events
      ? archive.records
      : latestOrders(archive.records);
    await output(
      selected.map((record) => toRow(record, archive.spotNames)),
      true,
    );
    return;
  }

  const accounts = [account];
  if (values.subaccounts) {
    const subaccounts = await rest.getSubAccounts({ user: account });
    for (const sub of subaccounts ?? []) {
      const address = sub.subAccountUser.toLowerCase();
      if (!accounts.includes(address)) accounts.push(address);
    }
  }

  archive.spotNames = {
    ...archive.spotNames,
    ...spotMapping(await rest.getSpotMetadata()),
  };
  const spotNames = archive.spotNames;
  if (command === "status") {
    const id = values.id;
    if (!id)
      throw new Error("status requires --id <order ID or client order ID>.");
    if (!/^\d+$/.test(id) && !/^0x[0-9a-fA-F]{32}$/.test(id)) {
      throw new Error(
        "--id must be a numeric order ID or 0x followed by 32 hex digits.",
      );
    }
    if (/^\d+$/.test(id) && !Number.isSafeInteger(Number(id)))
      throw new Error("Order ID is too large.");
    for (const user of accounts) {
      const result = await rest.getOrderStatus({ user, oid: id });
      if (result.status === "unknownOid") continue;
      const row = toRow({ account: user, event: result.order }, spotNames);
      let fills: UserFill[] = [];
      if (values.fills) {
        fills = (await rest.getUserFills({ user })).filter(
          (fill) => fill.oid === row.orderId && fill.coin === row.coin,
        );
      }
      let quantity = 0n;
      let weighted = 0;
      for (const fill of fills) {
        quantity += decimal(fill.sz);
        weighted += Number(fill.px) * Number(fill.sz);
      }
      const report = {
        order: row,
        children: flattenOpen(
          user,
          result.order.order.children ?? [],
          spotNames,
        ),
        ...(values.fills
          ? {
              availableFills: fills.map((fill) => ({
                time: new Date(fill.time).toISOString(),
                tradeId: fill.tid,
                price: fill.px,
                size: fill.sz,
                direction: fill.dir,
              })),
              availableFillSize: formatDecimal(quantity),
              availableAveragePrice:
                quantity > 0n
                  ? weighted / Number(formatDecimal(quantity))
                  : null,
            }
          : {}),
      };
      if (values.out) {
        const extension = extname(values.out).toLowerCase();
        await save(
          values.out,
          extension === ".csv"
            ? toCsv([row])
            : extension === ".jsonl"
              ? JSON.stringify(report) + "\n"
              : JSON.stringify(report, null, 2) + "\n",
        );
      }
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    throw new Error("No order found for ID " + id + ".");
  }

  const dexes = [""];
  if (values.dex === "all") {
    for (const dex of await rest.getPerpDexs()) {
      if (dex && dex.name && !dexes.includes(dex.name)) dexes.push(dex.name);
    }
  } else if (values.dex) {
    dexes.push(values.dex);
  }

  async function openOrders(user: string): Promise<FrontendOpenOrder[]> {
    const orders = new Map<number, FrontendOpenOrder>();
    for (const dex of dexes) {
      const list = await rest.getFrontendOpenOrders(
        dex ? { user, dex } : { user },
      );
      for (const order of list) orders.set(order.oid, order);
    }
    return [...orders.values()];
  }

  async function downloadHistory(user: string): Promise<OrderRecord[]> {
    const history = await rest.getOrderHistory({ user });
    if (history.length >= 2000) {
      console.error(
        "Hyperliquid returned 2,000 status changes for " +
          user +
          ". Older orders may be missing.",
      );
    }
    return history.map((event) => ({ account: user, event }));
  }

  async function persist() {
    if (values.archive)
      await save(values.archive, JSON.stringify(archive, null, 2) + "\n");
  }

  async function sync(): Promise<OrderRecord[]> {
    const incoming: OrderRecord[] = [];
    for (const user of accounts) {
      const history = await downloadHistory(user);
      const known = new Set(history.map((record) => record.event.order.oid));
      incoming.push(...history);
      for (const root of await openOrders(user)) {
        const stack = [root];
        while (stack.length) {
          const order = stack.pop()!;
          if (!known.has(order.oid)) {
            incoming.push({
              account: user,
              event: {
                order,
                status: "open",
                statusTimestamp: order.timestamp,
              },
            });
            known.add(order.oid);
          }
          if (order.children) stack.push(...order.children);
        }
      }
    }
    const seen = new Set(archive.records.map(eventKey));
    const added = incoming.filter((record) => {
      const key = eventKey(record);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    archive.records = mergeEvents(archive.records, incoming);
    await persist();
    return added;
  }

  if (command === "watch") {
    const ws = new WebsocketClient(
      { testnet: values.testnet },
      { ...DefaultLogger, info() {} },
    );
    let stopped = false;
    let dirty = false;
    let busy = false;
    let pending: Promise<void> = Promise.resolve();
    let finish: () => void = () => {};
    const finished = new Promise<void>((done) => {
      finish = done;
    });
    const stop = () => finish();

    async function refresh() {
      dirty = false;
      const added = await sync();
      const rows = added
        .map((record) => toRow(record, spotNames))
        .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
      for (const row of filter(rows)) {
        liveRows.push(row);
        console.log(JSON.stringify(row));
      }
    }

    const liveRows: OrderRow[] = [];
    function schedule() {
      if (busy || !dirty || stopped) return;
      busy = true;
      pending = refresh()
        .catch((error: unknown) => {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
          finish();
        })
        .finally(() => {
          busy = false;
        });
    }

    ws.on("message", (event) => {
      if (event.channel === "orderUpdates" && event.data.length > 0)
        dirty = true;
    });
    let opened = 0;
    ws.on("open", () => {
      opened++;
      if (opened > 1) {
        console.error(
          "WebSocket reopened. Refreshing order history through REST.",
        );
        dirty = true;
      }
    });
    ws.on("exception", (event) => {
      console.error("WebSocket error:", event);
    });

    const timer = setTimeout(stop, seconds * 1000);
    let interval: ReturnType<typeof setInterval> | undefined;
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await ws.subscribe(
        accounts.map((user) => ({ type: "orderUpdates" as const, user })),
      );
      await sync();
      console.error(
        "Watching order updates for " + accounts.length + " account(s).",
      );
      interval = setInterval(schedule, 3000);
      await finished;
    } finally {
      stopped = true;
      clearTimeout(timer);
      if (interval) clearInterval(interval);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      await pending;
    }
    if (!process.exitCode) await refresh();
    if (values.out) await saveRows(values.out, liveRows, false);
    return;
  }

  async function saveRows(
    file: string,
    data: object[],
    summary = false,
  ): Promise<void> {
    const extension = extname(file).toLowerCase();
    let content: string;
    if (extension === ".json") content = JSON.stringify(data, null, 2) + "\n";
    else if (extension === ".jsonl")
      content = data.map((row) => JSON.stringify(row) + "\n").join("");
    else if (data.length) content = toCsv(data);
    else {
      content =
        (summary
          ? "account,market,orders,open,filled,cancelled,rejected,other,partiallyFilled,filledSize,remainingOpenSize"
          : "account,orderId,clientOrderId,coin,market,marketType,side,orderType,status,state,limitPrice,triggerPrice,triggerCondition,timeInForce,reduceOnly,originalSize,remainingSize,filledSize,fillPercent,createdAt,updatedAt,parentOrderId") +
        "\n";
    }
    await save(file, content);
    console.error("Saved " + data.length + " rows to " + file);
  }

  if (command === "open") {
    const rows: OrderRow[] = [];
    for (const user of accounts)
      rows.push(...flattenOpen(user, await openOrders(user), spotNames));
    await output(
      rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    );
    return;
  }

  let records: OrderRecord[] = [];
  if (command === "history") {
    for (const user of accounts) records.push(...(await downloadHistory(user)));
  } else if (command === "archive") {
    const added = await sync();
    console.error(
      "Added " + added.length + " status records to " + values.archive + ".",
    );
    records = archive.records;
  }
  if (!values.subaccounts) {
    records = records.filter((record) => record.account === account);
  }
  const selected = values.events
    ? mergeEvents([], records)
    : latestOrders(records);
  await output(selected.map((record) => toRow(record, spotNames)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
