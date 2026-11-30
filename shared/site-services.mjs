export const searchConsoleFile = 'google0fafc2e8f296be03.html';
export const indexNowKey = 'ec8e6109313ceaf412c782a3ef9d5eb2';
export const indexNowFile = `${indexNowKey}.txt`;

export function analyticsAttributes(siteUrl, indexable, catalogue = []) {
  if (!indexable) return undefined;
  const site = new URL(siteUrl);
  return {
    id: 'siebly-docs-analytics',
    src: `${site.pathname}analytics.js`,
    defer: '',
    'data-measurement-id': 'G-KQWZYX9C7R',
    'data-site-origin': site.origin,
    'data-site-base': site.pathname,
    'data-sdk-catalogue': JSON.stringify(catalogue.map(({ id, packageName, repository, website, tutorial }) =>
      ({ id, packageName, repository, website, tutorial }))),
  };
}
