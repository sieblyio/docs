import { readFile, rename, writeFile as saveFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type PerpAssetContext,
  type ResolvedAsset,
  type SpotAssetContext,
} from '@siebly/hyperliquid-api';

const args = process.argv.slice(2);
const testnet =
  args.includes('--testnet') || process.env.HYPERLIQUID_TESTNET === 'true';
const rest = new RestClient({ testnet }, { timeout: 10_000 });
const ws = new WebsocketClient({ testnet }, { ...DefaultLogger, info() {} });
const network = testnet ? 'Hyperliquid Testnet' : 'Hyperliquid Mainnet';
const stateFile =
  process.env.HYPERLIQUID_TELEGRAM_STATE ||
  'hyperliquid-telegram-' + (testnet ? 'testnet' : 'mainnet') + '.json';

const commands = [
  { command: 'help', description: 'Show available commands' },
  { command: 'price', description: 'Price and market data, e.g. /price BTC' },
  {
    command: 'book',
    description: 'Top five order book levels, e.g. /book ETH',
  },
  { command: 'markets', description: 'Most active markets, e.g. /markets xyz' },
  { command: 'wallet', description: 'Public wallet balances and positions' },
  { command: 'orders', description: 'Open orders for a public wallet' },
  { command: 'fills', description: 'Recent fills for a public wallet' },
  {
    command: 'alert',
    description: 'One-time alert, e.g. /alert BTC above 100000',
  },
  { command: 'alerts', description: "List this chat's active alerts" },
  { command: 'cancel', description: 'Cancel an alert by its ID' },
];

const help = [
  network + ' read-only bot',
  '/price <market>',
  '/book <market>',
  '/markets [dex]',
  '/wallet <address> [dex]',
  '/orders <address> [dex]',
  '/fills <address>',
  '/alert <market> <above|below> <price>',
  '/alerts',
  '/cancel <alert ID>',
  '',
  'Markets: BTC, HYPE/USDC (Spot), xyz:AAPL (HIP-3).',
  '/markets xyz lists the markets on a HIP-3 DEX.',
  'Never send a private key or seed phrase to this bot.',
].join('\n');

interface Alert {
  id: number;
  chatId: string;
  market: string;
  coin: string;
  dex: string;
  direction: 'above' | 'below';
  threshold: number;
}

interface State {
  nextId: number;
  alerts: Alert[];
}

interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    date: number;
    text?: string;
    chat: TelegramChat;
  };
}

class UserError extends Error {}

class TelegramError extends Error {
  readonly code: number;
  readonly retryAfter: number | undefined;

  constructor(method: string, code: number, retryAfter?: number) {
    super('Telegram ' + method + ' failed (code ' + code + ').');
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const stopping = new AbortController();
let state: State = { nextId: 1, alerts: [] };
let sending: Promise<void> = Promise.resolve();
let writes: Promise<void> = Promise.resolve();
const pendingAlerts = new Set<number>();
const subscribedDexs = new Set<string>();
let allowed = new Set<string>();
let username = '';

function persist(): Promise<void> {
  const data = JSON.stringify(state, null, 2) + '\n';
  const task = writes.then(async () => {
    await saveFile(stateFile + '.tmp', data, { mode: 0o600 });
    await rename(stateFile + '.tmp', stateFile);
  });
  writes = task.catch(() => {});
  return task;
}

async function loadState(): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(stateFile, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return;
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('nextId' in parsed) ||
    !('alerts' in parsed) ||
    !Number.isSafeInteger(parsed.nextId) ||
    !Array.isArray(parsed.alerts) ||
    !parsed.alerts.every(isAlert)
  ) {
    throw new Error('Invalid alert state file: ' + stateFile);
  }
  state = { nextId: Number(parsed.nextId), alerts: parsed.alerts };
}

function isAlert(value: unknown): value is Alert {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(v.id) &&
    typeof v.chatId === 'string' &&
    typeof v.market === 'string' &&
    typeof v.coin === 'string' &&
    typeof v.dex === 'string' &&
    (v.direction === 'above' || v.direction === 'below') &&
    typeof v.threshold === 'number' &&
    Number.isFinite(v.threshold) &&
    v.threshold > 0
  );
}

