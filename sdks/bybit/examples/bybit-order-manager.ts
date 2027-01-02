import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  RestClientV5,
  type AccountOrderV5,
  type AmendOrderParamsV5,
  type BatchOrderParamsV5,
  type OrderParamsV5,
  type PositionIdx,
  type SetTradingStopParamsV5,
} from "bybit-api";

type Category = "spot" | "linear";
type Environment = "testnet" | "demo" | "mainnet";

interface Rules {
  tick: string;
  quantityStep: string;
  quoteStep: string;
  minQuantity: number;
  minValue: number;
  maxLimit: number;
  maxMarket: number;
}

function decimal(value: string): { units: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 40) {
    throw new Error("Invalid decimal value: " + value);
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}
function round(
  value: string,
  step: string,
  mode: "down" | "up" = "down",
): string {
  const v = decimal(value);
  const s = decimal(step);
  if (v.units <= BigInt(0))
    throw new Error("Prices and quantities must be greater than zero.");
  const scale = Math.max(v.scale, s.scale);
  const a = v.units * BigInt("1" + "0".repeat(scale - v.scale));
  const b = s.units * BigInt("1" + "0".repeat(scale - s.scale));
  if (b <= BigInt(0)) throw new Error("Invalid exchange increment: " + step);
  const count = mode === "up" ? (a + b - BigInt(1)) / b : a / b;
  const digits = (count * b).toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? "." + fraction : "");
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Missing " + name + ".");
  return value;
}

function checked<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new Error(
      "Bybit API error " + response.retCode + ": " + response.retMsg,
    );
  }
  return response.result;
}

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

