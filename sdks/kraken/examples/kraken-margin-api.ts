import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import {
  SpotClient,
  type SpotAPISuccessResponse,
  type SpotAssetPair,
  type SpotConsolidatedOpenPosition,
  type SpotOpenPosition,
  type SpotSubmitOrderParams,
} from "@siebly/kraken-api";

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function required<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null || value === "")
    throw new Error("Missing " + label + ".");
  return value;
}

const list = (value: string | undefined, fallback: string[] = []): string[] =>
  value === undefined
    ? fallback
    : [
        ...new Set(
          value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];

function num(
  value: string | undefined,
  fallback: number,
  label: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && value.trim() === "") ||
    !Number.isFinite(n) ||
    n < min ||
    n > max
  )
    throw new Error(
      label + " must be a number from " + min + " to " + max + ".",
    );
  return n;
}

function int(
  value: string | undefined,
  fallback: number,
  label: string,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = num(value, fallback, label, min, max);
  if (!Number.isSafeInteger(n)) throw new Error(label + " must be an integer.");
  return n;
}

function choice<T extends string>(
  value: string | undefined,
  choices: readonly T[],
  label: string,
): T {
  if (value === undefined) return required(choices[0], label);
  const found = choices.find((c) => c === value);
  if (!found)
    throw new Error(label + " must be one of: " + choices.join(", ") + ".");
  return found;
}

