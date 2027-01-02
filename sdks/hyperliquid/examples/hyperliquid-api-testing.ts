import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  HyperliquidApiError,
  RestClient,
  type CustomFetch,
  type CustomFetchResponse,
  type JsonValue,
  type SubmitLimitOrderRequest,
} from "@siebly/hyperliquid-api";

type MarketClient = Pick<RestClient, "getAllMids" | "getOrderBook">;
type OrderClient = Pick<RestClient, "submitLimitOrder" | "getOrderStatus">;

function numeric(value: string, label: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) {
    throw new Error("Invalid " + label);
  }
  return n;
}

export class MarketDataError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean, cause: unknown) {
    super(message, { cause });
    this.name = "MarketDataError";
    this.retryable = retryable;
  }
}

export async function readQuote(
  client: MarketClient,
  coin: string,
  dex?: string,
) {
  try {
    const mids = await client.getAllMids(dex ? { dex } : undefined);
    const mid = mids[coin];
    if (mid === undefined) throw new RangeError("Unknown market: " + coin);
    const book = await client.getOrderBook({ coin });
    const bid = book.levels[0][0];
    const ask = book.levels[1][0];
    const bidPrice = bid ? numeric(bid.px, "bid") : null;
    const askPrice = ask ? numeric(ask.px, "ask") : null;
    const spread =
      bidPrice !== null && askPrice !== null ? askPrice - bidPrice : null;
    return {
      coin,
      mid: numeric(mid, "mid price"),
      bid: bidPrice,
      ask: askPrice,
      spread,
    };
  } catch (error) {
    if (error instanceof HyperliquidApiError) {
      const status = error.status;
      const retryable =
        status === 429 || (status !== undefined && status >= 500);
      throw new MarketDataError(
        "Hyperliquid market data request failed" +
          (status === undefined ? "" : " (HTTP " + status + ")"),
        retryable,
        error,
      );
    }
    throw error;
  }
}

export type Placement =
  | { state: "resting"; orderId: number }
  | { state: "filled"; orderId: number; size: string }
  | { state: "rejected"; reason: string }
  | { state: "unknown"; clientOrderId: string };

export async function placeLimitOrder(
  client: OrderClient,
  request: SubmitLimitOrderRequest & { clientOrderId: string },
): Promise<Placement> {
  const price = numeric(request.price, "price");
  const size = numeric(request.size, "size");
  if (price <= 0 || size <= 0) {
    throw new RangeError("Price and size must be greater than zero");
  }
  if (!/^0x[0-9a-fA-F]{32}$/.test(request.clientOrderId)) {
    throw new RangeError(
      "Client order ID must be 0x followed by 32 hex digits",
    );
  }
  let result: Awaited<ReturnType<OrderClient["submitLimitOrder"]>>;
  try {
    result = await client.submitLimitOrder(request);
  } catch {
    // The exchange may have received the order before the connection failed.
    return { state: "unknown", clientOrderId: request.clientOrderId };
  }
  if (result.status !== "ok") {
    return { state: "rejected", reason: result.response };
  }
  const status = result.response.data?.statuses[0];
  if (!status) {
    return { state: "unknown", clientOrderId: request.clientOrderId };
  }
  if ("error" in status) return { state: "rejected", reason: status.error };
  if ("resting" in status) {
    return { state: "resting", orderId: status.resting.oid };
  }
  return {
    state: "filled",
    orderId: status.filled.oid,
    size: status.filled.totalSz,
  };
}

export async function resolvePlacement(
  client: Pick<RestClient, "getOrderStatus">,
  placement: Placement,
): Promise<string> {
  if (placement.state !== "unknown") return placement.state;
  const result = await client.getOrderStatus({ oid: placement.clientOrderId });
  return result.status === "unknownOid" ? "unknown" : result.order.status;
}

interface RecordedRequest {
  method: string;
  body: Record<string, JsonValue>;
}

interface Reply {
  status?: number;
  body: JsonValue;
}

