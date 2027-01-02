import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { RestClient, WebsocketClient } from "okx-api";
import type {
  AlgoOrderDetailsResult,
  AlgoOrderListItem,
  AlgoOrderType,
  HistoricAlgoOrder,
  HistoricOrder,
  InstrumentType,
  OrderDetails,
  OrderHistoryRequest,
  OrderListItem,
  OrderState,
} from "okx-api";

const DAY = 86_400_000;
const LIMIT = 100;
const markets: InstrumentType[] = [
  "SPOT",
  "MARGIN",
  "SWAP",
  "FUTURES",
  "OPTION",
];
const algoTypes: AlgoOrderType[] = [
  "conditional",
  "oco",
  "trigger",
  "move_order_stop",
  "iceberg",
  "twap",
  "chase",
];

type AnyOrder = HistoricOrder | OrderListItem | OrderDetails;

export interface OrderRow {
  key: string;
  environment: "live" | "demo";
  market: string;
  instrument: string;
  orderId: string;
  clientOrderId: string;
  side: string;
  type: string;
  state: OrderState;
  quantity: string;
  filledQuantity: string;
  remainingQuantity: string | null;
  price: string;
  averagePrice: string;
  reduceOnly: string;
  cancelSource: string;
  cancellationReason: string;
  algoId: string;
  created: string;
  updated: string;
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function credentials() {
  return {
    apiKey: env("OKX_API_KEY"),
    apiSecret: env("OKX_API_SECRET"),
    apiPass: env("OKX_API_PASSPHRASE"),
  };
}

function iso(value: string): string {
  const n = Number(value);
  if (!value || !Number.isFinite(n))
    throw new Error("OKX returned an invalid timestamp.");
  return new Date(n).toISOString();
}

export function toRow(order: AnyOrder, environment: "live" | "demo"): OrderRow {
  const size = Number(order.sz);
  const filled = Number(order.accFillSz || "0");
  // Spot and margin market buys default to a quote-currency amount.
  const mixedUnits =
    (order.instType === "SPOT" || order.instType === "MARGIN") &&
    order.ordType === "market" &&
    order.side === "buy";
  let remainingQuantity: string | null = null;
  if (order.state === "filled") remainingQuantity = "0";
  else if (
    !mixedUnits &&
    order.sz !== "" &&
    Number.isFinite(size) &&
    Number.isFinite(filled)
  ) {
    remainingQuantity = String(Number(Math.max(0, size - filled).toFixed(12)));
  }
  return {
    key: environment + ":" + order.instId + ":" + order.ordId,
    environment,
    market: order.instType,
    instrument: order.instId,
    orderId: order.ordId,
    clientOrderId: order.clOrdId ?? "",
    side: order.side,
    type: order.ordType,
    state: order.state,
    quantity: order.sz ?? "",
    filledQuantity: order.accFillSz || "0",
    remainingQuantity,
    price: order.px ?? "",
    averagePrice: order.avgPx ?? "",
    reduceOnly: "reduceOnly" in order ? String(order.reduceOnly ?? "") : "",
    cancelSource: "cancelSource" in order ? order.cancelSource ?? "" : "",
    cancellationReason:
      "cancelSourceReason" in order ? order.cancelSourceReason ?? "" : "",
    algoId: "algoId" in order ? order.algoId ?? "" : "",
    created: iso(order.cTime),
    updated: iso(order.uTime),
  };
}

export async function paginate<T>(
  fetchPage: (after: string | undefined) => Promise<T[]>,
  id: (item: T) => string,
  maxPages: number,
  label: string,
): Promise<T[]> {
  const found = new Map<string, T>();
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchPage(after);
    for (const item of batch) found.set(id(item), item);
    if (batch.length < LIMIT) return [...found.values()];
    const last = batch[batch.length - 1];
    const cursor = last ? id(last) : "";
    if (!cursor || cursors.has(cursor)) {
      throw new Error("OKX " + label + " pagination did not advance.");
    }
    cursors.add(cursor);
    after = cursor;
    if (page === maxPages) {
      throw new Error(
        "OKX " +
          label +
          ": page limit reached. Increase --pages or narrow the query. No export was written.",
      );
    }
  }
  return [...found.values()];
}

