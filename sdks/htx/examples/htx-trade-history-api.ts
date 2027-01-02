import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SpotClient as HtxClient } from "@siebly/htx-api";

type Cell = string | number | boolean | null;
const exchange = "htx";
const DAY = 86_400_000;
const options = { timeout: 15_000 };
const required = ["HTX_API_KEY", "HTX_API_SECRET"];
export interface Trade {
  [key: string]: Cell;
  key: string;
  exchange: typeof exchange;
  id: string;
  orderId: string;
  time: string;
  symbol: string;
  side: "buy" | "sell";
  price: number;
  quantity: number;
  value: number;
  liquidity: "maker" | "taker" | null;
  closedPnl: number | null;
}

export interface Query {
  start: number;
  end: number;
  pairs: Array<{ base: string; quote: string }>;
  pages: number;
  derivatives: boolean;
}

interface Result {
  trades: Trade[];
  warnings: string[];
}
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function windows(q: Query, days: number): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  const size = days * DAY;
  for (let from = q.start; from <= q.end; from += size) {
    result.push([from, Math.min(q.end, from + size - 1)]);
  }
  return result;
}

function role(value: string | undefined): "maker" | "taker" | null {
  const v = (value ?? "").toLowerCase();
  if (v === "maker" || v === "m") return "maker";
  if (v === "taker" || v === "t") return "taker";
  return null;
}

interface Input {
  id: string | number;
  orderId: string | number;
  time: string | number;
  symbol: string;
  side: string;
  price: string | number;
  quantity: string | number;
  value?: string | number;
  liquidity?: "maker" | "taker" | null;
  closedPnl?: string | number;
}

