import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  type GetCandlesRequest,
  type CancelOrdersRequest,
  type SubmitLimitOrderRequest,
  type SubmitMarketOrderRequest,
  type OrderSide,
} from "@siebly/hyperliquid-api";

type Json = Record<string, unknown>;

class InputError extends Error {}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function object(value: unknown, name = "Request"): Json {
  if (!isObject(value)) throw new InputError(name + " must be a JSON object.");
  return value;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function only(p: Json, fields: string[]): void {
  for (const key of Object.keys(p)) {
    if (!fields.includes(key))
      throw new InputError("Unsupported field: " + key + ".");
  }
}

function text(p: Json, key: string): string {
  const value = p[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new InputError(key + " must be a non-empty string.");
  }
  return value;
}

function integer(p: Json, key: string): number {
  const value = p[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new InputError(key + " must be a non-negative integer.");
  }
  return value;
}

function dex(p: Json): { dex?: string } {
  if (p.dex === undefined) return {};
  if (typeof p.dex !== "string") throw new InputError("dex must be a string.");
  return { dex: p.dex };
}

function user(p: Json): string {
  const value = text(p, "user");
  if (!/^0x[\da-fA-F]{40}$/.test(value)) {
    throw new InputError(
      "user must be a 0x address with 40 hexadecimal characters.",
    );
  }
  return value;
}

function range(p: Json): { startTime: number; endTime?: number } {
  const startTime = integer(p, "startTime");
  if (p.endTime === undefined) return { startTime };
  const endTime = integer(p, "endTime");
  if (endTime < startTime)
    throw new InputError("endTime must not be before startTime.");
  return { startTime, endTime };
}

const intervals: readonly GetCandlesRequest["interval"][] = [
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "8h",
  "12h",
  "1d",
  "3d",
  "1w",
  "1M",
];

function orderId(p: Json): number | string {
  const value = p.oid;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return value;
  if (typeof value === "string" && /^0x[\da-fA-F]{32}$/.test(value))
    return value;
  throw new InputError(
    "oid must be a numeric order ID or a 0x client order ID.",
  );
}

export type PreparedRequest = {
  type: string;
  key: string;
  execute: () => Promise<unknown>;
};

interface Definition {
  method: string;
  fields: string[];
  run: (client: RestClient, p: Json) => Promise<unknown>;
}

function definition(
  method: keyof RestClient,
  fields: string[],
  run: (client: RestClient, p: Json) => Promise<unknown>,
): Definition {
  return { method, fields, run };
}

const definitions = new Map<string, Definition>([
  [
    "allMids",
    definition("getAllMids", ["dex"], (c, p) => c.getAllMids(dex(p))),
  ],
  [
    "meta",
    definition("getPerpMetadata", ["dex"], (c, p) => c.getPerpMetadata(dex(p))),
  ],
  [
    "metaAndAssetCtxs",
    definition("getPerpAssetContexts", ["dex"], (c, p) =>
      c.getPerpAssetContexts(dex(p)),
    ),
  ],
  ["perpDexs", definition("getPerpDexs", [], (c) => c.getPerpDexs())],
  ["spotMeta", definition("getSpotMetadata", [], (c) => c.getSpotMetadata())],
  [
    "spotMetaAndAssetCtxs",
    definition("getSpotAssetContexts", [], (c) => c.getSpotAssetContexts()),
  ],
  [
    "l2Book",
    definition("getOrderBook", ["coin", "nSigFigs"], (c, p) => {
      const coin = text(p, "coin");
      const n = p.nSigFigs;
      if (n === undefined || n === null) return c.getOrderBook({ coin });
      if (n !== 2 && n !== 3 && n !== 4 && n !== 5) {
        throw new InputError("nSigFigs must be 2, 3, 4, 5 or null.");
      }
      return c.getOrderBook({ coin, nSigFigs: n });
    }),
  ],
  [
    "candleSnapshot",
    definition("getCandles", ["req"], (c, p) => c.getCandles(candleParams(p))),
  ],
  [
    "recentTrades",
    definition("getRecentTrades", ["coin"], (c, p) =>
      c.getRecentTrades({ coin: text(p, "coin") }),
    ),
  ],
  [
    "fundingHistory",
    definition("getFundingHistory", ["coin", "startTime", "endTime"], (c, p) =>
      c.getFundingHistory({ coin: text(p, "coin"), ...range(p) }),
    ),
  ],
  [
    "clearinghouseState",
    definition("getPerpAccountSummary", ["user", "dex"], (c, p) =>
      c.getPerpAccountSummary({ user: user(p), ...dex(p) }),
    ),
  ],
  [
    "spotClearinghouseState",
    definition("getSpotBalances", ["user"], (c, p) =>
      c.getSpotBalances({ user: user(p) }),
    ),
  ],
  [
    "openOrders",
    definition("getOpenOrders", ["user", "dex"], (c, p) =>
      c.getOpenOrders({ user: user(p), ...dex(p) }),
    ),
  ],
  [
    "frontendOpenOrders",
    definition("getFrontendOpenOrders", ["user", "dex"], (c, p) =>
      c.getFrontendOpenOrders({ user: user(p), ...dex(p) }),
    ),
  ],
  [
    "orderStatus",
    definition("getOrderStatus", ["user", "oid"], (c, p) =>
      c.getOrderStatus({ user: user(p), oid: orderId(p) }),
    ),
  ],
  [
    "historicalOrders",
    definition("getOrderHistory", ["user"], (c, p) =>
      c.getOrderHistory({ user: user(p) }),
    ),
  ],
  [
    "userFills",
    definition("getUserFills", ["user", "aggregateByTime"], (c, p) => {
      if (
        p.aggregateByTime !== undefined &&
        typeof p.aggregateByTime !== "boolean"
      ) {
        throw new InputError("aggregateByTime must be true or false.");
      }
      return c.getUserFills({
        user: user(p),
        ...(p.aggregateByTime === undefined
          ? {}
          : { aggregateByTime: p.aggregateByTime }),
      });
    }),
  ],
  [
    "userFillsByTime",
    definition("getUserFillsByTime", ["user", "startTime", "endTime"], (c, p) =>
      c.getUserFillsByTime({ user: user(p), ...range(p) }),
    ),
  ],
  [
    "userFunding",
    definition(
      "getUserFundingHistory",
      ["user", "startTime", "endTime"],
      (c, p) => c.getUserFundingHistory({ user: user(p), ...range(p) }),
    ),
  ],
  [
    "portfolio",
    definition("getPortfolio", ["user"], (c, p) =>
      c.getPortfolio({ user: user(p) }),
    ),
  ],
]);

function candleParams(p: Json): GetCandlesRequest {
  const req = object(p.req, "req");
  only(req, ["coin", "interval", "startTime", "endTime"]);
  const input = text(req, "interval");
  const interval = intervals.find((item) => item === input);
  if (!interval)
    throw new InputError(
      "Use a candle interval from: " + intervals.join(", ") + ".",
    );
  return { coin: text(req, "coin"), interval, ...range(req) };
}

export function catalogue(): {
  type: string;
  method: string;
  fields: string[];
}[] {
  return [...definitions].map(([type, d]) => ({
    type,
    method: d.method,
    fields: d.fields,
  }));
}

// Validate the whole request before contacting Hyperliquid. The typed SDK
// calls below perform their own checks when the request is executed.
export async function prepareInfo(
  client: RestClient,
  input: unknown,
): Promise<PreparedRequest> {
  const p = object(input);
  const type = text(p, "type");
  const d = definitions.get(type);
  if (!d) throw new InputError("Unsupported info request type: " + type + ".");
  only(p, ["type", ...d.fields]);
  validate(type, p);
  const sorted = Object.keys(p)
    .sort()
    .map((key) => [key, p[key]]);
  return {
    type,
    key: JSON.stringify(sorted, (_key, value: unknown) => {
      if (!isObject(value)) return value;
      return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
      );
    }),
    execute: () => d.run(client, p),
  };
}

