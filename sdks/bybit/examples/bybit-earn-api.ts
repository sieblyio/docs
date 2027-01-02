import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { RestClientV5, type EarnProductV5 } from "bybit-api";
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

const categories = ["FlexibleSaving", "OnChain"] as const;
type Category = (typeof categories)[number];

interface Product {
  category: Category;
  productId: string;
  coin: string;
  aprPercent: number | null;
  minAmount: number | null;
  maxAmount: number | null;
  status: string;
}

function optionalNumber(
  value: string | number | undefined | null,
): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function apr(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  return optionalNumber(value.trim().replace(/%$/, ""));
}

function timestamp(value: string): number {
  const n = Number(value);
  if (/^\d+$/.test(value)) return n < 1e12 ? n * 1000 : n;
  return Date.parse(value);
}

function isoTime(value: string): string | null {
  const n = timestamp(value);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}

const round = (n: number): number => Number(n.toFixed(12));
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function parseDate(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = timestamp(value);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + value);
  return n;
}

async function paginate<T>(
  fetchPage: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await fetchPage(cursor);
    all.push(...result.items);
    if (!result.cursor) return all;
    if (seen.has(result.cursor))
      throw new Error("Bybit returned a repeated pagination cursor.");
    seen.add(result.cursor);
    cursor = result.cursor;
  }
  throw new Error("Too many pages. Narrow the date range.");
}

function readProducts(value: unknown): Product[] {
  if (!Array.isArray(value)) throw new Error("Invalid products snapshot.");
  return value.map((item: unknown) => {
    if (typeof item !== "object" || item === null)
      throw new Error("Invalid product in snapshot.");
    const r = new Map<string, unknown>(Object.entries(item));
    const category = categories.find((c) => c === r.get("category"));
    const productId = r.get("productId");
    const coin = r.get("coin");
    const status = r.get("status");
    if (
      !category ||
      typeof productId !== "string" ||
      typeof coin !== "string" ||
      typeof status !== "string"
    )
      throw new Error("Use a JSON snapshot created by the products command.");
    const numberOrNull = (key: string): number | null => {
      const n = r.get(key);
      return typeof n === "number" ? n : null;
    };
    return {
      category,
      productId,
      coin,
      status,
      aprPercent: numberOrNull("aprPercent"),
      minAmount: numberOrNull("minAmount"),
      maxAmount: numberOrNull("maxAmount"),
    };
  });
}

const productKey = (p: Product): string => p.category + ":" + p.productId;

