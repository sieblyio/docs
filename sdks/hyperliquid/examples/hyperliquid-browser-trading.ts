import {
  RestClient,
  WebsocketClient,
  type Candle,
  type FrontendOpenOrder,
  type HyperliquidSigner,
  type OrderBookResponse,
  type ResolvedAsset,
  type SubmitLimitOrderRequest,
  type Trade,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

// #region wallet
export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on(event: string, listener: (value: unknown) => void): void;
  removeListener(event: string, listener: (value: unknown) => void): void;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isProvider(value: unknown): value is WalletProvider {
  return (
    record(value) &&
    typeof value.request === "function" &&
    typeof value.on === "function" &&
    typeof value.removeListener === "function"
  );
}

export function address(value: unknown): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(
      "Enter a wallet address beginning with 0x, followed by 40 hexadecimal characters.",
    );
  }
  return value.toLowerCase();
}

export function walletSigner(
  provider: WalletProvider,
  account: string,
  isCurrent: () => boolean,
): HyperliquidSigner {
  const owner = address(account);
  return {
    address: owner,
    async signTypedData(domain, types, value) {
      const accounts = await provider.request({ method: "eth_accounts" });
      if (
        !isCurrent() ||
        !Array.isArray(accounts) ||
        typeof accounts[0] !== "string" ||
        accounts[0].toLowerCase() !== owner
      ) {
        throw new Error(
          "The connected wallet changed. Connect the wallet again.",
        );
      }
      const entries = Object.entries(types).filter(
        ([name]) => name !== "EIP712Domain",
      );
      const primaryType = entries[0]?.[0];
      if (entries.length !== 1 || !primaryType) {
        throw new Error("Cannot determine the type of data to sign.");
      }
      const payload = {
        domain: { ...domain, chainId: Number(domain.chainId) },
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          ...Object.fromEntries(entries),
        },
        primaryType,
        message: value,
      };
      const signature = await provider.request({
        method: "eth_signTypedData_v4",
        params: [owner, JSON.stringify(payload)],
      });
      if (!isCurrent())
        throw new Error("The connected wallet changed while signing.");
      if (typeof signature !== "string")
        throw new Error("The wallet did not return a signature.");
      return signature;
    },
  };
}
// #endregion wallet

export interface Market {
  coin: string;
  label: string;
  kind: "perp" | "spot";
}

export async function loadMarkets(client: RestClient): Promise<Market[]> {
  const [perps, spot] = await Promise.all([
    client.getPerpMetadata(),
    client.getSpotMetadata(),
  ]);
  const markets: Market[] = perps.universe
    .filter((asset) => !asset.isDelisted)
    .map((asset) => ({
      coin: asset.name,
      label: asset.name + " perpetual",
      kind: "perp",
    }));
  const tokens = new Map(spot.tokens.map((token) => [token.index, token.name]));
  for (const pair of spot.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (base && quote) {
      markets.push({
        coin: pair.name,
        label: base + "/" + quote + " Spot",
        kind: "spot",
      });
    }
  }
  return markets;
}

// #region orders
function decimalText(value: number): string {
  return value.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
}

export interface OrderTicket {
  side: "buy" | "sell";
  price: string;
  size: string;
  orderType: "limit" | "post-only" | "market";
  reduceOnly: boolean;
  maxValue: number;
}

