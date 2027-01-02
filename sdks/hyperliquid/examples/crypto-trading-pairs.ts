import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type PerpMeta,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV3 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

const EXCHANGES = [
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
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Market {
  exchange: Exchange;
  type: "spot" | "perpetual";
  symbol: string;
  pair: string;
  base: string;
  quote: string;
  active: boolean;
  status: string;
  priceTick: number | null;
  sizeStep: number | null;
  minSize: number | null;
  minValue: number | null;
}

interface Failure {
  exchange: Exchange;
  error: string;
}

interface Catalogue {
  capturedAt: string;
  exchanges: Exchange[];
  markets: Market[];
  errors: Failure[];
}

interface SavedExchange {
  capturedAt: string;
  hip3: boolean;
  markets: Market[];
}

interface SavedState {
  version: 1;
  exchanges: Partial<Record<Exchange, SavedExchange>>;
}

interface Change {
  exchange: Exchange;
  type: Market["type"];
  symbol: string;
  pair: string;
  change: "added" | "removed" | "status" | "rules";
  detail: string;
}

interface Filters {
  base?: string;
  quote?: string;
  type?: Market["type"];
  inactive: boolean;
}

function positive(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function step(decimals: Numeric): number | null {
  if (decimals === undefined || decimals === null || decimals === "")
    return null;
  const n = Number(decimals);
  return Number.isInteger(n) && n >= 0 && n <= 20 ? 10 ** -n : null;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

function list(value: string): string[] {
  const items = [
    ...new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!items.length)
    throw new Error("Expected a comma-separated list, received an empty value");
  return items;
}

function parseExchanges(value: string): Exchange[] {
  return list(value).map((item) => {
    const name = item.toLowerCase();
    if (!isExchange(name)) throw new Error("Unknown exchange: " + item);
    return name;
  });
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return n;
}

type MarketInput = Omit<
  Market,
  "exchange" | "pair" | "priceTick" | "sizeStep" | "minSize" | "minValue"
> & {
  priceTick: Numeric;
  sizeStep: Numeric;
  minSize: Numeric;
  minValue: Numeric;
};

function market(exchange: Exchange, input: MarketInput): Market {
  const base = input.base.toUpperCase();
  const quote = input.quote.toUpperCase();
  return {
    exchange,
    type: input.type,
    symbol: input.symbol,
    pair: base + "/" + quote,
    base,
    quote,
    active: input.active,
    status: input.status,
    priceTick: positive(input.priceTick),
    sizeStep: positive(input.sizeStep),
    minSize: positive(input.minSize),
    minValue: positive(input.minValue),
  };
}

const krakenAssets: Readonly<Record<string, string>> = {
  XXBT: "BTC",
  XBT: "BTC",
  XETH: "ETH",
  XXDG: "DOGE",
  XDG: "DOGE",
  XLTC: "LTC",
  XXRP: "XRP",
  XXLM: "XLM",
  XZEC: "ZEC",
  XETC: "ETC",
  XXMR: "XMR",
  XMLN: "MLN",
  ZUSD: "USD",
  ZEUR: "EUR",
  ZGBP: "GBP",
  ZJPY: "JPY",
  ZCAD: "CAD",
  ZAUD: "AUD",
};

function krakenAsset(value: string): string {
  return krakenAssets[value] ?? value;
}

async function fetchMarkets(
  exchange: Exchange,
  hip3: boolean,
): Promise<Market[]> {
  const rows: Market[] = [];
  const add = (
    input: Omit<MarketInput, "type"> & { type?: Market["type"] },
  ) => {
    rows.push(market(exchange, { ...input, type: input.type ?? "spot" }));
  };

  switch (exchange) {
    case "hyperliquid": {
      const client = new HyperliquidClient();
      const [spot, perps] = await Promise.all([
        client.getSpotMetadata(),
        hip3
          ? client.getAllPerpMetadata()
          : client.getPerpMetadata().then((m) => [m]),
      ]);
      const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
      for (const pair of spot.universe) {
        const base = tokens.get(pair.tokens[0]);
        const quote = tokens.get(pair.tokens[1]);
        if (!base || !quote)
          throw new Error("Unknown Hyperliquid Spot token in " + pair.name);
        add({
          symbol: pair.name,
          base: base.name,
          quote: quote.name,
          active: true,
          status: "listed",
          priceTick: null,
          sizeStep: step(base.szDecimals),
          minSize: null,
          minValue: 10,
        });
      }
      perps.forEach((meta: PerpMeta) => {
        const collateral = tokens.get(meta.collateralToken);
        if (!collateral)
          throw new Error(
            "Unknown Hyperliquid collateral token " + meta.collateralToken,
          );
        for (const asset of meta.universe) {
          add({
            type: "perpetual",
            symbol: asset.name,
            base: asset.name,
            quote: collateral.name,
            active: !asset.isDelisted,
            status: asset.isDelisted ? "delisted" : "listed",
            priceTick: null,
            sizeStep: step(asset.szDecimals),
            minSize: null,
            minValue: 10,
          });
        }
      });
      break;
    }
    case "binance": {
      const info = await new BinanceClient().getExchangeInfo();
      for (const s of info.symbols) {
        let priceTick: Numeric = null;
        let sizeStep: Numeric = null;
        let minSize: Numeric = null;
        let minValue: Numeric = null;
        for (const filter of s.filters) {
          if (filter.filterType === "PRICE_FILTER" && "tickSize" in filter)
            priceTick = filter.tickSize;
          if (
            filter.filterType === "LOT_SIZE" &&
            "stepSize" in filter &&
            "minQty" in filter
          ) {
            sizeStep = filter.stepSize;
            minSize = filter.minQty;
          }
          if (
            (filter.filterType === "NOTIONAL" ||
              filter.filterType === "MIN_NOTIONAL") &&
            "minNotional" in filter
          ) {
            minValue = filter.minNotional;
          }
        }
        add({
          symbol: s.symbol,
          base: s.baseAsset,
          quote: s.quoteAsset,
          active: s.status === "TRADING" && s.isSpotTradingAllowed,
          status: s.status,
          priceTick,
          sizeStep,
          minSize,
          minValue,
        });
      }
      break;
    }
    case "bybit": {
      const response = await new BybitClient().getInstrumentsInfo({
        category: "spot",
      });
      check(response.retCode === 0, response.retMsg);
      for (const s of response.result.list) {
        if (!("basePrecision" in s.lotSizeFilter)) {
          throw new Error("Unexpected Bybit instrument: " + s.symbol);
        }
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "Trading",
          status: s.status,
          priceTick: s.priceFilter.tickSize,
          sizeStep: s.lotSizeFilter.basePrecision,
          minSize: s.lotSizeFilter.minOrderQty,
          minValue:
            "minOrderAmt" in s.lotSizeFilter
              ? s.lotSizeFilter.minOrderAmt
              : null,
        });
      }
      break;
    }
    case "okx": {
      const instruments = await new OkxClient().getInstruments({
        instType: "SPOT",
      });
      for (const s of instruments) {
        add({
          symbol: s.instId,
          base: s.baseCcy,
          quote: s.quoteCcy,
          active: s.state === "live",
          status: s.state,
          priceTick: s.tickSz,
          sizeStep: s.lotSz,
          minSize: s.minSz,
          minValue: null,
        });
      }
      break;
    }
    case "bitget": {
      const response = await new BitgetClient().getInstruments({
        category: "SPOT",
      });
      check(response.code === "00000", response.msg);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "online",
          status: s.status,
          priceTick: step(s.pricePrecision),
          sizeStep: step(s.quantityPrecision),
          minSize: s.minOrderQty,
          minValue: s.minOrderAmount,
        });
      }
      break;
    }
    case "kucoin": {
      const response = await new KucoinClient().getSymbols();
      check(response.code === "200000", response.code);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCurrency,
          quote: s.quoteCurrency,
          active: s.enableTrading,
          status: s.enableTrading ? "enabled" : "disabled",
          priceTick: s.priceIncrement,
          sizeStep: s.baseIncrement,
          minSize: s.baseMinSize,
          minValue: s.quoteMinSize,
        });
      }
      break;
    }
    case "gateio": {
      const pairs = await new GateClient().getSpotCurrencyPairs();
      for (const s of pairs) {
        if (!s.id || !s.base || !s.quote)
          throw new Error("Gate.io returned an incomplete currency pair");
        add({
          symbol: s.id,
          base: s.base,
          quote: s.quote,
          active: s.trade_status === "tradable",
          status: s.trade_status ?? "unknown",
          priceTick: step(s.precision),
          sizeStep: step(s.amount_precision),
          minSize: s.min_base_amount,
          minValue: s.min_quote_amount,
        });
      }
      break;
    }
    case "coinbase": {
      const response = await new CoinbaseClient().getPublicProducts({
        product_type: "SPOT",
        get_all_products: true,
      });
      if (
        response.num_products !== undefined &&
        response.num_products > response.products.length
      ) {
        throw new Error(
          "Coinbase returned an incomplete list of Spot products",
        );
      }
      for (const s of response.products) {
        let status: string = s.status;
        if (s.trading_disabled || s.is_disabled)
          status = s.status === "online" ? "disabled" : s.status;
        else if (s.cancel_only) status = "cancel_only";
        else if (s.auction_mode) status = "auction";
        else if (s.view_only) status = "view_only";
        add({
          symbol: s.product_id,
          base: s.base_currency_id,
          quote: s.quote_currency_id,
          active: status === "online",
          status,
          priceTick: positive(s.price_increment) ?? s.quote_increment,
          sizeStep: s.base_increment,
          minSize: s.base_min_size,
          minValue: s.quote_min_size,
        });
      }
      break;
    }
    case "kraken": {
      const response = await new KrakenClient().getAssetPairs();
      check(response.error.length === 0, response.error.join(", "));
      for (const [key, s] of Object.entries(response.result)) {
        add({
          symbol: s.altname || key,
          base: krakenAsset(s.base),
          quote: krakenAsset(s.quote),
          active: s.status === "online",
          status: s.status ?? "unknown",
          priceTick: positive(s.tick_size) ?? step(s.pair_decimals),
          sizeStep: step(s.lot_decimals),
          minSize: s.ordermin,
          minValue: s.costmin,
        });
      }
      break;
    }
    case "htx": {
      const response = await new HtxClient().getTradingSymbols();
      check(response.status === "ok", "HTX returned status " + response.status);
      for (const s of response.data) {
        add({
          symbol: s.sc,
          base: s.bc,
          quote: s.qc,
          active: s.state === "online",
          status: s.state,
          priceTick: step(s.tpp),
          sizeStep: step(s.tap),
          minSize: null,
          minValue: null,
        });
      }
      break;
    }
  }
  if (!rows.length) throw new Error("The exchange returned no markets");
  const seen = new Set<string>();
  for (const row of rows) {
    const id = keyOf(row);
    if (seen.has(id)) throw new Error("Duplicate market: " + id);
    seen.add(id);
  }
  return rows;
}