function nullable(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const round = (n: number): number => Number(n.toFixed(8));
const iso = (time: number): string => new Date(time).toISOString();
const errText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

async function mapLimit<T, R>(
  items: T[],
  fn: (item: T, index: number) => Promise<R>,
  limit = 3,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  if (rows.length === 0) return format === "table" ? "No results.\n" : "";
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") {
    const cell = (v: Value | undefined): string => {
      if (v === null || v === undefined) return "";
      let s = String(v);
      // Prevent spreadsheet applications from treating text as a formula.
      if (typeof v === "string" && /^[=+@\t\r\-]/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return (
      [keys, ...rows.map((r) => keys.map((k) => r[k]))]
        .map((r) => r.map(cell).join(","))
        .join("\n") + "\n"
    );
  }
  const text = (v: Value | undefined): string =>
    (v === null || v === undefined ? "" : String(v)).replace(/[\r\n\t]+/g, " ");
  const widths = keys.map((k) =>
    Math.min(
      48,
      Math.max(k.length, ...rows.map((r) => Math.min(48, text(r[k]).length))),
    ),
  );
  const line = (values: string[]): string =>
    values
      .map((v, i) => {
        const w = widths[i]!;
        return (v.length > w ? v.slice(0, w - 3) + "..." : v).padEnd(w);
      })
      .join("  ")
      .trimEnd();
  return (
    [line(keys), ...rows.map((r) => line(keys.map((k) => text(r[k]))))].join(
      "\n",
    ) + "\n"
  );
}

function outputFormat(out: string | undefined, format?: string): string {
  const ext = out ? extname(out).toLowerCase() : "";
  const inferred =
    ext === ".csv"
      ? "csv"
      : ext === ".jsonl"
        ? "jsonl"
        : ext === ".json"
          ? "json"
          : "json";
  return choice(
    format ?? inferred,
    ["json", "jsonl", "csv", "table"],
    "--format",
  );
}

async function output(
  rows: Row[],
  opts: { out?: string; format?: string },
): Promise<void> {
  const data = render(rows, outputFormat(opts.out, opts.format));
  if (opts.out) {
    await mkdir(dirname(opts.out), { recursive: true });
    await writeFile(opts.out, data, { flag: "wx" });
    console.error("Saved " + rows.length + " rows to " + opts.out);
  } else {
    process.stdout.write(data);
  }
}

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c,
  );

async function serveDashboard(
  title: string,
  port: number,
  routes: Record<string, (query: URLSearchParams) => Promise<Row[]>>,
): Promise<void> {
  const cache = new Map<string, { time: number; data: Promise<Row[]> }>();
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method not allowed");
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        const path = url.searchParams.get("view") ?? Object.keys(routes)[0]!;
        if (!Object.prototype.hasOwnProperty.call(routes, path)) {
          res.writeHead(404).end("Not found");
          return;
        }
        url.searchParams.delete("view");
        const all = await load(path, url.searchParams);
        const filter = (url.searchParams.get("q") ?? "").toLowerCase();
        const rows = all.filter((r) =>
          Object.values(r).some((v) =>
            String(v ?? "")
              .toLowerCase()
              .includes(filter),
          ),
        );
        const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const csv = new URLSearchParams(url.searchParams);
        csv.set("format", "csv");
        const nav = Object.keys(routes)
          .map(
            (r) =>
              '<a href="/?view=' +
              encodeURIComponent(r) +
              '">' +
              escapeHtml(r) +
              "</a>",
          )
          .join(" | ");
        const hidden = [...url.searchParams]
          .filter(([k]) => k !== "q")
          .map(
            ([k, v]) =>
              '<input type="hidden" name="' +
              escapeHtml(k) +
              '" value="' +
              escapeHtml(v) +
              '">',
          )
          .join("");
        const html =
          '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1">' +
          "<title>" +
          escapeHtml(title) +
          "</title><style>" +
          "body{font-family:system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse}" +
          "td,th{border:1px solid #ddd;padding:.4rem;text-align:left}th{background:#f4f4f4}" +
          ".scroll{overflow:auto}</style></head><body><h1>" +
          escapeHtml(title) +
          "</h1><nav>" +
          nav +
          '</nav><form><input type="hidden" name="view" value="' +
          escapeHtml(path) +
          '">' +
          hidden +
          '<p><input name="q" placeholder="Filter" value="' +
          escapeHtml(filter) +
          '"> <button>Filter</button></p></form><p><a href="/api/' +
          path +
          "?" +
          escapeHtml(csv.toString()) +
          '">Download CSV</a></p><div class="scroll"><table><thead><tr>' +
          keys.map((k) => "<th>" + escapeHtml(k) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows
            .map(
              (r) =>
                "<tr>" +
                keys
                  .map((k) => "<td>" + escapeHtml(String(r[k] ?? "")) + "</td>")
                  .join("") +
                "</tr>",
            )
            .join("") +
          "</tbody></table></div></body></html>";
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
          })
          .end(html);
        return;
      }
      const path = url.pathname.startsWith("/api/")
        ? url.pathname.slice(5)
        : "";
      if (!Object.prototype.hasOwnProperty.call(routes, path)) {
        res.writeHead(404).end("Not found");
        return;
      }
      const format = choice(
        url.searchParams.get("format") ?? undefined,
        ["json", "csv"],
        "format",
      );
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const rows = (await load(path, url.searchParams)).filter((r) =>
        Object.values(r).some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(q),
        ),
      );
      res
        .writeHead(200, {
          "content-type":
            format === "csv" ? "text/csv; charset=utf-8" : "application/json",
        })
        .end(render(rows, format));
    } catch (e) {
      res
        .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        .end(errText(e));
    }
  });
  function load(path: string, query: URLSearchParams): Promise<Row[]> {
    const params = new URLSearchParams(query);
    params.delete("q");
    params.delete("format");
    const key = path + "?" + params.toString();
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.time > 15_000) cache.delete(k);
    const hit = cache.get(key);
    if (hit) return hit.data;
    const data = required(routes[path], "route")(params);
    cache.set(key, { time: now, data });
    data.catch(() => cache.delete(key));
    return data;
  }
  // Bind only to localhost: dashboard data can include account information.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.error(title + ": http://127.0.0.1:" + port);
      resolve();
    });
  });
  const stop = (): void => {
    server.close();
    server.closeAllConnections();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

function unwrap<T>(response: SpotAPISuccessResponse<T>): T {
  if (response.error?.length)
    throw new Error("Kraken error: " + response.error.join(", "));
  return response.result;
}

const displayAsset = (asset: string): string =>
  asset === "XBT" ? "BTC" : asset;
const normalAsset = (asset: string): string =>
  displayAsset(asset.trim().toUpperCase());

interface Market {
  id: string;
  pair: SpotAssetPair;
  base: string;
  quote: string;
  symbol: string;
}

async function catalogue(client: SpotClient) {
  const [pairResponse, assetResponse] = await Promise.all([
    client.getAssetPairs(),
    client.getAssetInfo(),
  ]);
  const assets = unwrap(assetResponse);
  const name = (id: string): string => displayAsset(assets[id]?.altname ?? id);
  const markets: Market[] = Object.entries(unwrap(pairResponse)).map(
    ([id, pair]) => {
      const base = name(pair.base),
        quote = name(pair.quote);
      return { id, pair, base, quote, symbol: base + "/" + quote };
    },
  );
  return { assets, markets };
}

function findPair(markets: Market[], input: string | undefined): Market {
  const raw = (input ?? "BTC/USD").trim().toUpperCase();
  const compact = raw.replace(/[/-]/g, "");
  const xbt = compact.replace(/^BTC/, "XBT");
  const found =
    markets.find((m) => m.id === raw) ??
    markets.find((m) => m.symbol.replace("/", "") === compact) ??
    markets.find(
      (m) =>
        m.pair.altname.toUpperCase() === compact ||
        m.pair.altname.toUpperCase() === xbt,
    );
  if (!found) throw new Error("Unknown Kraken pair: " + raw + ".");
  return found;
}

async function marginPairs(
  client: SpotClient,
  includeAll = false,
): Promise<Row[]> {
  const [{ markets }, tickerResponse] = await Promise.all([
    catalogue(client),
    client.getTicker(),
  ]);
  const tickers = unwrap(tickerResponse);
  return markets.flatMap((m): Row[] => {
    const p = m.pair;
    const long = p.leverage_buy ?? [],
      short = p.leverage_sell ?? [];
    if (!includeAll && !long.length && !short.length) return [];
    const t = tickers[m.id];
    const last = nullable(t?.c[0]),
      bid = nullable(t?.b[0]),
      ask = nullable(t?.a[0]);
    const volume = nullable(t?.v[1]);
    return [
      {
        pair: m.symbol,
        krakenPair: p.altname,
        base: m.base,
        quote: m.quote,
        status: p.status ?? null,
        maxLongLeverage: long.length ? Math.max(...long) : 1,
        maxShortLeverage: short.length ? Math.max(...short) : 1,
        longLeverage: long.join(","),
        shortLeverage: short.join(","),
        longPositionLimit: nullable(p.long_position_limit),
        shortPositionLimit: nullable(p.short_position_limit),
        marginCallPercent: nullable(p.margin_call),
        stopOutPercent: nullable(p.margin_stop),
        lastPrice: last,
        spreadPercent:
          bid && ask && bid > 0 && ask > 0
            ? round(((ask - bid) / ((ask + bid) / 2)) * 100)
            : null,
        turnover24h:
          volume !== null && last !== null ? round(volume * last) : null,
        minQuantity: p.ordermin,
        priceStep: p.tick_size ?? String(10 ** -p.pair_decimals),
      },
    ];
  });
}

async function collateral(
  client: SpotClient,
  balances: Map<string, number> = new Map(),
): Promise<Row[]> {
  const [{ assets, markets }, tickerResponse] = await Promise.all([
    catalogue(client),
    client.getTicker(),
  ]);
  const tickers = unwrap(tickerResponse);
  const prices = new Map<string, number>([["USD", 1]]);
  const candidates = new Map<string, { price: number; priority: number }>();
  for (const m of markets) {
    const price = nullable(tickers[m.id]?.c[0]);
    if (!price || price <= 0 || m.pair.status !== "online") continue;
    let usd: number | null = null,
      priority = 0;
    if (m.quote === "USD") {
      usd = price;
      priority = 3;
    } else if (m.base === "USD") {
      usd = 1 / price;
      priority = 2;
    }
    if (usd !== null) {
      const asset = m.quote === "USD" ? m.base : m.quote;
      const old = candidates.get(asset);
      if (!old || old.priority < priority)
        candidates.set(asset, { price: usd, priority });
    }
  }
  for (const [asset, v] of candidates) {
    if (asset !== "USD") prices.set(asset, v.price);
  }
  // Use USDT only when Kraken has no direct USD pair.
  const usdt = prices.get("USDT");
  if (usdt) {
    for (const m of markets) {
      if (
        m.quote !== "USDT" ||
        prices.has(m.base) ||
        m.pair.status !== "online"
      )
        continue;
      const price = nullable(tickers[m.id]?.c[0]);
      if (price && price > 0) prices.set(m.base, price * usdt);
    }
  }
  const rows: Row[] = [];
  for (const [id, a] of Object.entries(assets)) {
    const asset = displayAsset(a.altname);
    const holding = balances.get(id);
    if (balances.size && holding === undefined) continue;
    const factor = nullable(a.collateral_value) ?? 0;
    const price = prices.get(asset) ?? null;
    const row: Row = {
      asset,
      krakenAsset: id,
      status: a.status ?? null,
      collateralPercent: round(factor * 100),
      priceUsd: price === null ? null : round(price),
    };
    if (balances.size) {
      const value =
        price !== null && holding !== undefined ? holding * price : null;
      row.balance = holding ?? 0;
      row.valueUsd = value === null ? null : round(value);
      row.collateralValueUsd =
        value === null ? null : round(value < 0 ? value : value * factor);
    }
    rows.push(row);
  }
  return rows;
}

function positive(value: string | undefined, label: string): number {
  const s = required(value, label);
  const n = Number(s);
  if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(n) || n <= 0)
    throw new Error(label + " must be a positive decimal number.");
  return n;
}

