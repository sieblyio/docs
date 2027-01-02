import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { RestClient } from "@siebly/hyperliquid-api";

type InterestEntry = Awaited<
  ReturnType<RestClient["getUserBorrowLendInterest"]>
>[number];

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

const pause = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
const price12 = (n: number): number => Number(n.toPrecision(12));

function walletAddress(value: string | undefined): string {
  const w = required(value, "--wallet");
  if (!/^0x[a-fA-F0-9]{40}$/.test(w))
    throw new Error("--wallet must be a public 0x address.");
  return w.toLowerCase();
}

async function loadReserves(client: RestClient): Promise<Row[]> {
  const [reserves, meta] = await Promise.all([
    client.getAllBorrowLendReserveStates(),
    client.getSpotMetadata(),
  ]);
  const names = new Map(meta.tokens.map((t) => [t.index, t.name]));
  return reserves.map(([index, r]) => {
    const price = Number(r.oraclePx);
    const available = Number(r.balance);
    const supplied = Number(r.totalSupplied);
    const borrowed = Number(r.totalBorrowed);
    return {
      token: names.get(index) ?? String(index),
      tokenIndex: index,
      oraclePrice: price,
      supplyAprPercent: round(Number(r.supplyYearlyRate) * 100),
      borrowAprPercent: round(Number(r.borrowYearlyRate) * 100),
      utilisationPercent: round(Number(r.utilization) * 100),
      available,
      totalSupplied: supplied,
      totalBorrowed: borrowed,
      availableUsd: round(available * price),
      totalSuppliedUsd: round(supplied * price),
      totalBorrowedUsd: round(borrowed * price),
      loanToValuePercent: round(Number(r.ltv) * 100),
    };
  });
}

function selectToken(
  rows: Row[],
  value: string | undefined,
  fallback: string,
): Row {
  const input = (value ?? fallback).trim().toUpperCase();
  const row = rows.find(
    (r) =>
      String(r.token).toUpperCase() === input || String(r.tokenIndex) === input,
  );
  if (!row)
    throw new Error(
      "Unknown lending token: " +
        input +
        ". Available: " +
        rows.map((r) => r.token).join(", ") +
        ".",
    );
  return row;
}

function positive(
  value: string | undefined,
  label: string,
  fallback?: string,
): number {
  const s = required(value ?? fallback, label);
  const n = Number(s);
  if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(n))
    throw new Error(label + " must be a non-negative decimal number.");
  return n;
}

async function account(client: RestClient, wallet: string): Promise<Row[]> {
  const [reserves, state] = await Promise.all([
    loadReserves(client),
    client.getUserBorrowLendState({ user: wallet }),
  ]);
  const rows: Row[] = [];
  for (const [index, s] of state.tokenToState) {
    const supplied = Number(s.supply.value),
      borrowed = Number(s.borrow.value);
    if (supplied === 0 && borrowed === 0) continue;
    const r = reserves.find((x) => x.tokenIndex === index);
    const price = r ? Number(r.oraclePrice) : null;
    const ltv = r ? Number(r.loanToValuePercent) / 100 : 0;
    rows.push({
      wallet,
      token: r ? String(r.token) : String(index),
      supplied,
      borrowed,
      supplyInterestSinceBasis: round(supplied - Number(s.supply.basis)),
      borrowInterestSinceBasis: round(borrowed - Number(s.borrow.basis)),
      suppliedUsd: price === null ? null : round(supplied * price),
      borrowedUsd: price === null ? null : round(borrowed * price),
      borrowingCapacityUsd:
        price === null ? null : round(supplied * price * ltv),
      health: state.health,
      healthFactor: nullable(state.healthFactor),
    });
  }
  return rows;
}