type Handler = (
  body: Record<string, JsonValue>,
  signal?: AbortSignal,
) => Reply | JsonValue | Promise<Reply | JsonValue>;

const metadata = {
  universe: [
    { name: "BTC", szDecimals: 5, maxLeverage: 50 },
    { name: "ETH", szDecimals: 4, maxLeverage: 50 },
  ],
};

function defaults(): Record<string, Handler> {
  return {
    allMids: (body): Record<string, JsonValue> =>
      body.dex === "xyz"
        ? { "xyz:TEST": "100" }
        : { BTC: "60000", ETH: "3000" },
    allPerpMetas: () => [
      metadata,
      {
        ...metadata,
        universe: [{ name: "xyz:TEST", szDecimals: 2, maxLeverage: 5 }],
      },
    ],
    spotMeta: () => ({ universe: [], tokens: [] }),
    perpDexs: () => [null, { name: "xyz", fullName: "Test DEX" }],
    l2Book: (body) => ({
      coin: typeof body.coin === "string" ? body.coin : "",
      time: 1_800_000_000_000,
      levels: [
        [{ px: "59999", sz: "1.5", n: 2 }],
        [{ px: "60001", sz: "2", n: 1 }],
      ],
    }),
  };
}

function isRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReply(value: unknown): value is Reply {
  return isRecord(value) && "body" in value && "status" in value;
}

export function mockHyperliquid(
  overrides: Record<string, Handler> = {},
  timeout = 1_000,
) {
  const handlers = new Map<string, Handler>(
    Object.entries({ ...defaults(), ...overrides }),
  );
  const requests: RecordedRequest[] = [];
  const customFetchFn: CustomFetch = async (_url, init) => {
    const parsed: unknown = JSON.parse(init.body ?? "{}");
    if (!isRecord(parsed)) throw new Error("Expected a JSON request object");
    requests.push({ method: init.method, body: parsed });
    if ("action" in parsed) {
      throw new Error("Signed actions are not allowed in this transport mock");
    }
    const type = parsed.type;
    const handler = typeof type === "string" ? handlers.get(type) : undefined;
    if (!handler) {
      throw new Error("Unexpected Hyperliquid request: " + String(type));
    }
    const result = await handler(parsed, init.signal);
    const reply: Reply = isReply(result)
      ? result
      : { body: result as JsonValue };
    const status = reply.status ?? 200;
    const headers = new Map([["content-type", "application/json"]]);
    const response: CustomFetchResponse = {
      status,
      statusText: status >= 400 ? "Error" : "OK",
      headers: {
        forEach(callback) {
          headers.forEach((value, key) => callback(value, key));
        },
      },
      async text() {
        return JSON.stringify(reply.body);
      },
    };
    return response;
  };
  const client = new RestClient({ testnet: true, customFetchFn }, { timeout });
  return {
    client,
    requests,
    set(type: string, handler: Handler) {
      handlers.set(type, handler);
    },
    count(type: string) {
      return requests.filter((r) => r.body.type === type).length;
    },
  };
}

const clientOrderId = "0x00000000000000000000000000000001";
const orderRequest = {
  symbol: "BTC",
  side: "buy",
  price: "60000",
  size: "0.001",
  postOnly: true,
  clientOrderId,
} satisfies SubmitLimitOrderRequest & { clientOrderId: string };

type OrderResult = Awaited<ReturnType<RestClient["submitLimitOrder"]>>;
type LookupResult = Awaited<ReturnType<RestClient["getOrderStatus"]>>;

function orderMock(
  respond: () => Promise<OrderResult>,
  lookup: LookupResult = { status: "unknownOid" },
) {
  const submitted: SubmitLimitOrderRequest[] = [];
  const lookups: Array<number | string> = [];
  const client: OrderClient = {
    async submitLimitOrder(request) {
      submitted.push(request);
      return respond();
    },
    async getOrderStatus(request) {
      lookups.push(request.oid);
      return lookup;
    },
  };
  return { client, submitted, lookups };
}