async function telegram<T>(
  method: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN.');
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    let data: {
      ok: boolean;
      result: T;
      error_code?: number;
      parameters?: { retry_after?: number };
    };
    try {
      response = await fetch(
        'https://api.telegram.org/bot' + token + '/' + method,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.any([
            stopping.signal,
            AbortSignal.timeout(40_000),
          ]),
        },
      );
      data = await response.json();
    } catch {
      // Request errors can contain the URL, which includes the bot token.
      throw new TelegramError(method, 0);
    }
    if (response.ok && data.ok) return data.result;
    const code = data.error_code ?? response.status;
    const retryAfter = data.parameters?.retry_after;
    if (code === 429 && attempt < 2) {
      await sleep(Math.max(1, retryAfter ?? 1) * 1000, undefined, {
        signal: stopping.signal,
      });
      continue;
    }
    throw new TelegramError(method, code, retryAfter);
  }
}

function chunks(text: string): string[] {
  const result: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    let remaining = line;
    while (remaining.length > 3500) {
      if (current) {
        result.push(current);
        current = '';
      }
      result.push(remaining.slice(0, 3500));
      remaining = remaining.slice(3500);
    }
    if (current && current.length + 1 + remaining.length > 3500) {
      result.push(current);
      current = remaining;
    } else {
      current = current ? current + '\n' + remaining : remaining;
    }
  }
  if (current) result.push(current);
  return result;
}

function send(chatId: string, text: string): Promise<void> {
  const task = sending.then(async () => {
    for (const part of chunks(text)) {
      if (!allowed.has(chatId)) throw new Error('Chat is not allowed.');
      await telegram('sendMessage', {
        chat_id: chatId,
        text: part,
        link_preview_options: { is_disabled: true },
      });
    }
  });
  sending = task.catch(() => {});
  return task;
}

function format(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'n/a';
  const n = Number(value);
  if (!Number.isFinite(n)) return 'n/a';
  return n.toLocaleString('en-GB', { maximumSignificantDigits: 10 });
}

function dexOf(asset: ResolvedAsset): string {
  return asset.kind === 'hip3' ? asset.canonicalName.split(':')[0] ?? '' : '';
}

async function resolve(input: string | undefined, usage: string) {
  if (!input) throw new UserError('Usage: ' + usage);
  if (/^\d+$/.test(input) || input.startsWith('#'))
    throw new UserError(
      'Use a named market such as BTC, HYPE/USDC or xyz:AAPL.',
    );
  try {
    const asset = await rest.resolveAsset(input);
    if (asset.kind === 'outcome')
      throw new UserError('Choose a perpetual, Spot or HIP-3 market.');
    return asset;
  } catch (error) {
    if (error instanceof RangeError)
      throw new UserError('Unknown market: ' + input + '. Try /markets.');
    throw error;
  }
}

async function mid(asset: ResolvedAsset): Promise<string | undefined> {
  const mids = await rest.getAllMids(
    asset.kind === 'hip3' ? { dex: dexOf(asset) } : {},
  );
  return mids[asset.canonicalName];
}

