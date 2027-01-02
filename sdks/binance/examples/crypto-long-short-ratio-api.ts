import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { USDMClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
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

const exchanges = ["binance", "bybit", "okx"] as const;
type Exchange = (typeof exchanges)[number];
const periods = {
  "5m": 300000,
  "15m": 900000,
  "30m": 1800000,
  "1h": 3600000,
  "4h": 14400000,
  "1d": 86400000,
} as const;
type Period = keyof typeof periods;
const bybitPeriods = {
  "5m": "5min",
  "15m": "15min",
  "30m": "30min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d",
} as const;
const okxPeriods = { "5m": "5m", "1h": "1H", "1d": "1D" } as const;

export interface RatioPoint {
  exchange: Exchange;
  coin: string;
  metric: string;
  time: number;
  ratio: number | null;
  buyPercent: number;
  sellPercent: number;
  buyVolume?: number;
  sellVolume?: number;
}

function record(value: unknown): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Unexpected exchange response.");
  return new Map(Object.entries(value));
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value))
    throw new Error("Expected an array from the exchange.");
  return value;
}

function numeric(value: unknown): number {
  const n =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new Error("Invalid numeric value in exchange response.");
  return n;
}

const round = (n: number): number => Number(n.toFixed(6));
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

interface Query {
  exchanges: Exchange[];
  coins: string[];
  period: Period;
  limit: number;
}

const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();

function point(
  exchange: Exchange,
  coin: string,
  metric: string,
  time: unknown,
  buyValue: unknown,
  sellValue: unknown,
): RatioPoint {
  const buy = numeric(buyValue);
  const sell = numeric(sellValue);
  const total = buy + sell;
  return {
    exchange,
    coin,
    metric,
    time: numeric(time),
    ratio: sell > 0 ? round(buy / sell) : null,
    buyPercent: total > 0 ? round((buy / total) * 100) : 0,
    sellPercent: total > 0 ? round((sell / total) * 100) : 0,
  };
}

function taker(
  exchange: Exchange,
  coin: string,
  time: unknown,
  buyValue: unknown,
  sellValue: unknown,
): RatioPoint {
  return {
    ...point(exchange, coin, "taker-volume", time, buyValue, sellValue),
    buyVolume: numeric(buyValue),
    sellVolume: numeric(sellValue),
  };
}

function binanceRatio(
  coin: string,
  metric: string,
  items: unknown[],
): RatioPoint[] {
  return items.map((item) => {
    const r = record(item);
    return point(
      "binance",
      coin,
      metric,
      r.get("timestamp"),
      r.get("longAccount"),
      r.get("shortAccount"),
    );
  });
}

async function fetchSeries(
  exchange: Exchange,
  coin: string,
  q: Query,
  detailed: boolean,
): Promise<RatioPoint[]> {
  const now = Date.now();
  const start = now - (q.limit + 1) * periods[q.period];
  const result: RatioPoint[] = [];

  if (exchange === "bybit") {
    let endTime: string | undefined;
    for (let page = 0; page < 20 && result.length < q.limit; page++) {
      const limit = Math.min(500, q.limit - result.length);
      const response = await bybit.getLongShortRatio({
        category: "linear",
        symbol: coin + "USDT",
        period: bybitPeriods[q.period],
        limit,
        ...(endTime ? { endTime } : {}),
      });
      if (response.retCode !== 0) throw new Error(response.retMsg);
      for (const r of response.result.list)
        result.push(
          point(
            exchange,
            coin,
            "accounts",
            r.timestamp,
            r.buyRatio,
            r.sellRatio,
          ),
        );
      if (response.result.list.length < limit) break;
      const earliest = Math.min(
        ...response.result.list.map((r) => Number(r.timestamp)),
      );
      if (endTime !== undefined && earliest > Number(endTime)) break;
      endTime = String(earliest - 1);
    }
  } else if (exchange === "binance") {
    const symbol = coin + "USDT";
    const metrics = detailed
      ? ["accounts", "top-accounts", "top-positions", "taker-volume"]
      : ["accounts"];
    for (const metric of metrics) {
      let endTime: number | undefined;
      let count = 0;
      for (let page = 0; page < 20 && count < q.limit; page++) {
        const limit = Math.min(500, q.limit - count);
        const params = {
          symbol,
          period: q.period,
          limit,
          ...(endTime ? { endTime } : {}),
        };
        let rows: RatioPoint[];
        if (metric === "accounts")
          rows = binanceRatio(
            coin,
            metric,
            array(await binance.getGlobalLongShortAccountRatio(params)),
          );
        else if (metric === "top-accounts")
          rows = binanceRatio(
            coin,
            metric,
            array(await binance.getTopTradersLongShortAccountRatio(params)),
          );
        else if (metric === "top-positions")
          rows = binanceRatio(
            coin,
            metric,
            array(await binance.getTopTradersLongShortPositionRatio(params)),
          );
        else
          rows = array(await binance.getTakerBuySellVolume(params)).map(
            (item) => {
              const r = record(item);
              return taker(
                exchange,
                coin,
                r.get("timestamp"),
                r.get("buyVol"),
                r.get("sellVol"),
              );
            },
          );
        result.push(...rows);
        count += rows.length;
        if (rows.length < limit) break;
        const earliest = Math.min(...rows.map((r) => r.time));
        if (endTime !== undefined && earliest > endTime) break;
        endTime = earliest - 1;
      }
    }
  } else {
    const period = q.period;
    if (period !== "5m" && period !== "1h" && period !== "1d")
      throw new Error("OKX supports --period 5m, 1h or 1d.");
    for (const metric of detailed
      ? ["accounts", "taker-volume"]
      : ["accounts"]) {
      let end: string | undefined;
      const seen = new Set<number>();
      for (let page = 0; page < 20 && seen.size < q.limit; page++) {
        const range = { begin: String(start), ...(end ? { end } : {}) };
        const data =
          metric === "accounts"
            ? await okx.getLongShortRatio({
                ccy: coin,
                period: okxPeriods[period],
                ...range,
              })
            : await okx.getTakerVolume({
                instType: "CONTRACTS",
                ccy: coin,
                period: okxPeriods[period],
                ...range,
              });
        const rows = array(data).map((item) => {
          const r = array(item);
          return metric === "accounts"
            ? point(exchange, coin, metric, r[0], r[1], 1)
            : taker(exchange, coin, r[0], r[2], r[1]);
        });
        let added = 0;
        for (const r of rows) {
          if (!seen.has(r.time)) {
            seen.add(r.time);
            result.push(r);
            added++;
          }
        }
        if (!added) break;
        const earliest = Math.min(...rows.map((r) => r.time));
        if (earliest <= start) break;
        end = String(earliest - 1);
      }
    }
  }

  const groups = new Map<string, Map<number, RatioPoint>>();
  for (const r of result) {
    let group = groups.get(r.metric);
    if (!group) {
      group = new Map();
      groups.set(r.metric, group);
    }
    group.set(r.time, r);
  }
  return [...groups.values()].flatMap((g) =>
    [...g.values()].sort((a, b) => b.time - a.time).slice(0, q.limit),
  );
}

