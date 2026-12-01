import { RestClient } from '@siebly/hyperliquid-api';
import { Wallet } from 'ethers';

async function main() {
  const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
  const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!privateKey || !accountAddress) {
    throw new Error('Set HYPERLIQUID_API_WALLET_KEY and HYPERLIQUID_ACCOUNT_ADDRESS.');
  }

  const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
  const client = new RestClient({ privateKey, accountAddress, testnet });
  const apiWallet = new Wallet(privateKey).address;

  const role = await client.getUserRole({ user: apiWallet });
  if (role.role !== 'agent' || role.data.user.toLowerCase() !== accountAddress.toLowerCase()) {
    throw new Error(`API wallet ${apiWallet} is not approved for this account on ${testnet ? 'Testnet' : 'Mainnet'}.`);
  }

  console.log(`API wallet ${apiWallet} signs for ${accountAddress}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