async function price(input: string | undefined): Promise<string> {
  const asset = await resolve(input, '/price BTC');
  let context: PerpAssetContext | SpotAssetContext | undefined;
  const lines = [network + ': ' + input];
  if (asset.kind === 'spot') {
    const [, contexts] = await rest.getSpotAssetContexts();
    context = contexts.find((c) => c.coin === asset.canonicalName);
  } else {
    const [meta, contexts] = await rest.getPerpAssetContexts(
      asset.kind === 'hip3' ? { dex: dexOf(asset) } : {},
    );
    const index = meta.universe.findIndex(
      (a) =>
        a.name === asset.canonicalName ||
        dexOf(asset) + ':' + a.name === asset.canonicalName,
    );
    context = contexts[index];
  }
  if (!context) throw new UserError('No market data for ' + input + '.');
  const current = context.midPx ?? context.markPx;
  const previous = Number(context.prevDayPx);
  const change =
    previous > 0 ? ((Number(current) - previous) / previous) * 100 : null;
  lines.push(
    (context.midPx === null ? 'Mark price: ' : 'Mid price: ') + format(current),
    ...(context.midPx !== null
      ? ['Mark price: ' + format(context.markPx)]
      : []),
    'Change from previous day price: ' +
      (change === null ? 'n/a' : change.toFixed(2) + '%'),
    '24-hour traded value: ' + format(context.dayNtlVlm),
  );
  if ('funding' in context) {
    lines.push(
      'Hourly funding rate: ' +
        (Number(context.funding) * 100).toFixed(5) +
        '%',
      'Open interest (base units): ' + format(context.openInterest),
    );
  }
  return lines.join('\n');
}

async function book(input: string | undefined): Promise<string> {
  const asset = await resolve(input, '/book BTC');
  const result = await rest.getOrderBook({ coin: asset.canonicalName });
  if (!result) throw new UserError('No order book for ' + input + '.');
  const [bids, asks] = result.levels;
  return [
    network + ': ' + input + ' order book',
    'Time: ' + new Date(result.time).toISOString(),
    'Asks (price x size):',
    ...asks
      .slice(0, 5)
      .reverse()
      .map((l) => format(l.px) + ' x ' + format(l.sz)),
    'Bids (price x size):',
    ...bids.slice(0, 5).map((l) => format(l.px) + ' x ' + format(l.sz)),
  ].join('\n');
}

async function markets(dex: string | undefined): Promise<string> {
  const [meta, contexts] = await rest.getPerpAssetContexts(dex ? { dex } : {});
  const rows = meta.universe
    .flatMap((asset, i) => {
      const c = contexts[i];
      return c && !asset.isDelisted ? [{ name: asset.name, c }] : [];
    })
    .sort((a, b) => Number(b.c.dayNtlVlm) - Number(a.c.dayNtlVlm))
    .slice(0, 10);
  if (!rows.length) throw new UserError('No markets found.');
  return [
    network +
      ': top markets by 24-hour traded value' +
      (dex ? ' on ' + dex : ''),
    ...rows.map(
      ({ name, c }) =>
        (dex && !name.startsWith(dex + ':') ? dex + ':' + name : name) +
        ': ' +
        format(c.midPx ?? c.markPx) +
        ' (traded value ' +
        format(c.dayNtlVlm) +
        ')',
    ),
  ].join('\n');
}

function address(input: string | undefined, command: string): string {
  if (!input || !/^0x[0-9a-fA-F]{40}$/.test(input))
    throw new UserError(
      'Usage: /' +
        command +
        ' <public address>. Use 0x followed by 40 hex characters.',
    );
  return input;
}

function listing(lines: string[], limit = 20): string[] {
  if (!lines.length) return ['None'];
  return lines.length > limit
    ? [...lines.slice(0, limit), 'And ' + (lines.length - limit) + ' more.']
    : lines;
}

