import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import {
  SpotClient,
  type SpotAPISuccessResponse,
  type SpotMarginBalance,
} from "@siebly/htx-api";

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
  if (
    response.status === "error" ||
    response.success === false ||
    response.data === undefined ||
    response.data === null
  )
    throw new Error(
      "HTX error: " + String(response.code ?? response.status ?? "no data"),
    );
  return response.data;
}

const timeOf = (value: number | undefined): string | null =>
  value !== undefined && value > 0
    ? iso(value < 1e11 ? value * 1000 : value)
    : null;

async function priceBook(client: SpotClient, quote: string) {
  const [symbolResponse, tickerResponse] = await Promise.all([
    client.getTradingSymbols(),
    client.getTickers(),
  ]);
  const symbols = unwrap(symbolResponse);
  const tickers = new Map(unwrap(tickerResponse).map((t) => [t.symbol, t]));
  type Edge = { asset: string; price: number; priority: number };
  const links = new Map<string, Edge[]>();
  const add = (from: string, edge: Edge): void => {
    const edges = links.get(from);
    if (edges) edges.push(edge);
    else links.set(from, [edge]);
  };
  for (const s of symbols) {
    if (s.state !== "online") continue;
    const p = Number(tickers.get(s.sc)?.close ?? 0);
    if (!(p > 0)) continue;
    const base = s.bc.toUpperCase(),
      q = s.qc.toUpperCase();
    const preference = [quote, "USDT", "USD", "USDC", "BTC", "ETH"].indexOf(q);
    const priority = preference < 0 ? 10 : preference;
    add(q, { asset: base, price: p, priority });
    add(base, { asset: q, price: 1 / p, priority: priority + 2 });
  }
  return {
    buildPrices(): Map<string, number> {
      const prices = new Map<string, number>([[quote, 1]]);
      let frontier = [quote];
      for (let depth = 0; depth < 4 && frontier.length; depth++) {
        const next: string[] = [];
        for (const current of frontier) {
          const edges = [...(links.get(current) ?? [])].sort(
            (a, b) => a.priority - b.priority,
          );
          for (const e of edges) {
            if (prices.has(e.asset)) continue;
            prices.set(e.asset, prices.get(current)! * e.price);
            next.push(e.asset);
          }
        }
        frontier = next;
      }
      return prices;
    },
  };
}

async function quotation(
  client: SpotClient,
  currencies: string[],
  quote: string,
): Promise<Row[]> {
  const prices = (await priceBook(client, quote)).buildPrices();
  if (!prices.has(quote))
    throw new Error("No HTX price found for " + quote + ".");
  return currencies.map((currency) => ({
    currency,
    quote,
    price: prices.has(currency)
      ? Number(prices.get(currency)!.toPrecision(12))
      : null,
  }));
}

async function networks(
  client: SpotClient,
  currencies: string[],
): Promise<Row[]> {
  const selected = currencies.length ? currencies : [undefined];
  const results = await mapLimit(
    selected,
    async (currency) => {
      const data = unwrap(
        await client.getReferenceCurrencies(
          currency ? { currency: currency.toLowerCase() } : undefined,
        ),
      );
      return data.flatMap((c) =>
        (c.chains ?? []).map(
          (chain): Row => ({
            currency: (c.currency ?? "").toUpperCase(),
            network: chain.displayName ?? null,
            networkId: chain.chain ?? null,
            blockchain: chain.baseChain ?? null,
            deposits: chain.depositStatus ?? null,
            withdrawals: chain.withdrawStatus ?? null,
            confirmations: chain.numOfConfirmations ?? null,
            depositMinimum: nullable(chain.minDepositAmt),
            withdrawalMinimum: nullable(chain.minWithdrawAmt),
          }),
        ),
      );
    },
    3,
  );
  return results.flat();
}