function validate(type: string, p: Json): void {
  if ("dex" in p) dex(p);
  if (
    "coin" in p ||
    ["l2Book", "recentTrades", "fundingHistory"].includes(type)
  )
    text(p, "coin");
  const account = [
    "clearinghouseState",
    "spotClearinghouseState",
    "openOrders",
    "frontendOpenOrders",
    "orderStatus",
    "historicalOrders",
    "userFills",
    "userFillsByTime",
    "userFunding",
    "portfolio",
  ];
  if (account.includes(type)) user(p);
  if (["fundingHistory", "userFillsByTime", "userFunding"].includes(type))
    range(p);
  if (type === "candleSnapshot") candleParams(p);
  if (type === "orderStatus") orderId(p);
  if (
    type === "userFills" &&
    p.aggregateByTime !== undefined &&
    typeof p.aggregateByTime !== "boolean"
  ) {
    throw new InputError("aggregateByTime must be true or false.");
  }
  if (type === "l2Book" && p.nSigFigs !== undefined && p.nSigFigs !== null) {
    if (![2, 3, 4, 5].includes(integer(p, "nSigFigs"))) {
      throw new InputError("nSigFigs must be 2, 3, 4, 5 or null.");
    }
  }
}

// #region queries
export async function query(
  client: RestClient,
  input: unknown,
): Promise<unknown> {
  const request = await prepareInfo(client, input);
  return request.execute();
}
// #endregion queries