function keyOf(m: Market): string {
  return m.exchange + ":" + m.type + ":" + m.symbol;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Request timed out after " + ms / 1000 + " s")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCatalogue(
  exchanges: Exchange[],
  hip3: boolean,
): Promise<Catalogue> {
  const results = await Promise.allSettled(
    exchanges.map((exchange) =>
      withTimeout(fetchMarkets(exchange, hip3), 30_000),
    ),
  );
  const markets: Market[] = [];
  const errors: Failure[] = [];
  results.forEach((result, index) => {
    const exchange = exchanges[index];
    if (!exchange) return;
    if (result.status === "fulfilled") markets.push(...result.value);
    else errors.push({ exchange, error: errorMessage(result.reason) });
  });
  return { capturedAt: new Date().toISOString(), exchanges, markets, errors };
}

function filterMarkets(markets: Market[], filters: Filters): Market[] {
  const bases = filters.base
    ? new Set(list(filters.base).map((s) => s.toUpperCase()))
    : null;
  const quotes = filters.quote
    ? new Set(list(filters.quote).map((s) => s.toUpperCase()))
    : null;
  return markets.filter(
    (m) =>
      (filters.inactive || m.active) &&
      (!bases || bases.has(m.base)) &&
      (!quotes || quotes.has(m.quote)) &&
      (!filters.type || m.type === filters.type),
  );
}

