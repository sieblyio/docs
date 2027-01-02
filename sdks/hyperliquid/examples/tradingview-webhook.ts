import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import {
  RestClient,
  type ExchangeResponse,
  type OrderResponseData,
  type OrderStatus,
} from '@siebly/hyperliquid-api';

// TradingView webhook receiver for Hyperliquid perpetual orders.
// Dry run by default: it prints the order an alert would place and signs nothing.
// Set WEBHOOK_DRY_RUN=false to place orders, on Testnet unless HYPERLIQUID_TESTNET=false.

const PORT = Number(process.env.PORT ?? 3000);
const TOKEN = process.env.WEBHOOK_TOKEN ?? '';
const DRY_RUN = process.env.WEBHOOK_DRY_RUN !== 'false';
const TESTNET = process.env.HYPERLIQUID_TESTNET !== 'false';
const ALLOWED_SYMBOLS = new Set(['BTC', 'ETH', 'SOL']);
const MAX_ORDER_SIZE = 0.01; // Base units per alert
const MAX_BODY_LENGTH = 2_000;

if (TOKEN.length < 24) {
  throw new Error('Set WEBHOOK_TOKEN to a random value of at least 24 characters.');
}

const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
if (!DRY_RUN && (!privateKey || !accountAddress)) {
  throw new Error('Placing orders needs HYPERLIQUID_API_WALLET_KEY and HYPERLIQUID_ACCOUNT_ADDRESS.');
}

const client = new RestClient({
  testnet: TESTNET,
  ...(DRY_RUN ? {} : { privateKey, accountAddress }),
});

interface Alert {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  size: string;
}

function parseAlert(body: string): Alert | string {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return 'The alert message must be valid JSON.';
  }
  if (typeof data !== 'object' || data === null) return 'The alert message must be a JSON object.';
  const { id, symbol, side, size } = data as Record<string, unknown>;
  if (typeof id !== 'string' || id.length === 0 || id.length > 100) return 'id must be a non-empty string.';
  if (typeof symbol !== 'string' || !ALLOWED_SYMBOLS.has(symbol)) return 'symbol is not in ALLOWED_SYMBOLS.';
  if (side !== 'buy' && side !== 'sell') return 'side must be "buy" or "sell".';
  if (typeof size !== 'string' || !/^\d+(\.\d+)?$/.test(size) || Number(size) <= 0 || Number(size) > MAX_ORDER_SIZE) {
    return 'size must be a decimal string above 0 and within MAX_ORDER_SIZE.';
  }
  return { id, symbol, side, size };
}

function tokenMatches(candidate: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Hyperliquid client order IDs are 0x followed by 32 hex characters.
function clientOrderId(alertId: string): string {
  return '0x' + createHash('sha256').update(alertId).digest('hex').slice(0, 32);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY_LENGTH) {
        reject(new Error('Alert body is too large.'));
        request.destroy();
      }
    });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

function describeStatus(status: OrderStatus | undefined): string {
  if (!status) return 'no status returned';
  if ('error' in status) return `rejected: ${status.error}`;
  if ('resting' in status) return `resting, order ${status.resting.oid}`;
  return `filled ${status.filled.totalSz} at ${status.filled.avgPx}`;
}

function describeResult(result: ExchangeResponse<OrderResponseData>): string {
  if (result.status !== 'ok') return `request rejected: ${result.response}`;
  return describeStatus(result.response.data.statuses[0]);
}

// Alert IDs already handled by this process. Use a database if the server restarts often.
const seen = new Set<string>();

const server = createServer(async (request, response) => {
  const reply = (statusCode: number, payload: Record<string, unknown>) => {
    response.writeHead(statusCode, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  };

  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  const prefix = '/webhook/';
  if (request.method !== 'POST' || !path.startsWith(prefix) || !tokenMatches(path.slice(prefix.length))) {
    reply(404, { error: 'Not found.' });
    return;
  }

  let body: string;
  try {
    body = await readBody(request);
  } catch (error) {
    reply(413, { error: error instanceof Error ? error.message : 'Could not read the alert.' });
    return;
  }

  const alert = parseAlert(body);
  if (typeof alert === 'string') {
    reply(400, { error: alert });
    return;
  }
  if (seen.has(alert.id)) {
    reply(200, { status: 'duplicate', id: alert.id });
    return;
  }
  seen.add(alert.id);

  const order = {
    symbol: alert.symbol,
    side: alert.side,
    size: alert.size,
    maxSlippage: 0.01,
    clientOrderId: clientOrderId(alert.id),
  };
  const network = TESTNET ? 'testnet' : 'mainnet';

  try {
    if (DRY_RUN) {
      const mids = await client.getAllMids();
      console.log('Dry run order:', order);
      reply(200, { status: 'dry-run', network, mid: mids[alert.symbol] ?? null, order });
      return;
    }
    const result = await client.submitMarketOrder(order);
    const outcome = describeResult(result);
    console.log(`Alert ${alert.id}: ${outcome}`);
    reply(200, { status: 'submitted', network, outcome, clientOrderId: order.clientOrderId });
  } catch (error) {
    seen.delete(alert.id);
    console.error('Order failed:', error);
    reply(502, { error: 'The order could not be completed. Check account updates before retrying.' });
  }
});

server.listen(PORT, () => {
  console.log(
    `Webhook receiver on port ${PORT}. Network: ${TESTNET ? 'Testnet' : 'Mainnet'}. Mode: ${DRY_RUN ? 'dry run' : 'live orders'}.`,
  );
});