// #region batches
export type BatchResult =
  | { index: number; type: string; ok: true; data: unknown }
  | { index: number; type: string; ok: false; error: string };

export async function batch(
  client: RestClient,
  input: unknown,
  concurrency = 3,
): Promise<BatchResult[]> {
  if (!Array.isArray(input) || input.length === 0 || input.length > 20) {
    throw new InputError(
      "A batch must contain between 1 and 20 info requests.",
    );
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5) {
    throw new InputError("Concurrency must be an integer from 1 to 5.");
  }
  const prepared = await Promise.all(
    input.map((item: unknown) => prepareInfo(client, item)),
  );
  const results: BatchResult[] = new Array<BatchResult>(prepared.length);
  const shared = new Map<string, Promise<unknown>>();
  let next = 0;
  async function worker(): Promise<void> {
    while (next < prepared.length) {
      const index = next++;
      const request = prepared[index];
      if (!request) continue;
      try {
        let pending = shared.get(request.key);
        if (!pending) {
          pending = request.execute();
          shared.set(request.key, pending);
        }
        results[index] = {
          index,
          type: request.type,
          ok: true,
          data: await pending,
        };
      } catch (error) {
        results[index] = {
          index,
          type: request.type,
          ok: false,
          error: message(error),
        };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, prepared.length) }, () =>
      worker(),
    ),
  );
  return results;
}
// #endregion batches

// #region server
export function createInfoServer(
  client: RestClient,
  cacheMs = 2000,
): ReturnType<typeof createServer> {
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const pending = new Map<string, Promise<unknown>>();
  let activeBatches = 0;

  function cached(request: PreparedRequest): Promise<unknown> {
    const now = Date.now();
    const hit = cache.get(request.key);
    if (hit && hit.expires > now) return hit.value;
    cache.delete(request.key);
    const existing = pending.get(request.key);
    if (existing) return existing;
    const value = request.execute();
    pending.set(request.key, value);
    value.then(
      () => {
        pending.delete(request.key);
        if (cacheMs <= 0) return;
        if (cache.size >= 200) {
          const first = cache.keys().next().value;
          if (first !== undefined) cache.delete(first);
        }
        cache.set(request.key, { expires: Date.now() + cacheMs, value });
      },
      () => {
        pending.delete(request.key);
      },
    );
    return value;
  }

  function send(res: ServerResponse, status: number, data: unknown): void {
    if (res.destroyed) return;
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(data));
  }

  async function body(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer: Buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > 32_768) throw new InputError("Request body exceeds 32 KB.");
      chunks.push(buffer);
    }
    try {
      const parsed: unknown = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      );
      return parsed;
    } catch {
      throw new InputError("Request body must be valid JSON.");
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        send(res, 403, { error: "Use the local server address." });
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== "http://" + host) {
        send(res, 403, { error: "Cross-origin requests are not accepted." });
        return;
      }
      if (req.method === "GET" && req.url === "/api/requests") {
        send(res, 200, catalogue());
        return;
      }
      if (
        req.method !== "POST" ||
        (req.url !== "/api/info" && req.url !== "/api/batch")
      ) {
        send(res, 404, { error: "Not found." });
        return;
      }
      if (
        req.headers["content-type"]?.split(";")[0]?.trim() !==
        "application/json"
      ) {
        send(res, 415, { error: "Send Content-Type: application/json." });
        return;
      }
      if (activeBatches >= 4) {
        send(res, 503, { error: "The server is busy. Try again later." });
        return;
      }
      activeBatches++;
      try {
        const input = await body(req);
        if (req.url === "/api/info") {
          send(res, 200, await cached(await prepareInfo(client, input)));
          return;
        }
        if (!Array.isArray(input) || input.length === 0 || input.length > 20) {
          throw new InputError(
            "A batch must contain between 1 and 20 info requests.",
          );
        }
        const prepared = await Promise.all(
          input.map((item: unknown) => prepareInfo(client, item)),
        );
        const results: BatchResult[] = new Array<BatchResult>(prepared.length);
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(3, prepared.length) }, async () => {
            while (next < prepared.length) {
              const index = next++;
              const request = prepared[index];
              if (!request) continue;
              try {
                results[index] = {
                  index,
                  type: request.type,
                  ok: true,
                  data: await cached(request),
                };
              } catch (error) {
                results[index] = {
                  index,
                  type: request.type,
                  ok: false,
                  error: message(error),
                };
              }
            }
          }),
        );
        send(res, 200, results);
      } catch (error) {
        send(res, error instanceof InputError ? 400 : 502, {
          error: message(error),
        });
      } finally {
        activeBatches--;
      }
    })().catch((error: unknown) => {
      send(res, 500, { error: message(error) });
    });
  });
  server.requestTimeout = 30_000;
  return server;
}
// #endregion server

