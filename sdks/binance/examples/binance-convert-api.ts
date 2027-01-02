import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  MainClient,
  type ConvertPair,
  type ConvertQuoteResponse,
  type ConvertTrade,
  type ConvertWalletType,
} from "binance";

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

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
const round = (n: number): number => Number(n.toPrecision(12));

function need(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing --" + name + ".");
  return value.trim();
}
function asset(value: string | undefined, name: string): string {
  return need(value, name).toUpperCase();
}
const keyOf = (from: string, to: string): string => from + ">" + to;

function pairRow(p: ConvertPair): Row {
  return {
    fromAsset: p.fromAsset,
    toAsset: p.toAsset,
    minFromAmount: Number(p.fromAssetMinAmount),
    maxFromAmount: Number(p.fromAssetMaxAmount),
    minToAmount: Number(p.toAssetMinAmount),
    maxToAmount: Number(p.toAssetMaxAmount),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function str(r: Record<string, unknown>, key: string): string {
  const value = r[key];
  if (typeof value !== "string" || !value)
    throw new Error("Invalid saved file: missing " + key + ".");
  return value;
}
function num(r: Record<string, unknown>, key: string): number {
  const value = r[key];
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error("Invalid saved file: missing " + key + ".");
  return value;
}

class PriceBook {
  readonly prices = new Map<string, number>();
  constructor(items: { symbol: string; price: string }[]) {
    for (const item of items) {
      const price = Number(item.price);
      if (Number.isFinite(price) && price > 0)
        this.prices.set(item.symbol, price);
    }
  }
  direct(from: string, to: string): number | null {
    if (from === to) return 1;
    const forward = this.prices.get(from + to);
    if (forward !== undefined) return forward;
    const reverse = this.prices.get(to + from);
    return reverse !== undefined ? 1 / reverse : null;
  }
  rate(from: string, to: string): number | null {
    const direct = this.direct(from, to);
    if (direct !== null) return direct;
    for (const bridge of ["USDT", "USDC", "BTC", "ETH", "BNB"]) {
      if (bridge === from || bridge === to) continue;
      const a = this.direct(from, bridge);
      const b = this.direct(bridge, to);
      if (a !== null && b !== null) return a * b;
    }
    return null;
  }
}

async function loadPrices(client: MainClient): Promise<PriceBook> {
  const result = await client.getSymbolPriceTicker();
  const items = Array.isArray(result) ? result : [result];
  return new PriceBook(
    items.map((item) => ({ symbol: item.symbol, price: String(item.price) })),
  );
}

function checkPair(
  pairs: Map<string, ConvertPair>,
  from: string,
  to: string,
  amount: number,
): ConvertPair {
  const pair = pairs.get(keyOf(from, to));
  if (!pair)
    throw new Error("No Binance Convert pair for " + from + " to " + to + ".");
  const min = Number(pair.fromAssetMinAmount);
  const max = Number(pair.fromAssetMaxAmount);
  if (amount < min || amount > max)
    throw new Error(
      "Amount for " +
        from +
        " to " +
        to +
        " must be between " +
        min +
        " and " +
        max +
        ".",
    );
  return pair;
}

function estimate(
  pairs: Map<string, ConvertPair>,
  prices: PriceBook,
  from: string,
  to: string,
  amount: number,
  limit: number,
): Row[] {
  if (from === to) throw new Error("--from and --to must be different assets.");
  const results: { row: Row; output: number; valid: boolean }[] = [];
  const add = (path: string[]): void => {
    let value = amount;
    let valid = true;
    let reason = "";
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (a === undefined || b === undefined) return;
      try {
        checkPair(pairs, a, b, value);
      } catch (e) {
        valid = false;
        reason = errorText(e);
      }
      const rate = prices.rate(a, b);
      if (rate === null) {
        valid = false;
        reason = "No Spot reference price for " + a + " to " + b + ".";
        value = NaN;
        break;
      }
      value *= rate;
    }
    results.push({
      output: value,
      valid,
      row: {
        route: path.join(" -> "),
        conversions: path.length - 1,
        fromAsset: from,
        fromAmount: amount,
        toAsset: to,
        estimatedToAmount: Number.isFinite(value) ? round(value) : null,
        withinLimits: valid,
        details: reason || null,
      },
    });
  };
  if (pairs.has(keyOf(from, to))) add([from, to]);
  for (const bridge of new Set([
    "USDT",
    "USDC",
    "BTC",
    "ETH",
    "BNB",
    "FDUSD",
    "SOL",
  ])) {
    if (
      bridge !== from &&
      bridge !== to &&
      pairs.has(keyOf(from, bridge)) &&
      pairs.has(keyOf(bridge, to))
    )
      add([from, bridge, to]);
  }
  results.sort(
    (a, b) =>
      Number(b.valid) - Number(a.valid) ||
      (Number.isFinite(b.output) ? b.output : -Infinity) -
        (Number.isFinite(a.output) ? a.output : -Infinity),
  );
  return results.slice(0, limit).map((r) => r.row);
}

async function save(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

interface SavedQuote {
  fromAsset: string;
  toAsset: string;
  quoteId: string;
  fromAmount: string;
  toAmount: string;
  ratio: string;
  validTimestamp: number;
  walletType: ConvertWalletType;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      amount: { type: "string" },
      input: { type: "string" },
      before: { type: "string" },
      quote: { type: "string" },
      wallet: { type: "string" },
      valid: { type: "string" },
      minReceive: { type: "string" },
      days: { type: "string" },
      group: { type: "string" },
      limit: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      execute: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  const usage =
    "Usage: node binance-convert-api.mts <pairs|assets|estimate|batch|record|compare|precision|quote|accept|history|summary|orders|serve> [options]";
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const client = new MainClient();
  const authenticated = (): MainClient => {
    const api_key = process.env.BINANCE_API_KEY;
    const api_secret = process.env.BINANCE_API_SECRET;
    if (!api_key || !api_secret)
      throw new Error("Set BINANCE_API_KEY and BINANCE_API_SECRET.");
    return new MainClient({ api_key, api_secret }, { timeout: 15_000 });
  };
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
  if (v.execute && command !== "accept")
    throw new Error("--execute is only valid for accept.");
  if (command === "accept" && v.out)
    throw new Error("accept prints its result to the terminal; omit --out.");

  const loadPairs = async (filtered = false): Promise<ConvertPair[]> => {
    if (!filtered) return client.getConvertPairs({});
    return client.getConvertPairs({
      ...(v.from ? { fromAsset: asset(v.from, "from") } : {}),
      ...(v.to ? { toAsset: asset(v.to, "to") } : {}),
    });
  };
  const index = (pairs: ConvertPair[]): Map<string, ConvertPair> =>
    new Map(pairs.map((p) => [keyOf(p.fromAsset, p.toAsset), p]));
  const limit = integer(v.limit, "limit", 100, 1);
  let rows: Row[] = [];

  const history = async (): Promise<ConvertTrade[]> => {
    const auth = authenticated();
    const days = integer(v.days, "days", 30, 1);
    if (days > 365) throw new Error("--days must be at most 365.");
    const end = Date.now();
    const start = end - days * 86_400_000;
    const trades: ConvertTrade[] = [];
    const seen = new Set<string>();
    const readWindow = async (a: number, b: number): Promise<void> => {
      const result = await auth.getConvertTradeHistory({
        startTime: a,
        endTime: b,
        limit: 1000,
      });
      if (result.moreData) {
        if (b <= a)
          throw new Error("Too many conversions in the same millisecond.");
        const middle = Math.floor((a + b) / 2);
        await readWindow(a, middle);
        await readWindow(middle + 1, b);
        return;
      }
      for (const trade of result.list) {
        const id = trade.quoteId || String(trade.orderId);
        if (seen.has(id)) continue;
        seen.add(id);
        trades.push(trade);
      }
    };
    for (let a = start; a <= end; ) {
      const b = Math.min(end, a + 30 * 86_400_000 - 1);
      await readWindow(a, b);
      a = b + 1;
    }
    return trades
      .filter(
        (t) =>
          (!v.from || t.fromAsset === asset(v.from, "from")) &&
          (!v.to || t.toAsset === asset(v.to, "to")),
      )
      .sort((a, b) => a.createTime - b.createTime);
  };

  if (command === "pairs") {
    const pairs = await loadPairs(true);
    rows = pairs.slice(0, limit).map(pairRow);
    if (pairs.length > limit)
      console.error(
        "Showing " +
          limit +
          " of " +
          pairs.length +
          " pairs. Increase --limit or filter with --from and --to.",
      );
  } else if (command === "assets") {
    const pairs = await loadPairs();
    const counts = new Map<string, { outgoing: number; incoming: number }>();
    for (const p of pairs) {
      const a = counts.get(p.fromAsset) ?? { outgoing: 0, incoming: 0 };
      const b = counts.get(p.toAsset) ?? { outgoing: 0, incoming: 0 };
      a.outgoing++;
      b.incoming++;
      counts.set(p.fromAsset, a);
      counts.set(p.toAsset, b);
    }
    rows = [...counts]
      .filter(([name]) => !v.from || name === asset(v.from, "from"))
      .sort((a, b) => b[1].outgoing - a[1].outgoing || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([name, c]) => ({
        asset: name,
        convertsTo: c.outgoing,
        convertsFrom: c.incoming,
      }));
  } else if (command === "estimate" || command === "record") {
    const from = asset(v.from, "from");
    const to = asset(v.to, "to");
    const amount = positive(need(v.amount, "amount"), "amount");
    const pairs = index(await loadPairs());
    if (command === "estimate") {
      rows = estimate(
        pairs,
        await loadPrices(client),
        from,
        to,
        amount,
        Math.min(limit, 20),
      );
    } else {
      if (format !== "jsonl" && format !== "table")
        throw new Error("record supports table or jsonl output.");
      const samples = integer(v.samples, "samples", 10, 1);
      const every = integer(v.every, "every", 30, 5);
      if (v.out) await mkdir(dirname(v.out), { recursive: true });
      for (let i = 0; i < samples; i++) {
        const time = new Date().toISOString();
        const snapshot = estimate(
          pairs,
          await loadPrices(client),
          from,
          to,
          amount,
          20,
        ).map((r) => ({ time, ...r }));
        const text = render(snapshot, format);
        if (v.out) await appendFile(v.out, text);
        else process.stdout.write(text);
        if (i + 1 < samples) await sleep(every * 1000);
      }
      return;
    }
  } else if (command === "batch") {
    const input: unknown = JSON.parse(
      await readFile(need(v.input, "input"), "utf8"),
    );
    if (!Array.isArray(input))
      throw new Error(
        "--input must be a JSON array of from, to and amount objects.",
      );
    const [pairs, prices] = await Promise.all([
      loadPairs(),
      loadPrices(client),
    ]);
    const map = index(pairs);
    for (const item of input) {
      try {
        if (!isRecord(item)) throw new Error("Invalid conversion entry.");
        const from = asset(str(item, "from"), "from");
        const to = asset(str(item, "to"), "to");
        const amount = positive(String(num(item, "amount")), "amount");
        const best = estimate(map, prices, from, to, amount, 1)[0];
        if (best) rows.push(best);
        else
          rows.push({
            route: from + " -> " + to,
            conversions: null,
            fromAsset: from,
            fromAmount: amount,
            toAsset: to,
            estimatedToAmount: null,
            withinLimits: false,
            details: "No supported conversion route.",
          });
      } catch (e) {
        rows.push({
          route: null,
          conversions: null,
          fromAsset: null,
          fromAmount: null,
          toAsset: null,
          estimatedToAmount: null,
          withinLimits: false,
          details: errorText(e),
        });
      }
    }
  } else if (command === "compare") {
    const saved: unknown = JSON.parse(
      await readFile(need(v.before, "before"), "utf8"),
    );
    if (!Array.isArray(saved))
      throw new Error("Use a JSON snapshot created by the pairs command.");
    const previous = new Map<string, Record<string, unknown>>();
    for (const item of saved) {
      if (!isRecord(item)) throw new Error("Invalid pairs snapshot.");
      previous.set(keyOf(str(item, "fromAsset"), str(item, "toAsset")), item);
    }
    for (const p of await loadPairs(true)) {
      const key = keyOf(p.fromAsset, p.toAsset);
      const old = previous.get(key);
      previous.delete(key);
      if (!old) {
        rows.push({
          fromAsset: p.fromAsset,
          toAsset: p.toAsset,
          change: "added",
          field: null,
          previous: null,
          current: null,
        });
        continue;
      }
      for (const field of [
        "minFromAmount",
        "maxFromAmount",
        "minToAmount",
        "maxToAmount",
      ] as const) {
        const current = Number(pairRow(p)[field]);
        const before = num(old, field);
        if (before !== current)
          rows.push({
            fromAsset: p.fromAsset,
            toAsset: p.toAsset,
            change: "changed",
            field,
            previous: before,
            current,
          });
      }
    }
    for (const old of previous.values())
      rows.push({
        fromAsset: str(old, "fromAsset"),
        toAsset: str(old, "toAsset"),
        change: "removed",
        field: null,
        previous: null,
        current: null,
      });
  } else if (command === "precision") {
    const info = await authenticated().getConvertAssetInfo();
    rows = info
      .filter((a) => !v.from || a.asset === asset(v.from, "from"))
      .slice(0, limit)
      .map((a) => ({ asset: a.asset, fraction: a.fraction }));
  } else if (command === "quote") {
    const from = asset(v.from, "from");
    const to = asset(v.to, "to");
    const amount = positive(need(v.amount, "amount"), "amount");
    const out = need(v.out, "out");
    const walletTypes: ConvertWalletType[] = [
      "SPOT",
      "FUNDING",
      "SPOT_FUNDING",
    ];
    const walletType = walletTypes.find((w) => w === (v.wallet ?? "SPOT"));
    if (!walletType)
      throw new Error("--wallet must be SPOT, FUNDING or SPOT_FUNDING.");
    const validTimes = ["10s", "30s", "1m"] as const;
    const validTime = validTimes.find((t) => t === (v.valid ?? "30s"));
    if (!validTime) throw new Error("--valid must be 10s, 30s or 1m.");
    checkPair(
      index(await client.getConvertPairs({ fromAsset: from, toAsset: to })),
      from,
      to,
      amount,
    );
    const quote: ConvertQuoteResponse =
      await authenticated().convertQuoteRequest({
        fromAsset: from,
        toAsset: to,
        fromAmount: amount,
        walletType,
        validTime,
      });
    if (!quote.quoteId)
      throw new Error(
        "Binance returned no quote ID. Check the available balance.",
      );
    const saved: SavedQuote = {
      fromAsset: from,
      toAsset: to,
      quoteId: quote.quoteId,
      fromAmount: quote.fromAmount,
      toAmount: quote.toAmount,
      ratio: quote.ratio,
      validTimestamp: quote.validTimestamp,
      walletType,
    };
    await save(out, JSON.stringify(saved, null, 2) + "\n");
    const reference =
      (await loadPrices(client).catch(() => null))?.rate(from, to) ?? null;
    console.log(
      JSON.stringify(
        {
          status: "quoted",
          ...saved,
          expiresAt: new Date(quote.validTimestamp).toISOString(),
          spotReferenceRate: reference === null ? null : round(reference),
          differenceFromSpotPercent:
            reference === null
              ? null
              : round((Number(quote.ratio) / reference - 1) * 100),
        },
        null,
        2,
      ),
    );
    return;
  } else if (command === "accept") {
    const path = need(v.quote, "quote");
    const data: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(data)) throw new Error("Invalid saved quote.");
    const quoteId = str(data, "quoteId");
    const fromAsset = str(data, "fromAsset");
    const toAsset = str(data, "toAsset");
    const toAmount = Number(str(data, "toAmount"));
    const expires = num(data, "validTimestamp");
    if (Date.now() >= expires)
      throw new Error("Quote expired. Request a new quote.");
    if (v.minReceive !== undefined) {
      const minimum = positive(v.minReceive, "minReceive");
      if (!Number.isFinite(toAmount) || toAmount < minimum)
        throw new Error("Quote returns less than --minReceive.");
    }
    if (!v.execute) {
      rows.push({
        status: "preview",
        quoteId,
        fromAsset,
        fromAmount: str(data, "fromAmount"),
        toAsset,
        toAmount,
        expiresAt: new Date(expires).toISOString(),
      });
    } else {
      if (Date.now() >= expires)
        throw new Error("Quote expired. Request a new quote.");
      const result = await authenticated().acceptQuoteRequest({ quoteId });
      rows.push({
        status: result.orderStatus,
        quoteId,
        orderId: result.orderId,
        fromAsset,
        toAsset,
        toAmount,
      });
    }
  } else if (command === "history") {
    rows = (await history()).map((t) => ({
      time: new Date(t.createTime).toISOString(),
      quoteId: t.quoteId,
      status: t.orderStatus,
      fromAsset: t.fromAsset,
      fromAmount: Number(t.fromAmount),
      toAsset: t.toAsset,
      toAmount: Number(t.toAmount),
      ratio: Number(t.ratio),
    }));
  } else if (command === "summary") {
    const group = v.group ?? "pair";
    if (group !== "pair" && group !== "day")
      throw new Error("--group must be pair or day.");
    const groups = new Map<string, Row>();
    for (const t of await history()) {
      const day = new Date(t.createTime).toISOString().slice(0, 10);
      const key = JSON.stringify([
        group === "day" ? day : null,
        t.fromAsset,
        t.toAsset,
        t.orderStatus,
      ]);
      const old = groups.get(key);
      groups.set(key, {
        ...(group === "day" ? { day } : {}),
        fromAsset: t.fromAsset,
        toAsset: t.toAsset,
        status: t.orderStatus,
        conversions: Number(old?.conversions ?? 0) + 1,
        totalFromAmount: round(
          Number(old?.totalFromAmount ?? 0) + Number(t.fromAmount),
        ),
        totalToAmount: round(
          Number(old?.totalToAmount ?? 0) + Number(t.toAmount),
        ),
      });
    }
    rows = [...groups.values()];
  } else if (command === "orders") {
    const result = await authenticated().getConvertLimitOpenOrders();
    rows = result.list.map((o) => ({
      quoteId: o.quoteId,
      status: o.orderStatus,
      fromAsset: o.fromAsset,
      fromAmount: Number(o.fromAmount),
      toAsset: o.toAsset,
      toAmount: Number(o.toAmount),
      ratio: Number(o.ratio),
      expiresAt: new Date(o.expiredTimestamp).toISOString(),
    }));
  } else if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    let cache: { time: number; data: Promise<ConvertPair[]> } | undefined;
    const getPairs = async (): Promise<ConvertPair[]> => {
      if (!cache || Date.now() - cache.time > 30000)
        cache = { time: Date.now(), data: loadPairs() };
      try {
        return await cache.data;
      } catch (e) {
        cache = undefined;
        throw e;
      }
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
        if (url.pathname !== "/api/pairs") {
          res.writeHead(404).end("Not found");
          return;
        }
        const from = (url.searchParams.get("from") ?? "BTC").toUpperCase();
        const to = (url.searchParams.get("to") ?? "").toUpperCase();
        const data = (await getPairs())
          .filter((p) => p.fromAsset === from && (!to || p.toAsset === to))
          .map(pairRow);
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
  } else {
    throw new Error(usage);
  }

  const text = render(rows, format);
  if (v.out) await save(v.out, text);
  else process.stdout.write(text);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Binance Convert pairs</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Binance Convert pairs</h1><p><label>From asset <input id="from" value="BTC"></label></p><p><a id="csv" href="/api/pairs?from=BTC&amp;format=csv">Download pairs as CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>let sequence=0;async function load(){const id=++sequence;const from=document.getElementById("from").value.trim().toUpperCase();const query="?from="+encodeURIComponent(from);document.getElementById("csv").href="/api/pairs"+query+"&format=csv";try{const r=await fetch("/api/pairs"+query);if(!r.ok)throw new Error(await r.text());const rows=await r.json();if(id!==sequence)return;document.getElementById("errors").textContent="";const cols=rows.length?Object.keys(rows[0]):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}}catch(e){if(id===sequence)document.getElementById("errors").textContent=String(e)}}let timer;document.getElementById("from").addEventListener("input",()=>{clearTimeout(timer);timer=setTimeout(load,250)});load();setInterval(load,30000);</script></html>';

if (
  /^binance-convert-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
