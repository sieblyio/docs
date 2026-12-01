import { RestClient } from '@siebly/hyperliquid-api';

// Testnet only: uses a Testnet API wallet approved for a Testnet account.
const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
if (!privateKey || !accountAddress) {
  throw new Error('Set HYPERLIQUID_API_WALLET_KEY and HYPERLIQUID_ACCOUNT_ADDRESS.');
}

const client = new RestClient({ privateKey, accountAddress, testnet: true });

async function main() {
  // Post-only buy 20% below the mid price, so it rests on the book.
  // Orders below 10 USDC (price times size) are rejected.
  const mid = Number((await client.getAllMids()).BTC);
  const result = await client.submitLimitOrder({
    symbol: 'BTC',
    side: 'buy',
    price: String(Math.round(mid * 0.8)),
    size: '0.001',
    postOnly: true,
  });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