function summarise(data: Catalogue, markets: Market[]) {
  return data.exchanges.map((exchange) => {
    const rows = markets.filter((m) => m.exchange === exchange);
    const all = data.markets.filter((m) => m.exchange === exchange);
    return {
      exchange,
      downloaded: !data.errors.some((e) => e.exchange === exchange),
      returned: all.length,
      matching: rows.length,
      baseAssets: new Set(rows.map((m) => m.base)).size,
      quoteAssets: new Set(rows.map((m) => m.quote)).size,
    };
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMarket(value: unknown): value is Market {
  if (!record(value)) return false;
  const numeric = [
    value.priceTick,
    value.sizeStep,
    value.minSize,
    value.minValue,
  ];
  return (
    typeof value.exchange === "string" &&
    isExchange(value.exchange) &&
    (value.type === "spot" || value.type === "perpetual") &&
    ["symbol", "pair", "base", "quote", "status"].every(
      (k) => typeof value[k] === "string",
    ) &&
    typeof value.active === "boolean" &&
    numeric.every(
      (n) => n === null || (typeof n === "number" && Number.isFinite(n)),
    )
  );
}

function isSavedExchange(value: unknown): value is SavedExchange {
  return (
    record(value) &&
    typeof value.capturedAt === "string" &&
    typeof value.hip3 === "boolean" &&
    Array.isArray(value.markets) &&
    value.markets.every(isMarket)
  );
}

async function loadState(path: string): Promise<SavedState> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if (record(error) && error.code === "ENOENT")
      return { version: 1, exchanges: {} };
    throw error;
  }
  const value: unknown = JSON.parse(content);
  if (!record(value) || value.version !== 1 || !record(value.exchanges)) {
    throw new Error("Invalid tracking file: " + path);
  }
  const state: SavedState = { version: 1, exchanges: {} };
  for (const [exchange, saved] of Object.entries(value.exchanges)) {
    if (!isExchange(exchange) || !isSavedExchange(saved)) {
      throw new Error("Invalid tracking data for " + exchange + " in " + path);
    }
    state.exchanges[exchange] = saved;
  }
  return state;
}

function compare(before: Market[], after: Market[]): Change[] {
  const changes: Change[] = [];
  const previous = new Map(before.map((m) => [keyOf(m), m]));
  const current = new Map(after.map((m) => [keyOf(m), m]));
  const push = (m: Market, change: Change["change"], detail: string) => {
    changes.push({
      exchange: m.exchange,
      type: m.type,
      symbol: m.symbol,
      pair: m.pair,
      change,
      detail,
    });
  };
  for (const m of after) {
    const old = previous.get(keyOf(m));
    if (!old) {
      push(m, "added", m.status);
      continue;
    }
    if (old.status !== m.status || old.active !== m.active) {
      push(m, "status", old.status + " -> " + m.status);
    }
    const rules: string[] = [];
    for (const field of [
      "priceTick",
      "sizeStep",
      "minSize",
      "minValue",
    ] as const) {
      if (old[field] !== m[field])
        rules.push(field + ": " + old[field] + " -> " + m[field]);
    }
    if (rules.length) push(m, "rules", rules.join("; "));
  }
  for (const old of before) {
    if (!current.has(keyOf(old))) push(old, "removed", old.status);
  }
  return changes;
}

async function track(
  path: string,
  data: Catalogue,
  hip3: boolean,
): Promise<Change[]> {
  const state = await loadState(path);
  const first: Exchange[] = [];
  const previousHyperliquid = state.exchanges.hyperliquid;
  if (
    data.exchanges.includes("hyperliquid") &&
    previousHyperliquid &&
    previousHyperliquid.hip3 !== hip3
  ) {
    throw new Error("Use a separate tracking file when changing --hip3");
  }
  const changes: Change[] = [];
  for (const exchange of data.exchanges) {
    if (data.errors.some((e) => e.exchange === exchange)) continue;
    const markets = data.markets.filter((m) => m.exchange === exchange);
    const saved = state.exchanges[exchange];
    if (saved) {
      if (exchange === "hyperliquid" && saved.hip3 !== hip3) {
        throw new Error("Use a separate tracking file when changing --hip3");
      }
      changes.push(...compare(saved.markets, markets));
    } else {
      first.push(exchange);
    }
    state.exchanges[exchange] = {
      capturedAt: data.capturedAt,
      hip3: exchange === "hyperliquid" && hip3,
      markets,
    };
  }
  await saveJson(path, state);
  if (first.length)
    console.error("Saved the first tracking snapshot for: " + first.join(", "));
  return changes;
}

async function saveJson(path: string, value: unknown): Promise<void> {
  const temporary = join(
    dirname(path),
    ".markets-" + process.pid + "-" + randomUUID() + ".tmp",
  );
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", {
    flag: "wx",
  });
  try {
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function saveCsv(path: string, markets: Market[]): Promise<void> {
  const columns = [
    "exchange",
    "type",
    "symbol",
    "pair",
    "base",
    "quote",
    "active",
    "status",
    "priceTick",
    "sizeStep",
    "minSize",
    "minValue",
  ] as const satisfies readonly (keyof Market)[];
  const cell = (value: string | number | boolean | null): string => {
    if (value === null) return "";
    if (typeof value === "number")
      return value.toLocaleString("en-GB", {
        useGrouping: false,
        maximumFractionDigits: 20,
      });
    const text = String(value);
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  const lines = [
    columns.join(","),
    ...markets.map((m) => columns.map((column) => cell(m[column])).join(",")),
  ];
  await writeFile(path, lines.join("\n") + "\n");
}

function parseType(value: string | undefined): Market["type"] | undefined {
  if (value === undefined) return undefined;
  if (value === "spot" || value === "perpetual") return value;
  throw new Error("type must be spot or perpetual");
}

async function main() {
  const { values } = parseArgs({
    options: {
      exchanges: { type: "string", default: EXCHANGES.join(",") },
      base: { type: "string" },
      quote: { type: "string" },
      type: { type: "string" },
      inactive: { type: "boolean", default: false },
      hip3: { type: "boolean", default: false },
      limit: { type: "string", default: "30" },
      summary: { type: "boolean", default: false },
      json: { type: "string" },
      csv: { type: "string" },
      track: { type: "string" },
      watch: { type: "boolean", default: false },
      count: { type: "string", default: "10" },
      interval: { type: "string", default: "300" },
      serve: { type: "boolean", default: false },
      port: { type: "string", default: "8787" },
    },
  });
  const exchanges = parseExchanges(values.exchanges);
  const type = parseType(values.type);
  const filters: Filters = {
    ...(values.base !== undefined ? { base: values.base } : {}),
    ...(values.quote !== undefined ? { quote: values.quote } : {}),
    ...(type ? { type } : {}),
    inactive: values.inactive,
  };
  filterMarkets([], filters);
  const limit = integer(values.limit, "--limit", 1, 100_000);
  const count = values.watch ? integer(values.count, "--count", 1, 10_000) : 1;
  const interval = integer(values.interval, "--interval", 60, 86_400);
  const port = integer(values.port, "--port", 1, 65_535);
  if (values.watch && !values.track)
    throw new Error("--watch requires --track <file>");
  if (values.serve && (values.watch || values.track)) {
    throw new Error("--serve cannot be combined with --watch or --track");
  }
  if (values.serve && (values.json || values.csv)) {
    throw new Error("--serve cannot be combined with --json or --csv");
  }
  const paths = [values.track, values.json, values.csv].filter(
    (p): p is string => p !== undefined,
  );
  if (new Set(paths.map((p) => resolve(p))).size !== paths.length) {
    throw new Error("--track, --json and --csv must use different files");
  }

  if (values.serve) {
    let cache: { time: number; data: Catalogue } | undefined;
    let pending: Promise<Catalogue> | undefined;
    async function sharedCatalogue(): Promise<Catalogue> {
      if (cache && Date.now() - cache.time < 60_000) return cache.data;
      if (!pending) {
        pending = fetchCatalogue(exchanges, values.hip3)
          .then((data) => {
            cache = { time: Date.now(), data };
            return data;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return pending;
    }
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.method !== "GET") {
        res
          .writeHead(405, { Allow: "GET" })
          .end(JSON.stringify({ error: "Use GET" }));
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/markets") {
        res.writeHead(404).end(JSON.stringify({ error: "Use /markets" }));
        return;
      }
      try {
        const q = url.searchParams;
        let requestFilters: Filters;
        let requestExchanges: Exchange[];
        let pageLimit: number;
        let offset: number;
        try {
          const base = q.get("base");
          const quote = q.get("quote");
          const requestType = parseType(q.get("type") ?? filters.type);
          const inactive = q.get("inactive");
          if (
            inactive !== null &&
            inactive !== "true" &&
            inactive !== "false"
          ) {
            throw new Error("inactive must be true or false");
          }
          requestFilters = {
            ...(base !== null
              ? { base }
              : filters.base !== undefined
                ? { base: filters.base }
                : {}),
            ...(quote !== null
              ? { quote }
              : filters.quote !== undefined
                ? { quote: filters.quote }
                : {}),
            ...(requestType ? { type: requestType } : {}),
            inactive:
              inactive !== null ? inactive === "true" : filters.inactive,
          };
          filterMarkets([], requestFilters);
          const requested = q.get("exchanges");
          requestExchanges =
            requested !== null ? parseExchanges(requested) : exchanges;
          if (requestExchanges.some((e) => !exchanges.includes(e))) {
            throw new Error("Exchange is not configured on this server");
          }
          pageLimit = integer(q.get("limit") ?? "100", "limit", 1, 1000);
          offset = integer(q.get("offset") ?? "0", "offset", 0, 1_000_000);
        } catch (error) {
          res
            .writeHead(400)
            .end(JSON.stringify({ error: errorMessage(error) }));
          return;
        }
        const data = await sharedCatalogue();
        const markets = filterMarkets(
          data.markets.filter((m) => requestExchanges.includes(m.exchange)),
          requestFilters,
        );
        const errors = data.errors.filter((e) =>
          requestExchanges.includes(e.exchange),
        );
        res
          .writeHead(errors.length === requestExchanges.length ? 502 : 200)
          .end(
            JSON.stringify({
              capturedAt: data.capturedAt,
              total: markets.length,
              offset,
              limit: pageLimit,
              markets: markets.slice(offset, offset + pageLimit),
              errors,
            }),
          );
      } catch (error) {
        res.writeHead(500).end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.log(
        "Markets API listening on http://127.0.0.1:" + port + "/markets",
      );
    });
    return;
  }

  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  for (let i = 0; i < count && !controller.signal.aborted; i++) {
    const data = await fetchCatalogue(exchanges, values.hip3);
    const markets = filterMarkets(data.markets, filters);
    console.table(summarise(data, markets));
    if (!values.summary) {
      console.table(
        markets.slice(0, limit).map((m) => ({
          exchange: m.exchange,
          type: m.type,
          symbol: m.symbol,
          pair: m.pair,
          status: m.status,
          priceTick: m.priceTick,
          sizeStep: m.sizeStep,
          minSize: m.minSize,
          minValue: m.minValue,
        })),
      );
      if (markets.length > limit) {
        console.log(
          "Showing " +
            limit +
            " of " +
            markets.length +
            " markets. Use --limit, --csv or --json for more.",
        );
      }
    }
    const changes = values.track
      ? await track(values.track, data, values.hip3)
      : [];
    if (values.track) {
      const bases = filters.base
        ? new Set(list(filters.base).map((s) => s.toUpperCase()))
        : null;
      const quotes = filters.quote
        ? new Set(list(filters.quote).map((s) => s.toUpperCase()))
        : null;
      const selected = changes.filter((c) => {
        const slash = c.pair.lastIndexOf("/");
        const base = c.pair.slice(0, slash);
        const quote = c.pair.slice(slash + 1);
        return (
          (!bases || bases.has(base)) &&
          (!quotes || quotes.has(quote)) &&
          (!filters.type || c.type === filters.type)
        );
      });
      console.log("Market changes: " + selected.length);
      if (selected.length) console.table(selected);
    }
    if (values.json) {
      await saveJson(values.json, {
        capturedAt: data.capturedAt,
        exchanges,
        markets,
        errors: data.errors,
      });
    }
    if (values.csv) await saveCsv(values.csv, markets);
    for (const e of data.errors) console.error(e.exchange + ": " + e.error);
    process.exitCode = data.errors.length ? 1 : 0;
    if (i + 1 < count && !controller.signal.aborted) {
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
