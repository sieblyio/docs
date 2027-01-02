import {
  RestClient,
  type FundingHistory,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';

const HOUR = 60 * 60 * 1000;

async function main() {
  const client = new RestClient();
  const coin = 'BTC';
  const now = Date.now();

  const [[meta, contexts], history]: [
    PerpMetaAndAssetContexts,
    FundingHistory[],
  ] = await Promise.all([
    client.getPerpAssetContexts(),
    client.getFundingHistory({
      coin,
      startTime: now - 24 * HOUR,
      endTime: now,
    }),
  ]);

  const index = meta.universe.findIndex((asset) => asset.name === coin);
  if (index === -1 || !contexts[index] || meta.universe[index].isDelisted) {
    throw new Error('No Hyperliquid perpetual market for ' + coin);
  }
  const hourly = Number(contexts[index].funding);
  console.log({
    coin,
    fundingRate: hourly,
    fundingPercent: hourly * 100,
    eightHourPercent: hourly * 8 * 100,
    annualisedPercent: hourly * 24 * 365 * 100,
    nextFundingTime: new Date(
      (Math.floor(now / HOUR) + 1) * HOUR,
    ).toISOString(),
  });

  console.table(
    history.map((record) => ({
      time: new Date(record.time).toISOString(),
      fundingPercent: Number(record.fundingRate) * 100,
      premium: Number(record.premium),
    })),
  );
  const total = history.reduce(
    (sum, record) => sum + Number(record.fundingRate),
    0,
  );
  console.log({ settlements: history.length, cumulativePercent: total * 100 });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
