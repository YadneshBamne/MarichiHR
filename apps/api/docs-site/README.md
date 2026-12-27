# MarichiHR documentation site

The documentation for MarichiHR: architecture, security, every HR and payroll module, the integration API, operations and reference. It is a static website (Next.js, exported to plain files), built from the markdown pages in `content/`.

It is a separate project from the product: it has its own `package.json` and is not part of the npm workspaces.

## Run it on your computer

```
cd docs-site
npm install
npm run dev        # opens on http://localhost:3100/docs and reloads when a page changes
```

## Build and check

```
npm run check      # every page has a title, description and order; every internal link works
npm run build      # writes the finished site to ./out (plain files)
```

## Where it is published

The API serves the finished site at **/docs** (for example `https://<api-host>/docs/`), the same way it serves the API guide at `/api/v1/docs`. Nothing separate has to be hosted.

- The API's Dockerfile builds this site during every deploy (`npm ci` and `npm run build` inside `apps/api/docs-site`) and keeps only the finished `out` folder in the image. If that step ever fails, the API still deploys and `/docs` says the site has not been built.
- `src/modules/docs/docs-site.router.ts` hands out the files with a strict security policy and sensible caching.
- Because the folder is inside `apps/api`, a change to a page rebuilds and redeploys the API on Railway like any other API change.
- The site is built with `basePath: '/docs'`, so every address starts with /docs. Anything that is not a Next.js link (a plain `<a>`, a `fetch`) must add `BASE` from `lib/base.ts`.

To see it the way the server serves it, build the site and start the API (`npm run dev:mongo` in `apps/api`), then open `http://localhost:4000/docs/`.

## How the pages are organised

```
content/
  start-here/   architecture/   security/   modules/
  payroll/      integration/    operations/ reference/
```

- A folder is a **section** (the names and order are set in `lib/sections.ts`).
- A file is a **page**. Its address is `/<folder>/<file name without .md>/`.
- Every page begins with a header, then the text. The title is shown by the site, so do not add a `# Heading` yourself:

```
---
title: The page title
description: One sentence that says what the page covers.
order: 10
---

**In short.** A short summary first, then the detail.
```

- `order` sorts pages inside their section.
- Write in GitHub-flavoured markdown: tables, code blocks and lists all work.
- **Diagrams:** a code block tagged `mermaid` is drawn as a diagram (flowchart, sequenceDiagram, stateDiagram-v2, erDiagram).
- **Callouts:** a quote that starts with `> **Note:**`, `> **Important:**`, `> **Tip:**` or `> **Not built yet:**` becomes a coloured box.
- **Links** to other pages use their address, for example `[Multi-tenancy](/architecture/multi-tenancy)`.
- **Search** is built from the pages automatically (`public/search-index.json` is made at build time).

## Files for download

`public/downloads/` holds the database diagram PDF, the questionnaire answers PDF and the integration API OpenAPI file. Replace a file there and keep the same name to update it.

## Keeping it true

These pages describe the product as it is. When a feature changes, change its page in the same commit. Where something is not built, the page says so under "Not built yet", and `reference/limitations` lists them all.
