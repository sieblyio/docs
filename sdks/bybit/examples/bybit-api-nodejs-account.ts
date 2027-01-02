import { RestClientV5, type WalletBalanceV5Coin } from 'bybit-api';

function reportError(error: unknown) {
  // Log only selected fields. Whole errors can contain request details.
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    console.error('Bybit request failed', {
      status: 'code' in error ? error.code : undefined,
      retCode:
        'retCode' in error
          ? error.retCode
          : typeof body === 'object' && body !== null && 'retCode' in body
            ? body.retCode
            : undefined,
      message: 'message' in error ? error.message : undefined,
    });
  } else {
    console.error('Bybit request failed.');
  }
}

async function main() {
  if (process.env.BYBITTRACE) {
    throw new Error('Unset BYBITTRACE to keep signed requests out of logs.');
  }
  const key = process.env.BYBIT_API_KEY;
  const secret = process.env.BYBIT_API_SECRET;
  if (!key || !secret) {
    throw new Error('Set BYBIT_API_KEY and BYBIT_API_SECRET.');
  }

  const testnet = process.env.BYBIT_TESTNET === 'true';
  const client = new RestClientV5(
    { key, secret, testnet, throwExceptions: true },
    { timeout: 10_000 },
  );
  const response = await client.getWalletBalance({ accountType: 'UNIFIED' });
  const account = response.result.list[0];
  if (!account) {
    throw new Error('Bybit returned no Unified Trading Account.');
  }

  const balances: WalletBalanceV5Coin[] = account.coin.filter(
    (coin) => Number(coin.walletBalance) !== 0,
  );
  console.log('Environment:', testnet ? 'Testnet' : 'Mainnet');
  console.table(
    balances.map((coin) => ({
      coin: coin.coin,
      walletBalance: coin.walletBalance,
      usdValue: coin.usdValue,
    })),
  );
}

main().catch((error: unknown) => {
  reportError(error);
  process.exitCode = 1;
});
