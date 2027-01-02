import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type Candle,
  type FundingHistory,
} from "@siebly/hyperliquid-api";

const MINUTE = 60_000;
const intervals = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1440 * MINUTE,
} as const;
type Interval = keyof typeof intervals;
const ruleNames = ["trend", "breakout", "rsi"] as const;
type Rule = (typeof ruleNames)[number];
type Direction = "both" | "long" | "short";
type Side = -1 | 0 | 1;

interface Series {
  coin: string;
  spot: boolean;
  szDecimals: number;
  candles: Candle[];
  funding: FundingHistory[];
}
interface Dataset {
  version: 1;
  network: "mainnet" | "testnet";
  interval: Interval;
  fundingIncluded: boolean;
  series: Series[];
}
export interface Settings {
  rule: Rule;
  window: number;
  direction: Direction;
  capital: number;
  allocation: number;
  costBps: number;
  slippageBps: number;
  stop: number;
  target: number;
}
interface Trade {
  coin: string;
  side: "long" | "short";
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  size: number;
  funding: number;
  costs: number;
  pnl: number;
  reason: string;
}
interface Point {
  time: number;
  equity: number;
}
export interface Result {
  coin: string;
  rule: Rule | "buy-and-hold";
  window: number;
  from: number;
  to: number;
  initial: number;
  final: number;
  changePercent: number;
  maxDrawdownPercent: number;
  funding: number;
  costs: number;
  closedTrades: number;
  exposurePercent: number;
  trades: Trade[];
  equity: Point[];
}

function isInterval(value: unknown): value is Interval {
  return typeof value === "string" && Object.hasOwn(intervals, value);
}
function isRule(value: unknown): value is Rule {
  return ruleNames.some((name) => name === value);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function numeric(value: string, name: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n))
    throw new Error("Invalid number for " + name + ".");
  return n;
}

// #region download
async function downloadFunding(
  client: RestClient,
  coin: string,
  start: number,
  end: number,
): Promise<FundingHistory[]> {
  const found = new Map<number, FundingHistory>();
  let cursor = start;
  while (cursor < end) {
    const page = await client.getFundingHistory({
      coin,
      startTime: cursor,
      endTime: end - 1,
    });
    if (page.length === 0) break;
    let newest = -Infinity;
    for (const row of page) {
      if (row.time >= start && row.time < end) found.set(row.time, row);
      newest = Math.max(newest, row.time);
    }
    if (newest < cursor)
      throw new Error("Funding pagination did not advance for " + coin + ".");
    cursor = newest + 1;
    if (page.length < 500) break;
    await sleep(200);
  }
  return [...found.values()].sort((a, b) => a.time - b.time);
}

export async function downloadDataset(
  coins: string[],
  interval: Interval,
  count: number,
  testnet: boolean,
  includeFunding: boolean,
): Promise<Dataset> {
  const client = new RestClient({ testnet }, { timeout: 15_000 });
  const ms = intervals[interval];
  const endTime = Math.floor(Date.now() / ms) * ms;
  const startTime = endTime - count * ms;
  const series: Series[] = [];
  for (const name of coins) {
    const asset = await client.resolveAsset(name);
    if (asset.kind === "outcome")
      throw new Error(
        name + " is an outcome market. Choose a perpetual or Spot market.",
      );
    const coin = asset.canonicalName;
    if (series.some((s) => s.coin === coin))
      throw new Error("Duplicate market: " + coin + ".");
    const raw = await client.getCandles({
      coin,
      interval,
      startTime,
      endTime: endTime - 1,
    });
    const unique = new Map<number, Candle>();
    for (const candle of raw) {
      if (
        candle.s === coin &&
        candle.i === interval &&
        candle.t >= startTime &&
        candle.t + ms <= endTime
      )
        unique.set(candle.t, candle);
    }
    const candles = [...unique.values()].sort((a, b) => a.t - b.t);
    const first = candles[0];
    const last = candles.at(-1);
    if (!first || !last) throw new Error("No closed candles for " + coin + ".");
    if (candles.length < count)
      console.error(
        coin +
          ": received " +
          candles.length +
          " of " +
          count +
          " requested candles.",
      );
    const spot = asset.kind === "spot";
    const funding =
      includeFunding && !spot
        ? await downloadFunding(client, coin, first.t, last.t + ms)
        : [];
    series.push({
      coin,
      spot,
      szDecimals: asset.szDecimals ?? 0,
      candles,
      funding,
    });
  }
  return {
    version: 1,
    network: testnet ? "testnet" : "mainnet",
    interval,
    fundingIncluded: includeFunding,
    series,
  };
}
// #endregion download