export function compareProducts(before: Product[], after: Product[]): Row[] {
  const old = new Map(before.map((p) => [productKey(p), p]));
  const current = new Map(after.map((p) => [productKey(p), p]));
  const rows: Row[] = [];
  for (const key of new Set([...old.keys(), ...current.keys()])) {
    const a = old.get(key);
    const b = current.get(key);
    const p = b ?? a;
    if (!p) continue;
    if (!a || !b || a.aprPercent !== b.aprPercent || a.status !== b.status) {
      rows.push({
        category: p.category,
        productId: p.productId,
        coin: p.coin,
        change: !a ? "added" : !b ? "removed" : "changed",
        previousAprPercent: a?.aprPercent ?? null,
        aprPercent: b?.aprPercent ?? null,
        aprChangePercentagePoints:
          a && b && a.aprPercent !== null && b.aprPercent !== null
            ? round(b.aprPercent - a.aprPercent)
            : null,
        previousStatus: a?.status ?? null,
        status: b?.status ?? null,
      });
    }
  }
  return rows;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coin: { type: "string" },
      category: { type: "string" },
      product: { type: "string" },
      amount: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      sort: { type: "string" },
      group: { type: "string" },
      before: { type: "string" },
      order: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      all: { type: "boolean" },
      testnet: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (v.help || !command) {
    console.log(
      "Usage: node bybit-earn-api.mts <products|history|estimate|compare|record|positions|rewards|orders|serve> [options]\nOptions: --coin USDT,ETH --category FlexibleSaving|OnChain --product ID --amount N --days N --format table|json|csv|jsonl --out FILE --testnet",
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Unexpected argument.");
  const selected =
    v.category === undefined
      ? [...categories]
      : [
          ...new Set(
            v.category.split(",").map((s) => {
              const c = categories.find(
                (category) => category.toLowerCase() === s.trim().toLowerCase(),
              );
              if (!c)
                throw new Error(
                  "--category must be FlexibleSaving or OnChain.",
                );
              return c;
            }),
          ),
        ];
  const coins = new Set(
    (v.coin ?? "")
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean),
  );
  const matches = (coin: string): boolean =>
    coins.size === 0 || coins.has(coin.toUpperCase());
  const testnet = v.testnet ?? false;
  const client = new RestClientV5({ testnet, throwExceptions: true });
  const authenticated = (): RestClientV5 => {
    const key = process.env.BYBIT_API_KEY;
    const secret = process.env.BYBIT_API_SECRET;
    if (!key || !secret)
      throw new Error("Set BYBIT_API_KEY and BYBIT_API_SECRET.");
    return new RestClientV5({ key, secret, testnet, throwExceptions: true });
  };
  const load = async (): Promise<Product[]> => {
    const lists = await Promise.all(
      selected.map(async (category) => {
        const response = await client.getEarnProduct({ category });
        if (response.retCode !== 0) throw new Error(response.retMsg);
        return response.result.list
          .filter(
            (p: EarnProductV5) =>
              matches(p.coin) && (!v.product || p.productId === v.product),
          )
          .map(
            (p: EarnProductV5): Product => ({
              category,
              productId: p.productId,
              coin: p.coin,
              aprPercent: apr(p.estimateApr),
              minAmount: optionalNumber(p.minStakeAmount),
              maxAmount: optionalNumber(p.maxStakeAmount),
              status: p.status,
            }),
          );
      }),
    );
    const products = lists
      .flat()
      .filter((p) => v.all || p.status === "Available");
    const sort = v.sort ?? "coin";
    if (sort === "apr")
      products.sort(
        (a, b) => (b.aprPercent ?? -Infinity) - (a.aprPercent ?? -Infinity),
      );
    else if (sort === "coin")
      products.sort(
        (a, b) =>
          a.coin.localeCompare(b.coin) || a.category.localeCompare(b.category),
      );
    else throw new Error("--sort must be coin or apr.");
    return products;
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
  const days = integer(v.days, "days", 30, 1);
  const to = parseDate(v.to, Date.now());
  const from = parseDate(v.from, to - days * 86400000);
  if (from > to) throw new Error("--from must not be after --to.");
  let rows: Row[] = [];

  if (command === "products") {
    const products = await load();
    const amount =
      v.amount === undefined ? undefined : positive(v.amount, "amount");
    if (amount !== undefined && coins.size !== 1)
      throw new Error(
        "Specify exactly one coin with --coin when using --amount.",
      );
    rows = products
      .filter(
        (p) =>
          amount === undefined ||
          ((p.minAmount === null || amount >= p.minAmount) &&
            (p.maxAmount === null || amount <= p.maxAmount)),
      )
      .map((p) => ({ ...p }));
  } else if (command === "history") {
    if (!v.product || selected.length !== 1)
      throw new Error("history requires --product and a single --category.");
    const category = selected[0];
    if (!category) throw new Error("Missing category.");
    const response = await client.getEarnAprHistory({
      category,
      productId: v.product,
      startTime: from,
      endTime: to,
    });
    const points = response.result.list
      .map((p) => ({ time: timestamp(p.timestamp), apr: apr(p.apr) }))
      .filter((p) => Number.isFinite(p.time))
      .sort((a, b) => a.time - b.time);
    rows = points.map((p) => ({
      time: new Date(p.time).toISOString(),
      category,
      productId: v.product ?? null,
      aprPercent: p.apr,
    }));
  } else if (command === "estimate") {
    if (coins.size !== 1)
      throw new Error("estimate requires exactly one --coin.");
    const amount = positive(v.amount ?? "", "amount");
    rows = (await load()).map((p) => {
      const simple =
        p.aprPercent === null
          ? null
          : (((amount * p.aprPercent) / 100) * days) / 365;
      const daily = p.aprPercent === null ? null : 1 + p.aprPercent / 100 / 365;
      const compounded =
        daily === null || daily <= 0 ? null : amount * (daily ** days - 1);
      return {
        category: p.category,
        productId: p.productId,
        coin: p.coin,
        amount,
        days,
        aprPercent: p.aprPercent,
        eligibleAmount:
          (p.minAmount === null || amount >= p.minAmount) &&
          (p.maxAmount === null || amount <= p.maxAmount),
        estimatedSimpleReward: simple === null ? null : round(simple),
        estimatedDailyCompoundedReward:
          compounded === null ? null : round(compounded),
      };
    });
  } else if (command === "compare") {
    if (!v.before) throw new Error("compare requires --before FILE.");
    const previous: unknown = JSON.parse(await readFile(v.before, "utf8"));
    const before = readProducts(previous).filter(
      (p) =>
        selected.includes(p.category) &&
        matches(p.coin) &&
        (!v.product || p.productId === v.product),
    );
    rows = compareProducts(before, await load());
  } else if (command === "record") {
    if (!v.out || format !== "jsonl")
      throw new Error("record requires --out FILE.jsonl.");
    const samples = integer(v.samples, "samples", 24, 1);
    const every = positive(v.every, "every", 3600);
    await mkdir(dirname(v.out), { recursive: true });
    for (let i = 0; i < samples; i++) {
      const observed = new Date().toISOString();
      const products = await load();
      await appendFile(
        v.out,
        render(
          products.map((p) => ({ observed, ...p })),
          "jsonl",
        ),
      );
      console.error("Recorded " + products.length + " products at " + observed);
      if (i < samples - 1) await sleep(every * 1000);
    }
    return;
  } else if (command === "positions") {
    const auth = authenticated();
    const [products, positions] = await Promise.all([
      loadIncludingUnavailable(),
      Promise.all(
        selected.map(async (category) => {
          const response = await auth.getEarnPosition({ category });
          return response.result.list.map((p) => ({ category, position: p }));
        }),
      ).then((lists) => lists.flat()),
    ]);
    for (const { category, position: p } of positions) {
      if (!matches(p.coin) || (v.product && p.productId !== v.product))
        continue;
      if (
        !v.all &&
        Number(p.amount) === 0 &&
        Number(p.claimableYield || 0) === 0
      )
        continue;
      const product = products.find(
        (x) => x.category === category && x.productId === p.productId,
      );
      rows.push({
        category,
        productId: p.productId,
        coin: p.coin,
        amount: Number(p.amount),
        available: Number(p.availableAmount),
        totalReward: Number(p.totalPnl),
        claimableReward: Number(p.claimableYield),
        currentAprPercent: product?.aprPercent ?? null,
        status: p.status ?? null,
      });
    }
    if (v.group !== undefined) {
      if (v.group !== "coin")
        throw new Error("--group for positions must be coin.");
      const groups = new Map<
        string,
        {
          coin: string;
          amount: number;
          totalReward: number;
          claimableReward: number;
          positions: number;
        }
      >();
      for (const r of rows) {
        const coin = String(r.coin);
        const g = groups.get(coin) ?? {
          coin,
          amount: 0,
          totalReward: 0,
          claimableReward: 0,
          positions: 0,
        };
        g.amount = round(g.amount + Number(r.amount));
        g.totalReward = round(g.totalReward + Number(r.totalReward));
        g.claimableReward = round(
          g.claimableReward + Number(r.claimableReward),
        );
        g.positions++;
        groups.set(coin, g);
      }
      rows = [...groups.values()];
    }
  } else if (command === "rewards") {
    const auth = authenticated();
    const rewards: Row[] = [];
    for (const category of selected) {
      if (category === "OnChain" && v.product)
        throw new Error(
          "Omit --product for OnChain rewards, or set --category FlexibleSaving.",
        );
      const items = await paginate(async (cursor) => {
        const response = await auth.getEarnYieldHistory({
          category,
          startTime: from,
          endTime: to,
          limit: 100,
          ...(v.product ? { productId: v.product } : {}),
          ...(cursor ? { cursor } : {}),
        });
        return {
          items: response.result.yield,
          cursor: response.result.nextPageCursor,
        };
      });
      const seen = new Set<string>();
      for (const r of items) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        if (!matches(r.coin)) continue;
        rewards.push({
          time: isoTime(r.createdAt),
          category,
          productId: r.productId,
          coin: r.coin,
          amount: Number(r.amount),
          type: r.yieldType,
          status: r.status,
          id: r.id,
        });
      }
    }
    rewards.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    if (v.group === undefined) rows = rewards;
    else {
      if (v.group !== "coin" && v.group !== "day")
        throw new Error("--group for rewards must be coin or day.");
      const groups = new Map<string, Row>();
      for (const r of rewards) {
        const group =
          v.group === "day"
            ? String(r.time ?? "").slice(0, 10)
            : String(r.coin);
        const key = JSON.stringify([group, r.coin, r.status]);
        const previous = groups.get(key);
        groups.set(key, {
          [v.group]: group,
          coin: r.coin ?? null,
          status: r.status ?? null,
          amount: round(Number(previous?.amount ?? 0) + Number(r.amount)),
          records: Number(previous?.records ?? 0) + 1,
        });
      }
      rows = [...groups.values()];
    }
  } else if (command === "orders") {
    const auth = authenticated();
    if (selected.includes("OnChain") && !v.order)
      throw new Error(
        "OnChain orders require --order ID. Use --category FlexibleSaving to list flexible orders.",
      );
    for (const category of selected) {
      const items = await paginate(async (cursor) => {
        const response = await auth.getEarnOrderHistory({
          category,
          limit: 100,
          ...(v.order
            ? { orderId: v.order }
            : { startTime: from, endTime: to }),
          ...(v.product ? { productId: v.product } : {}),
          ...(cursor ? { cursor } : {}),
        });
        return {
          items: response.result.list,
          cursor: response.result.nextPageCursor,
        };
      });
      for (const o of items) {
        if (!matches(o.coin)) continue;
        rows.push({
          time: isoTime(o.createdAt),
          category,
          productId: o.productId,
          coin: o.coin,
          type: o.orderType,
          amount: Number(o.orderValue),
          status: o.status,
          orderId: o.orderId,
        });
      }
    }
    rows.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  } else if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    let cache: { time: number; data: Promise<Product[]> } | undefined;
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
        if (url.pathname !== "/api/products") {
          res.writeHead(404).end("Not found");
          return;
        }
        if (!cache || Date.now() - cache.time > 30000)
          cache = { time: Date.now(), data: load() };
        let products: Product[];
        try {
          products = await cache.data;
        } catch (e) {
          cache = undefined;
          throw e;
        }
        const coin = url.searchParams.get("coin");
        const category = url.searchParams.get("category");
        const filtered = products.filter(
          (p) =>
            (!coin || p.coin.toUpperCase() === coin.toUpperCase()) &&
            (!category || p.category.toLowerCase() === category.toLowerCase()),
        );
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(
            render(
              filtered.map((p) => ({ ...p })),
              csv ? "csv" : "json",
            ),
          );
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
    throw new Error("Unknown command: " + command);
  }

  const text = render(rows, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, text);
  } else process.stdout.write(text);

  async function loadIncludingUnavailable(): Promise<Product[]> {
    const saved = v.all;
    v.all = true;
    try {
      return await load();
    } finally {
      v.all = saved;
    }
  }
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bybit Earn products</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Bybit Earn products</h1><p><a href="/api/products?format=csv">Download products as CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>async function load(){try{const r=await fetch("/api/products");if(!r.ok)throw new Error(await r.text());const rows=await r.json();const d={rows:rows,errors:[]};const cols=d.rows.length?Object.keys(d.rows[0]):[];const head=document.querySelector("thead"),body=document.querySelector("tbody");head.replaceChildren();body.replaceChildren();for(const [target,items,tag] of [[head,[cols],"th"],[body,d.rows.map(r=>cols.map(k=>r[k])),"td"]]){for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}document.getElementById("errors").textContent=d.errors.map(e=>e.exchange+" "+e.coin+": "+e.error).join(String.fromCharCode(10))}catch(e){document.getElementById("errors").textContent=String(e)}}load();setInterval(load,30000);</script></html>';
if (
  /^bybit-earn-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
