import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type CancelTwapOrderRequest,
  type SubmitTwapOrderRequest,
  type TwapHistoryEntry,
  type TwapSliceFill,
} from "@siebly/hyperliquid-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function need(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing --" + name + ".");
  return value.trim();
}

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

function wallet(value: string | undefined): string {
  const address = need(
    value ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
    "wallet",
  );
  if (!/^0x[0-9a-fA-F]{40}$/.test(address))
    throw new Error("Invalid wallet address.");
  return address;
}

function date(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + value);
  return n;
}

const iso = (time: number): string => new Date(time).toISOString();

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

function latestOrders(history: TwapHistoryEntry[]): TwapHistoryEntry[] {
  const result = new Map<string, TwapHistoryEntry>();
  for (const entry of history) {
    const s = entry.state;
    const key =
      entry.twapId !== undefined
        ? String(entry.twapId)
        : [s.user, s.coin, s.timestamp, s.side, s.sz].join(":");
    const previous = result.get(key);
    if (!previous || entry.time >= previous.time) result.set(key, entry);
  }
  return [...result.values()].sort(
    (a, b) => b.state.timestamp - a.state.timestamp,
  );
}

function active(entry: TwapHistoryEntry): boolean {
  return (
    entry.status.status === "activated" ||
    entry.status.status === "waitingForTrigger"
  );
}

function orderRow(entry: TwapHistoryEntry): Row {
  const s = entry.state;
  const size = Number(s.sz);
  const executed = Number(s.executedSz);
  const notional = Number(s.executedNtl);
  return {
    twapId: entry.twapId ?? null,
    started: iso(s.timestamp),
    coin: s.coin,
    side: s.side === "B" ? "buy" : "sell",
    size,
    executed,
    remaining: Math.max(0, Number((size - executed).toFixed(12))),
    completedPercent:
      size > 0 ? Number(((executed / size) * 100).toFixed(2)) : 0,
    averagePrice:
      executed > 0 ? Number((notional / executed).toPrecision(10)) : null,
    minutes: s.minutes,
    reduceOnly: s.reduceOnly,
    randomise: s.randomize,
    status: entry.status.status,
    detail: entry.status.status === "error" ? entry.status.description : null,
  };
}

const fillKey = (f: TwapSliceFill): string =>
  [f.twapId, f.fill.coin, f.fill.tid, f.fill.oid, f.fill.time].join(":");

async function downloadFills(
  client: RestClient,
  user: string,
  start: number,
  end: number,
): Promise<TwapSliceFill[]> {
  if (start > end)
    throw new Error("The start date must not be after the end date.");
  const fills = new Map<string, TwapSliceFill>();
  let cursor = start;
  for (let page = 0; page < 100; page++) {
    const batch = await client.getUserTwapSliceFillsByTime({
      user,
      startTime: cursor,
      endTime: end,
    });
    for (const f of batch) {
      if (f.fill.time >= start && f.fill.time <= end) fills.set(fillKey(f), f);
    }
    if (batch.length < 2000) {
      return [...fills.values()].sort((a, b) => a.fill.time - b.fill.time);
    }
    const last = Math.max(...batch.map((f) => f.fill.time));
    if (last <= cursor)
      throw new Error(
        "Cannot paginate TWAP fills within one timestamp. Narrow the date range.",
      );
    cursor = last;
    await sleep(250);
  }
  throw new Error("Too many TWAP fill pages. Narrow the date range.");
}

function splitSize(size: number, parts: number, decimals: number): number[] {
  const factor = 10 ** decimals;
  const units = Math.floor(size * factor + 1e-8);
  if (!Number.isSafeInteger(units) || units < parts)
    throw new Error(
      "The size is too small or too large for the requested split.",
    );
  const base = Math.floor(units / parts);
  const extra = units % parts;
  return Array.from(
    { length: parts },
    (_, i) => (base + (i < extra ? 1 : 0)) / factor,
  );
}