function floorDigits(value: number, digits: number): string {
  const factor = 10 ** digits;
  const fixed = value * factor;
  const floored = Math.floor(fixed + Math.max(1, Math.abs(fixed)) * 1e-15);
  const fixedText = (floored / factor).toFixed(digits);
  if (!fixedText.includes(".")) return fixedText;
  return fixedText.replace(/0+$/, "").replace(/\.$/, "");
}

function roundPrice(value: number, pair: SpotAssetPair): string {
  const tick = Number(pair.tick_size ?? 10 ** -pair.pair_decimals);
  const q = value / tick;
  const rounded = Math.floor(q + 1e-8) * tick;
  return floorDigits(rounded, pair.pair_decimals);
}

const usage =
  "Usage: node kraken-margin-api.mts <pairs|collateral|estimate|balances|account|positions|orders|order|close|cancel|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "pair",
    "base",
    "quote",
    "asset",
    "side",
    "sort",
    "limit",
    "format",
    "out",
    "leverage",
    "quantity",
    "price",
    "equity",
    "exit-price",
    "stop-loss",
    "take-profit",
    "order-id",
    "port",
    "changes",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    execute: { type: "boolean" },
    validate: { type: "boolean" },
    all: { type: "boolean" },
  };
  for (const s of strings) options[s] = { type: "string" };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options,
  });
  const str = (k: string): string | undefined => {
    const v = values[k];
    return typeof v === "string" ? v : undefined;
  };
  const command = positionals[0] ?? "pairs";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const client = new SpotClient();
  const privateClient = (): SpotClient =>
    new SpotClient({
      apiKey: required(process.env.KRAKEN_API_KEY, "KRAKEN_API_KEY"),
      apiSecret: required(process.env.KRAKEN_API_SECRET, "KRAKEN_API_SECRET"),
    });
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const limit = (rows: Row[]): Row[] =>
    rows.slice(0, int(str("limit"), 100, "--limit", 1, 10000));

  const scan = async (
    q: Record<string, string | undefined> = {},
  ): Promise<Row[]> => {
    let rows = await marginPairs(client, values.all === true);
    const quote = q.quote ?? str("quote"),
      base = q.base ?? str("base");
    if (quote) {
      const set = new Set(list(quote).map(normalAsset));
      rows = rows.filter((r) => set.has(String(r.quote)));
    }
    if (base) {
      const set = new Set(list(base).map(normalAsset));
      rows = rows.filter((r) => set.has(String(r.base)));
    }
    if (str("leverage") !== undefined) {
      const leverage = positive(str("leverage"), "--leverage");
      rows = rows.filter(
        (r) =>
          String(r.longLeverage).split(",").map(Number).includes(leverage) ||
          String(r.shortLeverage).split(",").map(Number).includes(leverage),
      );
    }
    const sort = choice(
      str("sort"),
      ["pair", "turnover", "leverage", "spread"],
      "--sort",
    );
    rows.sort((a, b) => {
      if (sort === "pair") return String(a.pair).localeCompare(String(b.pair));
      const val = (r: Row): number | null =>
        sort === "leverage"
          ? Math.max(Number(r.maxLongLeverage), Number(r.maxShortLeverage))
          : nullable(sort === "spread" ? r.spreadPercent : r.turnover24h);
      const x = val(a),
        y = val(b);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return sort === "spread" ? x - y : y - x;
    });
    return limit(rows);
  };

  const lastPrice = async (m: Market): Promise<number> => {
    const tickers = unwrap(await client.getTicker({ pair: m.id }));
    const t = tickers[m.id] ?? Object.values(tickers)[0];
    return required(nullable(t?.c[0]), "current price for " + m.symbol);
  };

  const submit = async (
    order: SpotSubmitOrderParams,
    details: Row,
  ): Promise<void> => {
    if (values.execute && values.validate)
      throw new Error("Use either --execute or --validate.");
    const preview: Row = {
      action: values.execute
        ? "submitted"
        : values.validate
          ? "validated"
          : "preview",
      clientId: order.cl_ord_id ?? null,
      ...details,
    };
    if (!values.execute && !values.validate) return report([preview]);
    const auth = privateClient();
    if (values.validate) {
      const result = unwrap(
        await auth.submitOrder({ ...order, validate: true }),
      );
      return report([{ ...preview, description: result.descr?.order ?? null }]);
    }
    try {
      const result = unwrap(await auth.submitOrder(order));
      await report([{ ...preview, orderId: (result.txid ?? []).join(",") }]);
    } catch (e) {
      throw new Error(
        "Check client ID " +
          order.cl_ord_id +
          " before retrying. " +
          errText(e),
      );
    }
  };

  const clientId = (): string => randomBytes(9).toString("hex");

  switch (command) {
    case "pairs":
      return report(await scan());
    case "collateral": {
      let rows = (await collateral(client)).filter(
        (r) => values.all || Number(r.collateralPercent) > 0,
      );
      const selected = new Set(list(str("asset")).map(normalAsset));
      if (selected.size)
        rows = rows.filter((r) => selected.has(String(r.asset)));
      rows.sort((a, b) => String(a.asset).localeCompare(String(b.asset)));
      return report(limit(rows));
    }
    case "balances": {
      const data = unwrap(await privateClient().getAccountBalance());
      const balances = new Map(
        Object.entries(data)
          .map(([asset, amount]): [string, number] => [asset, Number(amount)])
          .filter(([, amount]) => amount !== 0),
      );
      if (!balances.size) return report([]);
      const rows = await collateral(client, balances);
      const known = new Set(rows.map((r) => String(r.krakenAsset)));
      for (const [asset, amount] of balances) {
        if (!known.has(asset))
          rows.push({
            asset,
            krakenAsset: asset,
            status: null,
            collateralPercent: null,
            priceUsd: null,
            balance: amount,
            valueUsd: null,
            collateralValueUsd: null,
          });
      }
      return report(
        rows.sort((a, b) => Number(b.valueUsd ?? 0) - Number(a.valueUsd ?? 0)),
      );
    }
    case "estimate": {
      const { markets } = await catalogue(client);
      const m = findPair(markets, str("pair"));
      const side = choice(str("side"), ["long", "short"], "--side");
      const quantity = positive(str("quantity"), "--quantity");
      const leverage = positive(str("leverage") ?? "2", "--leverage");
      const allowed =
        side === "long"
          ? m.pair.leverage_buy ?? []
          : m.pair.leverage_sell ?? [];
      if (leverage !== 1 && !allowed.includes(leverage))
        throw new Error(
          "Available " +
            side +
            " leverage for " +
            m.symbol +
            ": " +
            (allowed.join(", ") || "none") +
            ".",
        );
      const entry =
        str("price") === undefined
          ? await lastPrice(m)
          : positive(str("price"), "--price");
      const direction = side === "long" ? 1 : -1;
      const value = quantity * entry;
      const used = value / leverage;
      const equity =
        str("equity") === undefined
          ? used
          : positive(str("equity"), "--equity");
      const stopOut = (m.pair.margin_stop ?? 0) / 100;
      const call = (m.pair.margin_call ?? 0) / 100;
      const threshold = (level: number): number | null => {
        const p = entry + (level * used - equity) / (direction * quantity);
        return p > 0 ? round(p) : null;
      };
      const changes =
        str("exit-price") !== undefined
          ? [(positive(str("exit-price"), "--exit-price") / entry - 1) * 100]
          : (str("changes") ?? "-20,-10,-5,0,5,10,20").split(",").map((s) => {
              const n = Number(s.trim());
              if (!s.trim() || !Number.isFinite(n) || n <= -100)
                throw new Error(
                  "--changes must be comma-separated percentages greater than -100.",
                );
              return n;
            });
      const cap =
        side === "long"
          ? m.pair.long_position_limit
          : m.pair.short_position_limit;
      return report(
        changes.map((change) => {
          const price = entry * (1 + change / 100);
          const result = direction * quantity * (price - entry);
          return {
            pair: m.symbol,
            side,
            quantity,
            leverage,
            entryPrice: entry,
            scenarioPrice: round(price),
            changePercent: round(change),
            openingValue: round(value),
            usedMargin: round(used),
            result: round(result),
            equityAfter: round(equity + result),
            marginLevelPercent: round(((equity + result) / used) * 100),
            marginCallPrice: threshold(call),
            stopOutPrice: threshold(stopOut),
            withinPositionLimit: cap === undefined ? null : quantity <= cap,
            currency: m.quote,
          };
        }),
      );
    }
    case "account": {
      const auth = privateClient();
      const b = unwrap(await auth.getTradeBalance());
      return report([
        {
          currency: "USD",
          equivalentBalance: nullable(b.eb),
          tradeBalance: nullable(b.tb),
          usedMargin: nullable(b.m),
          unrealisedNet: nullable(b.n),
          openingCost: nullable(b.c),
          currentValue: nullable(b.v),
          equity: nullable(b.e),
          freeMargin: nullable(b.mf),
          marginLevelPercent: nullable(b.ml),
        },
      ]);
    }
    case "positions": {
      const data = unwrap(
        await privateClient().getOpenPositions({
          docalcs: true,
          consolidation: "market",
        }),
      );
      const entries: [
        string | null,
        SpotOpenPosition | SpotConsolidatedOpenPosition,
      ][] = Array.isArray(data)
        ? data.map((p) => [null, p])
        : Object.entries(data);
      return report(
        entries.map(([id, p]) => {
          const remaining = Number(p.vol) - Number(p.vol_closed);
          const fraction = Number(p.vol) > 0 ? remaining / Number(p.vol) : 0;
          return {
            positionId: id,
            pair: p.pair,
            side:
              p.type === "buy" ? "long" : p.type === "sell" ? "short" : p.type,
            remainingQuantity: round(remaining),
            averageEntryPrice:
              Number(p.vol) > 0 ? round(Number(p.cost) / Number(p.vol)) : null,
            remainingOpeningValue: round(Number(p.cost) * fraction),
            currentValue: nullable(p.value),
            result: nullable(p.net),
            margin: nullable(p.margin),
            terms: "terms" in p ? p.terms : null,
          };
        }),
      );
    }
    case "orders": {
      const data = unwrap(await privateClient().getOpenOrders());
      return report(
        Object.entries(data.open)
          .filter(
            ([, o]) => values.all || o.margin || Number(o.descr.leverage) > 1,
          )
          .map(([id, o]) => ({
            orderId: id,
            clientId: o.cl_ord_id,
            pair: o.descr.pair,
            side: o.descr.type,
            type: o.descr.ordertype,
            price: nullable(o.descr.price),
            leverage: o.descr.leverage,
            quantity: Number(o.vol),
            filled: Number(o.vol_exec),
            reduceOnly: o.reduce_only ?? false,
            status: o.status,
          })),
      );
    }
    case "order": {
      required(str("pair"), "--pair");
      const { markets } = await catalogue(client);
      const m = findPair(markets, str("pair"));
      const side = choice(
        required(str("side"), "--side"),
        ["buy", "sell"],
        "--side",
      );
      const leverage = positive(str("leverage") ?? "2", "--leverage");
      const allowed =
        side === "buy" ? m.pair.leverage_buy ?? [] : m.pair.leverage_sell ?? [];
      if (!allowed.includes(leverage))
        throw new Error(
          "Available leverage for this order: " +
            (allowed.join(", ") || "none") +
            ".",
        );
      const quantity = floorDigits(
        positive(str("quantity"), "--quantity"),
        m.pair.lot_decimals,
      );
      const price = roundPrice(positive(str("price"), "--price"), m.pair);
      const q = Number(quantity),
        p = Number(price);
      const cap =
        side === "buy"
          ? m.pair.long_position_limit
          : m.pair.short_position_limit;
      if (
        p <= 0 ||
        q < Number(m.pair.ordermin) ||
        q * p < Number(m.pair.costmin ?? 0)
      )
        throw new Error("The rounded order is below Kraken's minimum size.");
      if (cap !== undefined && cap > 0 && q > cap)
        throw new Error("The order exceeds Kraken's position limit.");
      if (m.pair.status && !["online", "post_only"].includes(m.pair.status))
        throw new Error("The pair is not accepting new orders.");
      const order: SpotSubmitOrderParams = {
        pair: m.pair.altname,
        type: side,
        ordertype: "limit",
        volume: quantity,
        price,
        leverage: String(leverage),
        oflags: "post",
        cl_ord_id: clientId(),
      };
      if (str("stop-loss") !== undefined && str("take-profit") !== undefined)
        throw new Error(
          "Attach either --stop-loss or --take-profit to one order.",
        );
      for (const kind of ["stop-loss", "take-profit"] as const) {
        const v = str(kind);
        if (v === undefined) continue;
        const trigger = roundPrice(positive(v, "--" + kind), m.pair);
        const below = (side === "buy") === (kind === "stop-loss");
        const t = Number(trigger);
        if (t <= 0 || (below ? t >= p : t <= p))
          throw new Error(
            "--" + kind + " is on the wrong side of the entry price.",
          );
        order["close[ordertype]"] = kind;
        order["close[price]"] = trigger;
      }
      return submit(order, {
        pair: m.symbol,
        side,
        quantity,
        price,
        leverage,
        value: round(q * p),
        margin: round((q * p) / leverage),
        currency: m.quote,
        closeType: order["close[ordertype]"] ?? null,
        closePrice: order["close[price]"] ?? null,
      });
    }
    case "close": {
      const { markets } = await catalogue(client);
      const m = findPair(markets, required(str("pair"), "--pair"));
      const positionSide = choice(
        required(str("side"), "--side"),
        ["long", "short"],
        "--side",
      );
      const leverage = positive(str("leverage") ?? "2", "--leverage");
      const quantity = floorDigits(
        positive(str("quantity"), "--quantity"),
        m.pair.lot_decimals,
      );
      const price = roundPrice(positive(str("price"), "--price"), m.pair);
      if (Number(quantity) <= 0 || Number(price) <= 0)
        throw new Error("Price and quantity must be greater than zero.");
      const order: SpotSubmitOrderParams = {
        pair: m.pair.altname,
        type: positionSide === "long" ? "sell" : "buy",
        ordertype: "limit",
        volume: quantity,
        price,
        leverage: String(leverage),
        reduce_only: true,
        cl_ord_id: clientId(),
      };
      return submit(order, {
        pair: m.symbol,
        side: order.type,
        quantity,
        price,
        leverage,
        reduceOnly: true,
      });
    }
    case "cancel": {
      const id = required(str("order-id"), "--order-id");
      if (!values.execute)
        return report([{ action: "preview cancellation", orderId: id }]);
      const result = unwrap(await privateClient().cancelOrder({ txid: id }));
      return report([
        {
          orderId: id,
          cancelled: result.count,
          pending: result.pending ?? false,
        },
      ]);
    }
    case "serve":
      return serveDashboard(
        "Kraken margin trading",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          pairs: (q) =>
            scan({
              quote: q.get("quote") ?? undefined,
              base: q.get("base") ?? undefined,
            }),
          collateral: async () =>
            (await collateral(client)).filter(
              (r) => Number(r.collateralPercent) > 0,
            ),
        },
      );
    default:
      throw new Error(usage);
  }
}

if (
  /^kraken-margin-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
