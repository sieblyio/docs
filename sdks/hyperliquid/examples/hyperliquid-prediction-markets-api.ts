import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  WebsocketClient,
  type AllMidsResponse,
  type ExchangeResponse,
  type Outcome,
  type OutcomeMetadata,
  type OutcomeQuestion,
  type SubmitLimitOrderRequest,
  type SubmitUserOutcomeRequest,
  type UserFill,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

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
        if (!Object.hasOwn(routes, path)) {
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
      if (!Object.hasOwn(routes, path)) {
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

const DAY = 86_400_000;

export function decodeOutcome(
  value: string,
): { outcome: number; side: number } | null {
  const m = /^[#+](\d+)$/.exec(value);
  if (!m) return null;
  const encoding = Number(m[1]);
  const side = encoding % 10;
  if (!Number.isSafeInteger(encoding) || side > 1) return null;
  return { outcome: Math.floor(encoding / 10), side };
}

export function identify(outcome: number, side: number) {
  if (![0, 1].includes(side)) throw new Error("--side must be 0 or 1.");
  const encoding = 10 * outcome + side;
  return {
    coin: "#" + encoding,
    token: "+" + encoding,
    assetId: 100_000_000 + encoding,
  };
}

const clean = (s: string): string => s.replace(/^template\s*:?\s*/, "").trim();

function attributes(description: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of description.split("|")) {
    const i = part.indexOf(":");
    if (i > 0 && /^[A-Za-z][A-Za-z0-9]*$/.test(part.slice(0, i)))
      result.set(part.slice(0, i), part.slice(i + 1).trim());
  }
  return result;
}

function summary(item: Pick<Outcome, "name" | "description">): string {
  const a = attributes(item.description);
  const detail =
    a.get("participantA") && a.get("participantB")
      ? a.get("participantA") + " vs " + a.get("participantB")
      : a.get("participant") ??
        a.get("competition") ??
        a.get("institution") ??
        [
          a.get("perp") ?? a.get("underlying"),
          a.get("target") ?? a.get("threshold") ?? a.get("targetPrice"),
        ]
          .filter(Boolean)
          .join(" ");
  const name = clean(item.name);
  return detail ? name + ": " + detail : name || item.description;
}

function price(mids: AllMidsResponse, coin: string): number | null {
  return nullable(mids[coin]);
}

async function snapshot(client: RestClient) {
  const [meta, mids] = await Promise.all([
    client.getOutcomeMetadata(),
    client.getAllMids(),
  ]);
  return { meta, mids };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

function questionIndex(meta: OutcomeMetadata): Map<number, OutcomeQuestion> {
  const index = new Map<number, OutcomeQuestion>();
  for (const q of meta.questions)
    for (const id of [
      ...q.namedOutcomes,
      ...q.settledNamedOutcomes,
      q.fallbackOutcome,
    ])
      index.set(id, q);
  return index;
}

type Filter = {
  search?: string;
  venue?: string;
  question?: number;
  limit: number;
  sort: "id" | "name" | "probability";
};

export async function markets(
  client: RestClient,
  f: Filter,
  existing?: Snapshot,
): Promise<Row[]> {
  const { meta, mids } = existing ?? (await snapshot(client));
  const questions = questionIndex(meta);
  const search = f.search?.toLowerCase();
  const rows = meta.outcomes
    .filter((o) => {
      const q = questions.get(o.outcome);
      if (f.venue && (o.venue ?? "") !== f.venue) return false;
      if (f.question !== undefined && q?.question !== f.question) return false;
      return (
        !search ||
        [
          o.name,
          o.description,
          q?.name ?? "",
          q?.description ?? "",
          String(o.outcome),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search)
      );
    })
    .map((o): Row => {
      const q = questions.get(o.outcome);
      const yes = identify(o.outcome, 0);
      const no = identify(o.outcome, 1);
      return {
        outcome: o.outcome,
        market: summary(o),
        venue: o.venue ?? null,
        quote: o.quoteToken,
        question: q?.question ?? null,
        yesCoin: yes.coin,
        yes: price(mids, yes.coin),
        noCoin: no.coin,
        no: price(mids, no.coin),
        description: o.description,
      };
    });
  rows.sort((a, b) => {
    if (f.sort === "name")
      return String(a.market).localeCompare(String(b.market));
    if (f.sort === "probability")
      return (
        Number(b.yes ?? -1) - Number(a.yes ?? -1) ||
        Number(a.outcome) - Number(b.outcome)
      );
    return Number(a.outcome) - Number(b.outcome);
  });
  return rows.slice(0, f.limit);
}

export async function questions(
  client: RestClient,
  id?: number,
  search?: string,
): Promise<Row[]> {
  const { meta, mids } = await snapshot(client);
  const outcomes = new Map(meta.outcomes.map((o) => [o.outcome, o]));
  if (id === undefined) {
    return meta.questions
      .filter(
        (q) =>
          !search ||
          (q.name + " " + q.description)
            .toLowerCase()
            .includes(search.toLowerCase()),
      )
      .map((q): Row => {
        const ids = [...q.namedOutcomes, q.fallbackOutcome];
        const values = ids.map((o) => price(mids, identify(o, 0).coin));
        const available = values.filter((v): v is number => v !== null);
        return {
          question: q.question,
          market: summary(q),
          outcomes: q.namedOutcomes.length,
          settled: q.settledNamedOutcomes.length,
          priced: available.length,
          sumYes: round(available.reduce((a, b) => a + b, 0)),
          fallbackOutcome: q.fallbackOutcome,
        };
      });
  }
  const q = required(
    meta.questions.find((x) => x.question === id),
    "active question " + id,
  );
  return [
    ...new Set([
      ...q.namedOutcomes,
      ...q.settledNamedOutcomes,
      q.fallbackOutcome,
    ]),
  ].map((oid): Row => {
    const o = outcomes.get(oid);
    return {
      question: q.question,
      outcome: oid,
      market: o ? summary(o) : null,
      fallback: oid === q.fallbackOutcome,
      settled: q.settledNamedOutcomes.includes(oid),
      yesCoin: identify(oid, 0).coin,
      yes: price(mids, identify(oid, 0).coin),
      no: price(mids, identify(oid, 1).coin),
    };
  });
}

export async function book(
  client: RestClient,
  outcome: number,
  side: number,
  depth: number,
): Promise<Row[]> {
  const { coin } = identify(outcome, side);
  const data = await client.getOrderBook({ coin });
  if (!data) throw new Error("No order book returned for " + coin + ".");
  const rows: Row[] = [];
  data.levels.forEach((levels, index) => {
    let cumulativeSize = 0;
    let cumulativeValue = 0;
    for (const [i, level] of levels.slice(0, depth).entries()) {
      const px = Number(level.px);
      const size = Number(level.sz);
      cumulativeSize += size;
      cumulativeValue += px * size;
      rows.push({
        coin,
        book: index === 0 ? "bid" : "ask",
        level: i + 1,
        price: px,
        oppositePrice: round(1 - px),
        size,
        orders: level.n,
        cumulativeSize: round(cumulativeSize),
        cumulativeValue: round(cumulativeValue),
        time: iso(data.time),
      });
    }
  });
  return rows;
}

export async function estimate(
  client: RestClient,
  outcome: number,
  side: number,
  direction: "buy" | "sell",
  size: number,
): Promise<Row[]> {
  const rows = await book(client, outcome, side, Number.MAX_SAFE_INTEGER);
  const levels = rows.filter(
    (r) => r.book === (direction === "buy" ? "ask" : "bid"),
  );
  let remaining = size;
  let value = 0;
  let worst: number | null = null;
  for (const level of levels) {
    const take = Math.min(remaining, Number(level.size));
    value += take * Number(level.price);
    worst = Number(level.price);
    remaining -= take;
    if (remaining <= 1e-10) {
      remaining = 0;
      break;
    }
  }
  const filled = size - remaining;
  const average = filled > 0 ? value / filled : null;
  const best = levels.length ? Number(levels[0]!.price) : null;
  return [
    {
      coin: identify(outcome, side).coin,
      direction,
      requested: size,
      available: round(filled),
      unfilled: round(remaining),
      averagePrice: average === null ? null : round(average),
      worstPrice: worst,
      value: round(value),
      differenceFromBest:
        average !== null && best !== null
          ? round(Math.abs(average - best))
          : null,
    },
  ];
}

const intervals = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "1d": DAY,
} as const;
type Interval = keyof typeof intervals;

export async function candles(
  client: RestClient,
  outcome: number,
  side: number,
  interval: Interval,
  days: number,
): Promise<Row[]> {
  const coin = identify(outcome, side).coin;
  const start = Date.now() - days * DAY;
  let end = Date.now();
  const result = new Map<number, Row>();
  for (let page = 0; page < 5 && end > start; page++) {
    const data = await client.getCandles({
      coin,
      interval,
      startTime: Math.floor(start),
      endTime: end,
    });
    if (!data.length) break;
    for (const c of data) {
      if (c.t < start) continue;
      result.set(c.t, {
        time: iso(c.t),
        coin,
        open: Number(c.o),
        high: Number(c.h),
        low: Number(c.l),
        close: Number(c.c),
        volume: Number(c.v),
        trades: c.n,
      });
    }
    const next = Math.min(...data.map((c) => c.t)) - 1;
    if (next >= end || data.length < 5000) break;
    end = next;
  }
  return [...result].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}

export async function settlement(
  client: RestClient,
  ids: number[],
): Promise<Row[]> {
  const meta = await client.getOutcomeMetadata();
  const active = new Set(meta.outcomes.map((o) => o.outcome));
  return mapLimit(ids, async (outcome): Promise<Row> => {
    const settled = await client.getSettledOutcome({ outcome });
    if (!settled)
      return {
        outcome,
        status: active.has(outcome) ? "active" : "not found",
        market: active.has(outcome)
          ? summary(
              required(
                meta.outcomes.find((o) => o.outcome === outcome),
                "outcome",
              ),
            )
          : null,
        firstSidePayout: null,
        secondSidePayout: null,
        quote: null,
        details: null,
      };
    const fraction = Number(settled.settleFraction);
    return {
      outcome,
      status: "settled",
      market: summary(settled.spec),
      firstSide: clean(settled.spec.sideSpecs[0]?.name ?? "0"),
      firstSidePayout: fraction,
      secondSide: clean(settled.spec.sideSpecs[1]?.name ?? "1"),
      secondSidePayout: round(1 - fraction),
      quote: settled.spec.quoteToken,
      details: settled.details,
    };
  });
}

export async function holdings(
  client: RestClient,
  user: string,
): Promise<Row[]> {
  const [{ meta, mids }, balances] = await Promise.all([
    snapshot(client),
    client.getSpotBalances({ user }),
  ]);
  const outcomes = new Map(meta.outcomes.map((o) => [o.outcome, o]));
  const tokens = balances.balances.flatMap((b) => {
    if (!b.coin.startsWith("+")) return [];
    const id = decodeOutcome(b.coin);
    return id && Number(b.total) !== 0 ? [{ b, id }] : [];
  });
  const paired = new Map<number, number>();
  for (const { id } of tokens) {
    const a = tokens.find(
      (t) => t.id.outcome === id.outcome && t.id.side === 0,
    );
    const b = tokens.find(
      (t) => t.id.outcome === id.outcome && t.id.side === 1,
    );
    paired.set(
      id.outcome,
      a && b
        ? Math.min(
            Number(a.b.total) - Number(a.b.hold),
            Number(b.b.total) - Number(b.b.hold),
          )
        : 0,
    );
  }
  return mapLimit(tokens, async ({ b, id }): Promise<Row> => {
    const spec = outcomes.get(id.outcome);
    const settled = spec
      ? null
      : await client.getSettledOutcome({ outcome: id.outcome });
    const ids = identify(id.outcome, id.side);
    const total = Number(b.total);
    const payout = settled
      ? id.side === 0
        ? Number(settled.settleFraction)
        : 1 - Number(settled.settleFraction)
      : null;
    const mid = payout ?? price(mids, ids.coin);
    const value = mid === null ? null : total * mid;
    const entry = Number(b.entryNtl);
    return {
      outcome: id.outcome,
      market: spec ? summary(spec) : settled ? summary(settled.spec) : null,
      side: clean(
        (spec ?? settled?.spec)?.sideSpecs[id.side]?.name ?? String(id.side),
      ),
      token: b.coin,
      quote: (spec ?? settled?.spec)?.quoteToken ?? null,
      status: spec ? "active" : settled ? "settled" : "unknown",
      total,
      held: Number(b.hold),
      available: round(total - Number(b.hold)),
      mergeable: round(Math.max(0, paired.get(id.outcome) ?? 0)),
      price: mid === null ? null : round(mid),
      value: value === null ? null : round(value),
      entryValue: entry,
      unrealisedChange: value === null ? null : round(value - entry),
    };
  });
}

export async function fills(
  client: RestClient,
  user: string,
  days: number,
  outcome?: number,
) {
  const end = Date.now();
  let start = Math.floor(end - days * DAY);
  const seen = new Map<string, UserFill>();
  let complete = false;
  for (let page = 0; page < 10; page++) {
    const data = await client.getUserFillsByTime({
      user,
      startTime: start,
      endTime: end,
      aggregateByTime: false,
    });
    for (const f of data) {
      const id = decodeOutcome(f.coin);
      if (
        f.coin.startsWith("#") &&
        id &&
        (outcome === undefined || id.outcome === outcome)
      )
        seen.set(f.coin + ":" + f.time + ":" + f.tid + ":" + f.oid, f);
    }
    if (data.length < 2000) {
      complete = true;
      break;
    }
    const latest = Math.max(...data.map((f) => f.time));
    if (latest <= start) break;
    start = latest;
  }
  const rows = [...seen.values()]
    .sort((a, b) => a.time - b.time)
    .map(
      (f): Row => ({
        time: iso(f.time),
        outcome: decodeOutcome(f.coin)!.outcome,
        coin: f.coin,
        direction: f.dir,
        price: Number(f.px),
        size: Number(f.sz),
        value: round(Number(f.px) * Number(f.sz)),
        closedPnl: Number(f.closedPnl),
        orderId: f.oid,
      }),
    );
  return { rows, complete };
}

export async function openOrders(
  client: RestClient,
  user: string,
): Promise<Row[]> {
  const orders = await client.getFrontendOpenOrders({ user });
  return orders.flatMap((o): Row[] => {
    const id = o.coin.startsWith("#") ? decodeOutcome(o.coin) : null;
    if (!id) return [];
    return [
      {
        outcome: id.outcome,
        coin: o.coin,
        orderId: o.oid,
        direction: o.side === "B" ? "buy" : "sell",
        price: Number(o.limitPx),
        remaining: Number(o.sz),
        time: iso(o.timestamp),
      },
    ];
  });
}

type Options = Record<string, string | boolean | undefined>;

const usage = `Usage: node hyperliquid-prediction-markets-api.mts <command> [options]
Commands: list, questions, details, book, estimate, trades, candles, compare,
          settlement, deployers, holdings, orders, fills, order, cancel,
          convert, watch, serve`;

async function main(): Promise<void> {
  const strings = [
    "search",
    "venue",
    "question",
    "limit",
    "sort",
    "outcome",
    "side",
    "depth",
    "direction",
    "size",
    "price",
    "interval",
    "days",
    "user",
    "format",
    "out",
    "seconds",
    "count",
    "port",
    "order-id",
    "tif",
    "max-value",
    "action",
    "amount",
    "threshold",
  ] as const;
  const options: Record<string, { type: "string" | "boolean" }> = {
    testnet: { type: "boolean" },
    send: { type: "boolean" },
    help: { type: "boolean" },
  };
  for (const s of strings) options[s] = { type: "string" };
  const parsed = parseArgs({ allowPositionals: true, strict: true, options });
  const o: Options = parsed.values;
  const str = (k: string): string | undefined => {
    const v = o[k];
    return typeof v === "string" ? v : undefined;
  };
  const command = parsed.positionals[0] ?? "list";
  if (o.help || command === "help") {
    console.log(usage);
    return;
  }
  if (parsed.positionals.length > 1) throw new Error(usage);
  const testnet = o.testnet === true;
  const client = new RestClient({ testnet }, { timeout: 15_000 });
  const limit = int(str("limit"), 50, "--limit", 1, 5000);
  const side = int(str("side"), 0, "--side", 0, 1);
  const days = num(str("days"), 7, "--days", 0.01, 365);
  const ids = (k = "outcome"): number[] =>
    list(required(str(k), "--" + k)).map((v) => {
      if (!/^\d+$/.test(v))
        throw new Error("--" + k + " must contain non-negative integers.");
      return int(v, 0, "--" + k, 0);
    });
  const one = (k = "outcome"): number => {
    const values = ids(k);
    if (values.length !== 1)
      throw new Error("Pass one --" + k + " for this command.");
    return values[0]!;
  };
  const user = (): string => {
    const v = required(
      str("user") ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
      "--user or HYPERLIQUID_ACCOUNT_ADDRESS",
    );
    if (!/^0x[0-9a-fA-F]{40}$/.test(v))
      throw new Error("Invalid account address.");
    return v;
  };
  const positive = (k: string): number => {
    const raw = required(str(k), "--" + k);
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) || Number(raw) <= 0)
      throw new Error("--" + k + " must be a positive decimal.");
    return Number(raw);
  };
  const filter = (): Filter => ({
    search: str("search"),
    venue: str("venue"),
    question: str("question") === undefined ? undefined : one("question"),
    limit,
    sort: choice(str("sort"), ["id", "name", "probability"], "--sort"),
  });
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const signer = (): RestClient => {
    const accountAddress = user();
    const key =
      command === "convert"
        ? required(
            process.env.HYPERLIQUID_OWNER_PRIVATE_KEY,
            "HYPERLIQUID_OWNER_PRIVATE_KEY",
          )
        : required(
            process.env.HYPERLIQUID_API_WALLET_KEY,
            "HYPERLIQUID_API_WALLET_KEY",
          );
    return new RestClient(
      { testnet, accountAddress, privateKey: key },
      { timeout: 15_000 },
    );
  };
  const activeOutcome = async (id: number): Promise<Outcome> => {
    const meta = await client.getOutcomeMetadata();
    return required(
      meta.outcomes.find((x) => x.outcome === id),
      "active outcome " + id,
    );
  };
  const checkStatus = <Data>(result: ExchangeResponse<Data>, action: string): void => {
    if (result.status !== "ok")
      throw new Error(action + " rejected: " + result.response);
  };

  if (o.send && !["order", "cancel", "convert"].includes(command))
    throw new Error("--send is only valid for order, cancel and convert.");

  switch (command) {
    case "list":
      return report(await markets(client, filter()));
    case "questions":
      return report(
        (
          await questions(
            client,
            str("question") === undefined ? undefined : one("question"),
            str("search"),
          )
        ).slice(0, limit),
      );
    case "details": {
      const id = one();
      const { meta, mids } = await snapshot(client);
      const item = required(
        meta.outcomes.find((x) => x.outcome === id),
        "active outcome " + id,
      );
      const q = questionIndex(meta).get(id);
      const rows: Row[] = [];
      for (const s of [0, 1]) {
        const ident = identify(id, s);
        const resolved = await client.resolveAsset(ident.coin);
        rows.push({
          outcome: id,
          market: summary(item),
          side: clean(item.sideSpecs[s]?.name ?? String(s)),
          ...ident,
          resolvedAssetId: resolved.assetId,
          midpoint: price(mids, ident.coin),
          quote: item.quoteToken,
          venue: item.venue ?? null,
          question: q?.question ?? null,
          description: item.description,
          questionDescription: q?.description ?? null,
        });
      }
      return report(rows);
    }
    case "book":
      return report(
        await book(
          client,
          one(),
          side,
          int(str("depth"), 10, "--depth", 1, 100),
        ),
      );
    case "estimate":
      return report(
        await estimate(
          client,
          one(),
          side,
          choice(str("direction"), ["buy", "sell"], "--direction"),
          positive("size"),
        ),
      );
    case "trades": {
      const coin = identify(one(), side).coin;
      const data = await client.getRecentTrades({ coin });
      return report(
        data.slice(0, limit).map((t) => ({
          time: iso(t.time),
          coin: t.coin,
          direction: t.side === "B" ? "buy" : "sell",
          price: Number(t.px),
          size: Number(t.sz),
          value: round(Number(t.px) * Number(t.sz)),
          transaction: t.hash,
        })),
      );
    }
    case "candles": {
      const interval = choice(
        str("interval"),
        Object.keys(intervals).filter((k): k is Interval =>
          Object.hasOwn(intervals, k),
        ),
        "--interval",
      );
      const selected: Interval =
        str("interval") === undefined ? "1h" : interval;
      return report(await candles(client, one(), side, selected, days));
    }
    case "compare": {
      const selected = await markets(client, filter());
      return report(
        await mapLimit(selected, async (m): Promise<Row> => {
          const coin = String(m.yesCoin);
          const data = await client.getOrderBook({ coin });
          const bid = data?.levels[0][0];
          const ask = data?.levels[1][0];
          const end = Date.now();
          const history = await client.getCandles({
            coin,
            interval: "1h",
            startTime: Math.floor(end - DAY),
            endTime: end,
          });
          const volume = history.reduce((sum, c) => sum + Number(c.v), 0);
          return {
            outcome: m.outcome!,
            market: m.market!,
            quote: m.quote!,
            bid: bid ? Number(bid.px) : null,
            ask: ask ? Number(ask.px) : null,
            spread: bid && ask ? round(Number(ask.px) - Number(bid.px)) : null,
            bidDepth: round(
              (data?.levels[0] ?? []).reduce(
                (s, l) => s + Number(l.px) * Number(l.sz),
                0,
              ),
            ),
            askDepth: round(
              (data?.levels[1] ?? []).reduce(
                (s, l) => s + Number(l.px) * Number(l.sz),
                0,
              ),
            ),
            openingPrice: history[0] ? Number(history[0].o) : null,
            latestPrice: history.length
              ? Number(history[history.length - 1]!.c)
              : null,
            volume,
          };
        }),
      );
    }
    case "settlement":
      return report(await settlement(client, ids()));
    case "deployers": {
      const meta = await client.getOutcomeMetadata();
      return report(
        await mapLimit(meta.deployers, async (d) => {
          const limits = await client.getOutcomeDeployerLimits({
            venue: d.venue,
          });
          return {
            venue: d.venue,
            deployer: d.deployer,
            activeOutcomes: meta.outcomes.filter((x) => x.venue === d.venue)
              .length,
            activeRemaining: limits.nActiveOutcomesRemaining,
            dailyRemaining: limits.nDailyOutcomesRemaining,
          };
        }),
      );
    }
    case "holdings":
      return report(await holdings(client, user()));
    case "orders":
      return report(await openOrders(client, user()));
    case "fills": {
      const result = await fills(
        client,
        user(),
        days,
        str("outcome") === undefined ? undefined : one(),
      );
      await report(result.rows);
      if (!result.complete)
        throw new Error(
          "Fill history may be incomplete. Narrow the period with --days.",
        );
      return;
    }
    case "order": {
      const id = one();
      const item = await activeOutcome(id);
      const direction = choice(
        required(str("direction"), "--direction"),
        ["buy", "sell"],
        "--direction",
      );
      const px = positive("price");
      const size = positive("size");
      if (px >= 1)
        throw new Error("--price must be greater than 0 and less than 1.");
      if (!Number.isSafeInteger(size))
        throw new Error("--size must be a whole number of outcome tokens.");
      const tif = choice(str("tif"), ["GTC", "IOC", "ALO"], "--tif");
      const value = px * size;
      const maxValue = num(str("max-value"), 100, "--max-value", 0);
      if (value > maxValue) throw new Error("Order value exceeds --max-value.");
      const coin = identify(id, side).coin;
      const request: SubmitLimitOrderRequest = {
        symbol: coin,
        side: direction,
        price: required(str("price"), "--price"),
        size: required(str("size"), "--size"),
        ...(tif === "ALO" ? { postOnly: true } : { timeInForce: tif }),
      };
      if (str("user") || process.env.HYPERLIQUID_ACCOUNT_ADDRESS || o.send) {
        const balances = (await client.getSpotBalances({ user: user() }))
          .balances;
        const token =
          direction === "buy" ? item.quoteToken : identify(id, side).token;
        const b = balances.find((x) => x.coin === token);
        const available = b ? Number(b.total) - Number(b.hold) : 0;
        const needed = direction === "buy" ? value : size;
        if (available < needed)
          throw new Error(
            "Insufficient available " +
              token +
              ": " +
              available +
              ", need " +
              round(needed) +
              ".",
          );
      }
      const preview: Row = {
        mode: o.send ? "submitted" : "preview",
        network: testnet ? "testnet" : "mainnet",
        market: summary(item),
        coin,
        direction,
        price: px,
        size,
        value: round(value),
        timeInForce: tif,
        orderId: null,
        status: null,
      };
      if (o.send) {
        const result = await signer().submitLimitOrder(request);
        checkStatus(result, "Order");
        if (result.status === "ok") {
          const status = required(
            result.response.data.statuses[0],
            "order status",
          );
          if ("error" in status)
            throw new Error("Order rejected: " + String(status.error));
          if ("resting" in status) {
            preview.orderId = status.resting.oid;
            preview.status = "resting";
          } else if ("filled" in status) {
            preview.orderId = status.filled.oid;
            preview.status = "filled";
          }
        }
      }
      return report([preview]);
    }
    case "cancel": {
      const address = user();
      const orders = await openOrders(client, address);
      const selected =
        str("order-id") !== undefined
          ? orders.filter((x) => ids("order-id").includes(Number(x.orderId)))
          : str("outcome") !== undefined
            ? orders.filter((x) => ids().includes(Number(x.outcome)))
            : [];
      if (str("order-id") === undefined && str("outcome") === undefined)
        throw new Error(
          "Pass --order-id or --outcome to select orders to cancel.",
        );
      const rows: Row[] = selected.map((x) => ({
        ...x,
        network: testnet ? "testnet" : "mainnet",
        status: "preview",
      }));
      if (o.send && selected.length) {
        const result = await signer().cancelOrders({
          cancels: selected.map((x) => ({
            a: String(x.coin),
            o: Number(x.orderId),
          })),
        });
        checkStatus(result, "Cancellation");
        if (result.status === "ok") {
          result.response.data.statuses.forEach((s, i) => {
            const row = rows[i];
            if (row) row.status = typeof s === "string" ? s : JSON.stringify(s);
          });
          if (
            result.response.data.statuses.length !== selected.length ||
            result.response.data.statuses.some((s) => s !== "success")
          )
            process.exitCode = 1;
        }
      }
      return report(rows);
    }
    case "convert": {
      const id = one();
      const item = await activeOutcome(id);
      const action = choice(
        required(str("action"), "--action"),
        ["split", "merge"],
        "--action",
      );
      const amount = positive("amount");
      const raw = required(str("amount"), "--amount");
      const maxValue = num(str("max-value"), 100, "--max-value", 0);
      if (amount > maxValue) throw new Error("Conversion exceeds --max-value.");
      if (str("user") || process.env.HYPERLIQUID_ACCOUNT_ADDRESS || o.send) {
        const balances = (await client.getSpotBalances({ user: user() }))
          .balances;
        const tokens =
          action === "split"
            ? [item.quoteToken]
            : [identify(id, 0).token, identify(id, 1).token];
        for (const token of tokens) {
          const b = balances.find((x) => x.coin === token);
          if ((b ? Number(b.total) - Number(b.hold) : 0) < amount)
            throw new Error("Insufficient available " + token + ".");
        }
      }
      const request: SubmitUserOutcomeRequest =
        action === "split"
          ? { splitOutcome: { outcome: id, amount: raw } }
          : { mergeOutcome: { outcome: id, amount: raw } };
      if (o.send)
        checkStatus(await signer().submitUserOutcome(request), "Conversion");
      return report([
        {
          mode: o.send ? "submitted" : "preview",
          network: testnet ? "testnet" : "mainnet",
          outcome: id,
          action,
          amount,
          quote: item.quoteToken,
          firstToken: identify(id, 0).token,
          secondToken: identify(id, 1).token,
        },
      ]);
    }
    case "watch": {
      const selected = ids().map((id) => identify(id, side));
      if (selected.length > 20)
        throw new Error("Watch at most 20 outcomes at a time.");
      const seconds = int(str("seconds"), 60, "--seconds", 1, 86400);
      const count = int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1);
      const threshold = num(str("threshold"), 0, "--threshold", 0, 1);
      const out = str("out");
      if (out) {
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, "", { flag: "wx" });
      }
      const ws = new WebsocketClient({ testnet });
      const coins = new Set(selected.map((s) => s.coin));
      const previous = new Map<string, number>();
      let writes = Promise.resolve();
      let received = 0;
      await new Promise<void>((resolve, reject) => {
        let done = false;
        const finish = (error?: unknown): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
          ws.closeAll();
          if (error) reject(error);
          else resolve();
        };
        const stop = (): void => finish();
        const timer = setTimeout(stop, seconds * 1000);
        const emit = (row: Row): void => {
          if (done) return;
          const line =
            JSON.stringify({ receivedAt: iso(Date.now()), ...row }) + "\n";
          process.stdout.write(line);
          if (out)
            writes = writes
              .then(() => appendFile(out, line))
              .catch((e: unknown) => finish(e));
          if (++received >= count) stop();
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        ws.on("exception", (e) => console.error("WebSocket exception:", e));
        ws.on("reconnected", () => console.error("WebSocket reconnected."));
        ws.on("message", (event) => {
          if (event.channel === "l2Book" && coins.has(event.data.coin)) {
            const [bids, asks] = event.data.levels;
            const bid = nullable(bids[0]?.px);
            const ask = nullable(asks[0]?.px);
            const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
            const last = previous.get(event.data.coin);
            if (
              mid !== null &&
              last !== undefined &&
              (mid === last || Math.abs(mid - last) < threshold)
            )
              return;
            if (mid !== null) previous.set(event.data.coin, mid);
            emit({
              type: "book",
              coin: event.data.coin,
              bid,
              ask,
              midpoint: mid === null ? null : round(mid),
              change:
                mid !== null && last !== undefined ? round(mid - last) : null,
            });
          } else if (event.channel === "outcomeMetaUpdates") {
            for (const update of event.data.updates)
              emit({ type: "metadata", update: JSON.stringify(update) });
          } else if (event.channel === "userFills" && !event.data.isSnapshot) {
            for (const f of event.data.fills)
              if (coins.has(f.coin))
                emit({
                  type: "fill",
                  coin: f.coin,
                  price: Number(f.px),
                  size: Number(f.sz),
                  orderId: f.oid,
                });
          }
        });
        const subscriptions: WebsocketSubscription[] = [
          ...selected.map(
            (s): WebsocketSubscription => ({ type: "l2Book", coin: s.coin }),
          ),
          { type: "outcomeMetaUpdates" },
        ];
        if (str("user") || process.env.HYPERLIQUID_ACCOUNT_ADDRESS)
          subscriptions.push({ type: "userFills", user: user() });
        ws.subscribe(subscriptions).then(
          () => {
            if (done) ws.closeAll();
          },
          (e: unknown) => finish(e),
        );
      });
      await writes;
      return;
    }
    case "serve": {
      const pick = (q: URLSearchParams): number => {
        const v = q.get("outcome") ?? str("outcome") ?? undefined;
        if (v === undefined || !/^\d+$/.test(v))
          throw new Error("Pass a numeric outcome parameter.");
        return int(v, 0, "outcome", 0);
      };
      const pickSide = (q: URLSearchParams): number =>
        int(q.get("side") ?? str("side"), 0, "side", 0, 1);
      const routes: Record<string, (q: URLSearchParams) => Promise<Row[]>> = {
        markets: (q) =>
          markets(client, {
            ...filter(),
            search: q.get("search") ?? str("search"),
            venue: q.get("venue") ?? str("venue"),
          }),
        questions: (q) =>
          questions(
            client,
            q.has("question")
              ? int(q.get("question")!, 0, "question", 0)
              : undefined,
          ),
      };
      if (str("outcome") !== undefined) {
        routes.book = (q) => book(client, pick(q), pickSide(q), 10);
        routes.candles = (q) =>
          candles(client, pick(q), pickSide(q), "1h", days);
        routes.settlement = (q) => settlement(client, [pick(q)]);
      }
      if (str("user") || process.env.HYPERLIQUID_ACCOUNT_ADDRESS) {
        const address = user();
        routes.holdings = () => holdings(client, address);
        routes.orders = () => openOrders(client, address);
      }
      return serveDashboard(
        "Hyperliquid prediction markets",
        int(str("port"), 3000, "--port", 1, 65535),
        routes,
      );
    }
    default:
      throw new Error(usage);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