function decimal(p: Json, key: string): string {
  const value = text(p, key);
  if (
    !/^\d+(\.\d+)?$/.test(value) ||
    !Number.isFinite(Number(value)) ||
    Number(value) <= 0
  ) {
    throw new InputError(key + " must be a positive decimal string.");
  }
  return value;
}

function newClientOrderId(): string {
  return "0x" + randomBytes(16).toString("hex");
}

// #region exchange
export type ExchangeAction =
  | { action: "limit"; params: SubmitLimitOrderRequest }
  | { action: "market"; params: SubmitMarketOrderRequest }
  | { action: "cancel"; params: CancelOrdersRequest };

export function exchangeAction(
  command: string,
  input: unknown,
): ExchangeAction {
  const p = object(input);
  if (command === "cancel") {
    only(p, ["coin", "oid"]);
    return {
      action: "cancel",
      params: { cancels: [{ a: text(p, "coin"), o: integer(p, "oid") }] },
    };
  }
  only(p, [
    "coin",
    "side",
    "price",
    "size",
    "postOnly",
    "reduceOnly",
    "clientOrderId",
  ]);
  const side = text(p, "side");
  if (side !== "buy" && side !== "sell")
    throw new InputError("side must be buy or sell.");
  if (p.postOnly !== undefined && typeof p.postOnly !== "boolean") {
    throw new InputError("postOnly must be true or false.");
  }
  if (p.reduceOnly !== undefined && typeof p.reduceOnly !== "boolean") {
    throw new InputError("reduceOnly must be true or false.");
  }
  const clientOrderId =
    p.clientOrderId === undefined
      ? newClientOrderId()
      : text(p, "clientOrderId");
  if (!/^0x[\da-fA-F]{32}$/.test(clientOrderId)) {
    throw new InputError(
      "clientOrderId must be 0x followed by 32 hexadecimal characters.",
    );
  }
  const checkedSide: OrderSide = side;
  const common = {
    symbol: text(p, "coin"),
    side: checkedSide,
    size: decimal(p, "size"),
    clientOrderId,
    reduceOnly: p.reduceOnly === true,
  };
  if (command === "market") {
    if (p.price !== undefined || p.postOnly !== undefined) {
      throw new InputError(
        "Market orders do not accept price or postOnly in this program.",
      );
    }
    return { action: "market", params: { ...common, maxSlippage: 0.005 } };
  }
  if (command !== "limit") throw new InputError("Unknown exchange action.");
  return {
    action: "limit",
    params: {
      ...common,
      price: decimal(p, "price"),
      postOnly: p.postOnly !== false,
    },
  };
}

export async function sendAction(
  client: Pick<
    RestClient,
    "submitLimitOrder" | "submitMarketOrder" | "cancelOrders"
  >,
  request: ExchangeAction,
): Promise<unknown> {
  if (request.action === "cancel") {
    const result = await client.cancelOrders(request.params);
    if (result.status === "err") throw new Error(result.response);
    const statuses = result.response.data.statuses;
    if (
      statuses.length !== request.params.cancels.length ||
      statuses.some((s) => s !== "success")
    ) {
      throw new Error(
        "Cancellation was not confirmed: " + JSON.stringify(statuses),
      );
    }
    return result;
  }
  const result =
    request.action === "limit"
      ? await client.submitLimitOrder(request.params)
      : await client.submitMarketOrder(request.params);
  if (result.status === "err") throw new Error(result.response);
  const statuses = result.response.data.statuses;
  if (statuses.length === 0)
    throw new Error("Hyperliquid returned no order status.");
  for (const status of statuses) {
    if ("error" in status)
      throw new Error("Hyperliquid rejected the order: " + status.error);
  }
  return result;
}
// #endregion exchange

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new InputError("Set " + name + ".");
  return value;
}

function cliInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new InputError(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: "string" },
      file: { type: "string" },
      user: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string" },
      timeout: { type: "string" },
      cache: { type: "string" },
      port: { type: "string" },
      seconds: { type: "string" },
      testnet: { type: "boolean", default: false },
      mainnet: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "list";
  if (positionals.length > 1)
    throw new InputError(
      "Supply one command. Run list to see supported requests.",
    );
  if (values.testnet && values.mainnet)
    throw new InputError("Choose either --testnet or --mainnet.");
  const trading = ["limit", "market", "cancel"].includes(command);
  if (values.execute && !trading)
    throw new InputError("--execute applies only to limit, market and cancel.");
  const testnet = trading ? !values.mainnet : Boolean(values.testnet);
  const network = {
    timeout: cliInteger(values.timeout, 10_000, 1000, 60_000, "timeout"),
  };

  async function input(): Promise<unknown> {
    if ((values.json === undefined) === (values.file === undefined)) {
      throw new InputError("Supply either --json or --file.");
    }
    const source =
      values.file !== undefined
        ? await readFile(values.file, "utf8")
        : values.json ?? "";
    try {
      const parsed: unknown = JSON.parse(source);
      return parsed;
    } catch {
      throw new InputError("Input must be valid JSON.");
    }
  }

  async function output(data: unknown): Promise<void> {
    const content = JSON.stringify(data, null, 2) + "\n";
    if (values.out) {
      await writeFile(values.out, content, { flag: "wx" });
      console.error("Saved " + values.out);
    } else {
      process.stdout.write(content);
    }
  }

  if (trading) {
    const action = exchangeAction(command, await input());
    const environment = testnet ? "testnet" : "mainnet";
    if (!values.execute) {
      await output({ environment, submitted: false, ...action });
      return;
    }
    const accountAddress = user({
      user: requiredEnv("HYPERLIQUID_ACCOUNT_ADDRESS"),
    });
    const client = new RestClient(
      {
        testnet,
        accountAddress,
        privateKey: requiredEnv("HYPERLIQUID_API_WALLET_KEY"),
      },
      network,
    );
    const id =
      action.action === "cancel"
        ? action.params.cancels[0]?.o
        : action.params.clientOrderId;
    console.error(
      "Sending " + action.action + " on " + environment + "; order ID: " + id,
    );
    try {
      await output(await sendAction(client, action));
    } catch (error) {
      throw new Error(
        message(error) +
          ". Check order status for " +
          id +
          " before sending another action.",
      );
    }
    return;
  }

  const client = new RestClient({}, network);
  if (command === "list") {
    await output(catalogue());
  } else if (command === "query") {
    let request = await input();
    if (values.user !== undefined)
      request = { ...object(request), user: user({ user: values.user }) };
    await output(await query(client, request));
  } else if (command === "batch" || command === "account") {
    let requests: unknown;
    if (command === "account") {
      const address = user({ user: values.user });
      requests = [
        "clearinghouseState",
        "spotClearinghouseState",
        "openOrders",
        "userFills",
      ].map((type) => ({ type, user: address }));
    } else {
      requests = await input();
    }
    const results = await batch(
      client,
      requests,
      cliInteger(values.concurrency, 3, 1, 5, "concurrency"),
    );
    await output(results);
    if (results.some((result) => !result.ok)) process.exitCode = 1;
  } else if (command === "serve") {
    const port = cliInteger(values.port, 8789, 0, 65535, "port");
    const server = createInfoServer(
      client,
      cliInteger(values.cache, 2000, 0, 60_000, "cache"),
    );
    const seconds =
      values.seconds === undefined
        ? undefined
        : cliInteger(values.seconds, 60, 1, 86_400, "seconds");
    await new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const stop = (): void => {
        if (timer) clearTimeout(timer);
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        server.closeAllConnections();
        server.close(() => resolve());
      };
      server.once("error", (error) => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        reject(error);
      });
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        console.error(
          "Hyperliquid " +
            (testnet ? "Testnet" : "Mainnet") +
            " REST API: http://127.0.0.1:" +
            (address && typeof address === "object" ? address.port : port),
        );
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        if (seconds !== undefined) timer = setTimeout(stop, seconds * 1000);
      });
    });
  } else {
    throw new InputError(
      "Choose list, query, batch, account, serve, limit, market or cancel.",
    );
  }
}

if (
  /^hyperliquid-rest-api\.(ts|mts|js|mjs)$/.test(
    basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