function normalise(i: Input): Trade {
  const time =
    typeof i.time === "number" || /^\d+(\.\d+)?$/.test(i.time)
      ? Number(i.time)
      : Date.parse(i.time);
  const price = Number(i.price);
  const quantity = Number(i.quantity);
  const value =
    i.value === undefined || i.value === ""
      ? price * quantity
      : Number(i.value);
  const side = i.side.toLowerCase();
  if (side !== "buy" && side !== "sell")
    throw new Error(exchange + " returned an unknown trade side: " + i.side);
  if (![time, price, quantity, value].every(Number.isFinite))
    throw new Error(exchange + " returned an invalid trade: " + i.id);
  const pnl = i.closedPnl === undefined ? null : Number(i.closedPnl);
  return {
    key: exchange + ":" + i.symbol + ":" + i.id,
    exchange,
    id: String(i.id),
    orderId: String(i.orderId),
    time: new Date(time).toISOString(),
    symbol: i.symbol,
    side,
    price,
    quantity,
    value,
    liquidity: i.liquidity ?? null,
    closedPnl: pnl !== null && Number.isFinite(pnl) ? pnl : null,
  };
}
export async function fetchTrades(q: Query): Promise<Result> {
  const trades: Trade[] = [];
  const warnings: string[] = [];
  const add = (i: Input): void => {
    const t = normalise(i);
    const time = Date.parse(t.time);
    if (time >= q.start && time <= q.end) trades.push(t);
  };
  const limit = (detail = ""): void => {
    throw new Error(
      "HTX" +
        (detail ? " " + detail : "") +
        ": page limit reached; increase --pages or shorten the date range. No export was written.",
    );
  };
  const check = (ok: boolean, message?: string): void => {
    if (!ok) throw new Error("HTX " + (message || "request failed"));
  };

  const c = new HtxClient(
    { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") },
    options,
  );
  if (q.start < Date.now() - 120 * DAY)
    throw new Error("HTX trade history is available for the last 120 days.");
  for (const p of q.pairs) {
    const symbol = (p.base + p.quote).toLowerCase();
    for (const [from, to] of windows(q, 2)) {
      let cursor: string | undefined;
      for (let page = 0; page < q.pages; page++) {
        const r = await c.getMatchResults({
          symbol,
          "start-time": from,
          "end-time": to,
          size: 100,
          ...(cursor ? { from: cursor, direct: "next" as const } : {}),
        });
        check(r.status === "ok" || r.success === true, r.code);
        for (const t of r.data) {
          add({
            id: t.id,
            orderId: t["order-id"],
            time: t["created-at"],
            symbol: t.symbol.toUpperCase(),
            side: t.type.split("-")[0] ?? "",
            price: t.price,
            quantity: t["filled-amount"],
            liquidity: role(t.role),
          });
        }
        const last = r.data[r.data.length - 1];
        if (r.data.length < 100 || !last) break;
        if (cursor === String(last.id))
          throw new Error("HTX repeated a cursor.");
        cursor = String(last.id);
        if (page === q.pages - 1) limit(symbol);
      }
    }
  }
  return { trades: unique(trades), warnings };
}

function unique(trades: Trade[]): Trade[] {
  return [...new Map(trades.map((t) => [t.key, t])).values()].sort(
    (a, b) =>
      Date.parse(a.time) - Date.parse(b.time) || a.key.localeCompare(b.key),
  );
}

function summary(trades: Trade[], group: string): Record<string, Cell>[] {
  const groups = new Map<string, Trade[]>();
  for (const t of trades) {
    const detail =
      group === "day"
        ? t.time.slice(0, 10)
        : group === "order"
          ? t.orderId
          : "";
    const key = JSON.stringify([t.symbol, detail]);
    const list = groups.get(key);
    if (list) list.push(t);
    else groups.set(key, [t]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [symbol, detail] = JSON.parse(key) as [string, string];
    const buys = list.filter((t) => t.side === "buy");
    const sells = list.filter((t) => t.side === "sell");
    const qty = (a: Trade[]) => a.reduce((n, t) => n + t.quantity, 0);
    const avg = (a: Trade[]) => {
      const q = qty(a);
      return q
        ? Number(
            (a.reduce((n, t) => n + t.price * t.quantity, 0) / q).toFixed(8),
          )
        : null;
    };
    return {
      symbol,
      ...(group === "symbol" ? {} : { [group]: detail }),
      fills: list.length,
      buyQuantity: Number(qty(buys).toFixed(8)),
      averageBuyPrice: avg(buys),
      sellQuantity: Number(qty(sells).toFixed(8)),
      averageSellPrice: avg(sells),
      netQuantity: Number((qty(buys) - qty(sells)).toFixed(8)),
      makerFills: list.filter((t) => t.liquidity === "maker").length,
      takerFills: list.filter((t) => t.liquidity === "taker").length,
    };
  });
}

function cell(value: Cell | undefined): string {
  if (value === undefined || value === null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
}

function render(
  rows: Record<string, Cell>[],
  format: string,
  empty: string[],
): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  const columns = rows[0] ? Object.keys(rows[0]) : empty;
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function matches(t: Trade, pairs: Query["pairs"]): boolean {
  const symbol = t.symbol.toUpperCase();
  return pairs.some(({ base, quote }) => {
    const aliases =
      quote === "USD" && base === "BTC"
        ? ["XXBTZUSD", "XBTUSD", "XBT/USD"]
        : [];
    if (quote === "USD" && base === "ETH") aliases.push("XETHZUSD");
    const prefix = [base + "/" + quote, base + "_" + quote, base + "-" + quote];
    return (
      symbol === base + quote ||
      aliases.includes(symbol) ||
      prefix.some((p) => symbol === p || symbol.startsWith(p + "-"))
    );
  });
}

function day(value: string): number {
  const n = Date.parse(value + "T00:00:00.000Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(n) ||
    new Date(n).toISOString().slice(0, 10) !== value
  )
    throw new Error("Invalid date: " + value + ". Use YYYY-MM-DD.");
  return n;
}

async function readArchive(file: string): Promise<Trade[]> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(data))
    throw new Error("The input must be a JSON array of trades.");
  for (const t of data) {
    if (
      !t ||
      typeof t !== "object" ||
      t.exchange !== exchange ||
      typeof t.key !== "string" ||
      typeof t.id !== "string" ||
      typeof t.orderId !== "string" ||
      typeof t.time !== "string" ||
      !Number.isFinite(Date.parse(t.time)) ||
      typeof t.symbol !== "string" ||
      (t.side !== "buy" && t.side !== "sell") ||
      typeof t.price !== "number" ||
      !Number.isFinite(t.price) ||
      typeof t.quantity !== "number" ||
      !Number.isFinite(t.quantity)
    )
      throw new Error("The input contains an invalid " + exchange + " trade.");
  }
  return data as Trade[];
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pairs: { type: "string", default: "BTC/USDT" },
      filter: { type: "boolean", default: false },
      derivatives: { type: "boolean", default: false },
      side: { type: "string" },
      pages: { type: "string", default: "20" },
      out: { type: "string" },
      archive: { type: "string" },
      input: { type: "string" },
      group: { type: "string", default: "symbol" },
      format: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "history";
  const usage =
    "Usage: node htx-trade-history-api.mts <config|history|archive|summary> [options]";
  if (v.help) {
    console.log(usage);
    return;
  }
  if (
    positionals.length > 1 ||
    !["config", "history", "archive", "summary"].includes(command)
  )
    throw new Error(usage);
  if (command === "config") {
    for (const name of required)
      console.log(name + ": " + (process.env[name] ? "set" : "missing"));
    return;
  }
  if (!["symbol", "day", "order"].includes(v.group))
    throw new Error("Use --group symbol, day or order.");
  if (v.side !== undefined && v.side !== "buy" && v.side !== "sell")
    throw new Error("Use --side buy or sell.");
  const pairs = v.pairs.split(",").map((p) => {
    const m = /^([A-Za-z0-9]+)\/([A-Za-z0-9]+)$/.exec(p.trim());
    if (!m) throw new Error("Use pairs such as BTC/USDT: " + p);
    return { base: m[1]!.toUpperCase(), quote: m[2]!.toUpperCase() };
  });
  let input: string | undefined;
  let trades: Trade[];
  if (command === "summary" && v.input) {
    input = v.input;
    trades = await readArchive(v.input);
  } else {
    const end = v.to ? Math.min(day(v.to) + DAY - 1, Date.now()) : Date.now();
    const days = Number(v.days ?? "7");
    const pages = Number(v.pages);
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new Error("Use --days from 1 to 365.");
    if (!Number.isInteger(pages) || pages < 1 || pages > 1000)
      throw new Error("Use --pages from 1 to 1000.");
    if (v.from && v.days) throw new Error("Use either --from or --days.");
    const start = v.from ? day(v.from) : end - days * DAY;
    if (start > end)
      throw new Error("The start date must not be after the end date.");
    for (const name of required) env(name);
    const result = await fetchTrades({
      start,
      end,
      pairs,
      pages,
      derivatives: v.derivatives,
    });
    trades = result.trades;
    for (const w of result.warnings) console.error(w);
    if (command === "archive") {
      if (!v.archive || extname(v.archive).toLowerCase() !== ".json")
        throw new Error("Use --archive with a .json filename.");
      let saved: Trade[] = [];
      try {
        saved = await readArchive(v.archive);
      } catch (e) {
        if (!(e instanceof Error && "code" in e && e.code === "ENOENT"))
          throw e;
      }
      trades = unique([...saved, ...trades]);
      await save(v.archive, render(trades, "json", []));
      console.error("Saved " + trades.length + " trades to " + v.archive + ".");
    }
  }
  trades = trades.filter(
    (t) => (!v.filter || matches(t, pairs)) && (!v.side || t.side === v.side),
  );
  const rows = command === "summary" ? summary(trades, v.group) : trades;
  const format =
    v.format ?? (v.out ? extname(v.out).slice(1).toLowerCase() : "csv");
  if (!["csv", "json", "jsonl"].includes(format))
    throw new Error("Use csv, json or jsonl.");
  const columns =
    command === "summary"
      ? [
          "symbol",
          "fills",
          "buyQuantity",
          "averageBuyPrice",
          "sellQuantity",
          "averageSellPrice",
          "netQuantity",
          "makerFills",
          "takerFills",
        ]
      : [
          "key",
          "exchange",
          "id",
          "orderId",
          "time",
          "symbol",
          "side",
          "price",
          "quantity",
          "value",
          "liquidity",
          "closedPnl",
        ];
  const output = render(rows, format, columns);
  if (v.out) {
    const out = resolve(v.out);
    if (
      (input && out === resolve(input)) ||
      (v.archive && out === resolve(v.archive))
    )
      throw new Error(
        "Choose an output file different from the input or archive.",
      );
    await save(v.out, output);
    console.error("Wrote " + rows.length + " rows to " + v.out + ".");
  } else process.stdout.write(output);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
