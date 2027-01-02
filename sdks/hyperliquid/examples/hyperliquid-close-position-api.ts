import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  type FrontendOpenOrder,
  type OrderBookResponse,
  type PerpPosition,
  type SubmitLimitOrderRequest,
  type SubmitMarketCloseRequest,
} from "@siebly/hyperliquid-api";

type Row = Record<string, unknown>;

const usage = `Usage: node hyperliquid-close-position-api.mts <preview|close|cleanup|status> [options]
  --user 0x...          Public account address (or HYPERLIQUID_ACCOUNT_ADDRESS)
  --coin BTC            Perpetual market; HIP-3 markets include the DEX, e.g. xyz:TSLA
  --all                 Select all positions on the default DEX and HIP-3 DEXs
  --dex xyz             Include only this HIP-3 DEX (with --all)
  --percent 50          Percentage of each position to close, default 100
  --size 0.01           Exact base asset size; requires --coin
  --slippage 0.5        Maximum market slippage in percent, default 0.5
  --limit-price 95000   Post a reduce-only limit order; requires --coin
  --post-only           Make the limit order post-only
  --cancel-orders       Cancel reduce-only orders after a position is fully closed
  --order-id ID         Exchange or client order ID for status
  --testnet             Use Hyperliquid Testnet
  --execute             Submit orders; otherwise only preview
  --confirm MAINNET     Also required to submit on Mainnet
  --format json|csv     Output format
  --out FILE            Save output to a new file
`;

function message(error: unknown): string {
  const key = process.env.HYPERLIQUID_API_WALLET_KEY;
  let text: string;
  if (error instanceof Error) text = error.message;
  else if (error !== null && typeof error === "object") {
    const o = error as Row;
    text = typeof o.message === "string" ? o.message : JSON.stringify(error);
  } else text = String(error);
  return key ? text.split(key).join("[redacted]") : text;
}

function finite(value: string | number, name: string): number {
  const n = Number(value);
  if (String(value).trim() === "" || !Number.isFinite(n))
    throw new Error(name + " must be a finite number.");
  return n;
}

// Keep size calculations in decimal integers.
const SCALE = 18;
function units(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error("Invalid decimal value: " + value);
  const fraction = match[3] ?? "";
  if (fraction.length > SCALE)
    throw new Error("Too many decimal places: " + value);
  const result = BigInt(match[2]! + fraction.padEnd(SCALE, "0"));
  return match[1] ? -result : result;
}
function decimal(value: bigint): string {
  const negative = value < 0n;
  const raw = (negative ? -value : value).toString().padStart(SCALE + 1, "0");
  const whole = raw.slice(0, -SCALE);
  const fraction = raw.slice(-SCALE).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}
const absolute = (v: bigint): bigint => (v < 0n ? -v : v);

function clientOrderId(): `0x${string}` {
  return `0x${randomBytes(16).toString("hex")}`;
}

function flatten(orders: FrontendOpenOrder[]): FrontendOpenOrder[] {
  const result = new Map<number, FrontendOpenOrder>();
  function visit(list: FrontendOpenOrder[]) {
    for (const order of list) {
      result.set(order.oid, order);
      if (order.children) visit(order.children);
    }
  }
  visit(orders);
  return [...result.values()];
}

function estimate(
  book: OrderBookResponse,
  size: number,
  side: "buy" | "sell",
  bound: number,
) {
  const levels = side === "sell" ? book.levels[0] : book.levels[1];
  let filled = 0;
  let value = 0;
  for (const level of levels) {
    const price = finite(level.px, "Order book price");
    const available = finite(level.sz, "Order book size");
    if (side === "sell" ? price < bound : price > bound) break;
    const take = Math.min(available, size - filled);
    if (take <= 0) break;
    filled += take;
    value += take * price;
  }
  return {
    estimatedFillSize: filled,
    estimatedAveragePrice: filled > 0 ? value / filled : null,
    estimatedUnfilledSize: Math.max(0, size - filled),
  };
}

function validLimitPrice(price: string, decimals: number): void {
  units(price);
  const n = finite(price, "--limit-price");
  if (n <= 0) throw new Error("--limit-price must be positive.");
  const canonical = decimal(units(price));
  const fraction = canonical.split(".")[1] ?? "";
  if (fraction.length > 6 - decimals)
    throw new Error("Limit price has too many decimal places for this market.");
  const significant = canonical.replace(".", "").replace(/^0+/, "");
  if (!Number.isInteger(n) && significant.length > 5)
    throw new Error(
      "Limit price may have at most five significant figures unless it is an integer.",
    );
}