async function account(
  command: 'wallet' | 'orders' | 'fills',
  input: string | undefined,
  dex: string | undefined,
): Promise<string> {
  const user = address(input, command);
  const params = dex ? { user, dex } : { user };
  if (command === 'fills') {
    const fills = await rest.getUserFills({ user });
    const recent = [...fills].sort((a, b) => b.time - a.time).slice(0, 10);
    return [
      network + ': recent fills for ' + user,
      ...listing(
        recent.map(
          (f) =>
            new Date(f.time).toISOString() +
            ' ' +
            f.coin +
            ' ' +
            f.dir +
            ' ' +
            format(f.sz) +
            ' at ' +
            format(f.px),
        ),
      ),
    ].join('\n');
  }
  if (command === 'orders') {
    const orders = await rest.getOpenOrders(params);
    return [
      network + ': open orders for ' + user + (dex ? ' on ' + dex : ''),
      ...listing(
        orders.map(
          (o) =>
            o.coin +
            ' ' +
            (o.side === 'B' ? 'buy' : 'sell') +
            ' ' +
            format(o.sz) +
            ' at ' +
            format(o.limitPx) +
            ' (order ' +
            o.oid +
            ')',
        ),
      ),
    ].join('\n');
  }
  const [perps, spot] = await Promise.all([
    rest.getPerpAccountSummary(params),
    rest.getSpotBalances({ user }),
  ]);
  return [
    network + ': wallet ' + user,
    'Perpetual DEX: ' + (dex || 'main'),
    'Perpetual account value: ' + format(perps.marginSummary.accountValue),
    'Margin used: ' + format(perps.marginSummary.totalMarginUsed),
    '',
    'Positions:',
    ...listing(
      perps.assetPositions.map(
        ({ position: p }) =>
          p.coin +
          ': size ' +
          format(p.szi) +
          ', entry ' +
          format(p.entryPx) +
          ', unrealised PnL ' +
          format(p.unrealizedPnl) +
          ', liquidation ' +
          format(p.liquidationPx),
      ),
    ),
    '',
    'Spot balances:',
    ...listing(
      spot.balances
        .filter((b) => Number(b.total) !== 0)
        .map(
          (b) =>
            b.coin +
            ': ' +
            format(b.total) +
            ' (' +
            format(b.hold) +
            ' on hold)',
        ),
    ),
  ].join('\n');
}

function describe(alert: Alert): string {
  return (
    '#' +
    alert.id +
    ' ' +
    alert.market +
    ' ' +
    alert.direction +
    ' ' +
    format(alert.threshold)
  );
}

function met(alert: Alert, value: string | undefined): boolean {
  if (value === undefined) return false;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return false;
  return alert.direction === 'above'
    ? n >= alert.threshold
    : n <= alert.threshold;
}

async function watch(dex: string): Promise<void> {
  if (subscribedDexs.has(dex)) return;
  await ws.subscribe(dex ? { type: 'allMids', dex } : { type: 'allMids' });
  subscribedDexs.add(dex);
}

function checkAlerts(
  dex: string,
  mids: Record<string, string>,
  onlyId?: number,
): void {
  for (const alert of state.alerts) {
    if (
      alert.dex !== dex ||
      (onlyId !== undefined && alert.id !== onlyId) ||
      !allowed.has(alert.chatId) ||
      pendingAlerts.has(alert.id) ||
      !met(alert, mids[alert.coin])
    )
      continue;
    pendingAlerts.add(alert.id);
    const current = mids[alert.coin];
    send(
      alert.chatId,
      network +
        ' price alert ' +
        describe(alert) +
        '\nCurrent mid price: ' +
        format(current) +
        '\n' +
        new Date().toISOString(),
    )
      .then(async () => {
        state.alerts = state.alerts.filter((a) => a.id !== alert.id);
        await persist();
      })
      .catch(report)
      .finally(() => pendingAlerts.delete(alert.id));
  }
}

