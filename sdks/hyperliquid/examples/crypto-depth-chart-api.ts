import {
  access,
  appendFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type SpotOrderBookParams } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient, type GetSpotOrderBookReq } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient, type SpotGetDepthReq } from "@siebly/htx-api";

export const EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
export type Exchange = (typeof EXCHANGES)[number];

interface Market {
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
}
export interface Level {
  price: number;
  size: number;
}
export interface Book extends Market {
  bids: Level[];
  asks: Level[];
  spreadPercent: number;
}
type RawBook = Omit<Book, "exchange" | "spreadPercent"> & {
  time?: string | number;
};
const clients = {
  hyperliquid: new HyperliquidClient(),
  binance: new BinanceClient({ parseExceptions: false }),
  bybit: new BybitClient({ throwExceptions: true }),
  okx: new OkxClient(),
  bitget: new BitgetClient(),
  kucoin: new KucoinClient(),
  gateio: new GateClient(),
  coinbase: new CoinbaseClient(),
  kraken: new KrakenClient(),
  htx: new HtxClient(),
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === "" ||
    size === "" ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error("The exchange returned an invalid order book level");
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error("No order book returned by " + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: "USDT", market: "spot" } as const;
  switch (exchange) {
    case "hyperliquid": {
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await clients.hyperliquid.getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: "USDC",
        market:
          book.coin.startsWith("@") || book.coin.includes("/")
            ? "spot"
            : "perpetual",
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await clients.binance.getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "bybit": {
      const symbol = asset + "USDT";
      const params: GetOrderbookParamsV5 = {
        category: "spot",
        symbol,
        limit: depth,
      };
      const res = await clients.bybit.getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case "okx": {
      const symbol = asset + "-USDT";
      const [book] = await clients.okx.getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case "bitget": {
      const symbol = asset + "USDT";
      const res = await clients.bitget.getSpotOrderBookDepth({
        symbol,
        type: "step0",
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "kucoin": {
      const symbol = asset + "-USDT";
      const res = await clients.kucoin.getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "gateio": {
      const symbol = asset + "_USDT";
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await clients.gateio.getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "coinbase": {
      const symbol = asset + "-USD";
      const { pricebook } = await clients.coinbase.getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: "USD",
        market: "spot",
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case "kraken": {
      const pair = (asset === "BTC" ? "XBT" : asset) + "USD";
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await clients.kraken.getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: "USD",
        market: "spot",
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "htx": {
      const symbol = asset.toLowerCase() + "usdt";
      const params: SpotGetDepthReq = {
        symbol,
        type: "step0",
        depth: 30,
      };
      const res = await clients.htx.getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

export const NAMES: Record<Exchange, string> = {
  hyperliquid: "Hyperliquid",
  binance: "Binance",
  bybit: "Bybit",
  okx: "OKX",
  bitget: "Bitget",
  kucoin: "KuCoin",
  gateio: "Gate.io",
  coinbase: "Coinbase",
  kraken: "Kraken",
  htx: "HTX",
};

const COLOURS = [
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#4d7c0f",
  "#dc2626",
  "#0f766e",
  "#9333ea",
  "#475569",
];

type Unit = "base" | "quote";

export interface DepthPoint {
  price: number;
  size: number;
  distancePercent: number;
  cumulativeSize: number;
  cumulativeValue: number;
}

export interface DepthChart {
  exchange: Exchange;
  symbol: string;
  quote: Market["quote"];
  market: Market["market"];
  receivedAt: string;
  mid: number;
  spreadPercent: number;
  bids: DepthPoint[];
  asks: DepthPoint[];
  bidSize: number;
  askSize: number;
  bidValue: number;
  askValue: number;
  imbalance: number | null;
  bidsCoverRange: boolean;
  asksCoverRange: boolean;
}

export interface Snapshot {
  asset: string;
  range: number;
  createdAt: string;
  charts: DepthChart[];
  failures: { exchange: Exchange; error: string }[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Request timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// #region cumulative
function sortedSide(levels: readonly Level[], side: "bid" | "ask"): Level[] {
  const merged = new Map<number, number>();
  for (const entry of levels) {
    if (entry.size > 0) {
      merged.set(entry.price, (merged.get(entry.price) ?? 0) + entry.size);
    }
  }
  return [...merged]
    .map(([price, size]) => ({ price, size }))
    .sort((a, b) => (side === "bid" ? b.price - a.price : a.price - b.price));
}

export function calculateDepth(
  exchange: Exchange,
  book: RawBook,
  range: number,
): DepthChart {
  const bids = sortedSide(book.bids, "bid");
  const asks = sortedSide(book.asks, "ask");
  const bestBid = bids[0];
  const bestAsk = asks[0];
  if (!bestBid || !bestAsk) {
    throw new Error("The order book has an empty side.");
  }
  if (bestBid.price > bestAsk.price) {
    throw new Error("The order book is crossed.");
  }
  const mid = (bestBid.price + bestAsk.price) / 2;
  const accumulate = (levels: Level[]): DepthPoint[] => {
    let cumulativeSize = 0;
    let cumulativeValue = 0;
    const result: DepthPoint[] = [];
    for (const entry of levels) {
      const distancePercent = ((entry.price - mid) / mid) * 100;
      if (Math.abs(distancePercent) > range) continue;
      cumulativeSize += entry.size;
      cumulativeValue += entry.size * entry.price;
      result.push({
        ...entry,
        distancePercent,
        cumulativeSize,
        cumulativeValue,
      });
    }
    return result;
  };
  const bidPoints = accumulate(bids);
  const askPoints = accumulate(asks);
  const bidSize = bidPoints.at(-1)?.cumulativeSize ?? 0;
  const askSize = askPoints.at(-1)?.cumulativeSize ?? 0;
  const lastBid = bids.at(-1)!;
  const lastAsk = asks.at(-1)!;
  return {
    exchange,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    receivedAt: new Date().toISOString(),
    mid,
    spreadPercent: ((bestAsk.price - bestBid.price) / mid) * 100,
    bids: bidPoints,
    asks: askPoints,
    bidSize,
    askSize,
    bidValue: bidPoints.at(-1)?.cumulativeValue ?? 0,
    askValue: askPoints.at(-1)?.cumulativeValue ?? 0,
    imbalance:
      bidSize + askSize > 0 ? (bidSize - askSize) / (bidSize + askSize) : null,
    bidsCoverRange: ((mid - lastBid.price) / mid) * 100 >= range,
    asksCoverRange: ((lastAsk.price - mid) / mid) * 100 >= range,
  };
}
// #endregion cumulative

export interface DepthOptions {
  asset: string;
  exchanges: readonly Exchange[];
  range: number;
}

function validateOptions(options: DepthOptions): void {
  if (!/^(?:[A-Z0-9]{1,20}|k[A-Z0-9]{1,19})$/.test(options.asset)) {
    throw new Error("Enter an asset such as BTC or ETH.");
  }
  if (
    !Number.isFinite(options.range) ||
    options.range <= 0 ||
    options.range > 50
  ) {
    throw new Error("--range must be greater than 0 and no more than 50.");
  }
  if (options.exchanges.length === 0) {
    throw new Error("Choose at least one exchange.");
  }
}

export async function fetchDepth(options: DepthOptions): Promise<Snapshot> {
  validateOptions(options);
  const snapshot: Snapshot = {
    asset: options.asset,
    range: options.range,
    createdAt: new Date().toISOString(),
    charts: [],
    failures: [],
  };
  await Promise.all(
    options.exchanges.map(async (exchange) => {
      try {
        const book = await withTimeout(
          requestBook(exchange, options.asset, 100),
          15_000,
        );
        snapshot.charts.push(calculateDepth(exchange, book, options.range));
      } catch (error) {
        snapshot.failures.push({ exchange, error: errorText(error) });
      }
    }),
  );
  const order = (exchange: Exchange) => options.exchanges.indexOf(exchange);
  snapshot.charts.sort((a, b) => order(a.exchange) - order(b.exchange));
  snapshot.failures.sort((a, b) => order(a.exchange) - order(b.exchange));
  return snapshot;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function compact(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function coordinate(value: number): string {
  return value.toFixed(2);
}

function amount(point: DepthPoint, unit: Unit): number {
  return unit === "base" ? point.cumulativeSize : point.cumulativeValue;
}

interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

function text(
  x: number,
  y: number,
  content: string,
  size = 12,
  anchor = "start",
  fill = "#334155",
): string {
  return (
    '<text x="' +
    coordinate(x) +
    '" y="' +
    coordinate(y) +
    '" font-size="' +
    size +
    '" text-anchor="' +
    anchor +
    '" fill="' +
    fill +
    '">' +
    escapeXml(content) +
    "</text>"
  );
}

// #region chart
function maximum(chart: DepthChart, unit: Unit): number {
  return Math.max(
    0,
    ...[chart.bids.at(-1), chart.asks.at(-1)].map((point) =>
      point ? amount(point, unit) : 0,
    ),
  );
}

function axes(frame: Frame, range: number, max: number, mid?: number): string {
  const parts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const fraction = i / 4;
    const y = frame.y + frame.height * (1 - fraction);
    const x = frame.x + frame.width * fraction;
    const distance = -range + 2 * range * fraction;
    parts.push(
      '<path d="M' +
        coordinate(frame.x) +
        " " +
        coordinate(y) +
        "H" +
        coordinate(frame.x + frame.width) +
        '" stroke="#e2e8f0" fill="none"/>',
    );
    parts.push(text(frame.x - 6, y + 4, compact(max * fraction), 11, "end"));
    const label =
      mid === undefined
        ? Number(distance.toFixed(3)) + "%"
        : String(Number((mid * (1 + distance / 100)).toPrecision(7)));
    parts.push(text(x, frame.y + frame.height + 18, label, 11, "middle"));
  }
  return parts.join("");
}

interface SeriesStyle {
  frame: Frame;
  range: number;
  max: number;
  unit: Unit;
  colour: string;
  overlay: boolean;
}

function series(
  chart: DepthChart,
  side: "bid" | "ask",
  style: SeriesStyle,
): string {
  const { frame, range, max, unit, colour, overlay } = style;
  const points = side === "bid" ? chart.bids : chart.asks;
  const covered = side === "bid" ? chart.bidsCoverRange : chart.asksCoverRange;
  const bottom = frame.y + frame.height;
  const x = (distance: number) =>
    frame.x + ((distance + range) / (2 * range)) * frame.width;
  const y = (value: number) => bottom - (value / max) * frame.height;
  let path = "M" + coordinate(x(0)) + " " + coordinate(bottom);
  let end = 0;
  let cumulative = 0;
  for (const point of points) {
    end = point.distancePercent;
    cumulative = amount(point, unit);
    path += "H" + coordinate(x(end)) + "V" + coordinate(y(cumulative));
  }
  if (covered) {
    end = side === "bid" ? -range : range;
    path += "H" + coordinate(x(end));
  }
  const area = path + "V" + coordinate(bottom) + "H" + coordinate(x(0)) + "Z";
  return (
    (overlay
      ? ""
      : '<path d="' + area + '" fill="' + colour + '" fill-opacity="0.2"/>') +
    '<path d="' +
    path +
    '" fill="none" stroke="' +
    colour +
    '" stroke-width="1.8"' +
    (overlay && side === "ask" ? ' stroke-dasharray="5 3"' : "") +
    "><title>" +
    escapeXml(NAMES[chart.exchange] + " " + side) +
    "</title></path>"
  );
}

function curve(
  chart: DepthChart,
  frame: Frame,
  range: number,
  max: number,
  unit: Unit,
): string {
  return (
    series(chart, "bid", {
      frame,
      range,
      max,
      unit,
      colour: "#15803d",
      overlay: false,
    }) +
    series(chart, "ask", {
      frame,
      range,
      max,
      unit,
      colour: "#dc2626",
      overlay: false,
    })
  );
}

function overlay(chart: DepthChart, frame: Frame, range: number, max: number) {
  const colour = COLOURS[EXCHANGES.indexOf(chart.exchange)] ?? "#2563eb";
  return (["bid", "ask"] as const)
    .map((side) =>
      series(chart, side, {
        frame,
        range,
        max,
        unit: "base",
        colour,
        overlay: true,
      }),
    )
    .join("");
}

function panel(
  chart: DepthChart,
  left: number,
  top: number,
  range: number,
  unit: Unit,
): string {
  const frame = { x: left + 72, y: top + 62, width: 458, height: 220 };
  const max = maximum(chart, unit) * 1.05 || 1;
  const unitName = unit === "quote" ? chart.quote : "base asset";
  const coverage = [
    chart.bidsCoverRange ? "" : "bids",
    chart.asksCoverRange ? "" : "asks",
  ].filter(Boolean);
  return (
    '<rect x="' +
    left +
    '" y="' +
    top +
    '" width="560" height="340" rx="8" fill="#ffffff" stroke="#cbd5e1"/>' +
    text(
      left + 16,
      top + 25,
      NAMES[chart.exchange] + " " + chart.symbol + " (" + chart.market + ")",
      17,
      "start",
      "#0f172a",
    ) +
    text(
      left + 16,
      top + 45,
      "Cumulative " +
        unitName +
        " | Spread " +
        chart.spreadPercent.toFixed(4) +
        "% | Mid " +
        Number(chart.mid.toPrecision(8)) +
        " " +
        chart.quote,
      12,
    ) +
    axes(frame, range, max, chart.mid) +
    curve(chart, frame, range, max, unit) +
    text(left + 16, top + 326, "Bids", 12, "start", "#15803d") +
    text(left + 60, top + 326, "Asks", 12, "start", "#dc2626") +
    text(
      left + 120,
      top + 326,
      coverage.length
        ? "Returned " +
            coverage.join(" and ") +
            " end before the selected range"
        : "Returned levels cover the selected range",
      12,
    )
  );
}
// #endregion chart

function svg(width: number, height: number, title: string, body: string) {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" role="img" aria-label="' +
    escapeXml(title) +
    '" font-family="Arial, sans-serif"><title>' +
    escapeXml(title) +
    '</title><rect width="100%" height="100%" fill="#f8fafc"/>' +
    body +
    "</svg>"
  );
}

export function renderDepthChart(
  snapshot: Snapshot,
  unit: Unit = "base",
): string {
  const columns = snapshot.charts.length === 1 ? 1 : 2;
  const width = columns === 1 ? 880 : 1150;
  const overlayHeight = 420;
  const rows = Math.ceil(snapshot.charts.length / columns);
  const height =
    overlayHeight + rows * 352 + 30 + snapshot.failures.length * 20;
  const title =
    snapshot.asset + " crypto market depth chart | " + snapshot.createdAt;
  let body = text(20, 30, title, 22, "start", "#0f172a");
  const frame = { x: 90, y: 76, width: width - 140, height: 245 };
  const max =
    Math.max(0, ...snapshot.charts.map((chart) => maximum(chart, "base"))) *
      1.05 || 1;
  body += text(
    20,
    56,
    "Comparison: cumulative " +
      snapshot.asset +
      " by percentage distance from each midpoint. Solid lines: bids. Dashed lines: asks.",
    13,
  );
  body += axes(frame, snapshot.range, max);
  for (const chart of snapshot.charts) {
    body += overlay(chart, frame, snapshot.range, max);
  }
  snapshot.charts.forEach((chart, index) => {
    const column = index % 5;
    const row = Math.floor(index / 5);
    body += text(
      24 + column * ((width - 40) / 5),
      370 + row * 24,
      NAMES[chart.exchange],
      14,
      "start",
      COLOURS[EXCHANGES.indexOf(chart.exchange)],
    );
    body += panel(
      chart,
      columns === 1 ? 160 : 10 + (index % 2) * 570,
      overlayHeight + Math.floor(index / columns) * 352,
      snapshot.range,
      unit,
    );
  });
  snapshot.failures.forEach((failure, index) => {
    body += text(
      20,
      overlayHeight + rows * 352 + 20 + index * 20,
      NAMES[failure.exchange] +
        ": no data (" +
        failure.error.slice(0, 100) +
        ")",
      12,
      "start",
      "#b91c1c",
    );
  });
  return svg(width, height, title, body);
}

// #region heatmap
export function renderLiquidityHeatmap(history: readonly Snapshot[]): string {
  const latest = history.at(-1);
  if (!latest || history.length === 0) {
    throw new Error("No snapshots available for the heatmap.");
  }
  const exchanges = EXCHANGES.filter((exchange) =>
    history.some((snapshot) =>
      snapshot.charts.some((chart) => chart.exchange === exchange),
    ),
  );
  const buckets = 40;
  const left = 100;
  const right = 30;
  const width = 1150;
  const plotWidth = width - left - right;
  const panelHeight = 190;
  const topSpace = 85;
  const height = topSpace + exchanges.length * (panelHeight + 65);
  const rowHeight = panelHeight / history.length;
  // Normalise each snapshot by its own midpoint so price changes between
  // exchanges do not shift the price bands.
  const panels = exchanges.map((exchange) => {
    const rows = history.map((snapshot) => {
      const cells = Array<number>(buckets).fill(0);
      const chart = snapshot.charts.find(
        (entry) => entry.exchange === exchange,
      );
      if (chart) {
        for (const point of [...chart.bids, ...chart.asks]) {
          const position =
            ((point.distancePercent + latest.range) / (2 * latest.range)) *
            buckets;
          const index = Math.min(
            buckets - 1,
            Math.max(0, Math.floor(position)),
          );
          cells[index] = (cells[index] ?? 0) + point.size;
        }
      }
      return {
        cells,
        available: chart !== undefined,
        midpoint: chart ? buckets / 2 : 0,
      };
    });
    return { exchange, rows };
  });
  const max = Math.max(
    0,
    ...panels.flatMap((p) => p.rows.flatMap((r) => r.cells)),
  );
  let body = text(
    20,
    30,
    latest.asset + " liquidity heatmap | " + history.length + " snapshots",
    22,
    "start",
    "#0f172a",
  );
  body += text(
    20,
    55,
    "Green: bids. Red: asks. Darker cells contain more " +
      latest.asset +
      ". Grey rows: no data. Newest snapshot at the bottom of each panel.",
    13,
  );
  panels.forEach((p, index) => {
    const top = topSpace + index * (panelHeight + 65);
    body += text(left, top - 7, NAMES[p.exchange], 15, "start", "#0f172a");
    p.rows.forEach((row, rowIndex) => {
      const y = top + rowIndex * rowHeight;
      if (!row.available) {
        body +=
          '<rect x="' +
          left +
          '" y="' +
          coordinate(y) +
          '" width="' +
          plotWidth +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="#cbd5e1"/>';
        return;
      }
      row.cells.forEach((value, column) => {
        const intensity = max > 0 ? Math.sqrt(value / max) : 0;
        const colour = column < row.midpoint ? "21,128,61" : "220,38,38";
        const description =
          NAMES[p.exchange] +
          " " +
          (history[rowIndex]?.createdAt ?? "") +
          ": " +
          Number(value.toPrecision(6)) +
          " " +
          latest.asset;
        body +=
          '<rect x="' +
          coordinate(left + (column * plotWidth) / buckets) +
          '" y="' +
          coordinate(y) +
          '" width="' +
          coordinate(plotWidth / buckets) +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="#ffffff"/>' +
          '<rect x="' +
          coordinate(left + (column * plotWidth) / buckets) +
          '" y="' +
          coordinate(y) +
          '" width="' +
          coordinate(plotWidth / buckets) +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="rgb(' +
          colour +
          ')" fill-opacity="' +
          intensity.toFixed(3) +
          '"><title>' +
          escapeXml(description) +
          "</title></rect>";
      });
    });
    body += text(left - 8, top + 10, "Oldest", 11, "end");
    body += text(left - 8, top + panelHeight, "Newest", 11, "end");
    for (const distance of [-latest.range, 0, latest.range]) {
      body += text(
        left + ((distance + latest.range) / (2 * latest.range)) * plotWidth,
        top + panelHeight + 18,
        Number(distance.toFixed(3)) + "%",
        11,
        "middle",
      );
    }
  });
  return svg(width, height, latest.asset + " liquidity heatmap", body);
}
// #endregion heatmap

export function depthCsv(snapshot: Snapshot): string {
  const rows: (string | number)[][] = [
    [
      "exchange",
      "symbol",
      "market",
      "quote",
      "received_at",
      "side",
      "price",
      "size",
      "distance_percent",
      "cumulative_size",
      "cumulative_value",
    ],
  ];
  for (const chart of snapshot.charts) {
    for (const side of ["bid", "ask"] as const) {
      for (const point of side === "bid" ? chart.bids : chart.asks) {
        rows.push([
          chart.exchange,
          chart.symbol,
          chart.market,
          chart.quote,
          chart.receivedAt,
          side,
          point.price,
          point.size,
          point.distancePercent,
          point.cumulativeSize,
          point.cumulativeValue,
        ]);
      }
    }
  }
  return (
    rows
      .map((row) =>
        row
          .map((value) => '"' + String(value).replaceAll('"', '""') + '"')
          .join(","),
      )
      .join("\n") + "\n"
  );
}

function html(content: string, refreshSeconds?: number): string {
  const refresh = refreshSeconds
    ? '<meta http-equiv="refresh" content="' + refreshSeconds + '">'
    : "";
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    refresh +
    "<title>Crypto market depth</title><style>" +
    "body{margin:16px;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a}" +
    "svg{width:100%;height:auto}nav{margin-bottom:16px}a{margin-right:16px}" +
    "</style></head><body>" +
    content +
    "</body></html>"
  );
}

function parseExchangeList(input: string): Exchange[] {
  if (input === "all") return [...EXCHANGES];
  return [
    ...new Set(
      input.split(",").map((item) => {
        const found = EXCHANGES.find(
          (exchange) => exchange === item.trim().toLowerCase(),
        );
        if (!found) throw new Error("Unknown exchange: " + item);
        return found;
      }),
    ),
  ];
}

function numberOption(
  name: string,
  input: string | undefined,
  fallback: number,
  min: number,
  max: number,
  integer = false,
): number {
  const value = input === undefined ? fallback : Number(input);
  if (
    input?.trim() === "" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  ) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (integer ? "an integer " : "") +
        "from " +
        min +
        " to " +
        max +
        ".",
    );
  }
  return value;
}

async function readHistory(file: string): Promise<Snapshot[]> {
  const content = await readFile(file, "utf8");
  const lines = content.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new Error("The recording is empty.");
  const history: Snapshot[] = lines.map((line, index) => {
    try {
      const value = JSON.parse(line) as Snapshot;
      if (
        typeof value.asset !== "string" ||
        !Number.isFinite(value.range) ||
        value.range <= 0 ||
        typeof value.createdAt !== "string" ||
        !Array.isArray(value.charts) ||
        !Array.isArray(value.failures)
      ) {
        throw new Error("Invalid snapshot");
      }
      for (const chart of value.charts) {
        if (
          !EXCHANGES.includes(chart.exchange) ||
          !Array.isArray(chart.bids) ||
          !Array.isArray(chart.asks) ||
          !Number.isFinite(chart.mid)
        ) {
          throw new Error("Invalid order book");
        }
        for (const point of [...chart.bids, ...chart.asks]) {
          if (
            !Number.isFinite(point.price) ||
            !Number.isFinite(point.size) ||
            !Number.isFinite(point.distancePercent) ||
            !Number.isFinite(point.cumulativeSize) ||
            !Number.isFinite(point.cumulativeValue)
          ) {
            throw new Error("Invalid depth level");
          }
        }
      }
      for (const failure of value.failures) {
        if (
          !EXCHANGES.includes(failure.exchange) ||
          typeof failure.error !== "string"
        ) {
          throw new Error("Invalid failure record");
        }
      }
      return value;
    } catch (error) {
      throw new Error(
        "Invalid recording at line " + (index + 1) + ": " + errorText(error),
      );
    }
  });
  const first = history[0]!;
  if (
    history.some(
      (snapshot) =>
        snapshot.asset !== first.asset || snapshot.range !== first.range,
    )
  ) {
    throw new Error("The recording mixes different assets or price ranges.");
  }
  return history;
}

function printSummary(snapshot: Snapshot): void {
  console.table(
    snapshot.charts.map((chart) => ({
      exchange: chart.exchange,
      symbol: chart.symbol,
      mid: chart.mid,
      spreadPercent: Number(chart.spreadPercent.toFixed(5)),
      bidLevels: chart.bids.length,
      askLevels: chart.asks.length,
      bidSize: Number(chart.bidSize.toFixed(5)),
      askSize: Number(chart.askSize.toFixed(5)),
      imbalance:
        chart.imbalance === null ? null : Number(chart.imbalance.toFixed(3)),
      fullRange: chart.bidsCoverRange && chart.asksCoverRange,
    })),
  );
  for (const failure of snapshot.failures) {
    console.error(NAMES[failure.exchange] + ": " + failure.error);
  }
}

async function exportSnapshot(
  file: string,
  snapshot: Snapshot,
  history: readonly Snapshot[],
  unit: Unit,
  heatmap: boolean,
): Promise<void> {
  const extension = extname(file).toLowerCase();
  const image =
    heatmap && history.length > 0
      ? renderLiquidityHeatmap(history)
      : renderDepthChart(snapshot, unit);
  let content: string;
  switch (extension) {
    case ".svg":
      content = image;
      break;
    case ".html":
      content = html(
        renderDepthChart(snapshot, unit) +
          (history.length > 1 ? renderLiquidityHeatmap(history) : ""),
      );
      break;
    case ".csv":
      content = depthCsv(snapshot);
      break;
    case ".json":
      content = JSON.stringify(snapshot, null, 2) + "\n";
      break;
    default:
      throw new Error("--out must end in .svg, .html, .csv or .json.");
  }
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content, { flag: "wx" });
  console.error("Wrote " + file);
}

async function prepareNewFile(file: string): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, "", { flag: "wx" });
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string" },
      exchanges: { type: "string" },
      range: { type: "string" },
      unit: { type: "string" },
      out: { type: "string" },
      input: { type: "string" },
      heatmap: { type: "string" },
      samples: { type: "string" },
      interval: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: crypto-depth-chart-api.mts [show|record|replay|serve] " +
        "[--asset BTC] [--exchanges all] [--range 0.1] [--unit base|quote] " +
        "[--out depth.svg] [--heatmap liquidity.svg] [--samples 10] " +
        "[--interval 5] [--input depth.jsonl] [--port 3000]",
    );
    return;
  }
  const command = positionals[0] ?? "show";
  if (
    positionals.length > 1 ||
    !["show", "record", "replay", "serve"].includes(command)
  ) {
    throw new Error(
      "Choose show, record, replay or serve. Use --help for options.",
    );
  }
  const unit = values.unit ?? "base";
  if (unit !== "base" && unit !== "quote") {
    throw new Error("--unit must be base or quote.");
  }
  const historyLimit = 60;
  if (command === "replay") {
    if (!values.input) throw new Error("Replay requires --input depth.jsonl.");
    if (
      values.asset !== undefined ||
      values.exchanges !== undefined ||
      values.range !== undefined
    ) {
      throw new Error(
        "Replay uses the asset, exchanges and range in the recording.",
      );
    }
    const history = await readHistory(values.input);
    const latest = history.at(-1)!;
    printSummary(latest);
    if (values.out) {
      await exportSnapshot(
        values.out,
        latest,
        history.slice(-historyLimit),
        unit,
        false,
      );
    }
    if (values.heatmap) {
      await exportSnapshot(
        values.heatmap,
        latest,
        history.slice(-historyLimit),
        unit,
        true,
      );
    }
    return;
  }
  if (values.input) throw new Error("--input is only used by replay.");
  const inputAsset = values.asset ?? "BTC";
  const options: DepthOptions = {
    asset: /^k[A-Z0-9]+$/.test(inputAsset)
      ? inputAsset
      : inputAsset.toUpperCase(),
    exchanges: parseExchangeList(values.exchanges ?? "all"),
    range: Number(values.range ?? "0.1"),
  };
  validateOptions(options);
  if (values.range?.trim() === "") throw new Error("--range cannot be empty.");
  const interval = numberOption("interval", values.interval, 5, 3, 3600);
  const samples = numberOption("samples", values.samples, 10, 1, 1000, true);
  const port = numberOption("port", values.port, 3000, 0, 65535, true);

  const outputs = [values.out, values.heatmap].filter(
    (file): file is string => file !== undefined,
  );
  if (outputs.length === 2 && resolve(outputs[0]!) === resolve(outputs[1]!)) {
    throw new Error("--out and --heatmap must use different files.");
  }
  if (command === "serve" && outputs.length) {
    throw new Error("The serve command does not use --out or --heatmap.");
  }
  for (const file of outputs) {
    try {
      await access(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error("File already exists: " + file);
  }
  if (values.heatmap && !/\.svg$/i.test(values.heatmap)) {
    throw new Error("--heatmap must end in .svg.");
  }
  if (command === "record") {
    if (!values.out || !/\.jsonl$/i.test(values.out)) {
      throw new Error("Record requires --out with a .jsonl file name.");
    }
  } else if (values.out && !/\.(svg|html|csv|json)$/i.test(values.out)) {
    throw new Error("--out must end in .svg, .html, .csv or .json.");
  }
  if (command === "show" && values.heatmap) {
    throw new Error("Use record or replay to create a liquidity heatmap.");
  }

  if (command === "show") {
    const snapshot = await fetchDepth(options);
    printSummary(snapshot);
    if (snapshot.charts.length) {
      if (values.out) {
        await exportSnapshot(values.out, snapshot, [], unit, false);
      }
    }
    if (snapshot.failures.length) process.exitCode = 1;
    return;
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const wait = async () => {
    try {
      await delay(interval * 1000, undefined, { signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  };
  const history: Snapshot[] = [];
  let latest: Snapshot | undefined;
  let server: Server | undefined;
  try {
    if (command === "record") {
      const file = values.out!;
      await prepareNewFile(file);
      let successful = 0;
      for (
        let index = 0;
        index < samples && !controller.signal.aborted;
        index++
      ) {
        const snapshot = await fetchDepth(options);
        await appendFile(file, JSON.stringify(snapshot) + "\n");
        history.push(snapshot);
        if (history.length > historyLimit) history.shift();
        latest = snapshot;
        if (snapshot.charts.length) successful++;
        if (snapshot.failures.length) process.exitCode = 1;
        console.error(
          snapshot.createdAt +
            ": saved " +
            snapshot.charts.length +
            " of " +
            options.exchanges.length +
            " exchanges",
        );
        for (const failure of snapshot.failures) {
          console.error(NAMES[failure.exchange] + ": " + failure.error);
        }
        if (index + 1 < samples) await wait();
      }
      if (latest) {
        printSummary(latest);
        if (values.heatmap && successful) {
          await exportSnapshot(values.heatmap, latest, history, unit, true);
        }
      }
      return;
    }

    latest = await fetchDepth(options);
    history.push(latest);
    server = createServer((request, response) => {
      const send = (status: number, type: string, body: string) => {
        response.writeHead(status, {
          "Content-Type": type,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        response.end(request.method === "HEAD" ? undefined : body);
      };
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.setHeader("Allow", "GET, HEAD");
        send(405, "text/plain", "Method not allowed");
        return;
      }
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (!latest) {
        send(503, "text/plain", "No snapshot available");
        return;
      }
      switch (pathname) {
        case "/":
          send(
            200,
            "text/html; charset=utf-8",
            html(
              '<nav><a href="/depth">JSON</a><a href="/depth.csv">CSV</a>' +
                '<a href="/depth.svg">Depth SVG</a>' +
                '<a href="/heatmap.svg">Heatmap SVG</a></nav>' +
                renderDepthChart(latest, unit) +
                renderLiquidityHeatmap(history),
              Math.ceil(interval),
            ),
          );
          break;
        case "/depth":
          send(
            latest.charts.length ? 200 : 503,
            "application/json; charset=utf-8",
            JSON.stringify(latest),
          );
          break;
        case "/depth.csv":
          send(200, "text/csv; charset=utf-8", depthCsv(latest));
          break;
        case "/depth.svg":
          send(200, "image/svg+xml", renderDepthChart(latest, unit));
          break;
        case "/heatmap.svg":
          send(200, "image/svg+xml", renderLiquidityHeatmap(history));
          break;
        default:
          send(404, "text/plain", "Not found");
      }
    });
    const activeServer = server;
    await new Promise<void>((done, reject) => {
      activeServer.once("error", reject);
      activeServer.listen(port, "127.0.0.1", () => {
        activeServer.off("error", reject);
        done();
      });
    });
    const address = activeServer.address();
    if (address && typeof address !== "string") {
      console.error("Open http://127.0.0.1:" + address.port);
    }
    while (!controller.signal.aborted) {
      await wait();
      if (controller.signal.aborted) break;
      latest = await fetchDepth(options);
      history.push(latest);
      if (history.length > historyLimit) history.shift();
      for (const failure of latest.failures) {
        console.error(NAMES[failure.exchange] + ": " + failure.error);
      }
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (server) {
      const activeServer = server;
      await new Promise<void>((done) => {
        activeServer.close(() => done());
        activeServer.closeAllConnections();
      });
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(errorText(error));
      process.exit(1);
    },
  );
}