async function resolveMarket(client: RestClient, input: string) {
  const separator = input.lastIndexOf(":");
  const dex = separator >= 0 ? input.slice(0, separator) : "";
  const symbol = separator >= 0 ? input.slice(separator + 1) : input;
  const [meta, contexts] = await client.getPerpAssetContexts(
    dex ? { dex } : {},
  );
  const index = meta.universe.findIndex((asset) => {
    const name = asset.name.includes(":")
      ? asset.name.slice(asset.name.lastIndexOf(":") + 1)
      : asset.name;
    return name.toUpperCase() === symbol.toUpperCase();
  });
  const asset = meta.universe[index];
  const context = contexts[index];
  if (!asset || !context) throw new Error("Unknown perpetual market: " + input);
  if (asset.isDelisted) throw new Error("Market is delisted: " + asset.name);
  const coin =
    dex && !asset.name.includes(":") ? dex + ":" + asset.name : asset.name;
  return {
    coin,
    sizeDecimals: asset.szDecimals,
    markPrice: Number(context.markPx),
    context,
  };
}

export interface PlanOptions {
  coin: string;
  side: string;
  size: number;
  minutes: number;
  reduceOnly: boolean;
  randomise: boolean;
}

export async function planOrder(client: RestClient, options: PlanOptions) {
  const market = await resolveMarket(client, options.coin);
  if (options.side !== "buy" && options.side !== "sell")
    throw new Error("--side must be buy or sell.");
  const scaled = options.size * 10 ** market.sizeDecimals;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-7)
    throw new Error(
      market.coin + " supports " + market.sizeDecimals + " size decimals.",
    );
  if (options.minutes < 5)
    throw new Error("TWAP duration must be at least 5 minutes.");
  const request: SubmitTwapOrderRequest = {
    a: market.coin,
    b: options.side === "buy",
    s: String(options.size),
    m: options.minutes,
    r: options.reduceOnly,
    t: options.randomise,
  };
  return { request, market };
}