interface TestCase {
  name: string;
  run(): Promise<void>;
}

export const tests: TestCase[] = [
  {
    name: "market: converts prices and calculates the spread",
    async run() {
      const mock = mockHyperliquid();
      const quote = await readQuote(mock.client, "BTC");
      assert.deepEqual(quote, {
        coin: "BTC",
        mid: 60000,
        bid: 59999,
        ask: 60001,
        spread: 2,
      });
      assert.deepEqual(
        mock.requests.find((r) => r.body.type === "l2Book")?.body,
        { type: "l2Book", coin: "BTC" },
      );
      assert.ok(mock.requests.every((r) => r.method === "POST"));
    },
  },
  {
    name: "market: reads a HIP-3 DEX",
    async run() {
      const mock = mockHyperliquid();
      const quote = await readQuote(mock.client, "xyz:TEST", "xyz");
      assert.equal(quote.mid, 100);
      assert.deepEqual(mock.requests[0]?.body, { type: "allMids", dex: "xyz" });
    },
  },
  {
    name: "market: stops before requesting the book for an unknown market",
    async run() {
      const mock = mockHyperliquid();
      await assert.rejects(readQuote(mock.client, "UNKNOWN"), /Unknown market/);
      assert.equal(mock.count("l2Book"), 0);
    },
  },
  {
    name: "market: handles an empty side of the order book",
    async run() {
      const mock = mockHyperliquid({
        l2Book: () => ({ coin: "BTC", time: 1, levels: [[], []] }),
      });
      const quote = await readQuote(mock.client, "BTC");
      assert.equal(quote.bid, null);
      assert.equal(quote.ask, null);
      assert.equal(quote.spread, null);
    },
  },
  {
    name: "market: rejects malformed price data",
    async run() {
      for (const value of ["not-a-price", "", "Infinity"]) {
        const mock = mockHyperliquid({
          l2Book: () => ({
            coin: "BTC",
            time: 1,
            levels: [[{ px: value, sz: "1", n: 1 }], []],
          }),
        });
        await assert.rejects(readQuote(mock.client, "BTC"), /Invalid bid/);
      }
    },
  },
  {
    name: "errors: classifies HTTP 429 and server errors as retryable",
    async run() {
      for (const status of [429, 500, 503]) {
        const mock = mockHyperliquid({
          allMids: () => ({ status, body: "Unavailable" }),
        });
        await assert.rejects(
          readQuote(mock.client, "BTC"),
          (error: unknown) => {
            assert.ok(error instanceof MarketDataError);
            assert.equal(error.retryable, true);
            assert.ok(error.cause instanceof HyperliquidApiError);
            assert.equal(error.cause.status, status);
            return true;
          },
        );
        assert.equal(mock.count("allMids"), 1);
      }
    },
  },
  {
    name: "errors: classifies HTTP 400 as not retryable",
    async run() {
      const mock = mockHyperliquid({
        allMids: () => ({ status: 400, body: "Bad request" }),
      });
      await assert.rejects(
        readQuote(mock.client, "BTC"),
        (error: unknown) =>
          error instanceof MarketDataError && !error.retryable,
      );
    },
  },
  {
    name: "errors: reads fresh data after a failed request",
    async run() {
      const mock = mockHyperliquid({
        allMids: () => ({ status: 503, body: "Unavailable" }),
      });
      await assert.rejects(readQuote(mock.client, "BTC"), MarketDataError);
      mock.set("allMids", () => ({ BTC: "61000" }));
      assert.equal((await readQuote(mock.client, "BTC")).mid, 61000);
    },
  },
  {
    name: "errors: preserves transport failures",
    async run() {
      const failure = new Error("Connection lost");
      const mock = mockHyperliquid({
        allMids: () => {
          throw failure;
        },
      });
      await assert.rejects(
        readQuote(mock.client, "BTC"),
        (error: unknown) => error === failure,
      );
    },
  },
  {
    name: "errors: times out when the transport does not respond",
    async run() {
      let aborted = false;
      const mock = mockHyperliquid(
        {
          allMids: (_body, signal) =>
            new Promise<JsonValue>((_resolve, reject) => {
              if (!signal) {
                reject(new Error("Missing abort signal"));
                return;
              }
              const abort = () => {
                aborted = true;
                reject(signal.reason ?? new Error("Aborted"));
              };
              if (signal.aborted) abort();
              else signal.addEventListener("abort", abort, { once: true });
            }),
        },
        50,
      );
      // Keep Node.js running while the unreferenced timeout signal is pending.
      const keepAlive = setTimeout(() => undefined, 2_000);
      try {
        await assert.rejects(readQuote(mock.client, "BTC"));
      } finally {
        clearTimeout(keepAlive);
      }
      assert.equal(aborted, true);
    },
  },
  {
    name: "isolation: keeps clients and their requests separate",
    async run() {
      const first = mockHyperliquid({ allMids: () => ({ BTC: "100" }) });
      const second = mockHyperliquid({ allMids: () => ({ BTC: "200" }) });
      const [a, b] = await Promise.all([
        readQuote(first.client, "BTC"),
        readQuote(second.client, "BTC"),
      ]);
      assert.equal(a.mid, 100);
      assert.equal(b.mid, 200);
      assert.equal(first.count("allMids"), 1);
      assert.equal(second.count("allMids"), 1);
      await assert.rejects(
        first.client.getCandles({
          coin: "BTC",
          interval: "1h",
          startTime: 0,
          endTime: 1,
        }),
        /Unexpected Hyperliquid request: candleSnapshot/,
      );
    },
  },
  {
    name: "orders: sends the requested limit order and reads a resting result",
    async run() {
      const mock = orderMock(async () => ({
        status: "ok",
        response: {
          type: "order",
          data: { statuses: [{ resting: { oid: 101 } }] },
        },
      }));
      assert.deepEqual(await placeLimitOrder(mock.client, orderRequest), {
        state: "resting",
        orderId: 101,
      });
      assert.deepEqual(mock.submitted, [orderRequest]);
    },
  },
  {
    name: "orders: reads a filled result",
    async run() {
      const mock = orderMock(async () => ({
        status: "ok",
        response: {
          type: "order",
          data: {
            statuses: [
              { filled: { oid: 102, avgPx: "60000", totalSz: "0.001" } },
            ],
          },
        },
      }));
      assert.deepEqual(await placeLimitOrder(mock.client, orderRequest), {
        state: "filled",
        orderId: 102,
        size: "0.001",
      });
    },
  },
  {
    name: "orders: detects an individual rejection in a successful response",
    async run() {
      const mock = orderMock(async () => ({
        status: "ok",
        response: {
          type: "order",
          data: { statuses: [{ error: "Post only order would have matched" }] },
        },
      }));
      assert.deepEqual(await placeLimitOrder(mock.client, orderRequest), {
        state: "rejected",
        reason: "Post only order would have matched",
      });
    },
  },
  {
    name: "orders: detects a top-level rejection",
    async run() {
      const mock = orderMock(async () => ({
        status: "err",
        response: "Order rejected",
      }));
      assert.deepEqual(await placeLimitOrder(mock.client, orderRequest), {
        state: "rejected",
        reason: "Order rejected",
      });
    },
  },
  {
    name: "orders: rejects invalid input without submitting",
    async run() {
      const mock = orderMock(async () => {
        throw new Error("Should not submit");
      });
      for (const request of [
        { ...orderRequest, price: "0" },
        { ...orderRequest, size: "-1" },
        { ...orderRequest, size: "abc" },
        { ...orderRequest, clientOrderId: "invalid" },
      ]) {
        await assert.rejects(placeLimitOrder(mock.client, request));
      }
      assert.equal(mock.submitted.length, 0);
    },
  },
  {
    name: "orders: checks the client order ID after a lost response",
    async run() {
      const mock = orderMock(async () => {
        throw new Error("Connection lost after sending");
      });
      const placement = await placeLimitOrder(mock.client, orderRequest);
      assert.deepEqual(placement, { state: "unknown", clientOrderId });
      assert.equal(await resolvePlacement(mock.client, placement), "unknown");
      assert.deepEqual(mock.lookups, [clientOrderId]);
      assert.equal(mock.submitted.length, 1);
    },
  },
  {
    name: "orders: treats a response without an order status as unknown",
    async run() {
      const mock = orderMock(async () => ({
        status: "ok",
        response: { type: "order", data: { statuses: [] } },
      }));
      assert.deepEqual(await placeLimitOrder(mock.client, orderRequest), {
        state: "unknown",
        clientOrderId,
      });
    },
  },
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function runTests(filter?: string) {
  const selected = tests.filter(
    (test) => !filter || test.name.toLowerCase().includes(filter.toLowerCase()),
  );
  if (selected.length === 0) {
    throw new Error("No tests match: " + String(filter));
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Network access is disabled during offline tests");
  };
  const results: Array<{
    name: string;
    passed: boolean;
    durationMs: number;
    error?: string;
  }> = [];
  try {
    for (const test of selected) {
      const start = performance.now();
      try {
        await test.run();
        results.push({
          name: test.name,
          passed: true,
          durationMs: Math.round(performance.now() - start),
        });
        console.log("PASS " + test.name);
      } catch (error) {
        results.push({
          name: test.name,
          passed: false,
          durationMs: Math.round(performance.now() - start),
          error: errorMessage(error),
        });
        console.error("FAIL " + test.name + ": " + errorMessage(error));
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  const failed = results.filter((r) => !r.passed).length;
  return {
    total: results.length,
    passed: results.length - failed,
    failed,
    results,
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      filter: { type: "string" },
      report: { type: "string" },
      format: { type: "string" },
      coin: { type: "string" },
      mainnet: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "test";
  if (values.help) {
    console.log(
      [
        "Usage:",
        "  node hyperliquid-api-testing.ts list",
        "  node hyperliquid-api-testing.ts test [--filter text] [--report file] [--format json|junit]",
        "  node hyperliquid-api-testing.ts live [--coin BTC] [--mainnet]",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Unexpected argument");
  if (command === "list") {
    for (const test of tests) console.log(test.name);
    return;
  }
  if (command === "live") {
    const client = new RestClient(
      { testnet: !values.mainnet },
      { timeout: 10_000 },
    );
    const quote = await readQuote(client, values.coin ?? "BTC");
    assert.ok(quote.mid > 0, "Expected a positive mid price");
    if (quote.bid !== null && quote.ask !== null) {
      assert.ok(quote.ask >= quote.bid, "Expected a non-crossed order book");
    }
    console.log(
      JSON.stringify(
        { network: values.mainnet ? "mainnet" : "testnet", ...quote },
        null,
        2,
      ),
    );
    return;
  }
  if (command !== "test") throw new Error("Unknown command: " + command);
  const format = values.format ?? "json";
  if (format !== "json" && format !== "junit") {
    throw new Error("--format must be json or junit");
  }
  if (values.format && !values.report) {
    throw new Error("--format requires --report");
  }
  const report = await runTests(values.filter);
  console.log(
    report.total +
      " tests: " +
      report.passed +
      " passed, " +
      report.failed +
      " failed",
  );
  if (values.report) {
    const content =
      format === "json"
        ? JSON.stringify(report, null, 2) + "\n"
        : [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<testsuite name="hyperliquid" tests="' +
              report.total +
              '" failures="' +
              report.failed +
              '">',
            ...report.results.map(
              (r) =>
                '  <testcase classname="hyperliquid" name="' +
                xml(r.name) +
                '" time="' +
                r.durationMs / 1000 +
                '">' +
                (r.passed
                  ? ""
                  : '<failure message="' + xml(r.error ?? "Failed") + '"/>') +
                "</testcase>",
            ),
            "</testsuite>",
            "",
          ].join("\n");
    await writeFile(values.report, content, "utf8");
  }
  if (report.failed > 0) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