function timeRange(
  from: string | undefined,
  to: string | undefined,
  days: string | undefined,
): { start: number; end: number } {
  const parse = (value: string, label: string): number => {
    const n = Date.parse(value);
    if (!Number.isFinite(n))
      throw new Error(label + " must be an ISO date or date and time.");
    return n;
  };
  const end = to === undefined ? Date.now() : parse(to, "--to");
  const start =
    from === undefined
      ? Math.floor(end - num(days, 7, "--days", 0.01, 365) * 86_400_000)
      : parse(from, "--from");
  if (start >= end) throw new Error("--from must be before --to.");
  return { start, end };
}

const usage =
  "Usage: node hyperliquid-lending-api.mts <reserves|account|interest|capacity|project|stress|compare|record|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "wallet",
    "token",
    "borrow-token",
    "amount",
    "debt",
    "days",
    "from",
    "to",
    "limit",
    "format",
    "out",
    "sort",
    "before",
    "samples",
    "every",
    "port",
    "changes",
    "group",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    testnet: { type: "boolean" },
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
  const command = positionals[0] ?? "reserves";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const client = new RestClient(values.testnet ? { testnet: true } : {});
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });

  const scan = async (token?: string): Promise<Row[]> => {
    let rows = await loadReserves(client);
    const selected = new Set(list((token ?? str("token"))?.toUpperCase()));
    if (selected.size)
      rows = rows.filter((r) => selected.has(String(r.token).toUpperCase()));
    const sort = choice(
      str("sort"),
      [
        "supplied",
        "borrow-rate",
        "supply-rate",
        "utilisation",
        "available",
        "token",
      ],
      "--sort",
    );
    rows.sort((a, b) => {
      if (sort === "token")
        return String(a.token).localeCompare(String(b.token));
      const key =
        sort === "supplied"
          ? "totalSuppliedUsd"
          : sort === "borrow-rate"
            ? "borrowAprPercent"
            : sort === "supply-rate"
              ? "supplyAprPercent"
              : sort === "utilisation"
                ? "utilisationPercent"
                : "availableUsd";
      const x = Number(a[key]),
        y = Number(b[key]);
      return sort === "borrow-rate" ? x - y : y - x;
    });
    return rows;
  };

  switch (command) {
    case "reserves":
      return report(await scan());
    case "account":
      return report(await account(client, walletAddress(str("wallet"))));
    case "interest": {
      const wallet = walletAddress(str("wallet"));
      const { start, end } = timeRange(str("from"), str("to"), str("days"));
      const found = new Map<string, InterestEntry>();
      let cursor = start;
      for (let page = 0; page < 100; page++) {
        const data = await client.getUserBorrowLendInterest({
          user: wallet,
          startTime: cursor,
          endTime: end,
        });
        let added = 0;
        for (const item of data) {
          if (item.time < start || item.time > end) continue;
          const key = JSON.stringify(item);
          if (!found.has(key)) {
            found.set(key, item);
            added++;
          }
        }
        if (!data.length || !added) break;
        const last = Math.max(...data.map((d) => d.time));
        if (last <= cursor) break;
        cursor = last;
        await pause(150);
      }
      const selected = new Set(list(str("token")?.toUpperCase()));
      const entries = [...found.values()]
        .filter((e) => !selected.size || selected.has(e.token.toUpperCase()))
        .sort((a, b) => a.time - b.time);
      const group = choice(str("group"), ["none", "day", "token"], "--group");
      if (group === "none")
        return report(
          entries.map((e) => ({
            time: iso(e.time),
            token: e.token,
            supplyInterest: Number(e.supply),
            borrowInterest: Number(e.borrow),
            netInterest: price12(Number(e.supply) - Number(e.borrow)),
          })),
        );
      const groups = new Map<
        string,
        {
          period: string | null;
          token: string;
          supply: number;
          borrow: number;
          count: number;
        }
      >();
      for (const e of entries) {
        const period = group === "day" ? iso(e.time).slice(0, 10) : null;
        const key = JSON.stringify([period, e.token]);
        const g = groups.get(key) ?? {
          period,
          token: e.token,
          supply: 0,
          borrow: 0,
          count: 0,
        };
        g.supply += Number(e.supply);
        g.borrow += Number(e.borrow);
        g.count++;
        groups.set(key, g);
      }
      return report(
        [...groups.values()].map((g) => ({
          period: g.period,
          token: g.token,
          entries: g.count,
          supplyInterest: price12(g.supply),
          borrowInterest: price12(g.borrow),
          netInterest: price12(g.supply - g.borrow),
        })),
      );
    }
    case "capacity": {
      let collateralUsd = 0,
        existingDebtUsd = 0;
      const reserves = await loadReserves(client);
      const target = selectToken(reserves, str("borrow-token"), "USDC");
      if (str("wallet")) {
        const rows = await account(client, walletAddress(str("wallet")));
        for (const r of rows) {
          collateralUsd += Number(r.borrowingCapacityUsd ?? 0);
          existingDebtUsd += Number(r.borrowedUsd ?? 0);
        }
      }
      if (str("token") || str("amount") || !str("wallet")) {
        const collateral = selectToken(reserves, str("token"), "HYPE");
        const amount = positive(str("amount"), "--amount");
        collateralUsd +=
          (amount *
            Number(collateral.oraclePrice) *
            Number(collateral.loanToValuePercent)) /
          100;
      }
      const price = Number(target.oraclePrice);
      if (!(price > 0))
        throw new Error("The borrowed token has no oracle price.");
      const remainingUsd = Math.max(0, collateralUsd - existingDebtUsd);
      const available = Number(target.available);
      return report([
        {
          borrowToken: target.token ?? null,
          borrowingCapacityUsd: round(collateralUsd),
          existingDebtUsd: round(existingDebtUsd),
          remainingCapacityUsd: round(remainingUsd),
          borrowTokenPrice: price,
          maximumBorrow: price12(Math.min(remainingUsd / price, available)),
          reserveAvailable: available,
          borrowAprPercent: target.borrowAprPercent ?? null,
        },
      ]);
    }
    case "project": {
      const reserves = await loadReserves(client);
      const r = selectToken(reserves, str("token"), "USDC");
      const amount = positive(str("amount"), "--amount");
      const days = int(str("days"), 30, "--days", 1, 3650);
      const supply = Number(r.supplyAprPercent) / 100;
      const borrow = Number(r.borrowAprPercent) / 100;
      const points = [
        ...new Set([1, 7, 14, 30, 60, 90, 180, 365, 1095, 1825, 3650, days]),
      ]
        .filter((d) => d <= days)
        .sort((a, b) => a - b);
      return report(
        points.map((day) => ({
          token: r.token ?? null,
          day,
          amount,
          supplyInterest: price12((amount * supply * day) / 365),
          borrowInterest: price12((amount * borrow * day) / 365),
          supplyInterestUsd: round(
            ((amount * supply * day) / 365) * Number(r.oraclePrice),
          ),
          borrowInterestUsd: round(
            ((amount * borrow * day) / 365) * Number(r.oraclePrice),
          ),
          supplyAprPercent: r.supplyAprPercent ?? null,
          borrowAprPercent: r.borrowAprPercent ?? null,
        })),
      );
    }
    case "stress": {
      const reserves = await loadReserves(client);
      const collateral = selectToken(reserves, str("token"), "HYPE");
      const debtToken = selectToken(reserves, str("borrow-token"), "USDC");
      const amount = positive(str("amount"), "--amount");
      const debt = positive(str("debt"), "--debt");
      const changes = (str("changes") ?? "-50,-30,-20,-10,0,10,20")
        .split(",")
        .map((s) => {
          const n = Number(s.trim());
          if (!s.trim() || !Number.isFinite(n) || n <= -100)
            throw new Error(
              "--changes must be comma-separated percentages greater than -100.",
            );
          return n;
        });
      const debtUsd = debt * Number(debtToken.oraclePrice);
      const ltv = Number(collateral.loanToValuePercent) / 100;
      return report(
        changes.map((change) => {
          const price = Number(collateral.oraclePrice) * (1 + change / 100);
          const value = amount * price;
          const capacity = value * ltv;
          return {
            collateral: collateral.token ?? null,
            changePercent: change,
            collateralPrice: price12(price),
            collateralValueUsd: round(value),
            debtToken: debtToken.token ?? null,
            debtUsd: round(debtUsd),
            equityUsd: round(value - debtUsd),
            borrowingCapacityUsd: round(capacity),
            debtToCollateralPercent:
              value > 0 ? round((debtUsd / value) * 100) : null,
            exceedsBorrowingCapacity: debtUsd > capacity,
            capacityLimitPrice:
              amount > 0 && ltv > 0 ? price12(debtUsd / (amount * ltv)) : null,
          };
        }),
      );
    }
    case "compare": {
      const file = required(str("before"), "--before");
      const saved: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!Array.isArray(saved))
        throw new Error("--before must contain a JSON reserves snapshot.");
      const before = new Map<number, Map<string, unknown>>();
      for (const item of saved) {
        if (
          typeof item !== "object" ||
          item === null ||
          !("tokenIndex" in item)
        )
          throw new Error("Invalid reserves snapshot.");
        before.set(Number(item.tokenIndex), new Map(Object.entries(item)));
      }
      const current = await loadReserves(client);
      const indices = new Set([
        ...before.keys(),
        ...current.map((r) => Number(r.tokenIndex)),
      ]);
      return report(
        [...indices].map((index) => {
          const a = before.get(index);
          const b = current.find((r) => r.tokenIndex === index);
          const diff = (key: string): number | null => {
            const x = nullable(a?.get(key)),
              y = nullable(b?.[key]);
            return x === null || y === null ? null : round(y - x);
          };
          const token = b?.token ?? a?.get("token");
          return {
            token: typeof token === "string" ? token : String(index),
            status: !a ? "added" : !b ? "removed" : "present",
            supplyAprChangePoints: diff("supplyAprPercent"),
            borrowAprChangePoints: diff("borrowAprPercent"),
            utilisationChangePoints: diff("utilisationPercent"),
            totalSuppliedUsdChange: diff("totalSuppliedUsd"),
            totalBorrowedUsdChange: diff("totalBorrowedUsd"),
            availableUsdChange: diff("availableUsd"),
          };
        }),
      );
    }
    case "record": {
      const out = required(str("out"), "--out");
      if (!out.endsWith(".jsonl"))
        throw new Error("Record data to a .jsonl file.");
      const samples = int(str("samples"), 10, "--samples", 1, 100000);
      const every = num(str("every"), 30, "--every", 5, 86400);
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, "", { flag: "wx" });
      let stopped = false;
      const stop = (): void => {
        stopped = true;
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      let count = 0;
      try {
        for (let i = 0; i < samples && !stopped; i++) {
          const time = iso(Date.now());
          const rows = await scan();
          await appendFile(
            out,
            rows.map((r) => JSON.stringify({ time, ...r }) + "\n").join(""),
          );
          count += rows.length;
          if (i + 1 < samples) {
            const until = Date.now() + every * 1000;
            while (!stopped && Date.now() < until)
              await pause(Math.min(500, Math.max(0, until - Date.now())));
          }
        }
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
      console.error("Saved " + count + " rows to " + out);
      return;
    }
    case "serve":
      return serveDashboard(
        "Hyperliquid lending",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          reserves: (q) => scan(q.get("token") ?? undefined),
          ...(str("wallet")
            ? {
                account: (q: URLSearchParams) =>
                  account(
                    client,
                    walletAddress(q.get("wallet") ?? str("wallet")),
                  ),
              }
            : {}),
        },
      );
    default:
      throw new Error(usage);
  }
}

if (
  /^hyperliquid-lending-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
