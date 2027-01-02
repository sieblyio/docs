import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type ExchangeResponse,
  type FrontendOpenOrder,
  type SubmitTrailingStopRequest,
} from "@siebly/hyperliquid-api";

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    user: { type: "string" },
    coin: { type: "string" },
    percent: { type: "string" },
    distance: { type: "string" },
    size: { type: "string" },
    activation: { type: "string" },
    side: { type: "string" },
    entry: { type: "boolean", default: false },
    oid: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8787" },
    testnet: { type: "boolean", default: false },
    execute: { type: "boolean", default: false },
  },
});

interface Market {
  coin: string;
  assetId: number;
  dex: string;
  szDecimals: number;
}

function decimal(value: string, name: string): number {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))
    throw new Error(name + " must be a positive decimal number");
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(name + " must be a positive decimal number");
  return n;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Specify " + name);
  return value;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function check<T>(response: ExchangeResponse<T>): void {
  if (response.status === "err") throw new Error(response.response);
}

async function market(client: RestClient, input: string): Promise<Market> {
  const asset = await client.resolveAsset(input);
  if (asset.kind !== "perp" && asset.kind !== "hip3")
    throw new Error("Trailing stops are available for perpetual markets only");
  const coin = asset.canonicalName;
  return {
    coin,
    assetId: asset.assetId,
    dex: coin.includes(":") ? coin.split(":")[0]! : "",
    szDecimals: asset.szDecimals ?? 0,
  };
}

function flatten(orders: FrontendOpenOrder[]): FrontendOpenOrder[] {
  return orders.flatMap((o) => [o, ...flatten(o.children ?? [])]);
}

async function snapshot(client: RestClient, user: string, dex: string) {
  const [summary, orders, mids] = await Promise.all([
    client.getPerpAccountSummary({ user, dex }),
    client.getFrontendOpenOrders({ user, dex }),
    client.getAllMids({ dex }),
  ]);
  return {
    time: new Date().toISOString(),
    network: v.testnet ? "testnet" : "mainnet",
    user,
    dex: dex || "default",
    positions: summary.assetPositions
      .filter(({ position }) => Number(position.szi) !== 0)
      .map(({ position }) => {
        const size = Number(position.szi);
        const mid = mids[position.coin];
        return {
          coin: position.coin,
          side: size > 0 ? "long" : "short",
          size: position.szi.replace(/^-/, ""),
          entryPrice: position.entryPx,
          midPrice: mid ?? null,
          exitOrders: flatten(orders)
            .filter(
              (o) =>
                o.coin === position.coin &&
                o.reduceOnly &&
                o.side === (size > 0 ? "A" : "B"),
            )
            .map((o) => o.oid),
        };
      }),
    orders: flatten(orders).map((o) => ({
      oid: o.oid,
      coin: o.coin,
      side: o.side === "B" ? "buy" : "sell",
      type: o.orderType,
      size: o.sz,
      reduceOnly: o.reduceOnly,
      trigger: o.isTrigger,
      triggerPrice: o.triggerPx,
      condition: o.triggerCondition,
      positionTpsl: o.isPositionTpsl,
    })),
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[c] ?? c;
  });
}