// #region signals
function bar(candles: Candle[], index: number): Candle {
  const c = candles[index];
  if (!c) throw new Error("Missing candle at index " + index + ".");
  return c;
}

function average(candles: Candle[], end: number, length: number): number {
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++)
    sum += Number(bar(candles, i).c);
  return sum / length;
}

// Each signal uses only candles up to and including its own index.
export function calculateSignals(
  candles: Candle[],
  rule: Rule,
  window: number,
  direction: Direction,
  spot: boolean,
): Side[] {
  const signals: Side[] = [];
  let state: Side = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i < window) {
      signals.push(0);
      continue;
    }
    const close = Number(bar(candles, i).c);
    if (rule === "trend") {
      const fast = average(candles, i, Math.max(2, Math.floor(window / 4)));
      const slow = average(candles, i, window);
      state = fast > slow ? 1 : fast < slow ? -1 : 0;
    } else if (rule === "breakout") {
      let high = -Infinity;
      let low = Infinity;
      for (let j = i - window; j < i; j++) {
        const c = bar(candles, j);
        high = Math.max(high, Number(c.h));
        low = Math.min(low, Number(c.l));
      }
      const middle = (high + low) / 2;
      if (close > high) state = 1;
      else if (close < low) state = -1;
      else if (
        (state === 1 && close < middle) ||
        (state === -1 && close > middle)
      )
        state = 0;
    } else {
      let gain = 0;
      let loss = 0;
      for (let j = i - window + 1; j <= i; j++) {
        const diff = Number(bar(candles, j).c) - Number(bar(candles, j - 1).c);
        if (diff > 0) gain += diff;
        else loss -= diff;
      }
      const rsi =
        loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
      if (rsi < 30) state = 1;
      else if (rsi > 70) state = -1;
      else if ((state === 1 && rsi >= 50) || (state === -1 && rsi <= 50))
        state = 0;
    }
    if ((direction === "long" || spot) && state === -1) signals.push(0);
    else if (direction === "short" && state === 1) signals.push(0);
    else signals.push(state);
  }
  return signals;
}
// #endregion signals

// #region simulation
interface Position {
  side: -1 | 1;
  size: number;
  entryPrice: number;
  entryTime: number;
  funding: number;
  costs: number;
}

