import {
  RestClient,
  type AccountBalance,
  type AccountBalanceDetail,
} from 'okx-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function main() {
  const demoTrading = process.env.OKX_DEMO === 'true';
  const client = new RestClient({
    apiKey: requiredEnv('OKX_API_KEY'),
    apiSecret: requiredEnv('OKX_API_SECRET'),
    apiPass: requiredEnv('OKX_API_PASSPHRASE'),
    demoTrading,
  });

  const accounts: AccountBalance[] = await client.getBalance();
  const account = accounts[0];
  if (!account) {
    throw new Error('OKX returned no trading account.');
  }

  const balances: AccountBalanceDetail[] = account.details.filter(
    (detail) => Number(detail.cashBal) !== 0,
  );
  console.log('Environment:', demoTrading ? 'Demo trading' : 'Live');
  console.log('Total equity in USD:', account.totalEq);
  console.table(
    balances.map((detail) => ({
      currency: detail.ccy,
      cashBalance: detail.cashBal,
      availableBalance: detail.availBal,
      frozenBalance: detail.frozenBal,
    })),
  );
}

main().catch((error: unknown) => {
  // OKX API errors are usually plain objects. Do not log whole error objects.
  if (typeof error === 'object' && error !== null) {
    console.error('OKX request failed', {
      code: 'code' in error ? error.code : undefined,
      message:
        'msg' in error
          ? error.msg
          : error instanceof Error
            ? error.message
            : undefined,
    });
  } else {
    console.error('OKX balance request failed.');
  }
  process.exitCode = 1;
});
