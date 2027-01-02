import { RestClient, type PerpMeta } from "@siebly/hyperliquid-api";

async function main() {
  const client = new RestClient();
  const includeHip3 = process.argv.includes("--hip3");
  const [spot, perps] = await Promise.all([
    client.getSpotMetadata(),
    includeHip3
      ? client.getAllPerpMetadata()
      : client.getPerpMetadata().then((meta) => [meta]),
  ]);
  const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
  const search = process.argv
    .slice(2)
    .find((arg) => !arg.startsWith("--"))
    ?.toUpperCase();

  const markets = spot.universe.map((pair) => {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote)
      throw new Error("Unknown tokens in Spot pair " + pair.name);
    return {
      type: "spot",
      symbol: pair.name,
      pair: base.name + "/" + quote.name,
      assetId: 10_000 + pair.index,
      sizeDecimals: base.szDecimals,
      maxLeverage: null as number | null,
    };
  });

  perps.forEach((meta: PerpMeta, dexIndex) => {
    const collateral = tokens.get(meta.collateralToken);
    if (!collateral)
      throw new Error("Unknown collateral token " + meta.collateralToken);
    meta.universe.forEach((asset, index) => {
      if (asset.isDelisted) return;
      markets.push({
        type: "perpetual",
        symbol: asset.name,
        pair: asset.name + "/" + collateral.name,
        assetId: dexIndex === 0 ? index : 100_000 + dexIndex * 10_000 + index,
        sizeDecimals: asset.szDecimals,
        maxLeverage: asset.maxLeverage,
      });
    });
  });

  const selected = search
    ? markets.filter((m) => m.pair.toUpperCase().includes(search))
    : markets;
  console.log("Markets:", selected.length);
  console.table(selected);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
