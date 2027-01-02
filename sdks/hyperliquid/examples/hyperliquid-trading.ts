import { randomBytes } from 'node:crypto';
import {
  RestClient,
  type SubmitLimitOrderRequest,
} from '@siebly/hyperliquid-api';

async function main(): Promise<void> {
  const submit = process.argv.includes('--submit');
  const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
  const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (submit && (!privateKey || !accountAddress)) {
    throw new Error(
      'Set Testnet HYPERLIQUID_API_WALLET_KEY and HYPERLIQUID_ACCOUNT_ADDRESS.',
    );
  }

  const client = new RestClient(
    submit ? { testnet: true, privateKey, accountAddress } : { testnet: true },
    { timeout: 10_000 },
  );
  const [meta, book] = await Promise.all([
    client.getPerpMetadata(),
    client.getOrderBook({ coin: 'BTC' }),
  ]);
  const asset = meta.universe.find((item) => item.name === 'BTC');
  const bid = book?.levels[0][0];
  if (!asset || asset.isDelisted || !bid)
    throw new Error('No Hyperliquid BTC market data.');

  // Rest a post-only buy 10% below the best bid.
  const decimals = Math.max(
    0,
    Math.min(6 - asset.szDecimals, 4 - Math.floor(Math.log10(Number(bid.px)))),
  );
  const factor = 10 ** decimals;
  const price = Math.floor(Number(bid.px) * 0.9 * factor) / factor;
  const size = (
    Math.ceil((15 / price) * 10 ** asset.szDecimals) /
    10 ** asset.szDecimals
  ).toFixed(asset.szDecimals);
  if (price * Number(size) > 100)
    throw new Error('Order value exceeds 100 USDC.');

  const order: SubmitLimitOrderRequest = {
    symbol: 'BTC',
    side: 'buy',
    price: price.toFixed(decimals),
    size,
    postOnly: true,
    clientOrderId: '0x' + randomBytes(16).toString('hex'),
  };
  console.log('Hyperliquid Testnet order:', order);
  if (!submit) {
    console.log('Dry run. Add --submit to place this Testnet order.');
    return;
  }

  const result = await client.submitLimitOrder(order);
  if (result.status !== 'ok') throw new Error(result.response);
  const status = result.response.data.statuses[0];
  if (!status) throw new Error('Hyperliquid returned no order status.');
  if ('error' in status) throw new Error(status.error);
  console.log(status);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
