# Siebly SDK documentation

The shared TypeDoc and VitePress builder, guides, examples and compatibility harness for the SDK documentation at [docs.siebly.com](https://docs.siebly.com/). The same release is available on [GitHub Pages](https://sieblyio.github.io/docs/).

## Siebly JavaScript, Node.js & TypeScript SDKs

This builder drives the detailed documentation pages for our SDKs. While many guides are handwritten (and thoroughly tested), much of this is made so much easier thanks to our rich types with each and every REST API & WebSocket interface, in each SDK, and the wonders of both TypeDoc and VitePress.

The following SDKs have public documentation pages to guide builders such as yourself:

- [Binance](https://docs.siebly.com/binance/)
- [Bitget](https://docs.siebly.com/bitget/)
- [Bybit](https://docs.siebly.com/bybit/)
- [Coinbase](https://docs.siebly.com/coinbase/)
- [Gate.com](https://docs.siebly.com/gateio/)
- [HTX](https://docs.siebly.com/htx/)
- [Hyperliquid](https://docs.siebly.com/hyperliquid/)
- [Kraken](https://docs.siebly.com/kraken/)
- [KuCoin](https://docs.siebly.com/kucoin/)
- [OKX](https://docs.siebly.com/okx/)

Each SDK has quickstarts for Node.js (JavaScript and TypeScript), Bun, Deno, and Cloudflare Workers. The guides also cover browser apps built with Vite using plain JavaScript or React, Next.js server routes, and React Native apps built with Expo for iOS and Android mobile development.

## Documentation Updates

A huge portion of the docs is codegen directly from the rich types included with each of our SDKs. Most of the remaining custom content is Markdown in `sdks/<sdk>/docs/`.

| Content                                   | Source                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| SDK introductions, quickstarts and guides | `sdks/<sdk>/docs/`                                                                                                      |
| Shared guidance                           | [shared/content/](shared/content/)                                                                                      |
| Included code examples                    | `sdks/<sdk>/examples/`                                                                                                  |
| Main documentation landing page           | [scripts/portal.mjs](scripts/portal.mjs)                                                                                |
| Navigation labels and common footer       | [shared/config.mjs](shared/config.mjs)                                                                                  |
| Compatibility page wording                | [shared/content/compatibility/](shared/content/compatibility/) and [compatibility/report.mjs](compatibility/report.mjs) |

---

Notes:

- Follow `<!--@include: ...-->` and `<<< ...` references to edit shared text or examples at their source.
- Keep the includes so each change reaches every page that uses it. Preserve heading anchors such as `{#verify-the-result}` when renaming sections.
- API references come from the released SDK's source comments;
- Installation snippets use package metadata. Edit those inputs for changes to generated content.
- Files under `.work/` and `dist/` are overwritten during builds. Do not edit these directly.

After the initial build below, use `npm run dev` while editing. Refresh the preview after it reports "Preview updated."

## Build & Release

Use Node.js 22 or newer.

```sh
npm ci --ignore-scripts
npm run releases:check
DOCS_SITE_URL=https://sieblyio.github.io/docs/ DOCS_INDEXABLE=1 npm run build:release
```

---

- `releases:check` verifies the exact published versions in `releases/package.json` against npm and records metadata in `.work/available-releases.json`.
- `build:release` resolves the releases once, downloads each npm tarball over HTTPS and verifies its npm SHA-512 integrity.
  - If the tarball contains the configured TypeScript source and compiler config, it uses that source.
  - Else, download the allowlisted GitHub repository's archive at the exact `gitHead` recorded by npm.
  - Missing provenance, non-stable versions, unsafe archives and package name/version mismatches fail the build.
  - No guessed tag or branch is used.

---

To build the release records already resolved by `releases:check`:

```sh
DOCS_RELEASE_RECORD=.work/available-releases.json DOCS_SITE_URL=https://sieblyio.github.io/docs/ DOCS_INDEXABLE=1 npm run build:release
```

### Reusing prepared sources

After sources have been prepared, `npm run build` reuses them. `npm run build -- --sdk bybit` rebuilds one SDK while retaining the other accepted outputs. Changing URL or indexing mode requires a full build.

### Dev / Staging

- `npm run preview` serves generated output at http://localhost:4173/;
- `npm run dev` watches authored content and prepared sources without rerunning compatibility checks.

---

## Architecture

- `shared/` theme, branding, common config, shared Markdown fragments.
- `sdks/<id>/` SDK config, maintained guides, checked TypeScript examples.
- `scripts/` generates the reference, checks examples and assembles the website.
- `releases/package.json` contains the SDK release versions maintained by release automation.
- `compatibility/` real-exchange runtime harness and sanitized recorded results.
- `.work/`, `tmp/`, `verification/`, `dist/` disposable, ignored build data.

Edit guides and examples in `sdks/` and shared text in `shared/content/`. API references are generated from each release's public TypeScript exports and comments.

## Checks

Run the content and builder tests:

```sh
npm run check:content
npm run compat:check-report
npm run check:releases
npm run check:ci
npm run check:site-tests
npm run check:release-update
npm run check:release-refresh
```

Builds check examples, links, assets and site metadata before replacing `dist/`. Failed builds leave the previous output intact. To recheck an existing build:

```sh
npm run check
npm run check:public
```

`npm run verify` runs the slower integration suite using isolated fixtures and multiple builds.

## Examples and compatibility

Browse the [runnable examples](starters/) by SDK and runtime. Each project includes setup instructions and commands to run it.

Each SDK’s compatibility guide lists the versions and runtimes tested, along with known limitations. The [recorded results](compatibility/results/) are available in this repository.

To update the examples, edit [the shared source files](shared/environments/), then regenerate and check the projects.

```sh
npm run starters:generate
npm run check:starters
```