function table(rows: object[]): string {
  const first = rows[0];
  if (!first) return "<p>No data.</p>";
  const keys = Object.keys(first);
  return (
    "<table><thead><tr>" +
    keys.map((k) => "<th>" + escapeHtml(k) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          keys
            .map((k) => {
              const value: unknown = Reflect.get(row, k);
              return (
                "<td>" +
                escapeHtml(Array.isArray(value) ? value.join(", ") : value) +
                "</td>"
              );
            })
            .join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "show";
  if (
    positionals.length > 1 ||
    !["place", "show", "status", "cancel", "serve"].includes(command)
  )
    throw new Error("Usage: place | show | status | cancel | serve");

  const needsUser = !(command === "place" && !v.execute && v.entry);
  const input = v.user ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const user = input?.trim().toLowerCase() ?? "";
  if ((needsUser || input) && !/^0x[0-9a-f]{40}$/.test(user))
    throw new Error(
      "Pass a valid public account address with --user or set HYPERLIQUID_ACCOUNT_ADDRESS",
    );
  const testnet = v.testnet ?? false;
  const client = new RestClient(
    user ? { testnet, accountAddress: user } : { testnet },
  );

  function signer(): RestClient {
    const privateKey = required(
      process.env.HYPERLIQUID_API_WALLET_KEY,
      "HYPERLIQUID_API_WALLET_KEY",
    );
    return new RestClient({ testnet, accountAddress: user, privateKey });
  }

  if (command === "place") {
    const m = await market(client, required(v.coin, "--coin"));
    if ((v.percent === undefined) === (v.distance === undefined))
      throw new Error("Specify exactly one of --percent or --distance");
    let retracement: SubmitTrailingStopRequest["retracement"];
    if (v.percent !== undefined) {
      const pct = decimal(v.percent, "--percent");
      if (pct >= 100) throw new Error("--percent must be less than 100");
      if ((v.percent.split(".")[1]?.length ?? 0) > 3)
        throw new Error("--percent supports up to three decimal places");
      retracement = { pct: v.percent + "%" };
    } else {
      const distance = required(v.distance, "--distance");
      decimal(distance, "--distance");
      retracement = { px: distance };
    }

    const mids = await client.getAllMids({ dex: m.dex });
    const mid = decimal(
      required(mids[m.coin], "a current price for " + m.coin),
      "mid price",
    );
    let isBuy: boolean;
    let size: string;

    if (v.entry) {
      if (v.side !== "buy" && v.side !== "sell")
        throw new Error("--entry requires --side buy or --side sell");
      isBuy = v.side === "buy";
      size = required(v.size, "--size");
    } else {
      if (v.side !== undefined)
        throw new Error(
          "An exit derives its side from the open position. Use --entry with --side for a non-reduce-only order.",
        );
      const role = await client.getUserRole({ user });
      if (role.role === "agent")
        throw new Error(
          "This address is an API wallet. Pass the main account address: " +
            role.data.user,
        );
      const summary = await client.getPerpAccountSummary({ user, dex: m.dex });
      const position = summary.assetPositions.find(
        (p) => p.position.coin === m.coin && Number(p.position.szi) !== 0,
      )?.position;
      if (!position)
        throw new Error("No open " + m.coin + " position for this account");
      isBuy = Number(position.szi) < 0;
      const held = position.szi.replace(/^-/, "");
      size = v.size ?? held;
      if (decimal(size, "--size") > decimal(held, "position size"))
        throw new Error("--size exceeds the open position of " + held);
    }
    decimal(size, "--size");
    if ((size.split(".")[1]?.replace(/0+$/, "").length ?? 0) > m.szDecimals)
      throw new Error(
        m.coin + " supports up to " + m.szDecimals + " decimal places for size",
      );

    const activation = v.activation ?? null;
    if (activation !== null) decimal(activation, "--activation");
    const reference = activation === null ? mid : Number(activation);
    const gap =
      "pct" in retracement
        ? (reference * Number(v.percent)) / 100
        : Number(v.distance);
    // isBuy closes a short; a sell closes a long. For entries the same
    // directional calculation is only indicative, so omit the estimate.
    const initialTrigger = isBuy ? reference + gap : reference - gap;
    if (!v.entry && (!Number.isFinite(initialTrigger) || initialTrigger <= 0))
      throw new Error(
        "The trailing distance must be smaller than the reference price",
      );

    const order: SubmitTrailingStopRequest = {
      asset: m.assetId,
      isBuy,
      reduceOnly: !v.entry,
      sz: size,
      activationPx: activation,
      retracement,
    };
    print({
      network: testnet ? "testnet" : "mainnet",
      coin: m.coin,
      midPrice: mid,
      order,
      initialExitTriggerEstimate: v.entry ? null : initialTrigger,
      submitted: false,
    });
    if (!v.execute) {
      console.error("Preview only. Add --execute to submit this order.");
      return;
    }
    if (!v.entry) {
      const open = flatten(
        await client.getFrontendOpenOrders({ user, dex: m.dex }),
      );
      const existing = open.filter(
        (o) =>
          o.coin === m.coin && /trailing/i.test(o.orderType) && o.reduceOnly,
      );
      if (existing.length)
        throw new Error(
          "A trailing stop already exists for " +
            m.coin +
            ": " +
            existing.map((o) => o.oid).join(", ") +
            ". Cancel it before submitting another.",
        );
    }
    const response = await signer().submitTrailingStop(order);
    check(response);
    print({ submitted: true, response });
    return;
  }

  if (command === "status" || command === "cancel") {
    const oidText = required(v.oid, "--oid");
    if (!/^\d+$/.test(oidText) || !Number.isSafeInteger(Number(oidText)))
      throw new Error("--oid must be a numeric order ID");
    const oid = Number(oidText);
    if (command === "status") {
      print(await client.getOrderStatus({ user, oid }));
      return;
    }
    const m = await market(client, required(v.coin, "--coin"));
    const open = flatten(
      await client.getFrontendOpenOrders({ user, dex: m.dex }),
    );
    const order = open.find((o) => o.oid === oid && o.coin === m.coin);
    if (!order) throw new Error("No open order " + oid + " for " + m.coin);
    if (!v.execute) {
      print({ action: "cancel", coin: m.coin, order, submitted: false });
      console.error("Preview only. Add --execute to cancel this order.");
      return;
    }
    const response = await signer().cancelOrders({
      cancels: [{ a: m.assetId, o: oid }],
    });
    check(response);
    if (response.status === "ok") {
      for (const status of response.response.data.statuses) {
        if (status !== "success") throw new Error(status.error);
      }
    }
    print({ submitted: true, response });
    return;
  }

  let dex = "";
  if (v.coin) {
    const m = await market(client, v.coin);
    dex = m.dex;
  }
  if (command === "show") {
    const data = await snapshot(client, user, dex);
    if (v.out) {
      const out = resolve(v.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(data, null, 2) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
      console.log("Saved " + out);
    } else print(data);
    return;
  }

  const port = Number(v.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("--port must be between 1 and 65535");
  let latest = await snapshot(client, user, dex);
  let stopped = false;
  const server = createServer((req, res) => {
    if (req.url === "/data") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(latest));
      return;
    }
    if (req.url !== "/") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(
      '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="10"><title>Hyperliquid positions and stop orders</title><style>body{font-family:system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}</style><h1>Hyperliquid positions and stop orders</h1><p>' +
        escapeHtml(latest.network + ", " + latest.dex + ", " + latest.time) +
        "</p><h2>Positions</h2>" +
        table(latest.positions) +
        "<h2>Open orders</h2>" +
        table(latest.orders) +
        "</html>",
    );
  });
  server.listen(port, "127.0.0.1", () => {
    console.log("Dashboard: http://127.0.0.1:" + port);
  });
  process.on("SIGINT", () => {
    stopped = true;
    server.close();
  });
  process.on("SIGTERM", () => {
    stopped = true;
    server.close();
  });
  while (!stopped) {
    await sleep(10000);
    if (stopped) break;
    try {
      latest = await snapshot(client, user, dex);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