async function balances(
  auth: SpotClient,
  publicClient: SpotClient,
  quote: string,
): Promise<Row[]> {
  const [accounts, book] = await Promise.all([
    auth.getAccounts().then(unwrap),
    priceBook(publicClient, quote),
  ]);
  const prices = book.buildPrices();
  const details = await mapLimit(
    accounts,
    async (a) => unwrap(await auth.getAccountBalance({ accountId: a.id })),
    3,
  );
  interface Holding {
    available: number;
    frozen: number;
    debt: number;
    other: number;
  }
  const holdings = new Map<string, Holding>();
  for (const account of details) {
    for (const b of account.list) {
      const amount = Number(b.balance);
      if (!Number.isFinite(amount) || amount === 0) continue;
      const asset = b.currency.toUpperCase();
      const h = holdings.get(asset) ?? {
        available: 0,
        frozen: 0,
        debt: 0,
        other: 0,
      };
      if (b.type === "trade") h.available += amount;
      else if (b.type === "frozen" || b.type === "lock") h.frozen += amount;
      else if (b.type === "loan" || b.type === "interest")
        h.debt += Math.abs(amount);
      else h.other += amount;
      holdings.set(asset, h);
    }
  }
  const rows: Row[] = [...holdings.entries()].map(([asset, h]) => {
    const net = h.available + h.frozen + h.other - h.debt;
    const price = prices.get(asset);
    return {
      asset,
      available: round(h.available),
      frozen: round(h.frozen),
      debt: round(h.debt),
      net: round(net),
      quote,
      price: price === undefined ? null : Number(price.toPrecision(12)),
      value: price === undefined ? null : round(net * price),
      allocationPercent: null,
    };
  });
  for (const row of rows) {
    const other = holdings.get(String(row.asset))!.other;
    row.other = round(other);
  }
  const positiveTotal = rows.reduce(
    (sum, r) => sum + Math.max(0, Number(r.value ?? 0)),
    0,
  );
  for (const row of rows) {
    if (row.value !== null && positiveTotal > 0)
      row.allocationPercent = round(
        (Math.max(0, Number(row.value)) / positiveTotal) * 100,
      );
  }
  return rows.sort((a, b) => Number(b.value ?? 0) - Number(a.value ?? 0));
}

function snapshot(
  value: unknown,
  label: string,
): Map<string, Map<string, unknown>> {
  if (!Array.isArray(value))
    throw new Error(label + " is not a JSON balance snapshot.");
  const map = new Map<string, Map<string, unknown>>();
  for (const row of value) {
    if (
      typeof row !== "object" ||
      row === null ||
      !("asset" in row) ||
      typeof row.asset !== "string"
    )
      throw new Error("Invalid balance row in " + label + ".");
    map.set(row.asset, new Map(Object.entries(row)));
  }
  return map;
}