interface PositionData {
  dex: string;
  position: PerpPosition;
  szDecimals: number;
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    let s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (typeof v === "string" && /^[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.map(cell).join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      user: { type: "string" },
      coin: { type: "string" },
      all: { type: "boolean", default: false },
      dex: { type: "string" },
      percent: { type: "string" },
      size: { type: "string" },
      slippage: { type: "string" },
      "limit-price": { type: "string" },
      "post-only": { type: "boolean", default: false },
      "cancel-orders": { type: "boolean", default: false },
      "order-id": { type: "string" },
      testnet: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
      confirm: { type: "string" },
      format: { type: "string", default: "json" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    !["preview", "close", "cleanup", "status"].includes(command)
  )
    throw new Error(usage);
  const format = v.format;
  if (format !== "json" && format !== "csv")
    throw new Error("--format must be json or csv.");
  if (command === "status" && format !== "json")
    throw new Error("status returns JSON.");

  const execute =
    command === "close" || command === "cleanup" ? v.execute : false;
  if (v.execute && !execute)
    throw new Error("--execute is supported only by close and cleanup.");
  if (execute && !v.testnet && v.confirm !== "MAINNET")
    throw new Error(
      "Add --confirm MAINNET to submit orders on Mainnet, or use --testnet.",
    );

  const configured = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const user = v.user ?? configured;
  if (!user || !/^0x[0-9a-fA-F]{40}$/.test(user))
    throw new Error(
      "Pass --user with a 0x wallet address or set HYPERLIQUID_ACCOUNT_ADDRESS.",
    );
  const privateKey = execute
    ? process.env.HYPERLIQUID_API_WALLET_KEY
    : undefined;
  if (execute) {
    if (!privateKey)
      throw new Error("Set HYPERLIQUID_API_WALLET_KEY to submit orders.");
    if (!configured || configured.toLowerCase() !== user.toLowerCase())
      throw new Error(
        "The selected account must match HYPERLIQUID_ACCOUNT_ADDRESS.",
      );
  }
  const client = new RestClient(
    execute
      ? { privateKey, accountAddress: user, testnet: v.testnet }
      : { testnet: v.testnet },
    { timeout: 15_000 },
  );
  const network = v.testnet ? "testnet" : "mainnet";

  if (command === "preview" && v["post-only"] && !v["limit-price"])
    throw new Error("--post-only requires --limit-price.");
  if (v["post-only"] && !v["limit-price"])
    throw new Error("--post-only requires --limit-price.");

  if (command === "status") {
    const id = v["order-id"];
    if (!id) throw new Error("Pass --order-id.");
    const numericId = /^\d+$/.test(id) ? Number(id) : undefined;
    if (
      numericId !== undefined
        ? !Number.isSafeInteger(numericId)
        : !/^0x[0-9a-fA-F]{32}$/.test(id)
    )
      throw new Error(
        "--order-id must be an exchange order ID or a client order ID.",
      );
    const result = await client.getOrderStatus({ user, oid: numericId ?? id });
    await output({ network, user, result }, null, format, v.out);
    return;
  }

  if (!v.coin && !v.all) throw new Error("Pass --coin or --all.");
  if (v.coin && v.all) throw new Error("Use either --coin or --all, not both.");
  if (v.dex && !v.all) throw new Error("--dex requires --all.");
  if (v.percent !== undefined && v.size !== undefined)
    throw new Error("Use either --percent or --size.");
  if ((v.size !== undefined || v["limit-price"] !== undefined) && !v.coin)
    throw new Error("--size and --limit-price require --coin.");
  if (v["limit-price"] !== undefined && v.slippage !== undefined)
    throw new Error("Use either --limit-price or --slippage.");

  const percent = v.percent ?? "100";
  const percentUnits = units(percent);
  if (percentUnits <= 0n || percentUnits > units("100"))
    throw new Error("--percent must be greater than 0 and at most 100.");
  const slippage = finite(v.slippage ?? "0.5", "--slippage");
  if (slippage < 0 || slippage > 10)
    throw new Error("--slippage must be between 0 and 10 percent.");
  if (v["limit-price"] === undefined && v["post-only"])
    throw new Error("--post-only requires --limit-price.");

  let dexes: string[];
  if (v.coin) {
    const parts = v.coin.split(":");
    if (parts.length > 2 || parts.some((p) => !p))
      throw new Error("Invalid --coin.");
    dexes = [parts.length === 2 ? parts[0]! : ""];
  } else if (v.dex !== undefined) {
    if (!v.dex) throw new Error("--dex must name a HIP-3 DEX.");
    dexes = [v.dex];
  } else {
    const discovered = await client.getPerpDexs();
    dexes = ["", ...discovered.flatMap((d) => (d ? [d.name] : []))];
  }
  if (dexes.some((d) => d !== "")) {
    const known = new Set(
      (await client.getPerpDexs()).flatMap((d) => (d ? [d.name] : [])),
    );
    for (const d of dexes)
      if (d && !known.has(d)) throw new Error("Unknown HIP-3 DEX: " + d);
  }

  const summary = (dex: string) =>
    client.getPerpAccountSummary(dex ? { user, dex } : { user });
  const openOrders = async (dex: string, coin: string) =>
    flatten(
      await client.getFrontendOpenOrders(dex ? { user, dex } : { user }),
    ).filter((o) => o.coin === coin);

  const positions: PositionData[] = [];
  // Read every selected DEX before submitting anything.
  for (let i = 0; i < dexes.length; i += 4) {
    const group = await Promise.all(
      dexes.slice(i, i + 4).map(async (dex) => {
        const state = await summary(dex);
        const active = state.assetPositions
          .map((a) => a.position)
          .filter((p) => units(p.szi) !== 0n && (!v.coin || p.coin === v.coin));
        if (!active.length) return [];
        const meta = await client.getPerpMetadata(dex ? { dex } : {});
        return active.map((position): PositionData => {
          const asset = meta.universe.find((a) => a.name === position.coin);
          if (!asset)
            throw new Error(
              "Missing market metadata for " + position.coin + ".",
            );
          return { dex, position, szDecimals: asset.szDecimals };
        });
      }),
    );
    positions.push(...group.flat());
  }

  async function cancelRemaining(
    dex: string,
    coin: string,
    submit: boolean,
  ): Promise<Row> {
    const state = await summary(dex);
    const remaining = state.assetPositions.find(
      (a) => a.position.coin === coin,
    )?.position;
    if (remaining && units(remaining.szi) !== 0n)
      return { coin, action: "kept", reason: "The position is still open." };
    const orders = (await openOrders(dex, coin)).filter(
      (o) => o.reduceOnly || o.isPositionTpsl,
    );
    if (!orders.length) return { coin, action: "none", cancelled: [] };
    if (!submit)
      return { coin, action: "preview", orders: orders.map((o) => o.oid) };
    // Check again immediately before cancelling protective orders.
    const latest = await summary(dex);
    const now = latest.assetPositions.find(
      (a) => a.position.coin === coin,
    )?.position;
    if (now && units(now.szi) !== 0n)
      return {
        coin,
        action: "kept",
        reason: "A position was opened before cancellation.",
      };
    const cancels = orders.map((o) => ({ a: coin, o: o.oid }));
    const response = await client.cancelOrders({ cancels });
    if (response.status !== "ok") throw new Error(response.response);
    const statuses = response.response.data?.statuses ?? [];
    if (
      statuses.length !== orders.length ||
      statuses.some((s) => s !== "success")
    )
      process.exitCode = 2;
    return {
      coin,
      action: "cancelled",
      results: orders.map((o, i) => ({
        orderId: o.oid,
        status: statuses[i] ?? "unknown",
      })),
    };
  }

  if (command === "cleanup") {
    const rows: Row[] = [];
    for (const dex of dexes) {
      const orders = flatten(
        await client.getFrontendOpenOrders(dex ? { user, dex } : { user }),
      );
      const coins = [
        ...new Set(
          orders
            .filter(
              (o) =>
                (o.reduceOnly || o.isPositionTpsl) &&
                (!v.coin || o.coin === v.coin),
            )
            .map((o) => o.coin),
        ),
      ];
      for (const coin of coins) {
        try {
          rows.push(await cancelRemaining(dex, coin, execute));
        } catch (error) {
          process.exitCode = 2;
          rows.push({ coin, action: "error", error: message(error) });
        }
      }
    }
    await output(
      { network, user, executed: execute, results: rows },
      rows,
      format,
      v.out,
    );
    return;
  }

  if (v.coin && !positions.length)
    throw new Error(
      "No open Hyperliquid perpetual position for " + v.coin + ".",
    );

  interface Plan {
    data: PositionData;
    size: string;
    side: "buy" | "sell";
    row: Row;
  }
  const plans: Plan[] = [];
  for (const data of positions) {
    const p = data.position;
    const signed = units(p.szi);
    const full = absolute(signed);
    const step = 10n ** BigInt(SCALE - data.szDecimals);
    let amount: bigint;
    if (v.size !== undefined) {
      amount = units(v.size);
      if (amount <= 0n || amount > full)
        throw new Error(
          "--size must be positive and no greater than the current position.",
        );
      if (amount % step !== 0n)
        throw new Error(
          "--size exceeds the market precision of " +
            data.szDecimals +
            " decimal places.",
        );
    } else {
      amount =
        percentUnits === units("100")
          ? full
          : (full * percentUnits) / units("100");
      amount = (amount / step) * step;
    }
    if (amount <= 0n)
      throw new Error(
        "The requested close size for " + p.coin + " rounds to zero.",
      );
    const size = decimal(amount);
    const side = signed > 0n ? "sell" : "buy";
    const book = await client.getOrderBook({ coin: p.coin });
    const mids = await client.getAllMids(data.dex ? { dex: data.dex } : {});
    const midText = mids[p.coin];
    const reference =
      midText !== undefined
        ? finite(midText, "Midpoint")
        : Math.abs(finite(p.positionValue, "Position value") / Number(p.szi));
    if (!(reference > 0))
      throw new Error("No reference price for " + p.coin + ".");

    const limit = v["limit-price"];
    if (limit !== undefined) validLimitPrice(limit, data.szDecimals);
    const bound =
      limit !== undefined
        ? Number(limit)
        : reference *
          (side === "sell" ? 1 - slippage / 100 : 1 + slippage / 100);
    const depth = estimate(book, Number(size), side, bound);
    const entry = p.entryPx === null ? null : finite(p.entryPx, "Entry price");
    const exit = depth.estimatedAveragePrice ?? bound;
    const estimatedPnl =
      entry === null
        ? null
        : (side === "sell" ? exit - entry : entry - exit) * Number(size);
    const orders = await openOrders(data.dex, p.coin);
    plans.push({
      data,
      size,
      side,
      row: {
        coin: p.coin,
        dex: data.dex || "default",
        positionSide: signed > 0n ? "long" : "short",
        positionSize: decimal(full),
        closeSide: side,
        closeSize: size,
        remainingAfterFullFill: decimal(full - amount),
        orderType: limit !== undefined ? "limit" : "market",
        reduceOnly: true,
        referencePrice: reference,
        priceBound: bound,
        ...depth,
        estimatedPnl,
        openOrderIds: orders.map((o) => o.oid),
        status: "preview",
      },
    });
  }

  let stopped = false;
  if (execute) {
    for (const plan of plans) {
      const { data, size, side, row } = plan;
      const coin = data.position.coin;
      if (stopped) {
        row.status = "not submitted";
        continue;
      }
      const id = clientOrderId();
      row.clientOrderId = id;
      // Record the identifier before submission so an interrupted request can be checked.
      console.error("Submitting close for " + coin + ", client order ID " + id);
      try {
        const latest = await summary(data.dex);
        const current = latest.assetPositions.find(
          (a) => a.position.coin === coin,
        )?.position;
        if (!current || units(current.szi) !== units(data.position.szi))
          throw new Error(
            "Position changed after the preview. Run the command again.",
          );

        let response;
        if (v["limit-price"] !== undefined) {
          const request: SubmitLimitOrderRequest = {
            symbol: coin,
            side: side,
            size,
            price: v["limit-price"],
            reduceOnly: true,
            clientOrderId: id,
            ...(v["post-only"]
              ? { postOnly: true }
              : { timeInForce: "Gtc" as const }),
          };
          response = await client.submitLimitOrder(request);
        } else {
          const request: SubmitMarketCloseRequest = {
            symbol: coin,
            size,
            maxSlippage: slippage / 100,
            clientOrderId: id,
          };
          response = await client.submitMarketClose(request);
        }
        if (response.status !== "ok") throw new Error(response.response);
        const statuses = response.response.data?.statuses;
        if (!statuses?.length)
          throw new Error("Hyperliquid returned no order status.");
        for (const status of statuses) {
          if ("error" in status) throw new Error(status.error);
          if ("resting" in status) {
            row.status = "resting";
            row.orderId = status.resting.oid;
          } else if ("filled" in status) {
            row.status =
              units(status.filled.totalSz) >= units(size)
                ? "filled"
                : "partially filled";
            row.orderId = status.filled.oid;
            row.filledSize = status.filled.totalSz;
            row.averagePrice = status.filled.avgPx;
            if (row.status === "partially filled") {
              process.exitCode = 2;
              stopped = true;
            }
          }
        }
        const after = await summary(data.dex);
        row.positionAfter =
          after.assetPositions.find((a) => a.position.coin === coin)?.position
            .szi ?? "0";
        if (v["cancel-orders"]) {
          row.cleanup = await cancelRemaining(data.dex, coin, true);
        }
      } catch (error) {
        row.error = message(error);
        row.status = row.status === "preview" ? "error or unknown" : row.status;
        row.note =
          "Check the position and the client order ID before submitting another order.";
        process.exitCode = 2;
        stopped = true;
      }
    }
  }
  const rows = plans.map((p) => p.row);
  await output(
    {
      network,
      user,
      capturedAt: new Date().toISOString(),
      executed: execute,
      results: rows,
    },
    rows,
    format,
    v.out,
  );
}

async function output(
  data: unknown,
  rows: Row[] | null,
  format: string,
  file?: string,
): Promise<void> {
  const content =
    format === "csv" && rows ? csv(rows) : JSON.stringify(data, null, 2) + "\n";
  if (file) {
    await mkdir(dirname(resolve(file)), { recursive: true });
    await writeFile(file, content, { flag: "wx", mode: 0o600 });
  } else process.stdout.write(content);
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