async function collect(q: Query, detailed: boolean) {
  const jobs = q.exchanges.flatMap((exchange) =>
    q.coins.map((coin) => ({ exchange, coin })),
  );
  const points: RatioPoint[] = [];
  const errors: { exchange: Exchange; coin: string; error: string }[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (!job) break;
      try {
        points.push(
          ...(await fetchSeries(job.exchange, job.coin, q, detailed)),
        );
      } catch (e) {
        errors.push({ ...job, error: errorText(e) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
  if (jobs.length && errors.length === jobs.length)
    throw new Error(
      errors.map((e) => e.exchange + " " + e.coin + ": " + e.error).join("; "),
    );
  return { points, errors };
}

function row(p: RatioPoint): Row {
  return {
    time: new Date(p.time).toISOString(),
    exchange: p.exchange,
    coin: p.coin,
    metric: p.metric,
    ratio: p.ratio,
    buyPercent: p.buyPercent,
    sellPercent: p.sellPercent,
    ...(p.buyVolume !== undefined
      ? { buyVolume: p.buyVolume, sellVolume: p.sellVolume ?? null }
      : {}),
  };
}

function summarise(points: RatioPoint[], summary: boolean): Row[] {
  const groups = new Map<string, RatioPoint[]>();
  for (const p of points) {
    const key = [p.exchange, p.coin, p.metric].join(":");
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((g) => {
    g.sort((a, b) => b.time - a.time);
    const latest = g[0];
    const oldest = g[g.length - 1];
    if (!latest || !oldest) return [];
    if (!summary) return [row(latest)];
    const percentages = g.map((p) => p.buyPercent);
    return [
      {
        ...row(latest),
        samples: g.length,
        from: new Date(oldest.time).toISOString(),
        averageBuyPercent: round(
          percentages.reduce((a, b) => a + b, 0) / percentages.length,
        ),
        minBuyPercent: Math.min(...percentages),
        maxBuyPercent: Math.max(...percentages),
        changePercentagePoints: round(latest.buyPercent - oldest.buyPercent),
      },
    ];
  });
}

function threshold(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100)
    throw new Error("Percentage thresholds must be between 0 and 100.");
  return n;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coin: { type: "string" },
      exchange: { type: "string" },
      period: { type: "string" },
      limit: { type: "string" },
      detailed: { type: "boolean" },
      format: { type: "string" },
      out: { type: "string" },
      above: { type: "string" },
      below: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (v.help || !command) {
    console.log(
      "Usage: node crypto-long-short-ratio-api.mts <latest|history|summary|alerts|watch|serve> [--coin BTC,ETH] [--exchange binance,bybit,okx] [--period 1h] [--limit 24] [--detailed] [--format table|json|csv|jsonl] [--out FILE]",
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Unexpected argument.");
  const selected = [
    ...new Set(
      (v.exchange ?? exchanges.join(","))
        .split(",")
        .map((s) => s.trim().toLowerCase()),
    ),
  ];
  const isExchange = (s: string): s is Exchange =>
    exchanges.some((e) => e === s);
  if (!selected.every(isExchange))
    throw new Error("--exchange must contain binance, bybit or okx.");
  const isPeriod = (s: string): s is Period => Object.keys(periods).includes(s);
  const period = v.period ?? "1h";
  if (!isPeriod(period))
    throw new Error("--period must be 5m, 15m, 30m, 1h, 4h or 1d.");
  const coins = [
    ...new Set((v.coin ?? "BTC").split(",").map((s) => s.trim().toUpperCase())),
  ];
  if (coins.some((c) => !/^[A-Z0-9]+$/.test(c)))
    throw new Error("--coin must contain coin symbols such as BTC,ETH.");
  const limit = integer(v.limit, "limit", 24, 1);
  if (limit > 2000) throw new Error("--limit must be at most 2000.");
  const query: Query = { exchanges: selected, coins, period, limit };
  const above = threshold(v.above, 70);
  const below = threshold(v.below, 30);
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
  const load = () => collect(query, v.detailed ?? false);

  if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    let cache: { time: number; data: ReturnType<typeof load> } | undefined;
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
        if (url.pathname !== "/api/ratios") {
          res.writeHead(404).end("Not found");
          return;
        }
        if (!cache || Date.now() - cache.time > 30000)
          cache = { time: Date.now(), data: load() };
        let data;
        try {
          data = await cache.data;
        } catch (e) {
          cache = undefined;
          throw e;
        }
        let points = data.points;
        const coin = url.searchParams.get("coin");
        const exchange = url.searchParams.get("exchange");
        if (coin) points = points.filter((p) => p.coin === coin.toUpperCase());
        if (exchange)
          points = points.filter((p) => p.exchange === exchange.toLowerCase());
        const rows =
          url.searchParams.get("history") === "true"
            ? points.map(row)
            : summarise(points, false);
        const csv = url.searchParams.get("format") === "csv";
        res.writeHead(200, {
          "content-type": csv ? "text/csv; charset=utf-8" : "application/json",
          "cache-control": "no-store",
        });
        res.end(
          csv
            ? render(rows, "csv")
            : JSON.stringify({ rows, errors: data.errors }),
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
  }

  if (!["latest", "history", "summary", "alerts", "watch"].includes(command))
    throw new Error("Unknown command: " + command);
  if (command === "watch" && v.out && format !== "jsonl")
    throw new Error("Use a .jsonl file to record watch output.");
  const samples =
    command === "watch" ? integer(v.samples, "samples", 20, 1) : 1;
  const every = positive(v.every, "every", 60);
  const seen = new Map<string, string>();
  for (let i = 0; i < samples; i++) {
    const data = await load();
    for (const e of data.errors)
      console.error(e.exchange + " " + e.coin + ": " + e.error);
    let rows: Row[];
    if (command === "history")
      rows = data.points
        .sort((a, b) => a.time - b.time || a.exchange.localeCompare(b.exchange))
        .map(row);
    else if (command === "alerts")
      rows = summarise(data.points, false).flatMap((r) => {
        const buy = Number(r.buyPercent);
        const sell = Number(r.sellPercent);
        if (buy === 0 && sell === 0) return [];
        if (buy >= above)
          return [
            { ...r, alert: "buy or long share at or above " + above + "%" },
          ];
        if (buy <= below)
          return [
            { ...r, alert: "buy or long share at or below " + below + "%" },
          ];
        return [];
      });
    else rows = summarise(data.points, command === "summary");

    if (command === "watch") {
      rows = rows.filter((r) => {
        const key = [r.exchange, r.coin, r.metric].join(":");
        const value = JSON.stringify(r);
        if (seen.get(key) === value) return false;
        seen.set(key, value);
        return true;
      });
    }
    if (rows.length || command !== "watch") {
      const text = render(rows, format);
      if (v.out) {
        await mkdir(dirname(v.out), { recursive: true });
        if (command === "watch") await appendFile(v.out, text);
        else await writeFile(v.out, text);
      } else process.stdout.write(text);
    }
    if (i < samples - 1) await sleep(every * 1000);
  }
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto long short ratio</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Crypto long/short ratio</h1><p><a href="/api/ratios?history=true&amp;format=csv">Download history as CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>async function load(){try{const r=await fetch("/api/ratios");if(!r.ok)throw new Error(await r.text());const d=await r.json();const cols=d.rows.length?Object.keys(d.rows[0]):[];const head=document.querySelector("thead"),body=document.querySelector("tbody");head.replaceChildren();body.replaceChildren();for(const [target,items,tag] of [[head,[cols],"th"],[body,d.rows.map(r=>cols.map(k=>r[k])),"td"]]){for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}document.getElementById("errors").textContent=d.errors.map(e=>e.exchange+" "+e.coin+": "+e.error).join(String.fromCharCode(10))}catch(e){document.getElementById("errors").textContent=String(e)}}load();setInterval(load,30000);</script></html>';
if (
  /^crypto-long-short-ratio-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
