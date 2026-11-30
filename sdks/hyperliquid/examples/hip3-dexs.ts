import { RestClient } from '@siebly/hyperliquid-api';

async function main() {
  const client = new RestClient();

  // perpDexs lists the main perp DEX as null, then each HIP-3 DEX.
  const dexs = (await client.getPerpDexs()).filter((dex) => dex !== null);
  console.log(dexs.map((dex) => dex.name));

  // Market metadata and live contexts are per DEX: pass its name as `dex`.
  for (const dex of dexs) {
    const [meta, contexts] = await client.getPerpAssetContexts({
      dex: dex.name,
    });
    const live = meta.universe.filter(
      (asset, i) => contexts[i] && !asset.isDelisted,
    );
    console.log(dex.name, `${live.length} markets`, live[0]?.name);
  }

  // Account reads cover one DEX at a time. Without `dex` you only see the
  // main perp DEX, so loop over the HIP-3 DEXs too.
  const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!user) return;
  for (const dex of ['', ...dexs.map((d) => d.name)]) {
    const summary = await client.getPerpAccountSummary({ user, dex });
    for (const { position } of summary.assetPositions) {
      console.log(dex || 'main', position.coin, position.szi);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