export function mergeOrders(
  previous: OrderRow[],
  incoming: OrderRow[],
): OrderRow[] {
  const rows = new Map<string, OrderRow>();
  for (const row of [...previous, ...incoming]) {
    const old = rows.get(row.key);
    if (!old || Date.parse(row.updated) >= Date.parse(old.updated)) {
      const merged = { ...row };
      if (old) {
        merged.cancelSource ||= old.cancelSource;
        merged.cancellationReason ||= old.cancellationReason;
        merged.reduceOnly ||= old.reduceOnly;
        merged.algoId ||= old.algoId;
      }
      rows.set(row.key, merged);
    }
  }
  return [...rows.values()].sort(
    (a, b) =>
      Date.parse(a.created) - Date.parse(b.created) ||
      a.key.localeCompare(b.key),
  );
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

function choose<T extends string>(
  value: string,
  allowed: readonly T[],
  name: string,
): T {
  const match = allowed.find((item) => item === value);
  if (match === undefined) {
    throw new Error(
      "--" + name + " must be one of: " + allowed.join(", ") + ".",
    );
  }
  return match;
}

function date(value: string): number {
  const n = Date.parse(value + "T00:00:00.000Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(n) ||
    new Date(n).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Invalid date: " + value + ". Use YYYY-MM-DD.");
  }
  return n;
}

type Data = Record<string, unknown>;

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return "";
  let s = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^(?:[=+@\t\r\n]|-(?!\d+(?:\.\d+)?$))/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
}