function summary(order: AccountOrderV5) {
  return {
    orderId: order.orderId,
    orderLinkId: order.orderLinkId,
    symbol: order.symbol,
    side: order.side,
    type: order.orderType,
    status: order.orderStatus,
    price: order.price,
    quantity: order.qty,
    filled: order.cumExecQty,
    remaining: order.leavesQty,
    averagePrice: order.avgPrice,
    triggerPrice: order.triggerPrice,
    takeProfit: order.takeProfit,
    stopLoss: order.stopLoss,
  };
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string", default: "testnet" },
      category: { type: "string", default: "linear" },
      symbol: { type: "string", default: "BTCUSDT" },
      side: { type: "string" },
      type: { type: "string", default: "limit" },
      qty: { type: "string" },
      quote: { type: "string" },
      price: { type: "string" },
      trigger: { type: "string" },
      tp: { type: "string" },
      sl: { type: "string" },
      trailing: { type: "string" },
      levels: { type: "string", default: "3" },
      step: { type: "string" },
      position: { type: "string", default: "0" },
      id: { type: "string" },
      reduce: { type: "boolean", default: false },
      conditional: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
    },
  });
  const command = required(positionals[0], "command");
  if (positionals.length !== 1) throw new Error("Pass one command.");
  if (v.env !== "testnet" && v.env !== "demo" && v.env !== "mainnet") {
    throw new Error("--env must be testnet, demo or mainnet.");
  }
  if (v.category !== "spot" && v.category !== "linear") {
    throw new Error("--category must be spot or linear.");
  }
  const environment: Environment = v.env;
  const category: Category = v.category;
  const symbol = v.symbol.toUpperCase();
  const market = { category, symbol };
  if (!["0", "1", "2"].includes(v.position)) {
    throw new Error(
      "--position must be 0 (one-way), 1 (hedge long) or 2 (hedge short).",
    );
  }
  const positionIdx: PositionIdx =
    v.position === "1" ? 1 : v.position === "2" ? 2 : 0;
  if (category === "spot" && (positionIdx !== 0 || v.reduce)) {
    throw new Error(
      "Position indexes and --reduce apply only to linear contracts.",
    );
  }
  if (process.env.BYBITTRACE) {
    throw new Error("Unset BYBITTRACE to keep signed requests out of logs.");
  }

  const connection = {
    testnet: environment === "testnet",
    demoTrading: environment === "demo",
    throwExceptions: true,
    enable_time_sync: true,
  };
  // Demo trading uses production market data for public requests.
  const publicClient = new RestClientV5(
    { testnet: environment === "testnet", throwExceptions: true },
    { timeout: 10_000 },
  );
  let privateClient: RestClientV5 | undefined;
  function account(): RestClientV5 {
    privateClient ??= new RestClientV5(
      {
        ...connection,
        key: required(process.env.BYBIT_API_KEY, "BYBIT_API_KEY"),
        secret: required(process.env.BYBIT_API_SECRET, "BYBIT_API_SECRET"),
      },
      { timeout: 10_000 },
    );
    return privateClient;
  }

  async function mutate(
    request: unknown,
    send: (client: RestClientV5) => Promise<unknown>,
  ) {
    if (!v.live) {
      print({ mode: "dry run", environment, request });
      return;
    }
    const client = account();
    print({ mode: "submitting", environment, request });
    try {
      print({ response: await send(client) });
    } catch (error) {
      throw new Error(
        (error instanceof Error ? error.message : String(error)) +
          ". Check the orderLinkId printed above with the status command before sending another order.",
      );
    }
  }

  if (command === "status") {
    const id = required(v.id, "--id");
    const client = account();
    const query = { ...market, orderLinkId: id };
    let found: AccountOrderV5 | undefined;
    for (const openOnly of [0, 1] as const) {
      const result = checked(
        await client.getActiveOrders({ ...query, openOnly }),
      );
      found = result.list.find((order) => order.orderLinkId === id);
      if (found) break;
    }
    if (!found) {
      const history = checked(await client.getHistoricOrders(query));
      found = history.list.find((order) => order.orderLinkId === id);
    }
    // Cancelled, rejected and deactivated orders can require an explicit filter.
    if (!found) {
      for (const orderStatus of [
        "Cancelled",
        "Rejected",
        "Deactivated",
      ] as const) {
        const history = checked(
          await client.getHistoricOrders({ ...query, orderStatus }),
        );
        found = history.list.find((order) => order.orderLinkId === id);
        if (found) break;
      }
    }
    const executions = checked(
      await client.getExecutionList({ ...query, limit: 100 }),
    );
    print({
      environment,
      order: found ? summary(found) : null,
      executions: executions.list.map((e) => ({
        execId: e.execId,
        price: e.execPrice,
        quantity: e.execQty,
        time: new Date(Number(e.execTime)).toISOString(),
      })),
      moreExecutions: Boolean(executions.nextPageCursor),
      ...(found
        ? {}
        : {
            note: "Order not found. This does not prove that the request failed.",
          }),
    });
    return;
  }

  if (command === "list" || command === "cancel-mine") {
    const client = account();
    const orders: AccountOrderV5[] = [];
    const seen = new Set<string>();
    let cursor = "";
    do {
      const result = checked(
        await client.getActiveOrders({
          ...market,
          openOnly: 0,
          orderFilter: v.conditional ? "StopOrder" : "Order",
          limit: 50,
          ...(cursor ? { cursor } : {}),
        }),
      );
      orders.push(...result.list);
      cursor = result.nextPageCursor || "";
      if (cursor && seen.has(cursor))
        throw new Error("Bybit repeated a pagination cursor.");
      seen.add(cursor);
    } while (cursor);
    const mine = orders.filter((order) => order.orderLinkId.startsWith("mgr-"));
    if (command === "list") {
      print({ environment, orders: orders.map(summary) });
      return;
    }
    if (!v.live) {
      print({ mode: "dry run", environment, cancel: mine.map(summary) });
      return;
    }
    let failures = 0;
    for (const order of mine) {
      try {
        const response = checked(
          await client.cancelOrder({
            ...market,
            orderLinkId: order.orderLinkId,
            ...(v.conditional ? { orderFilter: "StopOrder" as const } : {}),
          }),
        );
        print({ cancellationAcknowledged: response });
      } catch (error) {
        failures++;
        console.error(
          "Could not cancel " +
            order.orderLinkId +
            ": " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    print({ environment, attempted: mine.length, failures });
    if (failures) process.exitCode = 1;
    return;
  }

  if (command === "cancel") {
    const request = {
      ...market,
      orderLinkId: required(v.id, "--id"),
      ...(v.conditional ? { orderFilter: "StopOrder" as const } : {}),
    };
    await mutate(request, async (client) =>
      checked(await client.cancelOrder(request)),
    );
    return;
  }

  if (!["place", "ladder", "amend", "close", "protect"].includes(command)) {
    throw new Error(
      "Use place, ladder, amend, close, protect, status, list, cancel or cancel-mine.",
    );
  }

  const info = checked(
    await publicClient.getInstrumentsInfo({ category, symbol }),
  );
  const instrument = info.list.find((item) => item.symbol === symbol);
  if (!instrument || instrument.status !== "Trading") {
    throw new Error(
      symbol + " is not trading in " + category + " on " + environment + ".",
    );
  }
  let rules: Rules;
  if ("basePrecision" in instrument.lotSizeFilter) {
    const lot = instrument.lotSizeFilter;
    rules = {
      tick: instrument.priceFilter.tickSize,
      quantityStep: lot.basePrecision,
      quoteStep: lot.quotePrecision,
      minQuantity: 0,
      minValue: Number(lot.minOrderAmt),
      maxLimit: Number(lot.maxLimitOrderQty || lot.maxOrderQty),
      maxMarket: Number(lot.maxMarketOrderQty || lot.maxOrderQty),
    };
  } else {
    rules = {
      tick: instrument.priceFilter.tickSize,
      quantityStep: instrument.lotSizeFilter.qtyStep,
      quoteStep: "0.01",
      minQuantity: Number(instrument.lotSizeFilter.minOrderQty),
      minValue: Number(instrument.lotSizeFilter.minNotionalValue || 0),
      maxLimit: Number(instrument.lotSizeFilter.maxOrderQty),
      maxMarket: Number(
        instrument.lotSizeFilter.maxMktOrderQty ||
          instrument.lotSizeFilter.maxOrderQty,
      ),
    };
  }

  const price = (value: string, side: "Buy" | "Sell" = "Buy") =>
    round(value, rules.tick, side === "Buy" ? "down" : "up");
  const quantity = (value: string) => {
    const result = round(value, rules.quantityStep);
    if (Number(result) <= 0) throw new Error("Quantity rounds to zero.");
    return result;
  };

  if (command === "amend") {
    const request: AmendOrderParamsV5 = {
      ...market,
      orderLinkId: required(v.id, "--id"),
    };
    if (v.price)
      request.price = price(v.price, v.side === "sell" ? "Sell" : "Buy");
    if (v.qty) request.qty = quantity(v.qty);
    if (!v.price && !v.qty) throw new Error("Pass --price, --qty or both.");
    await mutate(request, async (client) =>
      checked(await client.amendOrder(request)),
    );
    return;
  }

  if (command === "close" || command === "protect") {
    if (category !== "linear")
      throw new Error(command + " requires --category linear.");
    const result = checked(
      await account().getPositionInfo({ category, symbol }),
    );
    const position = result.list.find(
      (p) =>
        p.symbol === symbol &&
        p.positionIdx === positionIdx &&
        Number(p.size) > 0,
    );
    if (!position)
      throw new Error(
        "No open position for " +
          symbol +
          " at position index " +
          positionIdx +
          ".",
      );
    const long = position.side === "Buy";
    if (command === "protect") {
      if (!v.tp && !v.sl && !v.trailing)
        throw new Error("Pass --tp, --sl or --trailing.");
      const request: SetTradingStopParamsV5 = {
        category,
        symbol,
        positionIdx,
        tpslMode: "Full",
      };
      if (v.tp) {
        request.takeProfit = price(v.tp);
        request.tpTriggerBy = "MarkPrice";
        request.tpOrderType = "Market";
      }
      if (v.sl) {
        request.stopLoss = price(v.sl);
        request.slTriggerBy = "MarkPrice";
        request.slOrderType = "Market";
      }
      if (v.trailing) request.trailingStop = price(v.trailing);
      await mutate(request, async (client) =>
        checked(await client.setTradingStop(request)),
      );
      return;
    }
    const qty = v.qty ? quantity(v.qty) : position.size;
    if (Number(qty) > Number(position.size)) {
      throw new Error(
        "The closing quantity exceeds the open position of " +
          position.size +
          ".",
      );
    }
    if (Number(qty) > rules.maxMarket) {
      throw new Error(
        "The closing quantity exceeds the maximum market order. Close it in smaller parts.",
      );
    }
    const request: OrderParamsV5 = {
      category,
      symbol,
      side: long ? "Sell" : "Buy",
      orderType: "Market",
      qty,
      reduceOnly: true,
      positionIdx,
      orderLinkId: clientId(),
    };
    await mutate(request, async (client) =>
      checked(await client.submitOrder(request)),
    );
    return;
  }

  if (v.side !== "buy" && v.side !== "sell")
    throw new Error("Pass --side buy or --side sell.");
  const side = v.side === "buy" ? "Buy" : "Sell";
  const type = v.type;
  if (
    !["market", "limit", "post-only", "ioc", "fok", "conditional"].includes(
      type,
    )
  ) {
    throw new Error(
      "--type must be market, limit, post-only, ioc, fok or conditional.",
    );
  }
  const ticker: { symbol: string; lastPrice: string }[] =
    category === "spot"
      ? checked(await publicClient.getTickers({ category: "spot", symbol }))
          .list
      : checked(await publicClient.getTickers({ category: "linear", symbol }))
          .list;
  const last = Number(ticker.find((t) => t.symbol === symbol)?.lastPrice);
  if (!Number.isFinite(last) || last <= 0)
    throw new Error("No current price for " + symbol + ".");

  const isMarket = type === "market" || (type === "conditional" && !v.price);
  if (v.quote && v.qty) throw new Error("Pass either --qty or --quote.");
  const quoteBuy = Boolean(v.quote);
  if (
    quoteBuy &&
    !(category === "spot" && type === "market" && side === "Buy")
  ) {
    throw new Error("--quote is only for Spot market buys.");
  }
  const qty = quoteBuy
    ? round(required(v.quote, "--quote"), rules.quoteStep)
    : quantity(required(v.qty, "--qty"));

  const order: OrderParamsV5 = {
    category,
    symbol,
    side,
    orderType: isMarket ? "Market" : "Limit",
    qty,
    orderLinkId: clientId(),
  };
  if (category === "spot") order.isLeverage = 0;
  else order.positionIdx = positionIdx;
  if (quoteBuy) order.marketUnit = "quoteCoin";
  else if (category === "spot" && isMarket) order.marketUnit = "baseCoin";
  if (!isMarket) {
    order.price = price(required(v.price, "--price"), side);
    order.timeInForce =
      type === "post-only"
        ? "PostOnly"
        : type === "ioc"
          ? "IOC"
          : type === "fok"
            ? "FOK"
            : "GTC";
  }
  if (v.reduce) order.reduceOnly = true;

  if (type === "conditional") {
    if (category !== "linear")
      throw new Error(
        "This program supports conditional orders for linear contracts.",
      );
    const trigger = price(required(v.trigger, "--trigger"), side);
    if (Number(trigger) === last)
      throw new Error("The trigger price must differ from the last price.");
    order.triggerPrice = trigger;
    order.triggerDirection = Number(trigger) > last ? 1 : 2;
    order.triggerBy = "LastPrice";
  } else if (v.trigger) {
    throw new Error("--trigger requires --type conditional.");
  }

  if (v.tp || v.sl) {
    if (category !== "linear") {
      throw new Error(
        "This program attaches stop-loss and take-profit levels to linear orders only.",
      );
    }
    if (v.reduce)
      throw new Error("Do not attach entry protection to a reduce-only order.");
    const reference = Number(order.price ?? order.triggerPrice ?? last);
    const valid = (value: string, profit: boolean) => {
      const above = (side === "Buy") === profit;
      if (above ? Number(value) <= reference : Number(value) >= reference) {
        throw new Error(
          (profit ? "Take-profit" : "Stop-loss") +
            " must be " +
            (above ? "above " : "below ") +
            reference +
            ".",
        );
      }
      return value;
    };
    order.tpslMode = "Full";
    if (v.tp) {
      order.takeProfit = valid(price(v.tp), true);
      order.tpTriggerBy = "MarkPrice";
    }
    if (v.sl) {
      order.stopLoss = valid(price(v.sl), false);
      order.slTriggerBy = "MarkPrice";
    }
  }

  function validate(
    o: Pick<OrderParamsV5, "qty" | "price" | "triggerPrice" | "orderType">,
  ) {
    const amount = Number(o.qty);
    if (amount <= 0) throw new Error("Quantity rounds to zero.");
    if (v.reduce) return;
    const maximum = o.orderType === "Market" ? rules.maxMarket : rules.maxLimit;
    if (!quoteBuy && (amount < rules.minQuantity || amount > maximum)) {
      throw new Error(
        "Quantity must be between " +
          rules.minQuantity +
          " and " +
          maximum +
          ".",
      );
    }
    const reference = Number(o.price ?? o.triggerPrice ?? last);
    const value = quoteBuy ? amount : amount * reference;
    if (value < rules.minValue) {
      throw new Error(
        "Order value " +
          value +
          " is below the minimum of " +
          rules.minValue +
          ".",
      );
    }
  }

  if (command === "ladder") {
    if (type !== "limit" && type !== "post-only") {
      throw new Error("A ladder requires --type limit or --type post-only.");
    }
    if (v.tp || v.sl)
      throw new Error("Set position protection separately for a ladder.");
    const levels = Number(v.levels);
    if (!Number.isInteger(levels) || levels < 2 || levels > 10) {
      throw new Error("--levels must be a whole number from 2 to 10.");
    }
    const step = Number(round(required(v.step, "--step"), rules.tick));
    const start = Number(order.price);
    const orders: BatchOrderParamsV5[] = [];
    for (let i = 0; i < levels; i++) {
      const raw = side === "Buy" ? start - i * step : start + i * step;
      if (raw <= 0) throw new Error("A ladder price is zero or negative.");
      const level: BatchOrderParamsV5 = {
        symbol,
        side,
        orderType: "Limit",
        qty,
        price: price(raw.toFixed(12), side),
        timeInForce: type === "post-only" ? "PostOnly" : "GTC",
        orderLinkId: clientId(),
      };
      if (category === "linear") level.positionIdx = positionIdx;
      else level.isLeverage = 0;
      if (v.reduce) level.reduceOnly = true;
      validate(level);
      orders.push(level);
    }
    await mutate({ category, orders }, async (client) => {
      const response = await client.batchSubmitOrders(category, orders);
      const result = checked(response);
      const details = response.retExtInfo?.list ?? [];
      const rows = orders.map((o, i) => {
        const accepted = result.list[i];
        const detail = details[i];
        if (detail && detail.code !== 0) process.exitCode = 1;
        return {
          orderLinkId: o.orderLinkId,
          orderId: accepted?.orderId || null,
          code: detail?.code ?? null,
          message: detail?.msg ?? null,
        };
      });
      return rows;
    });
    return;
  }

  validate(order);
  await mutate(order, async (client) =>
    checked(await client.submitOrder(order)),
  );
}

function clientId(): string {
  return "mgr-" + randomUUID().split("-").join("").slice(0, 32);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