export function simulate(
  series: Series,
  settings: Settings,
  range?: { start: number; end: number },
  hold = false,
): Result {
  const { candles } = series;
  const start = range?.start ?? settings.window + 1;
  const end = range?.end ?? candles.length;
  if (start < 1 || end <= start || end > candles.length)
    throw new Error("Not enough candles for " + series.coin + ".");
  if (hold && settings.direction === "short" && series.spot)
    throw new Error("Spot markets do not support short positions.");

  const signals = hold
    ? []
    : calculateSignals(
        candles,
        settings.rule,
        settings.window,
        settings.direction,
        series.spot,
      );
  let cash = settings.capital;
  let position: Position | undefined;
  let blocked: Side = 0;
  let pendingExit = "";
  let fundingIndex = 0;
  while (
    fundingIndex < series.funding.length &&
    (series.funding[fundingIndex]?.time ?? Infinity) < bar(candles, start).t
  )
    fundingIndex++;
  let fundingTotal = 0;
  let costTotal = 0;
  let exposed = 0;
  let peak = settings.capital;
  let maxDrawdown = 0;
  const trades: Trade[] = [];
  const equity: Point[] = [];
  const slip = settings.slippageBps / 10_000;
  const costRate = settings.costBps / 10_000;
  const scale = 10 ** series.szDecimals;

  function mark(price: number): number {
    return position
      ? cash + (price - position.entryPrice) * position.size * position.side
      : cash;
  }
  function drawdown(value: number): void {
    peak = Math.max(peak, value);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak);
  }
  function open(side: -1 | 1, reference: number, time: number): void {
    const price = reference * (1 + side * slip);
    const budget = (cash * settings.allocation) / (1 + costRate);
    if (budget <= 0) return;
    const size = Math.floor((budget / price) * scale + 1e-8) / scale;
    if (size <= 0) return;
    const cost = price * size * costRate;
    cash -= cost;
    costTotal += cost;
    position = {
      side,
      size,
      entryPrice: price,
      entryTime: time,
      funding: 0,
      costs: cost,
    };
  }
  function close(reference: number, time: number, reason: string): void {
    if (!position) return;
    const p = position;
    const price = reference * (1 - p.side * slip);
    const change = (price - p.entryPrice) * p.size * p.side;
    const cost = price * p.size * costRate;
    cash += change - cost;
    costTotal += cost;
    trades.push({
      coin: series.coin,
      side: p.side === 1 ? "long" : "short",
      entryTime: p.entryTime,
      exitTime: time,
      entryPrice: p.entryPrice,
      exitPrice: price,
      size: p.size,
      funding: p.funding,
      costs: p.costs + cost,
      pnl: change - p.funding - p.costs - cost,
      reason,
    });
    position = undefined;
  }

  for (let i = start; i < end; i++) {
    const c = bar(candles, i);
    const opening = Number(c.o);
    const closing = Number(c.c);
    let desired: Side = hold ? 1 : signals[i - 1] ?? 0;
    if (pendingExit) {
      close(opening, c.t, pendingExit);
      pendingExit = "";
    }
    if (blocked !== 0 && desired !== blocked) blocked = 0;
    if (blocked !== 0) desired = 0;
    if (position && position.side !== desired) close(opening, c.t, "signal");
    if (!position && desired !== 0 && cash > 0) open(desired, opening, c.t);
    if (position) exposed++;

    while (fundingIndex < series.funding.length) {
      const f = series.funding[fundingIndex];
      if (!f || f.time > c.T) break;
      if (position && !series.spot) {
        const payment =
          position.size * position.side * opening * Number(f.fundingRate);
        cash -= payment;
        position.funding += payment;
        fundingTotal += payment;
      }
      fundingIndex++;
    }

    const value = mark(closing);
    drawdown(value);
    if (position) {
      const current: Position = position;
      const move =
        ((closing - current.entryPrice) / current.entryPrice) * current.side;
      let reason = "";
      if (cash <= 0 || value <= 0) reason = "capital";
      else if (!hold && settings.stop > 0 && move <= -settings.stop)
        reason = "stop";
      else if (!hold && settings.target > 0 && move >= settings.target)
        reason = "target";
      if (reason) {
        pendingExit = reason;
        blocked = current.side;
      }
    }
    if (i === end - 1) {
      close(closing, c.T, "end");
      drawdown(cash);
    }
    equity.push({ time: c.T, equity: i === end - 1 ? cash : value });
  }

  return {
    coin: series.coin,
    rule: hold ? "buy-and-hold" : settings.rule,
    window: settings.window,
    from: bar(candles, start).t,
    to: bar(candles, end - 1).T,
    initial: settings.capital,
    final: cash,
    changePercent: (cash / settings.capital - 1) * 100,
    maxDrawdownPercent: maxDrawdown * 100,
    funding: fundingTotal,
    costs: costTotal,
    closedTrades: trades.length,
    exposurePercent: (exposed / (end - start)) * 100,
    trades,
    equity,
  };
}

export function benchmark(
  series: Series,
  settings: Settings,
  range?: { start: number; end: number },
): Result {
  return simulate(series, { ...settings, direction: "long" }, range, true);
}
// #endregion simulation

// #region evaluation
function candidates(
  rule: Rule | "all",
  windows: number[],
): { rule: Rule; window: number }[] {
  const rules: Rule[] = rule === "all" ? [...ruleNames] : [rule];
  return rules.flatMap((r) => windows.map((window) => ({ rule: r, window })));
}

export function evaluate(
  series: Series,
  settings: Settings,
  choices: { rule: Rule; window: number }[],
  trainFraction: number,
) {
  const warmup = Math.max(...choices.map((c) => c.window)) + 1;
  const usable = series.candles.length - warmup;
  const split = warmup + Math.floor(usable * trainFraction);
  if (split - warmup < 10 || series.candles.length - split < 10)
    throw new Error(
      "Not enough candles to split the history for " + series.coin + ".",
    );
  const training = choices.map((choice) =>
    simulate(series, { ...settings, ...choice }, { start: warmup, end: split }),
  );
  let selected = training[0];
  if (!selected) throw new Error("No backtest settings to evaluate.");
  for (const result of training)
    if (result.final > selected.final) selected = result;
  if (!isRule(selected.rule)) throw new Error("Invalid selected rule.");
  const selectedSettings: Settings = {
    ...settings,
    rule: selected.rule,
    window: selected.window,
  };
  const testRange = { start: split, end: series.candles.length };
  return {
    training,
    selected,
    test: simulate(series, selectedSettings, testRange),
    hold: benchmark(series, settings, testRange),
  };
}
// #endregion evaluation

