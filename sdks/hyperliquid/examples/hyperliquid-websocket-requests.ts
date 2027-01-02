import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  DefaultLogger,
  HyperliquidWebSocketError,
  WebsocketAPIClient,
  type GetCandlesRequest,
  type SubmitLimitOrderRequest,
  type WebsocketAPIClientOptions,
  type CancelOrdersByClientOrderIdRequest,
} from '@siebly/hyperliquid-api';

const usage = [
  'Commands:',
  '  snapshot BTC,ETH',
  '  candles BTC 1h 24',
  '  account 0x... [dex]',
  '  watch BTC 10',
  '  preview BTC buy 40000 0.001',
  '  place BTC buy 40000 0.001 order.json',
  '  status 0x... 0xCLIENT_ORDER_ID',
  '  cancel BTC 0xCLIENT_ORDER_ID',
  '  session',
  'Start options: --testnet --timeout 10000',
].join('\n');

function need(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name + '.\n' + usage);
  return value;
}
function count(value: string, min: number, max: number, name: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer between ' + min + ' and ' + max + '.',
    );
  }
  return n;
}
function address(value: string | undefined): string {
  const v = need(value, 'account address');
  if (!/^0x[a-fA-F0-9]{40}$/.test(v))
    throw new Error(
      'Enter a public account address: 0x followed by 40 hex characters.',
    );
  return v;
}
function cloid(value: string | undefined): string {
  const v = need(value, 'client order ID');
  if (!/^0x[a-f0-9]{32}$/.test(v))
    throw new Error(
      'Enter a client order ID: 0x followed by 32 lowercase hex characters.',
    );
  return v;
}
function decimal(value: string | undefined, name: string): string {
  const v = need(value, name);
  if (
    !/^\d+(\.\d+)?$/.test(v) ||
    !Number.isFinite(Number(v)) ||
    Number(v) <= 0
  ) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return v;
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + ' in your server environment.');
  return value;
}
const intervals = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '8h',
  '12h',
  '1d',
  '3d',
  '1w',
] as const satisfies readonly GetCandlesRequest['interval'][];
const durations: Record<(typeof intervals)[number], number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '3d': 259_200_000,
  '1w': 604_800_000,
};