const usage =
  "Usage: node htx-account-balance-api.mts <prices|networks|accounts|balances|valuation|margin|orders|trades|transfers|subaccounts|compare|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "quote",
    "currency",
    "asset",
    "type",
    "limit",
    "format",
    "out",
    "min-value",
    "symbol",
    "account",
    "before",
    "after",
    "port",
    "network",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    hide: { type: "boolean" },
    available: { type: "boolean" },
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
  const command = positionals[0] ?? "balances";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const client = new SpotClient();
  const privateClient = (): SpotClient =>
    new SpotClient({
      apiKey: required(process.env.HTX_API_KEY, "HTX_API_KEY"),
      apiSecret: required(process.env.HTX_API_SECRET, "HTX_API_SECRET"),
    });
  const quote = (str("quote") ?? "USDT").toUpperCase();
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const max = (fallback = 100, maximum = 10000): number =>
    int(str("limit"), fallback, "--limit", 1, maximum);

  switch (command) {
    case "prices":
      return report(
        await quotation(
          client,
          list(str("currency")?.toUpperCase(), ["BTC", "ETH", "SOL", "TRX"]),
          quote,
        ),
      );
    case "networks": {
      let rows = await networks(client, list(str("currency")));
      const network = str("network")?.toLowerCase();
      if (network)
        rows = rows.filter((r) =>
          [r.network, r.networkId, r.blockchain].some(
            (v) => String(v ?? "").toLowerCase() === network,
          ),
        );
      if (values.available)
        rows = rows.filter(
          (r) => r.deposits === "allowed" && r.withdrawals === "allowed",
        );
      return report(rows.slice(0, max()));
    }
    case "accounts": {
      const accounts = unwrap(await privateClient().getAccounts());
      return report(
        accounts.map((a) => ({
          accountId: String(a.id),
          type: a.type,
          subtype: a.subtype ?? null,
          state: a.state,
        })),
      );
    }
    case "balances": {
      let rows = await balances(privateClient(), client, quote);
      const assets = new Set(
        list((str("currency") ?? str("asset"))?.toUpperCase()),
      );
      if (assets.size) rows = rows.filter((r) => assets.has(String(r.asset)));
      if (str("min-value") !== undefined) {
        const minimum = num(str("min-value"), 0, "--min-value");
        rows = rows.filter(
          (r) => r.value === null || Math.abs(Number(r.value)) >= minimum,
        );
      }
      return report(rows);
    }
    case "valuation": {
      const auth = privateClient();
      const types = list(str("type"), ["spot", "margin", "super-margin"]);
      const quote = (str("quote") ?? "USD").toUpperCase();
      return report(
        await mapLimit(
          types,
          async (type): Promise<Row> => {
            try {
              const data = unwrap(
                await auth.getAssetValuation({
                  accountType: type,
                  valuationCurrency: quote,
                }),
              );
              return {
                accountType: type,
                value: nullable(data.balance),
                quote,
                time: timeOf(data.timestamp),
                error: null,
              };
            } catch (e) {
              return {
                accountType: type,
                value: null,
                quote,
                time: null,
                error: errText(e),
              };
            }
          },
          2,
        ),
      );
    }
    case "margin": {
      const auth = privateClient();
      const [cross, isolated] = await Promise.all([
        auth.getCrossMarginBalance().then(unwrap),
        auth.getMarginAccountBalance().then(unwrap),
      ]);
      const rows: Row[] = [];
      const add = (
        mode: string,
        symbol: string | null,
        risk: string | undefined,
        valuesList: SpotMarginBalance[],
      ): void => {
        for (const b of valuesList) {
          if (Number(b.balance) === 0) continue;
          rows.push({
            mode,
            symbol,
            currency: b.currency.toUpperCase(),
            type: b.type,
            balance: Number(b.balance),
            riskRate: nullable(risk),
          });
        }
      };
      add("cross", null, cross["risk-rate"], cross.list);
      for (const a of isolated)
        add("isolated", a.symbol, a["risk-rate"], a.list);
      return report(rows);
    }
    case "orders": {
      const auth = privateClient();
      const data = unwrap(
        await auth.getOpenOrders({
          size: max(100, 500),
          ...(str("symbol") ? { symbol: str("symbol")!.toLowerCase() } : {}),
          ...(str("account") ? { "account-id": str("account")! } : {}),
        }),
      );
      return report(
        data.map((o) => ({
          orderId: String(o.id),
          clientId: o["client-order-id"] ?? null,
          symbol: o.symbol,
          type: o.type,
          price: nullable(o.price),
          amount: nullable(o.amount),
          filled: nullable(o["filled-amount"]),
          state: o.state,
          created: timeOf(o["created-at"]),
        })),
      );
    }
    case "trades": {
      const data = unwrap(
        await privateClient().getMatchResults({
          size: max(100, 500),
          ...(str("symbol") ? { symbol: str("symbol")!.toLowerCase() } : {}),
        }),
      );
      const summary = new Map<
        string,
        { count: number; amount: number; value: number }
      >();
      for (const t of data) {
        const side = t.type.startsWith("buy")
          ? "buy"
          : t.type.startsWith("sell")
            ? "sell"
            : t.type;
        const key = t.symbol + ":" + side;
        const v = summary.get(key) ?? { count: 0, amount: 0, value: 0 };
        const amount = Number(t["filled-amount"]);
        v.count += 1;
        v.amount += amount;
        v.value += amount * Number(t.price);
        summary.set(key, v);
      }
      return report(
        [...summary.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([key, v]) => {
            const [symbol, side] = key.split(":");
            return {
              symbol: symbol ?? null,
              side: side ?? null,
              fills: v.count,
              amount: round(v.amount),
              value: round(v.value),
              averagePrice: v.amount ? round(v.value / v.amount) : null,
            };
          }),
      );
    }
    case "transfers": {
      const auth = privateClient();
      const type = choice(
        str("type"),
        ["all", "deposit", "withdraw"],
        "--type",
      );
      const types: ("deposit" | "withdraw")[] =
        type === "all" ? ["deposit", "withdraw"] : [type];
      const limit = max(100, 10000);
      const rows: Row[] = [];
      for (const kind of types) {
        let from: string | undefined;
        let count = 0;
        const seen = new Set<number>();
        while (count < limit) {
          const size = Math.min(500, limit - count);
          const data = unwrap(
            await auth.getDepositWithdrawHistory({
              type: kind,
              size: String(size),
              direct: "next",
              ...(from ? { from } : {}),
              ...(str("currency")
                ? { currency: str("currency")!.toLowerCase() }
                : {}),
            }),
          );
          let added = 0;
          for (const d of data) {
            if (seen.has(d.id)) continue;
            seen.add(d.id);
            added++;
            count++;
            rows.push({
              time: timeOf(d["created-at"]),
              id: String(d.id),
              type: kind,
              currency: d.currency.toUpperCase(),
              network: d.chain,
              amount: Number(d.amount),
              state: d.state,
              address: values.hide ? null : d.address,
              transaction: d["tx-hash"],
            });
          }
          if (data.length < size || added === 0) break;
          from = String(data[data.length - 1]!.id);
        }
      }
      return report(
        rows.sort((a, b) => String(b.time).localeCompare(String(a.time))),
      );
    }
    case "subaccounts": {
      const data = unwrap(await privateClient().getSubUsersAggregatedBalance());
      const prices = (await priceBook(client, quote)).buildPrices();
      return report(
        data
          .filter((b) => Number(b.balance) !== 0)
          .map((b) => {
            const asset = b.currency.toUpperCase();
            const price = prices.get(asset);
            return {
              asset,
              type: b.type,
              balance: Number(b.balance),
              quote,
              value:
                price === undefined ? null : round(Number(b.balance) * price),
            };
          }),
      );
    }
    case "compare": {
      const beforeFile = required(str("before"), "--before");
      const before = snapshot(
        JSON.parse(await readFile(beforeFile, "utf8")),
        beforeFile,
      );
      const afterFile = str("after");
      const after = afterFile
        ? snapshot(JSON.parse(await readFile(afterFile, "utf8")), afterFile)
        : snapshot(
            await balances(privateClient(), client, quote),
            "current balances",
          );
      const quotes = new Set(
        [...before.values(), ...after.values()].map((r) => r.get("quote")),
      );
      if (quotes.size > 1)
        throw new Error("Snapshots use different quote currencies.");
      return report(
        [...new Set([...before.keys(), ...after.keys()])]
          .sort()
          .flatMap((asset): Row[] => {
            const a = before.get(asset),
              b = after.get(asset);
            const q1 = Number(a?.get("net") ?? 0),
              q2 = Number(b?.get("net") ?? 0);
            const v1 = a ? nullable(a.get("value")) : 0;
            const v2 = b ? nullable(b.get("value")) : 0;
            if (q1 === q2 && v1 === v2) return [];
            return [
              {
                asset,
                beforeQuantity: q1,
                afterQuantity: q2,
                quantityChange: round(q2 - q1),
                beforeValue: v1,
                afterValue: v2,
                valueChange: v1 !== null && v2 !== null ? round(v2 - v1) : null,
              },
            ];
          }),
      );
    }
    case "serve":
      return serveDashboard(
        "HTX currencies and networks",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          prices: (q) =>
            quotation(
              client,
              list(
                (
                  q.get("currency") ??
                  str("currency") ??
                  "BTC,ETH,SOL,TRX"
                ).toUpperCase(),
              ),
              (q.get("quote") ?? quote).toUpperCase(),
            ),
          networks: (q) =>
            networks(
              client,
              list(q.get("currency") ?? str("currency"), [
                "BTC",
                "ETH",
                "USDT",
                "TRX",
              ]),
            ),
        },
      );
    default:
      throw new Error(usage);
  }
}

if (
  /^htx-account-balance-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