// #region storage
function isCandle(v: unknown): v is Candle {
  if (!record(v)) return false;
  const fields = ["o", "h", "l", "c", "v"] as const;
  return (
    typeof v.t === "number" &&
    Number.isFinite(v.t) &&
    typeof v.T === "number" &&
    Number.isFinite(v.T) &&
    typeof v.s === "string" &&
    typeof v.i === "string" &&
    typeof v.n === "number" &&
    fields.every(
      (key) =>
        typeof v[key] === "string" &&
        v[key] !== "" &&
        Number.isFinite(Number(v[key])),
    ) &&
    validInterval(v.i)
  );
}
function validInterval(value: unknown): value is Candle["i"] {
  return (
    typeof value === "string" &&
    [
      "1d",
      "12h",
      "15m",
      "1h",
      "1m",
      "2h",
      "30m",
      "3d",
      "3m",
      "4h",
      "5m",
      "8h",
      "1w",
      "1M",
    ].includes(value)
  );
}
function isFunding(v: unknown): v is FundingHistory {
  return (
    record(v) &&
    typeof v.coin === "string" &&
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    typeof v.fundingRate === "string" &&
    v.fundingRate.trim() !== "" &&
    Number.isFinite(Number(v.fundingRate)) &&
    typeof v.premium === "string"
  );
}

function parseDataset(value: unknown): Dataset {
  if (
    !record(value) ||
    value.version !== 1 ||
    (value.network !== "mainnet" && value.network !== "testnet") ||
    !isInterval(value.interval) ||
    typeof value.fundingIncluded !== "boolean" ||
    !Array.isArray(value.series) ||
    value.series.length === 0 ||
    value.series.length > 5
  )
    throw new Error("Invalid saved backtest dataset.");
  const series: Series[] = [];
  for (const s of value.series) {
    if (
      !record(s) ||
      typeof s.coin !== "string" ||
      typeof s.spot !== "boolean" ||
      typeof s.szDecimals !== "number" ||
      !Number.isInteger(s.szDecimals) ||
      s.szDecimals < 0 ||
      s.szDecimals > 12 ||
      !Array.isArray(s.candles) ||
      !Array.isArray(s.funding)
    )
      throw new Error("Invalid market in saved dataset.");
    const candles: Candle[] = [];
    for (const c of s.candles) {
      if (!isCandle(c)) throw new Error("Invalid candle in saved dataset.");
      candles.push(c);
    }
    const funding: FundingHistory[] = [];
    for (const f of s.funding) {
      if (!isFunding(f))
        throw new Error("Invalid funding record in saved dataset.");
      funding.push(f);
    }
    series.push({
      coin: s.coin,
      spot: s.spot,
      szDecimals: s.szDecimals,
      candles,
      funding,
    });
  }
  return {
    version: 1,
    network: value.network,
    interval: value.interval,
    fundingIncluded: value.fundingIncluded,
    series,
  };
}

export function validateDataset(data: Dataset): void {
  const ms = intervals[data.interval];
  const names = new Set<string>();
  for (const s of data.series) {
    if (names.has(s.coin)) throw new Error("Duplicate market: " + s.coin + ".");
    names.add(s.coin);
    s.candles.forEach((c, i) => {
      const o = Number(c.o),
        h = Number(c.h),
        l = Number(c.l),
        close = Number(c.c);
      if (
        c.s !== s.coin ||
        c.i !== data.interval ||
        c.T !== c.t + ms - 1 ||
        o <= 0 ||
        l <= 0 ||
        close <= 0 ||
        h < Math.max(o, close) ||
        l > Math.min(o, close) ||
        Number(c.v) < 0
      )
        throw new Error("Invalid candle data for " + s.coin + ".");
      const previous = s.candles[i - 1];
      if (previous && c.t !== previous.t + ms)
        throw new Error(
          "Candle gap or unordered data for " +
            s.coin +
            " at " +
            new Date(c.t).toISOString() +
            ".",
        );
    });
    s.funding.forEach((f, i) => {
      const previous = s.funding[i - 1];
      if (f.coin !== s.coin || (previous && f.time <= previous.time))
        throw new Error("Invalid funding order for " + s.coin + ".");
    });
  }
}
// #endregion storage