async function main() {
  const args = process.argv.slice(2);
  let testnet = false;
  let requestTimeoutMs = 10_000;
  while (args[0]?.startsWith('--')) {
    const flag = args.shift();
    if (flag === '--testnet') testnet = true;
    else if (flag === '--timeout') {
      requestTimeoutMs = count(
        need(args.shift(), 'timeout'),
        1000,
        60_000,
        'Timeout',
      );
    } else throw new Error('Unknown option: ' + flag + '\n' + usage);
  }
  if (args[0] === 'help') {
    console.log(usage);
    return;
  }
  const command = args[0] ?? 'snapshot';
  const signed = command === 'place' || command === 'cancel';
  const options: WebsocketAPIClientOptions = { testnet, requestTimeoutMs };
  if (signed) {
    if (!testnet)
      throw new Error('Signed commands in this program require --testnet.');
    options.accountAddress = address(
      requiredEnv('HYPERLIQUID_ACCOUNT_ADDRESS'),
    );
    options.privateKey = requiredEnv('HYPERLIQUID_API_WALLET_KEY');
  }
  const client = new WebsocketAPIClient(options, {
    ...DefaultLogger,
    info: (...params) => console.error(...params),
  });
  const stream = client.getWSClient();
  const midpoint = new Map<string, string>();
  const watched = new Set<string>();
  const abort = new AbortController();
  let closing = false;
  let watcherEnd: (() => void) | undefined;

  client.on('reconnecting', () => {
    if (!closing) console.error('Hyperliquid WebSocket reconnecting.');
  });
  client.on('reconnected', () => {
    if (!closing)
      console.error(
        'Hyperliquid WebSocket reconnected. Refresh stored market data with a new request.',
      );
  });
  client.on('exception', (event) => {
    if (!closing)
      console.error('Hyperliquid WebSocket exception on', event.wsKey);
  });
  stream.on('message', (event) => {
    if (event.channel !== 'allMids') return;
    for (const key of [...watched]) {
      const price = event.data.mids[key];
      if (price !== undefined) midpoint.set(key, price);
    }
  });

  async function read<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof HyperliquidWebSocketError) || abort.signal.aborted)
        throw error;
      console.error(
        'Read request failed; retrying this read once:',
        error.message,
      );
      await sleep(1000, undefined, { signal: abort.signal });
      return request();
    }
  }

  function orderFrom(values: string[]): SubmitLimitOrderRequest {
    const side = need(values[1], 'side');
    if (side !== 'buy' && side !== 'sell')
      throw new Error('Side must be buy or sell.');
    return {
      symbol: need(values[0], 'market'),
      side,
      price: decimal(values[2], 'Price'),
      size: decimal(values[3], 'Size'),
      postOnly: true,
    };
  }

  async function marketSnapshot(name: string) {
    const endTime = Date.now();
    const start = performance.now();
    try {
      const coin = await read(() => client.nameToCoin(name));
      const dex = coin.includes(':') ? coin.split(':')[0] : undefined;
      const [mids, book, trades, candles] = await Promise.all([
        read(() => client.getAllMids(dex ? { dex } : {})),
        read(() => client.getOrderBook({ coin })),
        read(() => client.getRecentTrades({ coin })),
        read(() =>
          client.getCandles({
            coin,
            interval: '1h',
            startTime: endTime - 2 * 3_600_000,
            endTime,
          }),
        ),
      ]);
      const bid = book.levels[0][0];
      const ask = book.levels[1][0];
      return {
        market: name,
        coin,
        mid: mids[coin] ?? null,
        bid: bid ?? null,
        ask: ask ?? null,
        spread:
          bid && ask
            ? Number((Number(ask.px) - Number(bid.px)).toFixed(12))
            : null,
        lastTrade: [...trades].sort((a, b) => b.time - a.time)[0] ?? null,
        latestCandle: [...candles].sort((a, b) => b.t - a.t)[0] ?? null,
        bookTime: new Date(book.time).toISOString(),
        elapsedMs: Math.round(performance.now() - start),
      };
    } catch (error) {
      process.exitCode = 1;
      return { market: name, error: message(error) };
    }
  }

  async function execute(input: string[], interactive = false) {
    const [cmd = 'snapshot', ...values] = input;
    if (interactive && (cmd === 'place' || cmd === 'cancel')) {
      throw new Error('Run signed commands separately with --testnet.');
    }
    switch (cmd) {
      case 'help':
        console.log(usage);
        return;
      case 'snapshot': {
        const names = [
          ...new Set((values[0] ?? 'BTC,ETH').split(',').map((s) => s.trim())),
        ];
        if (names.length > 10 || names.some((s) => !s))
          throw new Error('Enter one to ten markets.');
        await read(() => client.connect());
        const results = [];
        // Read two markets at a time to limit concurrent requests.
        for (let i = 0; i < names.length; i += 2) {
          if (abort.signal.aborted) return;
          results.push(
            ...(await Promise.all(names.slice(i, i + 2).map(marketSnapshot))),
          );
        }
        output({
          environment: testnet ? 'testnet' : 'mainnet',
          markets: results,
        });
        return;
      }
      case 'candles': {
        const coin = need(values[0], 'market');
        const interval = intervals.find((item) => item === (values[1] ?? '1h'));
        if (!interval)
          throw new Error('Supported intervals: ' + intervals.join(', '));
        const limit = count(values[2] ?? '24', 1, 500, 'Candle count');
        const endTime = Date.now();
        const candles = await read(() =>
          client.getCandles({
            coin,
            interval,
            startTime: endTime - limit * durations[interval],
            endTime,
          }),
        );
        output(
          candles.slice(-limit).map((c) => ({
            openTime: new Date(c.t).toISOString(),
            open: c.o,
            high: c.h,
            low: c.l,
            close: c.c,
            volume: c.v,
            trades: c.n,
            closed: c.T < endTime,
          })),
        );
        return;
      }
      case 'account': {
        const user = address(values[0]);
        const dex = values[1];
        const account = dex ? { user, dex } : { user };
        const [perp, spot, orders, fills, abstraction, limits] =
          await Promise.all([
            read(() => client.getPerpAccountSummary(account)),
            read(() => client.getSpotBalances({ user })),
            read(() => client.getFrontendOpenOrders(account)),
            read(() => client.getUserFills({ user })),
            read(() => client.getUserAbstraction({ user })),
            read(() => client.getUserRateLimit({ user })),
          ]);
        output({
          user,
          dex: dex ?? 'main',
          accountMode: abstraction,
          perpetualAccountValue: perp.marginSummary.accountValue,
          withdrawable: perp.withdrawable,
          positions: perp.assetPositions.map(({ position }) => ({
            coin: position.coin,
            size: position.szi,
            entryPrice: position.entryPx,
            unrealisedPnl: position.unrealizedPnl,
          })),
          spotBalances: spot.balances,
          openOrders: orders,
          recentFills: fills.sort((a, b) => b.time - a.time).slice(0, 10),
          requestLimits: limits,
        });
        return;
      }
      case 'watch': {
        const name = need(values[0], 'market');
        const seconds = count(values[1] ?? '10', 1, 120, 'Watch seconds');
        const dex = name.includes(':') ? name.split(':')[0] : undefined;
        const initial = await read(() => client.getAllMids(dex ? { dex } : {}));
        const coin = await read(() => client.nameToCoin(name));
        if (initial[coin] === undefined)
          throw new Error('No mid price returned for ' + name + '.');
        midpoint.set(coin, initial[coin] ?? '');
        watched.add(coin);
        const subscription = dex
          ? { type: 'allMids' as const, dex }
          : { type: 'allMids' as const };
        let previous = midpoint.get(coin);
        console.error(
          JSON.stringify({ source: 'snapshot', coin, mid: previous }),
        );
        const timer = setInterval(() => {
          const current = midpoint.get(coin);
          if (current !== previous) {
            output({ source: 'stream', coin, mid: current });
            previous = current;
          }
        }, 1000);
        try {
          await stream.subscribe(subscription);
          if (!abort.signal.aborted) {
            await new Promise<void>((resolve) => {
              const end = setTimeout(resolve, seconds * 1000);
              watcherEnd = () => {
                clearTimeout(end);
                resolve();
              };
            });
          }
          watcherEnd = undefined;
          if (!abort.signal.aborted) {
            await stream.unsubscribe(subscription);
            const refreshed = await read(() =>
              client.getAllMids(dex ? { dex } : {}),
            );
            output({
              source: 'final snapshot',
              coin,
              mid: refreshed[coin] ?? null,
            });
          }
        } finally {
          clearInterval(timer);
          watched.delete(coin);
          midpoint.delete(coin);
          watcherEnd = undefined;
        }
        return;
      }
      case 'preview': {
        const order = orderFrom(values);
        output({
          sent: false,
          order,
          notional: Number(order.price) * Number(order.size),
        });
        return;
      }
      case 'place': {
        if (!interactive && !testnet) throw new Error('Use --testnet.');
        const order = orderFrom(values);
        const file = need(values[4], 'new order record file');
        order.clientOrderId = '0x' + randomBytes(16).toString('hex');
        await writeFile(
          file,
          JSON.stringify(
            {
              environment: 'testnet',
              user: options.accountAddress,
              createdAt: new Date().toISOString(),
              order,
            },
            null,
            2,
          ) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
        console.error(
          'Saved client order ID before sending:',
          order.clientOrderId,
        );
        try {
          const result = await client.submitLimitOrder(order);
          const status =
            result.status === 'ok'
              ? result.response.data.statuses[0]
              : undefined;
          if (result.status === 'err') throw new Error(result.response);
          if (!status) throw new Error('No order status returned.');
          if ('error' in status) throw new Error(status.error);
          output({ clientOrderId: order.clientOrderId, result: status });
        } catch (error) {
          throw new Error(
            message(error) +
              '\nCheck the order with: status ' +
              options.accountAddress +
              ' ' +
              order.clientOrderId +
              '. Do not submit a replacement until you have checked the account.',
          );
        }
        return;
      }
      case 'status': {
        const user = address(values[0]);
        const oid = cloid(values[1]);
        output(await read(() => client.getOrderStatus({ user, oid })));
        return;
      }
      case 'cancel': {
        const request: CancelOrdersByClientOrderIdRequest = {
          cancels: [
            { asset: need(values[0], 'market'), cloid: cloid(values[1]) },
          ],
        };
        try {
          const result = await client.cancelOrdersByClientOrderId(request);
          if (result.status === 'err') throw new Error(result.response);
          const status = result.response.data.statuses[0];
          if (status !== 'success')
            throw new Error(
              status?.error ?? 'No cancellation status returned.',
            );
          output({ cancelled: true, request });
        } catch (error) {
          throw new Error(
            message(error) +
              '\nCheck the order status before sending another cancellation.',
          );
        }
        return;
      }
      default:
        throw new Error('Unknown command: ' + cmd + '\n' + usage);
    }
  }

  let session: ReturnType<typeof createInterface> | undefined;
  function stop() {
    abort.abort();
    watcherEnd?.();
    session?.close();
    closing = true;
    client.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (command === 'session') {
      await client.connect();
      session = createInterface({
        input: process.stdin,
        output: process.stderr,
        terminal: Boolean(process.stdin.isTTY),
      });
      console.error('Connected. Type help for commands or quit to exit.');
      if (process.stdin.isTTY) {
        session.setPrompt('hyperliquid> ');
        session.prompt();
      }
      for await (const line of session) {
        const words = line.trim().split(/\s+/).filter(Boolean);
        if (words[0] === 'quit' || words[0] === 'exit') break;
        if (words.length) {
          try {
            await execute(words, true);
          } catch (error) {
            console.error(message(error));
            process.exitCode = 1;
          }
        }
        if (abort.signal.aborted) break;
        if (process.stdin.isTTY) session.prompt();
      }
    } else {
      await execute(args.length ? args : ['snapshot']);
    }
  } finally {
    closing = true;
    session?.close();
    client.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

main()
  .then(() => process.exit())
  .catch((error: unknown) => {
    console.error(message(error));
    process.exit(1);
  });