function render(
  rows: object[],
  format: string,
  emptyColumns: string[],
): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  const columns = rows[0] ? Object.keys(rows[0]) : emptyColumns;
  return (
    [
      columns.join(","),
      ...rows.map((row) =>
        columns.map((column) => csvCell((row as Data)[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

async function save(file: string, content: string): Promise<void> {
  const target = resolve(file);
  await mkdir(dirname(target), { recursive: true });
  const temp = target + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, target);
}

function output(
  file: string | undefined,
  requested: string | undefined,
  rows: object[],
  empty: string[] = [],
) {
  const extension = file ? extname(file).toLowerCase().slice(1) : "";
  const format = choose(
    requested ?? (extension || "csv"),
    ["csv", "json"],
    "format",
  );
  return async () => {
    const content = render(rows, format, empty);
    if (file) {
      await save(file, content);
      console.error("Saved " + rows.length + " rows to " + file);
    } else {
      process.stdout.write(content);
    }
  };
}

const rowColumns = [
  "key",
  "environment",
  "market",
  "instrument",
  "orderId",
  "clientOrderId",
  "side",
  "type",
  "state",
  "quantity",
  "filledQuantity",
  "remainingQuantity",
  "price",
  "averagePrice",
  "reduceOnly",
  "cancelSource",
  "cancellationReason",
  "algoId",
  "created",
  "updated",
];

interface Archive {
  version: 1;
  environment: "live" | "demo";
  orders: OrderRow[];
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

function isRow(value: unknown): value is OrderRow {
  if (!value || typeof value !== "object") return false;
  const r = value as Data;
  return [
    "key",
    "instrument",
    "orderId",
    "created",
    "updated",
    "state",
    "side",
    "market",
    "filledQuantity",
  ].every((key) => typeof r[key] === "string");
}

function parseRows(value: unknown): OrderRow[] {
  const data =
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "orders" in value
      ? (value as { orders: unknown }).orders
      : value;
  if (!Array.isArray(data) || !data.every(isRow)) {
    throw new Error(
      "Expected a JSON order export or archive created by this program.",
    );
  }
  return data;
}

export function summarise(rows: OrderRow[]) {
  const groups = new Map<string, OrderRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.environment, row.market, row.instrument]);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((list) => {
    const first = list[0]!;
    const count = (...states: OrderState[]) =>
      list.filter((row) => states.includes(row.state)).length;
    const quantity = (side: string) =>
      String(
        Number(
          list
            .filter((row) => row.side === side)
            .reduce((sum, row) => sum + Number(row.filledQuantity), 0)
            .toFixed(12),
        ),
      );
    return {
      environment: first.environment,
      market: first.market,
      instrument: first.instrument,
      orders: list.length,
      live: count("live"),
      partiallyFilled: count("partially_filled"),
      filled: count("filled"),
      cancelled: count("canceled", "mmp_canceled"),
      cancelledAfterPartialFill: list.filter(
        (row) =>
          (row.state === "canceled" || row.state === "mmp_canceled") &&
          Number(row.filledQuantity) > 0,
      ).length,
      boughtQuantity: quantity("buy"),
      soldQuantity: quantity("sell"),
    };
  });
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      market: { type: "string" },
      instrument: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      state: { type: "string" },
      side: { type: "string" },
      type: { type: "string" },
      partial: { type: "boolean" },
      pages: { type: "string" },
      out: { type: "string" },
      format: { type: "string" },
      input: { type: "string" },
      archive: { type: "string" },
      id: { type: "string" },
      client: { type: "string" },
      algo: { type: "string" },
      demo: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "help";
  if (v.help || command === "help") {
    console.log(
      "Commands: open, history, all, status, fills, algo, algo-status, archive, summary, watch.\n" +
        "Options: --market SPOT,SWAP --instrument BTC-USDT --days 7 --from YYYY-MM-DD --to YYYY-MM-DD\n" +
        "--state filled --side buy|sell --type limit --partial --pages 20\n" +
        "--id ID --client ID --algo conditional --out file.csv|file.json --format csv|json\n" +
        "--input file.json --archive file.json --demo",
    );
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  const commands = [
    "open",
    "history",
    "all",
    "status",
    "fills",
    "algo",
    "algo-status",
    "archive",
    "summary",
    "watch",
  ] as const;
  choose(command, commands, "command");
  const environment = v.demo ? "demo" : "live";
  const selected = v.market
    ? [
        ...new Set(
          v.market
            .toUpperCase()
            .split(",")
            .map((m) => choose(m, markets, "market")),
        ),
      ]
    : markets;
  const maxPages = integer(v.pages ?? "20", "pages", 1, 1000);
  const side = v.side ? choose(v.side, ["buy", "sell"], "side") : undefined;
  const states: Record<string, OrderState[]> = {
    live: ["live"],
    partial: ["partially_filled"],
    partially_filled: ["partially_filled"],
    filled: ["filled"],
    cancelled: ["canceled", "mmp_canceled"],
    canceled: ["canceled", "mmp_canceled"],
    mmp_canceled: ["mmp_canceled"],
  };
  const isAlgo = command === "algo" || command === "algo-status";
  let stateFilter: OrderState[] | undefined;
  if (v.state && !isAlgo) {
    if (!Object.prototype.hasOwnProperty.call(states, v.state)) {
      throw new Error(
        "--state must be one of: " + Object.keys(states).join(", ") + ".",
      );
    }
    stateFilter = states[v.state];
  }

  function filter(rows: OrderRow[]): OrderRow[] {
    return rows.filter(
      (r) =>
        (!v.market || selected.some((m) => m === r.market)) &&
        (!v.instrument || r.instrument === v.instrument) &&
        (!side || r.side === side) &&
        (!stateFilter || stateFilter.includes(r.state)) &&
        (!v.type || r.type === v.type) &&
        (!v.partial || (Number(r.filledQuantity) > 0 && r.state !== "filled")),
    );
  }

  const now = Date.now();
  let start = now - 7 * DAY;
  let end = now;
  if (v.from || v.to) {
    if (!v.from || v.days)
      throw new Error("Use --days or --from with an optional --to.");
    start = date(v.from);
    end = v.to ? Math.min(date(v.to) + DAY - 1, now) : now;
  } else if (v.days) {
    start = now - integer(v.days, "days", 1, 90) * DAY;
  }
  if (start > end || start > now) throw new Error("Invalid date range.");

  if (command === "summary") {
    if (!v.input) throw new Error("Set --input to a JSON export or archive.");
    await output(
      v.out,
      v.format,
      summarise(filter(parseRows(await readJson(v.input)))),
    )();
    return;
  }

  const creds = credentials();
  const client = new RestClient(
    { ...creds, demoTrading: Boolean(v.demo) },
    { timeout: 15_000 },
  );

  async function openOrders(): Promise<OrderRow[]> {
    const result: OrderRow[] = [];
    for (const instType of selected) {
      const batch = await paginate(
        (after) =>
          client.getOrderList({
            instType,
            ...(v.instrument ? { instId: v.instrument } : {}),
            limit: String(LIMIT),
            ...(after ? { after } : {}),
          }),
        (o) => o.ordId,
        maxPages,
        instType + " open orders",
      );
      result.push(...batch.map((o) => toRow(o, environment)));
    }
    return result;
  }

  async function history(): Promise<OrderRow[]> {
    const recent = now - start < 7 * DAY;
    const result: OrderRow[] = [];
    for (const instType of selected) {
      const batch = await paginate(
        (after) => {
          const params: OrderHistoryRequest = {
            instType,
            begin: String(start),
            end: String(end),
            limit: String(LIMIT),
            ...(v.instrument ? { instId: v.instrument } : {}),
            ...(after ? { after } : {}),
          };
          return recent
            ? client.getOrderHistory(params)
            : client.getOrderHistoryArchive(params);
        },
        (o) => o.ordId,
        maxPages,
        instType + " order history",
      );
      result.push(
        ...batch
          .map((o) => toRow(o, environment))
          .filter((o) => {
            const created = Date.parse(o.created);
            return created >= start && created <= end;
          }),
      );
    }
    return result;
  }

  if (command === "open" || command === "history" || command === "all") {
    let rows: OrderRow[];
    if (command === "open") rows = mergeOrders([], await openOrders());
    else if (command === "history") rows = mergeOrders([], await history());
    else {
      const opened = await openOrders();
      rows = mergeOrders(opened, await history());
    }
    await output(v.out, v.format, filter(rows), rowColumns)();
    return;
  }

  if (command === "status") {
    if (!v.instrument || Boolean(v.id) === Boolean(v.client)) {
      throw new Error(
        "Use status --instrument BTC-USDT with either --id or --client.",
      );
    }
    const details = await client.getOrderDetails({
      instId: v.instrument,
      ...(v.id ? { ordId: v.id } : { clOrdId: v.client }),
    });
    if (!details[0]) throw new Error("OKX returned no matching order.");
    console.log(
      JSON.stringify(
        {
          order: toRow(details[0], environment),
          attachedOrders: details[0].attachAlgoOrds ?? [],
          takeProfitTrigger: details[0].tpTriggerPx,
          stopLossTrigger: details[0].slTriggerPx,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "fills") {
    if (!v.instrument || !v.id)
      throw new Error("Use fills --instrument MARKET --id ORDER_ID.");
    if (selected.length !== 1) {
      throw new Error("Set one --market for fills, for example --market SPOT.");
    }
    const fills = await paginate(
      (after) =>
        client.getFillsHistory({
          instType: selected[0],
          instId: v.instrument,
          ordId: v.id,
          limit: String(LIMIT),
          ...(after ? { after } : {}),
        }),
      (f) => f.billId,
      maxPages,
      "fills",
    );
    const rows = fills
      .filter((f) => f.ordId === v.id)
      .map((f) => ({
        instrument: f.instId,
        orderId: f.ordId,
        tradeId: f.tradeId,
        billId: f.billId,
        side: f.side,
        price: f.fillPx,
        quantity: f.fillSz,
        liquidity:
          f.execType === "M"
            ? "maker"
            : f.execType === "T"
              ? "taker"
              : f.execType,
        time: iso(f.ts),
      }))
      .reverse();
    await output(v.out, v.format, rows, [
      "instrument",
      "orderId",
      "tradeId",
      "billId",
      "side",
      "price",
      "quantity",
      "liquidity",
      "time",
    ])();
    return;
  }

  if (command === "algo-status") {
    if (Boolean(v.id) === Boolean(v.client)) {
      throw new Error("Use algo-status with either --id or --client.");
    }
    const details = await client.getAlgoOrderDetails(
      v.id ? { algoId: v.id } : { algoClOrdId: v.client! },
    );
    if (!details[0])
      throw new Error("OKX returned no matching algorithm order.");
    const a = details[0];
    console.log(JSON.stringify(algoRow(a), null, 2));
    return;
  }

  function algoRow(
    a: AlgoOrderListItem | HistoricAlgoOrder | AlgoOrderDetailsResult,
  ) {
    return {
      environment,
      market: a.instType,
      instrument: a.instId,
      algoId: a.algoId,
      clientAlgoId: a.algoClOrdId,
      type: a.ordType,
      side: a.side,
      state: a.state,
      quantity: a.sz,
      takeProfitTrigger: a.tpTriggerPx,
      stopLossTrigger: a.slTriggerPx,
      triggerPrice: "triggerPx" in a ? a.triggerPx : "",
      callbackRatio: a.callbackRatio,
      callbackSpread: a.callbackSpread,
      orderId: a.ordId,
      actualQuantity: a.actualSz,
      actualPrice: a.actualPx,
      created: iso(a.cTime),
    };
  }

  if (command === "algo") {
    const types = v.algo
      ? [...new Set(v.algo.split(",").map((t) => choose(t, algoTypes, "algo")))]
      : ([
          "conditional",
          "oco",
          "trigger",
          "move_order_stop",
        ] as AlgoOrderType[]);
    const algoStates = [
      "live",
      "effective",
      "canceled",
      "order_failed",
    ] as const;
    const requested = v.state
      ? [choose(v.state, algoStates, "state")]
      : [...algoStates];
    const rows: ReturnType<typeof algoRow>[] = [];
    for (const ordType of types) {
      for (const market of v.market ? selected : [undefined]) {
        for (const state of requested) {
          const base = {
            ordType,
            ...(market ? { instType: market } : {}),
            limit: String(LIMIT),
            ...(v.instrument ? { instId: v.instrument } : {}),
          };
          const batch: (AlgoOrderListItem | HistoricAlgoOrder)[] =
            state === "live"
              ? await paginate<AlgoOrderListItem>(
                  (after) =>
                    client.getAlgoOrderList({
                      ...base,
                      ...(after ? { after } : {}),
                    }),
                  (a) => a.algoId,
                  maxPages,
                  (market ?? "all markets") + " " + ordType,
                )
              : await paginate<HistoricAlgoOrder>(
                  (after) =>
                    client.getAlgoOrderHistory({
                      ...base,
                      state,
                      ...(after ? { after } : {}),
                    }),
                  (a) => a.algoId,
                  maxPages,
                  (market ?? "all markets") + " " + ordType,
                );
          rows.push(...batch.map((a) => algoRow(a)));
        }
      }
    }
    const unique = [...new Map(rows.map((r) => [r.algoId, r])).values()]
      .filter(
        (r) =>
          (!side || r.side === side) &&
          (r.state === "live" ||
            r.state === "pause" ||
            r.state === "partially_effective" ||
            (Date.parse(r.created) >= start && Date.parse(r.created) <= end)),
      )
      .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    await output(v.out, v.format, unique, [
      "algoId",
      "instrument",
      "type",
      "state",
    ])();
    return;
  }

  if (command === "archive") {
    if (!v.archive) throw new Error("Set --archive to a JSON filename.");
    let previous: Archive = { version: 1, environment, orders: [] };
    try {
      const data = await readJson(v.archive);
      if (
        !data ||
        typeof data !== "object" ||
        !("version" in data) ||
        data.version !== 1 ||
        !("environment" in data)
      ) {
        throw new Error(
          "The archive file was not created by the archive command.",
        );
      }
      if (data.environment !== environment) {
        throw new Error("Use separate archives for live and demo orders.");
      }
      previous = { version: 1, environment, orders: parseRows(data) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const opened = await openOrders();
    const completed = await history();
    const incoming = mergeOrders(opened, completed);
    const archive: Archive = {
      version: 1,
      environment,
      orders: mergeOrders(previous.orders, incoming),
    };
    await save(v.archive, JSON.stringify(archive, null, 2) + "\n");
    console.log(
      JSON.stringify({
        archive: v.archive,
        before: previous.orders.length,
        downloaded: incoming.length,
        stored: archive.orders.length,
      }),
    );
    return;
  }

  if (command === "watch") {
    const ws = new WebsocketClient({
      accounts: [creds],
      demoTrading: Boolean(v.demo),
    });
    await new Promise<void>((done, reject) => {
      let finished = false;
      let recovering = false;
      let initial = true;
      let buffer: OrderRow[] = [];
      const latest = new Map<string, string>();

      const print = (event: string, row: OrderRow) => {
        if (filter([row]).length)
          console.log(JSON.stringify({ event, order: row }));
      };
      const apply = (event: string, row: OrderRow) => {
        const old = latest.get(row.key);
        if (old && Date.parse(old) > Date.parse(row.updated)) return;
        latest.set(row.key, row.updated);
        print(event, row);
      };
      const finish = (error?: unknown) => {
        if (finished) return;
        finished = true;
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        ws.closeAll();
        if (error) reject(error);
        else done();
      };
      const stop = () => finish();

      const reconcile = async () => {
        if (recovering) {
          rerun = true;
          return;
        }
        recovering = true;
        try {
          do {
            rerun = false;
            start = Date.now() - 7 * DAY + 60_000;
            end = Date.now();
            const opened = await openOrders();
            const completed = await history();
            if (finished) return;
            const snapshot = mergeOrders(opened, completed);
            if (initial) {
              for (const row of opened) apply("snapshot", row);
              for (const row of completed) {
                if (!latest.has(row.key)) latest.set(row.key, row.updated);
              }
            } else {
              for (const row of snapshot) {
                const old = latest.get(row.key);
                if (!old || Date.parse(row.updated) > Date.parse(old)) {
                  apply("recovered", row);
                }
              }
            }
            initial = false;
            const pending = buffer;
            buffer = [];
            for (const row of pending) apply("update", row);
          } while (rerun && !finished);
        } catch (error) {
          finish(error);
        } finally {
          recovering = false;
        }
      };
      let rerun = false;

      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);

      ws.on("update", (message: unknown) => {
        if (finished || !message || typeof message !== "object") return;
        const m = message as {
          arg?: { channel?: string };
          data?: OrderListItem[];
        };
        if (m.arg?.channel !== "orders" || !Array.isArray(m.data)) return;
        try {
          for (const order of m.data) {
            const row = toRow(order, environment);
            if (recovering || initial) buffer.push(row);
            else apply("update", row);
          }
        } catch (error) {
          finish(error);
        }
      });
      ws.on("response", (message: unknown) => {
        const m = message as {
          event?: string;
          code?: string;
          msg?: string;
        } | null;
        if (m?.event === "error") {
          finish(
            new Error(
              "OKX WebSocket error " + (m.code ?? "") + ": " + (m.msg ?? ""),
            ),
          );
        }
      });
      ws.on("exception", (error: unknown) => {
        console.error(
          "OKX WebSocket exception:",
          error instanceof Error ? error.message : String(error),
        );
      });
      ws.on("reconnect", () => {
        console.error("Reconnecting to OKX; stored order data may be stale.");
      });
      ws.on("reconnected", () => {
        void reconcile();
      });

      Promise.all(
        ws.subscribe(
          selected.map((instType) => ({
            channel: "orders" as const,
            instType,
          })),
          true,
        ),
      )
        .then(() => reconcile())
        .catch((error: unknown) => finish(error));
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