function escapeHtml(value: unknown): string {
  const entities = new Map([
    ["&", "&amp;"],
    ["<", "&lt;"],
    [">", "&gt;"],
    ['"', "&quot;"],
    ["'", "&#39;"],
  ]);
  return String(value).replace(/[&<>"']/g, (ch) => entities.get(ch) ?? ch);
}

function summary(r: Result) {
  return {
    coin: r.coin,
    rule: r.rule,
    window: r.rule === "buy-and-hold" ? "" : r.window,
    from: new Date(r.from).toISOString(),
    to: new Date(r.to).toISOString(),
    final: Number(r.final.toFixed(2)),
    changePercent: Number(r.changePercent.toFixed(2)),
    maxDrawdownPercent: Number(r.maxDrawdownPercent.toFixed(2)),
    funding: Number(r.funding.toFixed(2)),
    costs: Number(r.costs.toFixed(2)),
    trades: r.closedTrades,
    exposurePercent: Number(r.exposurePercent.toFixed(1)),
  };
}

// #region report
function chart(lines: Result[]): string {
  const values = lines.flatMap((l) => l.equity.map((p) => p.equity));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const paths = lines
    .map((line, index) => {
      const points = line.equity
        .map((p, i) => {
          const x = 10 + (i / Math.max(1, line.equity.length - 1)) * 880;
          const y = 240 - ((p.equity - min) / span) * 220;
          return x.toFixed(1) + "," + y.toFixed(1);
        })
        .join(" ");
      const tint = index === 0 ? "#1463c7" : "#777777";
      return (
        '<polyline fill="none" stroke="' +
        tint +
        '" stroke-width="2" points="' +
        points +
        '"/>'
      );
    })
    .join("");
  return (
    '<svg viewBox="0 0 900 260" role="img" aria-label="Simulated account value">' +
    paths +
    "</svg><p>Blue: " +
    escapeHtml(lines[0]?.rule ?? "") +
    ". Grey: buy and hold. Vertical range: " +
    min.toFixed(2) +
    " to " +
    max.toFixed(2) +
    ".</p>"
  );
}

function htmlTable(rows: ReturnType<typeof summary>[]): string {
  const first = rows[0];
  if (!first) return "";
  const keys = Object.keys(first);
  return (
    '<div class="scroll"><table><thead><tr>' +
    keys.map((k) => "<th>" + escapeHtml(k) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          Object.values(row)
            .map((v) => "<td>" + escapeHtml(v) + "</td>")
            .join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>"
  );
}

async function saveReport(
  out: string,
  data: Dataset,
  sections: { title: string; results: Result[]; charts?: Result[][] }[],
  settings: Settings,
): Promise<void> {
  await mkdir(out, { recursive: true });
  const results = sections.flatMap((s) => s.results);
  const body = sections
    .map(
      (s) =>
        "<section><h2>" +
        escapeHtml(s.title) +
        "</h2>" +
        (s.charts ?? [])
          .map(
            (lines) =>
              "<h3>" +
              escapeHtml(lines[0]?.coin ?? "") +
              "</h3>" +
              chart(lines),
          )
          .join("") +
        htmlTable(s.results.map(summary)) +
        "</section>",
    )
    .join("");
  const html =
    '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>Hyperliquid backtest</title><style>body{font:16px system-ui;margin:24px;color:#222}svg{width:100%;max-width:1000px;border:1px solid #ddd}.scroll{overflow:auto}table{border-collapse:collapse}th,td{border:1px solid #ddd;padding:6px;text-align:right;white-space:nowrap}</style>" +
    "<h1>Hyperliquid backtest</h1><p>" +
    escapeHtml(data.network + ", " + data.interval + " candles") +
    "</p>" +
    body +
    "</html>";

  // Export trades only for the runs shown as charts, so comparison tables do
  // not mix simulated trades from every parameter combination.
  const charted = sections.flatMap((s) => s.charts ?? []).flat();
  const header = [
    "coin",
    "rule",
    "window",
    "side",
    "entryTime",
    "exitTime",
    "entryPrice",
    "exitPrice",
    "size",
    "funding",
    "costs",
    "pnl",
    "reason",
  ];
  const cell = (v: string | number) =>
    '"' + String(v).replaceAll('"', '""') + '"';
  const rows = charted.flatMap((r) =>
    r.trades.map((t) =>
      [
        t.coin,
        r.rule,
        r.window,
        t.side,
        new Date(t.entryTime).toISOString(),
        new Date(t.exitTime).toISOString(),
        t.entryPrice,
        t.exitPrice,
        t.size,
        t.funding,
        t.costs,
        t.pnl,
        t.reason,
      ]
        .map(cell)
        .join(","),
    ),
  );
  await writeFile(join(out, "report.html"), html);
  await writeFile(
    join(out, "trades.csv"),
    [header.join(","), ...rows].join("\n") + "\n",
  );
  await writeFile(
    join(out, "summary.json"),
    JSON.stringify(
      {
        network: data.network,
        interval: data.interval,
        fundingIncluded: data.fundingIncluded,
        settings,
        sections: sections.map((s) => ({
          title: s.title,
          results: s.results.map(summary),
        })),
      },
      null,
      2,
    ) + "\n",
  );
  console.log("Saved " + results.length + " results to " + out + "/");
}
// #endregion report

function numberOption(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = numeric(value, "--" + name);
  if (n < min || n > max || (integer && !Number.isInteger(n)))
    throw new Error(
      "--" +
        name +
        " must be between " +
        min +
        " and " +
        max +
        (integer ? " and an integer." : "."),
    );
  return n;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      coins: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      rule: { type: "string" },
      window: { type: "string" },
      windows: { type: "string" },
      direction: { type: "string" },
      capital: { type: "string" },
      allocation: { type: "string" },
      "cost-bps": { type: "string" },
      "slippage-bps": { type: "string" },
      stop: { type: "string" },
      target: { type: "string" },
      train: { type: "string" },
      input: { type: "string" },
      save: { type: "string" },
      out: { type: "string" },
      testnet: { type: "boolean" },
      "no-funding": { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "run";
  if (
    positionals.length > 1 ||
    !["run", "compare", "evaluate"].includes(command)
  )
    throw new Error("Use run, compare or evaluate.");

  let data: Dataset;
  if (values.input) {
    for (const key of [
      "coins",
      "interval",
      "count",
      "testnet",
      "no-funding",
      "save",
    ] as const) {
      if (values[key] !== undefined)
        throw new Error("--" + key + " cannot be combined with --input.");
    }
    const parsed: unknown = JSON.parse(await readFile(values.input, "utf8"));
    data = parseDataset(parsed);
  } else {
    const coins = (values.coins ?? "BTC")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    if (coins.length < 1 || coins.length > 5)
      throw new Error("Choose between one and five markets.");
    const interval = values.interval ?? "1h";
    if (!isInterval(interval))
      throw new Error(
        "Supported intervals: " + Object.keys(intervals).join(", ") + ".",
      );
    const count = numberOption(values.count ?? "720", "count", 30, 4900, true);
    data = await downloadDataset(
      coins,
      interval,
      count,
      values.testnet ?? false,
      !(values["no-funding"] ?? false),
    );
  }
  validateDataset(data);
  if (values.save) {
    await writeFile(values.save, JSON.stringify(data) + "\n", { flag: "wx" });
    console.log("Saved dataset to " + values.save);
  }

  const rule = values.rule ?? (command === "run" ? "trend" : "all");
  if (rule !== "all" && !isRule(rule))
    throw new Error("--rule must be trend, breakout, rsi or all.");
  if (command === "run" && rule === "all")
    throw new Error("Use compare to run all rules.");
  const direction = values.direction ?? "both";
  if (direction !== "both" && direction !== "long" && direction !== "short")
    throw new Error("--direction must be both, long or short.");
  if (direction === "short" && data.series.some((s) => s.spot))
    throw new Error("Spot markets do not support short positions.");

  const capital = numberOption(values.capital ?? "10000", "capital", 1, 1e9);
  const window = numberOption(values.window ?? "20", "window", 4, 500, true);
  const windows =
    command === "run"
      ? [window]
      : [
          ...new Set(
            (values.windows ?? "10,20,40")
              .split(",")
              .map((w) => numberOption(w, "windows", 4, 500, true)),
          ),
        ];
  if (windows.length > 10) throw new Error("Use at most ten windows.");
  if (command === "run" && values.windows !== undefined)
    throw new Error(
      "Use --window with run, or --windows with compare and evaluate.",
    );
  if (command !== "run" && values.window !== undefined)
    throw new Error("Use --windows with compare and evaluate.");

  const settings: Settings = {
    rule: rule === "all" ? "trend" : rule,
    window,
    direction,
    capital: capital / data.series.length,
    allocation:
      numberOption(values.allocation ?? "100", "allocation", 1, 100) / 100,
    costBps: numberOption(values["cost-bps"] ?? "5", "cost-bps", 0, 500),
    slippageBps: numberOption(
      values["slippage-bps"] ?? "2",
      "slippage-bps",
      0,
      500,
    ),
    stop: numberOption(values.stop ?? "0", "stop", 0, 99) / 100,
    target: numberOption(values.target ?? "0", "target", 0, 1000) / 100,
  };
  const choices = candidates(rule === "all" ? "all" : settings.rule, windows);
  const sections: { title: string; results: Result[]; charts?: Result[][] }[] =
    [];

  if (command === "evaluate") {
    const train = numberOption(values.train ?? "70", "train", 20, 80) / 100;
    const training: Result[] = [];
    const testing: Result[] = [];
    const charts: Result[][] = [];
    for (const s of data.series) {
      const e = evaluate(s, settings, choices, train);
      training.push(...e.training);
      testing.push(e.test, e.hold);
      charts.push([e.test, e.hold]);
    }
    sections.push(
      { title: "Earlier candles used to select settings", results: training },
      {
        title: "Later candles used to evaluate selected settings",
        results: testing,
        charts,
      },
    );
  } else {
    if (values.train !== undefined)
      throw new Error("--train requires evaluate.");
    const results: Result[] = [];
    const charts: Result[][] = [];
    const warmup = Math.max(...windows) + 1;
    for (const s of data.series) {
      const range = { start: warmup, end: s.candles.length };
      const runs = choices.map((choice) =>
        simulate(s, { ...settings, ...choice }, range),
      );
      const hold = benchmark(s, settings, range);
      results.push(...runs, hold);
      // The report charts the first requested rule. All runs remain in the table.
      if (runs[0]) charts.push([runs[0], hold]);
    }
    sections.push({ title: "Backtest results", results, charts });
    if (command === "run" && charts.length > 1) {
      const combined = combine(charts);
      if (combined) console.log("Combined results", combined);
      else
        console.log(
          "Combined results omitted because the markets have different candle timestamps.",
        );
    }
  }

  for (const s of sections) {
    console.log(s.title);
    console.table(s.results.map(summary));
  }
  if (values.out) await saveReport(values.out, data, sections, settings);
}

export function combine(charts: Result[][]) {
  const first = charts[0]?.[0];
  if (!first) return undefined;
  for (const pair of charts) {
    for (const r of pair) {
      if (
        r.equity.length !== first.equity.length ||
        r.equity.some((p, i) => p.time !== first.equity[i]?.time)
      )
        return undefined;
    }
  }
  return [0, 1].map((index) => {
    const rows = charts.flatMap((pair) => (pair[index] ? [pair[index]] : []));
    const initial = rows.reduce((sum, r) => sum + r.initial, 0);
    const final = rows.reduce((sum, r) => sum + r.final, 0);
    let peak = initial;
    let drawdown = 0;
    for (let i = 0; i < first.equity.length; i++) {
      const value = rows.reduce(
        (sum, r) => sum + (r.equity[i]?.equity ?? 0),
        0,
      );
      peak = Math.max(peak, value);
      drawdown = Math.max(drawdown, (peak - value) / peak);
    }
    return {
      rule: rows[0]?.rule,
      initial: Number(initial.toFixed(2)),
      final: Number(final.toFixed(2)),
      changePercent: Number(((final / initial - 1) * 100).toFixed(2)),
      maxDrawdownPercent: Number((drawdown * 100).toFixed(2)),
    };
  });
}

if (
  /^hyperliquid-backtest\.(ts|mts|js|mjs)$/.test(
    basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
