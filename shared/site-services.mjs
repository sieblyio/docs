export const searchConsoleFile = 'google0fafc2e8f296be03.html';
export const indexNowKey = 'ec8e6109313ceaf412c782a3ef9d5eb2';
export const indexNowFile = `${indexNowKey}.txt`;

// Set enabled to false and rebuild to remove the Context7 chat widget
// from every documentation page, including the portal.
export const context7Widget = {
  enabled: true,
  library: '/websites/sieblyio_github_io',
  // Brand colour from --siebly-blue-dark (hsl(217 91% 60%)).
  color: '#3c83f6',
  placeholder: 'Ask about the Siebly SDKs...',
  welcomeMessage: "Hi. Ask me about the Siebly SDKs, including guides, examples and API details, or how to get the most out of exchange APIs and WebSockets for what you're building.",
};

export function context7WidgetAttributes() {
  if (!context7Widget.enabled) return undefined;
  return {
    id: 'siebly-context7-widget',
    src: 'https://context7.com/widget.js',
    async: '',
    'data-library': context7Widget.library,
    'data-color': context7Widget.color,
    'data-placeholder': context7Widget.placeholder,
    'data-welcome-message': context7Widget.welcomeMessage,
    'data-width': '640',
  };
}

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
    ...(context7Widget.enabled ? { 'data-context7-widget': 'true' } : {}),
  };
}