export function buildLimitOrder(
  asset: ResolvedAsset,
  ticket: OrderTicket,
  reference: number,
): SubmitLimitOrderRequest {
  const inputPrice =
    ticket.orderType === "market" ? reference : Number(ticket.price);
  const inputSize = Number(ticket.size);
  if (
    !Number.isFinite(inputPrice) ||
    inputPrice <= 0 ||
    !Number.isFinite(inputSize) ||
    inputSize <= 0
  ) {
    throw new Error("Enter a positive price and size.");
  }
  if (asset.kind === "spot" && ticket.reduceOnly) {
    throw new Error("Reduce-only orders are available for perpetual markets.");
  }
  if (asset.szDecimals === undefined)
    throw new Error("The market has no size precision.");
  const sizeFactor = 10 ** asset.szDecimals;
  const size = Math.floor(inputSize * sizeFactor + 1e-8) / sizeFactor;
  if (size <= 0) throw new Error("The size rounds to zero for this market.");

  let price = inputPrice;
  if (ticket.orderType === "market") {
    price = inputPrice * (ticket.side === "buy" ? 1.005 : 0.995);
  }
  const maxDecimals = (asset.kind === "spot" ? 8 : 6) - asset.szDecimals;
  const decimals = Math.max(
    0,
    Math.min(maxDecimals, 4 - Math.floor(Math.log10(price))),
  );
  const factor = 10 ** decimals;
  const units = Number((price * factor).toFixed(6));
  // For market orders, round the protective limit towards the quoted price.
  let rounded: number;
  if (ticket.orderType === "market") {
    rounded =
      (ticket.side === "buy" ? Math.floor(units) : Math.ceil(units)) / factor;
  } else {
    rounded = Math.round(units) / factor;
  }
  if (rounded <= 0)
    throw new Error("The price rounds to zero for this market.");
  const value = rounded * size;
  if (!Number.isFinite(ticket.maxValue) || ticket.maxValue <= 0) {
    throw new Error("Enter a positive maximum order value.");
  }
  if (!ticket.reduceOnly && value > ticket.maxValue) {
    throw new Error(
      "Order value exceeds the maximum of " + ticket.maxValue + ".",
    );
  }
  if (!ticket.reduceOnly && value < 10) {
    throw new Error("The order value must be at least 10 USDC.");
  }
  const order: SubmitLimitOrderRequest = {
    symbol: asset.assetId,
    side: ticket.side,
    price: decimalText(rounded),
    size: decimalText(size),
    reduceOnly: ticket.reduceOnly,
    timeInForce: ticket.orderType === "market" ? "IOC" : "GTC",
  };
  if (ticket.orderType === "post-only") order.postOnly = true;
  return order;
}

export async function sendOrder(
  client: RestClient,
  order: SubmitLimitOrderRequest,
): Promise<string> {
  const result = await client.submitLimitOrder(order);
  if (result.status !== "ok") throw new Error(result.response);
  const status = result.response.data?.statuses[0];
  if (!status)
    throw new Error(
      "No order status returned. Check orders before trying again.",
    );
  if ("error" in status) throw new Error("Order rejected: " + status.error);
  if ("resting" in status) return "Resting order " + status.resting.oid + ".";
  return "Filled " + status.filled.totalSz + " at " + status.filled.avgPx + ".";
}

export async function cancelOrder(
  client: RestClient,
  order: FrontendOpenOrder,
): Promise<void> {
  const asset = await client.resolveAsset(order.coin);
  const result = await client.cancelOrders({
    cancels: [{ a: asset.assetId, o: order.oid }],
  });
  if (result.status !== "ok") throw new Error(result.response);
  const status = result.response.data?.statuses[0];
  if (status !== "success") {
    throw new Error(status ? status.error : "Cancellation was not confirmed.");
  }
}
// #endregion orders

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  parent?: HTMLElement,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  parent?.append(node);
  return node;
}