async function execute(
  command: string,
  input: string[],
  chatId: string | undefined,
): Promise<string> {
  switch (command) {
    case 'start':
    case 'help':
      return help;
    case 'price':
      return price(input[0]);
    case 'book':
      return book(input[0]);
    case 'markets':
      return markets(input[0]);
    case 'wallet':
    case 'orders':
    case 'fills':
      return account(command, input[0], input[1]);
    case 'alert': {
      if (!chatId) throw new UserError('Create alerts from Telegram.');
      const [market, direction, raw] = input;
      const threshold = Number(raw);
      if (
        !market ||
        (direction !== 'above' && direction !== 'below') ||
        !raw ||
        !/^\d+(\.\d+)?$/.test(raw) ||
        !Number.isFinite(threshold) ||
        threshold <= 0
      )
        throw new UserError(
          'Usage: /alert BTC above 100000 or /alert ETH below 2000',
        );
      if (state.alerts.filter((a) => a.chatId === chatId).length >= 20)
        throw new UserError(
          'This chat already has 20 alerts. Cancel one first.',
        );
      const asset = await resolve(market, '/alert BTC above 100000');
      const current = await mid(asset);
      const alert: Alert = {
        id: state.nextId++,
        chatId,
        market,
        coin: asset.canonicalName,
        dex: dexOf(asset),
        direction,
        threshold,
      };
      state.alerts.push(alert);
      try {
        await persist();
        await watch(alert.dex);
      } catch (error) {
        state.alerts = state.alerts.filter((a) => a.id !== alert.id);
        await persist();
        throw error;
      }
      // Queue the confirmation before any immediate alert.
      const immediate = met(alert, current);
      const reply =
        'Created alert ' +
        describe(alert) +
        '. Current mid price: ' +
        format(current) +
        '.';
      await send(chatId, reply);
      if (immediate)
        checkAlerts(alert.dex, { [alert.coin]: current ?? '' }, alert.id);
      return '';
    }
    case 'alerts': {
      if (!chatId) throw new UserError('List alerts from Telegram.');
      const mine = state.alerts.filter((a) => a.chatId === chatId);
      return mine.length
        ? mine.map(describe).join('\n')
        : 'No active alerts in this chat.';
    }
    case 'cancel': {
      if (!chatId) throw new UserError('Cancel alerts from Telegram.');
      const id = Number(input[0]?.replace(/^#/, ''));
      const alert = state.alerts.find(
        (a) => a.id === id && a.chatId === chatId,
      );
      if (!alert)
        throw new UserError('No such alert in this chat. See /alerts.');
      if (pendingAlerts.has(id))
        throw new UserError('This alert is already being sent.');
      state.alerts = state.alerts.filter((a) => a.id !== id);
      await persist();
      return 'Cancelled alert ' + describe(alert) + '.';
    }
    default:
      return 'Unknown command. Send /help for the command list.';
  }
}

function report(error: unknown): void {
  if (stopping.signal.aborted) return;
  if (error instanceof TelegramError) {
    console.error(error.message);
  } else {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const message = error instanceof Error ? error.message : String(error);
    console.error(token ? message.split(token).join('[redacted]') : message);
  }
}

function parse(text: string): { command: string; input: string[] } | null {
  const [first, ...input] = text.trim().split(/\s+/);
  if (!first || !first.startsWith('/')) return null;
  const [name = '', target] = first.slice(1).split('@');
  if (target && username && target.toLowerCase() !== username.toLowerCase())
    return null;
  return { command: name.toLowerCase(), input };
}

async function main(): Promise<void> {
  const local = args.includes('--local');
  const restArgs = args.filter((a) => a !== '--testnet' && a !== '--local');
  if (local) {
    const parsed = parse(restArgs.join(' '));
    if (!parsed) throw new Error('Usage: --local [--testnet] /price BTC');
    try {
      console.log(await execute(parsed.command, parsed.input, undefined));
    } catch (error) {
      if (error instanceof UserError) {
        console.error(error.message);
        process.exitCode = 1;
      } else throw error;
    }
    return;
  }

  const discover = restArgs.length === 1 && restArgs[0] === '--discover';
  if (restArgs.length && !discover)
    throw new Error('Usage: [--testnet] [--discover | --local /price BTC]');

  const me = await telegram<{ username: string }>('getMe');
  username = me.username;
  const hook = await telegram<{ url: string }>('getWebhookInfo');
  if (hook.url)
    throw new Error(
      'This Telegram bot has a webhook configured. Use a dedicated bot or remove the webhook before starting long polling.',
    );

  if (discover) {
    const updates = await telegram<TelegramUpdate[]>('getUpdates', {
      timeout: 0,
      allowed_updates: ['message'],
    });
    const chats = new Map<number, TelegramChat>();
    for (const update of updates)
      if (update.message)
        chats.set(update.message.chat.id, update.message.chat);
    console.table(
      [...chats.values()].map((c) => ({
        id: c.id,
        type: c.type,
        name: c.title ?? c.username ?? '',
      })),
    );
    if (!chats.size)
      console.log(
        'Send a message to @' + username + ' and run --discover again.',
      );
    return;
  }

  allowed = new Set(
    (process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (!allowed.size || [...allowed].some((id) => !/^-?\d+$/.test(id)))
    throw new Error(
      'Set TELEGRAM_ALLOWED_CHAT_IDS to comma-separated numeric chat IDs. Use --discover to find them.',
    );

  await loadState();
  ws.on('message', (event) => {
    if (!stopping.signal.aborted && event.channel === 'allMids')
      checkAlerts(event.data.dex ?? '', event.data.mids);
  });
  ws.on('exception', (event) => {
    console.error('Hyperliquid WebSocket error:', event);
  });
  for (const dex of new Set(
    state.alerts.filter((a) => allowed.has(a.chatId)).map((a) => a.dex),
  ))
    await watch(dex);

  await telegram('setMyCommands', { commands });
  console.log('Running @' + username + ' on ' + network + '.');

  // Check saved alerts against REST periodically, including when no
  // WebSocket update arrives or an earlier Telegram delivery failed.
  let pollingPrices = false;
  const timer = setInterval(() => {
    if (pollingPrices || stopping.signal.aborted) return;
    pollingPrices = true;
    const dexes = new Set(
      state.alerts.filter((a) => allowed.has(a.chatId)).map((a) => a.dex),
    );
    void (async () => {
      for (const dex of dexes) {
        const mids = await rest.getAllMids(dex ? { dex } : {});
        if (!stopping.signal.aborted) checkAlerts(dex, mids);
      }
    })()
      .catch(report)
      .finally(() => {
        pollingPrices = false;
      });
  }, 60_000);

  let offset: number | undefined;
  let failures = 0;
  try {
    while (!stopping.signal.aborted) {
      let updates: TelegramUpdate[];
      try {
        updates = await telegram<TelegramUpdate[]>('getUpdates', {
          ...(offset === undefined ? {} : { offset }),
          timeout: 25,
          allowed_updates: ['message'],
        });
        failures = 0;
      } catch (error) {
        if (stopping.signal.aborted) break;
        if (
          error instanceof TelegramError &&
          (error.code === 401 || error.code === 404 || error.code === 409)
        )
          throw error;
        report(error);
        failures++;
        await sleep(
          Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)),
          undefined,
          {
            signal: stopping.signal,
          },
        );
        continue;
      }
      for (const update of updates) {
        if (stopping.signal.aborted) break;
        offset = update.update_id + 1;
        const message = update.message;
        if (!message?.text) continue;
        const chatId = String(message.chat.id);
        if (!allowed.has(chatId)) continue;
        if (Date.now() / 1000 - message.date > 600) continue;
        const parsed = parse(message.text);
        if (!parsed) continue;
        try {
          const reply = await execute(parsed.command, parsed.input, chatId);
          if (reply) await send(chatId, reply);
        } catch (error) {
          if (stopping.signal.aborted) break;
          if (!(error instanceof UserError)) report(error);
          const reply =
            error instanceof UserError
              ? error.message
              : 'Could not complete that command. Try again later.';
          await send(chatId, reply).catch(report);
        }
      }
    }
  } finally {
    clearInterval(timer);
  }
}

function stop(): void {
  stopping.abort();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

main()
  .catch((error: unknown) => {
    if (!stopping.signal.aborted) {
      report(error);
      process.exitCode = 1;
    }
  })
  .finally(async () => {
    ws.closeAll();
    await writes;
  });