const usage = [
  "Usage: node hyperliquid-twap-api.mts <command> [options]",
  "Commands: orders, active, fills, summary, compare, plan, submit, cancel, watch, serve",
  "Options: --wallet 0x..., --coin BTC, --id 123, --days 7, --from DATE, --to DATE",
  "         --side buy|sell, --size N, --minutes N, --parts N, --reduce-only, --randomise",
  "         --format table|json|jsonl|csv, --out FILE, --testnet, --execute",
].join("\n");

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      wallet: { type: "string" },
      coin: { type: "string" },

      id: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      side: { type: "string" },
      size: { type: "string" },
      minutes: { type: "string" },
      parts: { type: "string" },
      group: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      "reduce-only": { type: "boolean" },
      randomise: { type: "boolean" },
      testnet: { type: "boolean" },
      execute: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const testnet = v.testnet ?? false;
  const client = new RestClient({ testnet });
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
  const matchesCoin = (coin: string): boolean =>
    v.coin === undefined || coin.toUpperCase() === v.coin.toUpperCase();
  const id = v.id === undefined ? undefined : integer(v.id, "id");

  let rows: Row[] = [];
  const end = date(v.to, Date.now());
  const start = date(v.from, end - positive(v.days, "days", 7) * 86400000);
  const getFills = async (): Promise<TwapSliceFill[]> => {
    const fills = await downloadFills(client, wallet(v.wallet), start, end);
    return fills.filter(
      (f) => matchesCoin(f.fill.coin) && (id === undefined || f.twapId === id),
    );
  };
  const getOrders = async (
    user = wallet(v.wallet),
  ): Promise<TwapHistoryEntry[]> => {
    const orders = latestOrders(await client.getTwapHistory({ user })).filter(
      (o) => matchesCoin(o.state.coin) && (id === undefined || o.twapId === id),
    );
    // The history entry created when a TWAP starts may not include later fills.
    const running = orders.filter((o) => active(o) && o.twapId !== undefined);
    if (!running.length) return orders;
    const since = Math.min(...running.map((o) => o.state.timestamp));
    const fills = await downloadFills(client, user, since, Date.now());
    const totals = new Map<number, { size: number; value: number }>();
    for (const { twapId, fill } of fills) {
      const total = totals.get(twapId) ?? { size: 0, value: 0 };
      total.size += Number(fill.sz);
      total.value += Number(fill.sz) * Number(fill.px);
      totals.set(twapId, total);
    }
    return orders.map((o) => {
      const total =
        active(o) && o.twapId !== undefined ? totals.get(o.twapId) : undefined;
      if (!total || total.size <= Number(o.state.executedSz)) return o;
      return {
        ...o,
        state: {
          ...o.state,
          executedSz: String(Number(total.size.toFixed(12))),
          executedNtl: String(Number(total.value.toFixed(8))),
        },
      };
    });
  };

  switch (command) {
    case "orders":
      rows = (await getOrders()).map(orderRow);
      break;
    case "active":
      rows = (await getOrders()).filter(active).map(orderRow);
      break;
    case "fills":
      rows = (await getFills()).map(({ twapId, fill }) => ({
        time: iso(fill.time),
        twapId,
        coin: fill.coin,
        side: fill.side === "B" ? "buy" : "sell",
        price: Number(fill.px),
        size: Number(fill.sz),
        value: Number((Number(fill.px) * Number(fill.sz)).toFixed(8)),
      }));
      break;
    case "summary": {
      const group = v.group ?? "coin";
      if (!["coin", "day", "twap"].includes(group))
        throw new Error("--group must be coin, day or twap.");
      const groups = new Map<
        string,
        {
          name: string;
          coin: string;
          side: string;
          fills: number;
          size: number;
          value: number;
        }
      >();
      for (const { twapId, fill } of await getFills()) {
        const name =
          group === "day"
            ? iso(fill.time).slice(0, 10)
            : group === "twap"
              ? String(twapId)
              : fill.coin;
        const side = fill.side === "B" ? "buy" : "sell";
        const key = JSON.stringify([name, fill.coin, side]);
        const g = groups.get(key) ?? {
          name,
          coin: fill.coin,
          side,
          fills: 0,
          size: 0,
          value: 0,
        };
        g.fills++;
        g.size += Number(fill.sz);
        g.value += Number(fill.sz) * Number(fill.px);
        groups.set(key, g);
      }
      rows = [...groups.values()].map((g) => ({
        [group]: g.name,
        coin: g.coin,
        side: g.side,
        fills: g.fills,
        size: Number(g.size.toFixed(10)),
        value: Number(g.value.toFixed(6)),
        averagePrice: g.size
          ? Number((g.value / g.size).toPrecision(10))
          : null,
      }));
      break;
    }
    case "compare": {
      for (const order of await getOrders()) {
        const s = order.state;
        if (s.timestamp > end || s.timestamp < start) continue;
        const executed = Number(s.executedSz);
        if (!executed) continue;
        const finish = active(order)
          ? Math.min(Date.now(), s.timestamp + s.minutes * 60000)
          : Math.max(
              s.timestamp,
              order.time < 1e12 ? order.time * 1000 : order.time,
            );
        const duration = finish - s.timestamp;
        const interval =
          duration <= 3 * 86400000
            ? "1m"
            : duration <= 20 * 86400000
              ? "5m"
              : "1h";
        const candles = await client.getCandles({
          coin: s.coin,
          interval,
          startTime: s.timestamp,
          endTime: finish,
        });
        let volume = 0;
        let value = 0;
        for (const c of candles) {
          volume += Number(c.v);
          value +=
            Number(c.v) * ((Number(c.h) + Number(c.l) + Number(c.c)) / 3);
        }
        const average = Number(s.executedNtl) / executed;
        const benchmark = volume > 0 ? value / volume : null;
        const difference = benchmark
          ? ((average - benchmark) / benchmark) * 10000
          : null;
        rows.push({
          twapId: order.twapId ?? null,
          coin: s.coin,
          side: s.side === "B" ? "buy" : "sell",
          averagePrice: Number(average.toPrecision(10)),
          marketEstimate:
            benchmark === null ? null : Number(benchmark.toPrecision(10)),
          adverseBasisPoints:
            difference === null
              ? null
              : Number((difference * (s.side === "B" ? 1 : -1)).toFixed(2)),
          candles: candles.length,
        });
      }
      break;
    }
    case "plan":
    case "submit": {
      const plan = await planOrder(client, {
        coin: need(v.coin, "coin"),
        side: need(v.side, "side"),
        size: positive(need(v.size, "size"), "size"),
        minutes: integer(v.minutes, "minutes", 30, 5),
        reduceOnly: v["reduce-only"] ?? false,
        randomise: v.randomise ?? false,
      });
      const { request, market } = plan;
      if (command === "plan") {
        const parts = integer(v.parts, "parts", 5, 1);
        if (parts > 1000) throw new Error("--parts must be at most 1000.");
        const sizes = splitSize(Number(request.s), parts, market.sizeDecimals);
        const now = Date.now();
        let cumulative = 0;
        const volume = Number(market.context.dayBaseVlm);
        rows = sizes.map((size, i) => {
          cumulative += size;
          return {
            part: i + 1,
            coin: market.coin,
            side: request.b ? "buy" : "sell",
            until: iso(now + (request.m * 60000 * (i + 1)) / parts),
            estimatedSize: size,
            cumulativeSize: Number(cumulative.toFixed(market.sizeDecimals)),
            estimatedValue: Number((size * market.markPrice).toFixed(4)),
            estimatedDayVolumePercent:
              volume > 0
                ? Number(((size / volume) * 1e6).toFixed(6)) / 100
                : null,
          };
        });
      } else if (!v.execute) {
        rows = [
          {
            mode: "dry run",
            network: testnet ? "testnet" : "mainnet",
            coin: market.coin,
            side: request.b ? "buy" : "sell",
            size: request.s,
            minutes: request.m,
            reduceOnly: request.r,
            randomise: request.t,
            estimatedValue: Number(
              (Number(request.s) * market.markPrice).toFixed(4),
            ),
          },
        ];
      } else {
        const signer = signingClient(testnet, v.wallet);
        const response = await signer.submitTwapOrder(request);
        if (response.status === "err") throw new Error(response.response);
        const status = response.response.data.status;
        if ("error" in status) throw new Error(status.error);
        rows = [
          {
            mode: "submitted",
            coin: market.coin,
            twapId: status.running.twapId,
          },
        ];
      }
      break;
    }
    case "cancel": {
      const twapId = integer(v.id, "id");
      const coin = need(v.coin, "coin");
      const separator = coin.lastIndexOf(":");
      const dex = separator >= 0 ? coin.slice(0, separator) : "";
      const meta = await client.getPerpMetadata(dex ? { dex } : {});
      const asset = meta.universe.find((a) => {
        const name = dex && !a.name.includes(":") ? dex + ":" + a.name : a.name;
        return name.toUpperCase() === coin.toUpperCase();
      });
      if (!asset) throw new Error("Unknown perpetual market: " + coin);
      const name =
        dex && !asset.name.includes(":") ? dex + ":" + asset.name : asset.name;
      const request: CancelTwapOrderRequest = { a: name, t: twapId };
      if (!v.execute) {
        rows = [
          {
            mode: "dry run",
            network: testnet ? "testnet" : "mainnet",
            action: "cancel",
            coin: name,
            twapId,
          },
        ];
      } else {
        const signer = signingClient(testnet, v.wallet);
        const response = await signer.cancelTwapOrder(request);
        if (response.status === "err") throw new Error(response.response);
        const status = response.response.data.status;
        if (status !== "success") throw new Error(status.error);
        rows = [
          { mode: "submitted", action: "cancel", coin: name, twapId, status },
        ];
      }
      break;
    }
    case "watch": {
      if (v.out && format !== "jsonl")
        throw new Error("Use a .jsonl file to record watch output.");
      const user = wallet(v.wallet);
      const samples = integer(v.samples, "samples", 20, 1);
      const every = positive(v.every, "every", 15);
      const previous = new Map<string, string>();
      for (let i = 0; i < samples; i++) {
        const changed: Row[] = [];
        const orders = await getOrders(user);
        for (const [index, order] of orders.entries()) {
          const row = orderRow(order);
          const key =
            order.twapId !== undefined
              ? String(order.twapId)
              : String(index) + ":" + order.state.timestamp;
          const state = JSON.stringify(row);
          const before = previous.get(key);
          if (
            (before === undefined && (i > 0 || active(order))) ||
            (before !== undefined && before !== state)
          )
            changed.push({ observed: iso(Date.now()), ...row });
          previous.set(key, state);
        }
        if (changed.length) await output(changed, format, v.out);
        if (i < samples - 1) await sleep(every * 1000);
      }
      return;
    }
    case "serve": {
      const user = wallet(v.wallet);
      const port = integer(v.port, "port", 3000, 1);
      if (port > 65535) throw new Error("Invalid port.");
      let cache: { time: number; data: Promise<Row[]> } | undefined;
      const server = createServer(async (req, res) => {
        try {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          if (req.method !== "GET") {
            res.writeHead(405).end("Method not allowed");
            return;
          }
          if (url.pathname === "/") {
            res
              .writeHead(200, { "content-type": "text/html; charset=utf-8" })
              .end(dashboard);
            return;
          }
          if (url.pathname !== "/api/orders") {
            res.writeHead(404).end("Not found");
            return;
          }
          if (!cache || Date.now() - cache.time > 5000) {
            cache = {
              time: Date.now(),
              data: getOrders(user).then((orders) => orders.map(orderRow)),
            };
            cache.data.catch(() => {
              cache = undefined;
            });
          }
          let data = await cache.data;
          const coin = url.searchParams.get("coin");
          if (coin)
            data = data.filter(
              (r) => String(r.coin).toUpperCase() === coin.toUpperCase(),
            );
          if (url.searchParams.get("active") === "true")
            data = data.filter(
              (r) =>
                r.status === "activated" || r.status === "waitingForTrigger",
            );
          const csv = url.searchParams.get("format") === "csv";
          res
            .writeHead(200, {
              "content-type": csv
                ? "text/csv; charset=utf-8"
                : "application/json; charset=utf-8",
              "cache-control": "no-store",
            })
            .end(render(data, csv ? "csv" : "json"));
        } catch (error) {
          res
            .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
            .end(errorText(error));
        }
      });
      server.listen(port, "127.0.0.1", () =>
        console.error("TWAP dashboard: http://127.0.0.1:" + port),
      );
      return;
    }
    default:
      throw new Error(usage);
  }
  await output(rows, format, v.out);
}