function button(
  parent: HTMLElement,
  text: string,
  action: () => void,
): HTMLButtonElement {
  const node = el("button", text, parent);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function select(
  parent: HTMLElement,
  label: string,
  options: [string, string][] = [],
): HTMLSelectElement {
  const wrap = el("label", label + " ", parent);
  const node = el("select", "", wrap);
  for (const [value, text] of options) {
    const option = el("option", text, node);
    option.value = value;
  }
  wrap.style.marginRight = "12px";
  return node;
}

function input(
  parent: HTMLElement,
  label: string,
  type: string,
  value = "",
): HTMLInputElement {
  const wrap = el("label", label + " ", parent);
  const node = el("input", "", wrap);
  node.type = type;
  node.value = value;
  if (type === "number") {
    node.step = "any";
    node.min = "0";
  }
  wrap.style.display = "block";
  wrap.style.margin = "8px 0";
  return node;
}

function table(parent: HTMLElement, headers: string[], rows: string[][]): void {
  parent.replaceChildren();
  if (!rows.length) {
    el("p", "No data", parent);
    return;
  }
  const t = el("table", "", parent);
  t.style.width = "100%";
  const head = el("tr", "", el("thead", "", t));
  for (const h of headers) {
    const th = el("th", h, head);
    th.style.textAlign = "left";
  }
  const body = el("tbody", "", t);
  for (const row of rows) {
    const tr = el("tr", "", body);
    for (const cell of row) el("td", cell, tr);
  }
}

function describe(error: unknown): string {
  if (record(error) && error.code === 4001)
    return "The wallet request was rejected.";
  return error instanceof Error ? error.message : "The request failed.";
}

interface Session {
  account: string;
  client: RestClient;
}

export function mountHyperliquidApp(
  root: HTMLElement,
  testnet = true,
): () => void {
  root.replaceChildren();
  const rest = new RestClient({ testnet }, { timeout: 10_000 });
  let ws = new WebsocketClient({ testnet });
  let destroyed = false;
  let marketVersion = 0;
  let accountVersion = 0;
  let connectionVersion = 0;
  let busy = false;
  let markets: Market[] = [];
  let selected: Market | undefined;
  let book: OrderBookResponse | undefined;
  let trades: Trade[] = [];
  let candles: Candle[] = [];
  let session: Session | undefined;
  let viewed: string | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let detachWallet: (() => void) | undefined;

  root.style.fontFamily = "system-ui, sans-serif";
  root.style.maxWidth = "1200px";
  root.style.margin = "0 auto";
  root.style.padding = "16px";
  el("h1", "Hyperliquid " + (testnet ? "Testnet" : "Mainnet"), root);
  const status = el("p", "Loading markets", root);
  status.setAttribute("role", "status");

  const wallets = new Map<string, { name: string; provider: WalletProvider }>();
  const connection = el("section", "", root);
  const walletChoice = select(connection, "Wallet");
  button(connection, "Connect wallet", () => run(connectWallet));
  button(connection, "Disconnect", () => disconnect());
  const watchAddress = input(
    connection,
    "View an address without connecting",
    "text",
  );
  button(connection, "View address", () =>
    run(async () => {
      const user = address(watchAddress.value.trim());
      disconnect();
      await useAccount(user);
    }),
  );

  const marketBar = el("section", "", root);
  marketBar.style.margin = "20px 0";
  const filter = input(marketBar, "Filter markets", "search");
  const marketChoice = select(marketBar, "Market");
  const dexChoice = input(marketBar, "HIP-3 DEX name (optional)", "text");
  button(marketBar, "Load HIP-3 markets", () => run(loadHip3));

  const grid = el("div", "", root);
  grid.style.display = "grid";
  grid.style.gridTemplateColumns = "repeat(auto-fit, minmax(280px, 1fr))";
  grid.style.gap = "24px";
  function panel(title: string): HTMLElement {
    const p = el("section", "", grid);
    p.style.minWidth = "0";
    el("h2", title, p);
    return p;
  }
  const chartPanel = panel("Hourly closing prices");
  const chart = el("canvas", "", chartPanel);
  chart.width = 600;
  chart.height = 260;
  chart.style.width = "100%";
  chart.setAttribute("aria-label", "Hourly closing price chart");
  const bookPanel = panel("Order book");
  const spread = el("p", "", bookPanel);
  const bids = el("div", "", bookPanel);
  const asks = el("div", "", bookPanel);
  const tradesPanel = panel("Recent trades");
  const ticketPanel = panel("Order");
  const side = select(ticketPanel, "Side", [
    ["buy", "Buy"],
    ["sell", "Sell"],
  ]);
  const orderType = select(ticketPanel, "Order type", [
    ["post-only", "Post-only limit"],
    ["limit", "Limit"],
    ["market", "Market, 0.5% limit"],
  ]);
  const priceInput = input(ticketPanel, "Limit price", "number");
  const sizeInput = input(ticketPanel, "Size in base asset", "number");
  const maxInput = input(
    ticketPanel,
    "Maximum order value (USDC)",
    "number",
    "100",
  );
  const reduceInput = input(ticketPanel, "Reduce only", "checkbox");
  const preview = el("p", "", ticketPanel);
  preview.style.overflowWrap = "anywhere";
  button(ticketPanel, "Preview order", () =>
    run(async () => {
      const order = await prepareOrder();
      preview.textContent =
        order.side +
        " " +
        order.size +
        " at " +
        order.price +
        " (" +
        order.timeInForce +
        ")";
    }),
  );
  const submit = button(ticketPanel, "Place order", () =>
    run(async () => {
      await placeOrder();
    }),
  );

  const accountPanel = el("section", "", root);
  el("h2", "Account", accountPanel);
  const accountHeading = el("p", "No account selected", accountPanel);
  button(accountPanel, "Refresh account", () => run(refreshAccount));
  el("h3", "Perpetual positions", accountPanel);
  const positionsPanel = el("div", "", accountPanel);
  const closeButtons = el("div", "", accountPanel);
  el("h3", "Spot balances", accountPanel);
  const balancesPanel = el("div", "", accountPanel);
  el("h3", "Open orders", accountPanel);
  const ordersPanel = el("div", "", accountPanel);
  el("h3", "Recent fills", accountPanel);
  const fillsPanel = el("div", "", accountPanel);

  function show(message: string): void {
    if (!destroyed) status.textContent = message;
  }
  function run(action: () => Promise<void>): void {
    void action().catch((error: unknown) => show(describe(error)));
  }

  function addWallet(
    uuid: string,
    name: string,
    provider: WalletProvider,
  ): void {
    wallets.set(uuid, { name, provider });
    const previous = walletChoice.value;
    walletChoice.replaceChildren();
    for (const [id, wallet] of wallets) {
      const option = el("option", wallet.name, walletChoice);
      option.value = id;
    }
    if (wallets.has(previous)) walletChoice.value = previous;
  }

  const discover = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;
    if (!record(detail) || !record(detail.info) || !isProvider(detail.provider))
      return;
    const { uuid, name } = detail.info;
    if (typeof uuid === "string" && typeof name === "string") {
      addWallet(uuid, name, detail.provider);
    }
  };
  window.addEventListener("eip6963:announceProvider", discover);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  const injected: unknown = Reflect.get(window, "ethereum");
  if (isProvider(injected)) addWallet("injected", "Browser wallet", injected);

  function dexOf(market: Market | undefined): string {
    if (!market || market.kind !== "perp") return "";
    const index = market.coin.indexOf(":");
    return index > 0 ? market.coin.slice(0, index) : "";
  }

  function drawChart(): void {
    const ctx = chart.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, chart.width, chart.height);
    if (candles.length < 2) return;
    const values = candles.map((c) => Number(c.c));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    ctx.strokeStyle = "#1769aa";
    ctx.lineWidth = 2;
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = (i / (values.length - 1)) * (chart.width - 120);
      const y = 10 + (1 - (v - min) / range) * (chart.height - 20);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = "#555";
    ctx.font = "22px sans-serif";
    ctx.fillText(String(max), chart.width - 110, 16);
    ctx.fillText(String(min), chart.width - 110, chart.height - 10);
  }

  function drawBook(): void {
    if (!book) return;
    const [b, a] = book.levels;
    const bestBid = b[0];
    const bestAsk = a[0];
    spread.textContent =
      bestBid && bestAsk
        ? "Spread: " + decimalText(Number(bestAsk.px) - Number(bestBid.px))
        : "";
    table(
      bids,
      ["Bid", "Size"],
      b.slice(0, 8).map((l) => [l.px, l.sz]),
    );
    table(
      asks,
      ["Ask", "Size"],
      a.slice(0, 8).map((l) => [l.px, l.sz]),
    );
  }

  function scheduleRefresh(): void {
    if (refreshTimer || destroyed) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      run(refreshAccount);
    }, 500);
  }

  // #region streams
  function rebuildStreams(): void {
    if (destroyed) return;
    ws.close();
    const stream = new WebsocketClient({ testnet });
    ws = stream;
    const market = selected;
    const user = viewed;
    const dex = dexOf(market);
    const subscriptions: WebsocketSubscription[] = [];
    if (market) {
      subscriptions.push(
        { type: "l2Book", coin: market.coin },
        { type: "trades", coin: market.coin },
        { type: "candle", coin: market.coin, interval: "1h" },
      );
    }
    if (user) {
      subscriptions.push(
        { type: "orderUpdates", user },
        { type: "userFills", user },
        { type: "clearinghouseState", user, ...(dex ? { dex } : {}) },
      );
    }
    stream.on("message", (event) => {
      if (destroyed || ws !== stream) return;
      if (event.channel === "l2Book") {
        if (event.data.coin === market?.coin) {
          book = event.data;
          drawBook();
        }
      } else if (event.channel === "trades") {
        const next = event.data.filter((t) => t.coin === market?.coin);
        const combined = new Map<number, Trade>();
        for (const t of [...trades, ...next]) combined.set(t.tid, t);
        trades = [...combined.values()]
          .sort((a, b) => b.time - a.time)
          .slice(0, 12);
        table(
          tradesPanel,
          ["Side", "Price", "Size"],
          trades.map((t) => [t.side === "B" ? "Buy" : "Sell", t.px, t.sz]),
        );
      } else if (event.channel === "candle") {
        const c = event.data;
        if (c.s !== market?.coin || c.i !== "1h") return;
        const map = new Map(candles.map((item) => [item.t, item]));
        map.set(c.t, c);
        candles = [...map.values()].sort((a, b) => a.t - b.t).slice(-72);
        drawChart();
      } else if (
        event.channel === "orderUpdates" ||
        event.channel === "userFills" ||
        event.channel === "clearinghouseState"
      ) {
        scheduleRefresh();
      }
    });
    stream.on("reconnected", () => {
      show("WebSocket reconnected.");
      scheduleRefresh();
    });
    stream.on("exception", (error) => show(describe(error)));
    if (subscriptions.length) run(() => stream.subscribe(subscriptions));
  }
  // #endregion streams

  async function selectMarket(coin: string): Promise<void> {
    const market = markets.find((m) => m.coin === coin);
    if (!market) return;
    const version = ++marketVersion;
    marketChoice.value = coin;
    if (busy) {
      if (selected) marketChoice.value = selected.coin;
      show("Finish the current wallet action before changing markets.");
      return;
    }
    selected = market;
    book = undefined;
    trades = [];
    candles = [];
    bids.replaceChildren();
    asks.replaceChildren();
    spread.textContent = "";
    priceInput.value = "";
    preview.textContent = "";
    table(tradesPanel, [], []);
    drawChart();
    rebuildStreams();
    const endTime = Date.now();
    const [initialBook, initialCandles, initialTrades] = await Promise.all([
      rest.getOrderBook({ coin: market.coin }),
      rest.getCandles({
        coin: market.coin,
        interval: "1h",
        startTime: endTime - 72 * 3_600_000,
        endTime,
      }),
      rest.getRecentTrades({ coin: market.coin }),
    ]);
    if (destroyed || version !== marketVersion) return;
    book ??= initialBook;
    drawBook();
    const map = new Map(initialCandles.map((c) => [c.t, c]));
    for (const c of candles) map.set(c.t, c);
    candles = [...map.values()].sort((a, b) => a.t - b.t).slice(-72);
    drawChart();
    if (!trades.length) {
      trades = initialTrades
        .slice()
        .sort((a, b) => b.time - a.time)
        .slice(0, 12);
      table(
        tradesPanel,
        ["Side", "Price", "Size"],
        trades.map((t) => [t.side === "B" ? "Buy" : "Sell", t.px, t.sz]),
      );
    }
    if (!priceInput.value) {
      const bid = book.levels[0][0];
      const ask = book.levels[1][0];
      priceInput.value = side.value === "buy" ? bid?.px ?? "" : ask?.px ?? "";
    }
    show(market.label);
  }

  function renderMarkets(): void {
    const query = filter.value.trim().toLowerCase();
    const visible = markets.filter((m) =>
      m.label.toLowerCase().includes(query),
    );
    marketChoice.replaceChildren();
    if (selected && !visible.some((m) => m.coin === selected?.coin))
      visible.unshift(selected);
    for (const m of visible) {
      const option = el("option", m.label, marketChoice);
      option.value = m.coin;
    }
    if (selected) marketChoice.value = selected.coin;
  }

  async function loadHip3(): Promise<void> {
    const dex = dexChoice.value.trim();
    if (!dex) throw new Error("Enter a HIP-3 DEX name.");
    const known = await rest.getPerpDexs();
    if (!known.some((d) => d?.name === dex))
      throw new Error("Unknown HIP-3 DEX: " + dex);
    const meta = await rest.getPerpMetadata({ dex });
    if (destroyed) return;
    const added: Market[] = meta.universe
      .filter((a) => !a.isDelisted)
      .map((a) => ({
        coin: a.name.includes(":") ? a.name : dex + ":" + a.name,
        label: (a.name.includes(":") ? a.name : dex + ":" + a.name) + " HIP-3",
        kind: "perp",
      }));
    for (const m of added) {
      if (!markets.some((existing) => existing.coin === m.coin))
        markets.push(m);
    }
    filter.value = dex;
    renderMarkets();
    show("Loaded " + added.length + " markets from " + dex + ".");
  }

  async function refreshAccount(): Promise<void> {
    const version = ++accountVersion;
    const user = viewed;
    if (!user) {
      accountHeading.textContent = "No account selected";
      for (const p of [
        positionsPanel,
        closeButtons,
        balancesPanel,
        ordersPanel,
        fillsPanel,
      ]) {
        p.replaceChildren();
      }
      return;
    }
    const dex = dexOf(selected);
    const dexParams = dex ? { dex } : {};
    const [perp, spot, orders, fills] = await Promise.all([
      rest.getPerpAccountSummary({ user, ...dexParams }),
      rest.getSpotBalances({ user }),
      rest.getFrontendOpenOrders({ user, ...dexParams }),
      rest.getUserFills({ user }),
    ]);
    if (destroyed || version !== accountVersion || user !== viewed) return;
    accountHeading.textContent =
      user +
      (session ? " (connected)" : " (read only)") +
      " | " +
      (dex || "Default") +
      " perpetual account value: " +
      perp.marginSummary.accountValue;
    table(
      positionsPanel,
      ["Market", "Size", "Entry", "Unrealised PnL", "Liquidation"],
      perp.assetPositions.map(({ position: p }) => [
        p.coin,
        p.szi,
        p.entryPx ?? "",
        p.unrealizedPnl,
        p.liquidationPx ?? "",
      ]),
    );
    closeButtons.replaceChildren();
    if (session) {
      for (const { position: p } of perp.assetPositions) {
        const quantity = Number(p.szi);
        if (!quantity) continue;
        const m = markets.find((item) => item.coin === p.coin);
        if (!m) continue;
        button(closeButtons, "Close " + p.coin, () =>
          run(() =>
            exclusive(async (active) => {
              const current = await rest.getPerpAccountSummary({
                user: active.account,
                ...dexParams,
              });
              const position = current.assetPositions.find(
                (item) => item.position.coin === p.coin,
              )?.position;
              const size = Number(position?.szi ?? 0);
              if (!size) throw new Error("This position is already closed.");
              const asset = await rest.resolveAsset(m.coin);
              const order = await prepareFor(m, asset, {
                side: size > 0 ? "sell" : "buy",
                price: "",
                size: decimalText(Math.abs(size)),
                orderType: "market",
                reduceOnly: true,
                maxValue: Number(maxInput.value),
              });
              await confirmAndSend(active, m, order);
            }),
          ),
        );
      }
    }
    table(
      balancesPanel,
      ["Token", "Total", "Held"],
      spot.balances.map((b) => [b.coin, b.total, b.hold]),
    );
    ordersPanel.replaceChildren();
    if (!orders.length) el("p", "No open orders", ordersPanel);
    for (const order of orders) {
      const line = el(
        "p",
        [
          markets.find((m) => m.coin === order.coin)?.label ?? order.coin,
          order.side === "B" ? "Buy" : "Sell",
          order.sz,
          "at",
          order.limitPx,
        ].join(" "),
        ordersPanel,
      );
      if (session) {
        button(line, "Cancel", () =>
          run(() =>
            exclusive(async (active) => {
              await cancelOrder(active.client, order);
              show("Cancelled order " + order.oid + ".");
            }),
          ),
        );
      }
    }
    table(
      fillsPanel,
      ["Time", "Market", "Side", "Price", "Size"],
      fills
        .slice(0, 10)
        .map((f) => [
          new Date(f.time).toLocaleString(),
          f.coin,
          f.side === "B" ? "Buy" : "Sell",
          f.px,
          f.sz,
        ]),
    );
  }

  async function useAccount(user: string): Promise<void> {
    viewed = user;
    rebuildStreams();
    await refreshAccount();
  }

  function clearAccount(): void {
    connectionVersion++;
    session = undefined;
    viewed = undefined;
    detachWallet?.();
    detachWallet = undefined;
    rebuildStreams();
    void refreshAccount();
  }

  function disconnect(): void {
    clearAccount();
    show("Disconnected. Open orders remain on Hyperliquid.");
  }

  async function connectWallet(): Promise<void> {
    if (busy) throw new Error("Finish the current wallet action first.");
    const wallet = wallets.get(walletChoice.value);
    if (!wallet)
      throw new Error(
        "No browser wallet found. Install an EIP-1193 compatible wallet.",
      );
    clearAccount();
    const version = connectionVersion;
    const accounts = await wallet.provider.request({
      method: "eth_requestAccounts",
    });
    if (destroyed || version !== connectionVersion) return;
    if (!Array.isArray(accounts) || !accounts.length)
      throw new Error("The wallet returned no account.");
    const account = address(accounts[0]);
    const provider = wallet.provider;
    const changed = () => {
      clearAccount();
      show("The wallet account or network changed. Connect the wallet again.");
    };
    provider.on("accountsChanged", changed);
    provider.on("chainChanged", changed);
    provider.on("disconnect", changed);
    detachWallet = () => {
      provider.removeListener("accountsChanged", changed);
      provider.removeListener("chainChanged", changed);
      provider.removeListener("disconnect", changed);
    };
    const signer = walletSigner(
      provider,
      account,
      () =>
        !destroyed &&
        connectionVersion === version &&
        session?.account === account,
    );
    session = {
      account,
      client: new RestClient(
        { signer, accountAddress: account, testnet },
        { timeout: 60_000 },
      ),
    };
    await useAccount(account);
    show("Connected " + account);
  }

  async function exclusive(
    action: (active: Session) => Promise<void>,
  ): Promise<void> {
    if (!session)
      throw new Error("Connect a wallet to place or cancel orders.");
    if (busy) throw new Error("Finish the current wallet action first.");
    busy = true;
    submit.disabled = true;
    try {
      await action(session);
    } finally {
      busy = false;
      submit.disabled = false;
      if (!destroyed)
        await refreshAccount().catch((error: unknown) => show(describe(error)));
    }
  }

  async function prepareFor(
    market: Market,
    asset: ResolvedAsset,
    ticket: OrderTicket,
  ): Promise<SubmitLimitOrderRequest> {
    let reference = 0;
    if (ticket.orderType === "market") {
      const current = await rest.getOrderBook({ coin: market.coin });
      const level = current.levels[ticket.side === "buy" ? 1 : 0][0];
      if (!level)
        throw new Error("No liquidity on the required side of the order book.");
      reference = Number(level.px);
    }
    return buildLimitOrder(asset, ticket, reference);
  }

  async function prepareOrder(): Promise<SubmitLimitOrderRequest> {
    const market = selected;
    if (!market) throw new Error("Select a market.");
    const type = orderType.value;
    if (type !== "limit" && type !== "post-only" && type !== "market") {
      throw new Error("Select an order type.");
    }
    const asset = await rest.resolveAsset(market.coin);
    return prepareFor(market, asset, {
      side: side.value === "sell" ? "sell" : "buy",
      price: priceInput.value,
      size: sizeInput.value,
      orderType: type,
      reduceOnly: reduceInput.checked,
      maxValue: Number(maxInput.value),
    });
  }

  async function confirmAndSend(
    active: Session,
    market: Market,
    order: SubmitLimitOrderRequest,
  ): Promise<void> {
    const accepted = window.confirm(
      (testnet ? "Testnet" : "Mainnet") +
        ": " +
        order.side +
        " " +
        order.size +
        " " +
        market.label +
        " at " +
        order.price +
        (order.reduceOnly ? " (reduce only)" : "") +
        "?",
    );
    if (!accepted) {
      show("Order not sent.");
      return;
    }
    if (session !== active || destroyed)
      throw new Error("The wallet changed. Connect it again.");
    try {
      show(await sendOrder(active.client, order));
    } catch (error) {
      throw new Error(
        describe(error) +
          " Check open orders and fills before sending another order.",
      );
    }
  }

  async function placeOrder(): Promise<void> {
    await exclusive(async (active) => {
      const market = selected;
      if (!market) throw new Error("Select a market.");
      const order = await prepareOrder();
      await confirmAndSend(active, market, order);
    });
  }

  filter.addEventListener("input", renderMarkets);
  marketChoice.addEventListener("change", () =>
    run(() => selectMarket(marketChoice.value)),
  );
  run(async () => {
    markets = await loadMarkets(rest);
    if (destroyed) return;
    const initial = markets.find((m) => m.coin === "BTC") ?? markets[0];
    renderMarkets();
    if (initial) await selectMarket(initial.coin);
  });

  return () => {
    destroyed = true;
    connectionVersion++;
    if (refreshTimer) clearTimeout(refreshTimer);
    detachWallet?.();
    window.removeEventListener("eip6963:announceProvider", discover);
    ws.close();
    root.replaceChildren();
  };
}

const rootElement =
  typeof document === "undefined"
    ? null
    : document.querySelector<HTMLElement>("#app");
if (rootElement) {
  // Change to false only when you intend to publish a Mainnet application.
  const unmount = mountHyperliquidApp(rootElement, true);
  let dispose = unmount;
  window.addEventListener("pagehide", () => dispose());
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) dispose = mountHyperliquidApp(rootElement, true);
  });
}
