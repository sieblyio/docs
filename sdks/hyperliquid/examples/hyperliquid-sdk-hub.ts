import { pathToFileURL } from "node:url";
import path from "node:path";
import {
  RestClient,
  WebsocketClient,
  type AllMidsResponse,
  type Candle,
  type OrderBookResponse,
  type PerpMetaAndAssetContexts,
  type PerpPosition,
  type ResolvedAsset,
  type SpotBalance,
} from "@siebly/hyperliquid-api";

// #region snapshot
export interface MarketSnapshot {
  market: string;
  coin: string;
  kind: "perp" | "spot" | "hip3";
  midPrice: string | null;
  bestBid: string | null;
  bestAsk: string | null;
  bookTime: number;
  markPrice: string | null;
  fundingRate: string | null;
  openInterest: string | null;
  latestCandle: Candle | null;
}

export function createHyperliquid(options: { testnet?: boolean } = {}) {
  const testnet = options.testnet ?? false;
  const rest = new RestClient({ testnet }, { timeout: 10_000 });

  async function resolveMarket(market: string): Promise<
    ResolvedAsset & {
      kind: "perp" | "spot" | "hip3";
    }
  > {
    if (!market.trim()) throw new Error("Enter a Hyperliquid market.");
    const asset = await rest.resolveAsset(market);
    if (asset.kind === "outcome") {
      throw new Error("Choose a perpetual, Spot or HIP-3 market.");
    }
    return { ...asset, kind: asset.kind };
  }

  async function getMarket(market: string): Promise<MarketSnapshot> {
    const asset = await resolveMarket(market);
    const coin = asset.canonicalName;
    const dex = asset.kind === "hip3" ? coin.split(":")[0] : "";

    const [mids, book, candles, perps]: [
      AllMidsResponse,
      OrderBookResponse,
      Candle[],
      PerpMetaAndAssetContexts | null,
    ] = await Promise.all([
      rest.getAllMids(dex ? { dex } : {}),
      rest.getOrderBook({ coin }),
      rest.getCandles({
        coin,
        interval: "1h",
        startTime: Date.now() - 3 * 60 * 60 * 1000,
      }),
      asset.kind === "spot"
        ? Promise.resolve(null)
        : rest.getPerpAssetContexts(dex ? { dex } : {}),
    ]);

    const [bids, asks] = book.levels;
    const bestBid = bids[0]?.px ?? null;
    const bestAsk = asks[0]?.px ?? null;
    const index = perps
      ? perps[0].universe.findIndex((entry) => entry.name === coin)
      : -1;
    const context = index >= 0 ? perps?.[1][index] : undefined;

    return {
      market,
      coin,
      kind: asset.kind,
      midPrice: mids[coin] ?? null,
      bestBid,
      bestAsk,
      bookTime: book.time,
      markPrice: context?.markPx ?? null,
      fundingRate: context?.funding ?? null,
      openInterest: context?.openInterest ?? null,
      latestCandle: candles.at(-1) ?? null,
    };
  }
  // #endregion snapshot

  // #region account
  async function getAccount(user: string, dex = "") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
      throw new Error(
        "Enter the main account address: 0x followed by 40 hex digits.",
      );
    }
    // Public account queries do not need a private key.
    const [perps, spot] = await Promise.all([
      rest.getPerpAccountSummary({ user, dex }),
      rest.getSpotBalances({ user }),
    ]);
    const positions: PerpPosition[] = perps.assetPositions
      .map(({ position }) => position)
      .filter((position) => Number(position.szi) !== 0);
    const balances: SpotBalance[] = spot.balances.filter(
      (balance) => Number(balance.total) !== 0,
    );
    return {
      user,
      dex,
      accountValue: perps.marginSummary.accountValue,
      positions,
      balances,
    };
  }
  // #endregion account

  // #region stream
  async function watchMarkets(
    markets: string[],
    onBook: (book: OrderBookResponse) => void,
    options: {
      durationMs: number;
      signal?: AbortSignal;
      onError?: (error: unknown) => void;
    },
  ): Promise<void> {
    if (markets.length === 0) throw new Error("Choose at least one market.");
    if (!Number.isFinite(options.durationMs) || options.durationMs <= 0) {
      throw new Error("durationMs must be greater than zero.");
    }
    if (options.signal?.aborted) return;
    const coins = new Set<string>();
    for (const market of markets) {
      coins.add((await resolveMarket(market)).canonicalName);
    }
    if (options.signal?.aborted) return;

    const ws = new WebsocketClient({ testnet });
    await new Promise<void>((resolve, reject) => {
      let closed = false;
      const timer = setTimeout(close, options.durationMs);

      function close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", close);
        ws.closeAll();
        resolve();
      }

      options.signal?.addEventListener("abort", close, { once: true });
      ws.on("exception", (event) => options.onError?.(event));
      ws.on("message", (event) => {
        if (
          !closed &&
          event.channel === "l2Book" &&
          coins.has(event.data.coin)
        ) {
          try {
            onBook(event.data);
          } catch (error) {
            reject(error);
            close();
          }
        }
      });

      ws.subscribe(
        [...coins].map((coin) => ({ type: "l2Book" as const, coin })),
      ).catch((error: unknown) => {
        if (closed) return;
        reject(error);
        close();
      });
    });
  }
  // #endregion stream

  return { getMarket, getAccount, watchMarkets, rest };
}

async function main() {
  const args = process.argv.slice(2);
  const testnet = args.includes("--testnet");
  const stream = args.includes("--stream");
  const unknown = args.find(
    (arg) => arg.startsWith("--") && arg !== "--testnet" && arg !== "--stream",
  );
  const positional = args.filter((arg) => !arg.startsWith("--"));
  if (unknown || positional.length > 1) {
    throw new Error(
      "Usage: hyperliquid-sdk-hub.mts [market,market] [--stream] [--testnet]",
    );
  }
  const markets = [
    ...new Set(
      (positional[0] ?? "BTC,HYPE,HYPE/USDC").split(",").map((s) => s.trim()),
    ),
  ];
  if (markets.length > 10 || markets.some((market) => !market)) {
    throw new Error("Enter between 1 and 10 comma-separated markets.");
  }

  const hyperliquid = createHyperliquid({ testnet });
  for (const market of markets) {
    const snapshot = await hyperliquid.getMarket(market);
    console.log(JSON.stringify(snapshot, null, 2));
  }

  const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (user) {
    const dexs = new Set(
      markets.map((market) =>
        market.includes(":") ? market.slice(0, market.indexOf(":")) : "",
      ),
    );
    let first = true;
    for (const dex of dexs) {
      const { balances, ...account } = await hyperliquid.getAccount(user, dex);
      console.log(
        JSON.stringify(first ? { ...account, balances } : account, null, 2),
      );
      first = false;
    }
  }

  if (stream) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let received = 0;
    try {
      await hyperliquid.watchMarkets(
        markets,
        (book) => {
          received++;
          console.log({
            coin: book.coin,
            bid: book.levels[0][0]?.px ?? null,
            ask: book.levels[1][0]?.px ?? null,
          });
        },
        {
          durationMs: 10_000,
          signal: controller.signal,
          onError: (error) => console.error(error),
        },
      );
      if (received === 0 && !controller.signal.aborted) {
        throw new Error("No order book updates received.");
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