function signingClient(testnet: boolean, address?: string): RestClient {
  const privateKey = process.env.HYPERLIQUID_PRIVATE_KEY;
  if (!privateKey)
    throw new Error("Set HYPERLIQUID_PRIVATE_KEY to submit or cancel orders.");
  const accountAddress = address ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  return new RestClient({
    privateKey,
    testnet,
    ...(accountAddress ? { accountAddress: wallet(accountAddress) } : {}),
  });
}

async function output(
  rows: Row[],
  format: string,
  file?: string,
): Promise<void> {
  const text = render(rows, format);
  if (!file) {
    process.stdout.write(text);
    return;
  }
  await mkdir(dirname(file), { recursive: true });
  if (process.argv[2] === "watch") await appendFile(file, text);
  else await writeFile(file, text);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hyperliquid TWAP orders</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Hyperliquid TWAP orders</h1><p><input id="coin" placeholder="Filter by coin" aria-label="Coin"> <label><input type="checkbox" id="active"> Active only</label> <a id="csv" href="/api/orders?format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><script>const c=document.getElementById("coin"),a=document.getElementById("active");async function load(){try{const q=new URLSearchParams();if(c.value)q.set("coin",c.value);if(a.checked)q.set("active","true");document.getElementById("csv").href="/api/orders?"+q+(q.size?"&":"")+"format=csv";const r=await fetch("/api/orders?"+q);if(!r.ok)throw new Error(await r.text());const rows=await r.json();const cols=rows.length?Object.keys(rows[0]):[];const head=document.querySelector("thead"),body=document.querySelector("tbody");head.replaceChildren();body.replaceChildren();for(const [target,items,tag] of [[head,[cols],"th"],[body,rows.map(r=>cols.map(k=>r[k])),"td"]]){for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}}catch(e){console.error(e)}}c.addEventListener("input",load);a.addEventListener("change",load);load();setInterval(load,15000);</script></html>';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (
  /^hyperliquid-twap-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
