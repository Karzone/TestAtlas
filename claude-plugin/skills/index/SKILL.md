---
name: index
description: Build or rebuild the TestAtlas map (codemap.db) for the test-automation project here - a .NET solution (Reqnroll, SpecFlow, NUnit, xUnit, MSTest) or a TypeScript / JavaScript one (cucumber-js, playwright-bdd, Playwright Test). Use when the session-start note says the map is missing or stale, when the testatlas tools report no map, or after editing source or .feature files.
---

# Build the TestAtlas map

The map is one SQLite file, `codemap.db`, at the project root. Building it is a syntax-only pass:
no restore, no compilation, no network, seconds on most projects. Two indexers write the same map,
one per language; the `testatlas` tools and this plugin's MCP server read either.

0. Check the tools are there: `command -v testatlas testatlas-mcp` (PowerShell:
   `Get-Command testatlas, testatlas-mcp`). Both languages need them: the server and the report are
   .NET global tools. If either is missing, offer these first and run them when the person agrees
   (they need the .NET 8 SDK or later and reach only nuget.org):

   ```bash
   dotnet tool install --global TestAtlas.Cli
   ```

   ```bash
   dotnet tool install --global TestAtlas.Mcp
   ```

1. Decide which indexer this project needs:
   - **.NET** — there is a `*.sln` at the project root. If there are several, ask which one; do not
     guess. Go to step 2.
   - **TypeScript / JavaScript** — there is no `*.sln`, and the root `package.json` (or a workspace
     package's) depends on `@cucumber/cucumber`, `playwright-bdd`, `@playwright/test` or
     `cucumber-tsflow`, or the project has `.feature` files next to `.ts` / `.js` step files. Go to
     step 3.
   - Both, or neither: ask what to index.
2. **.NET.** From the project root run, then go to step 5:

   ```bash
   testatlas index <Solution>.sln --output codemap.db
   ```

3. **TypeScript: find the indexer.** It is `testatlas-ts`, a Node.js tool from the TestAtlas
   repository, and needs **Node.js 22.16 or later in the 22 line, or 24 or later**: check
   `node --version` first, and if it is older or missing, say so and stop.
   - If `command -v testatlas-ts` finds it, use `testatlas-ts`.
   - Else, if `$HOME/.testatlas/TestAtlas/indexers/typescript/bin/testatlas-ts.js` exists (installed
     by the fallback below), use `node "$HOME/.testatlas/TestAtlas/indexers/typescript/bin/testatlas-ts.js"`.
   - Else check whether npm has it: `npm view testatlas-ts version`. If that prints a version, offer to
     install it from npm, and run this when the person agrees (it reaches only npmjs.org, about 25 MB):

     ```bash
     npm install --global testatlas-ts
     ```

     Then use `testatlas-ts`. If the global install is refused (`EACCES`: the global folder needs
     administrator rights), do not use `sudo`; run it without installing instead:
     `npx --yes testatlas-ts` in place of `testatlas-ts` (npm caches it after the first run). To
     update later: `npm install --global testatlas-ts@latest`.
   - Else (npm has no such package, or npmjs.org cannot be reached) offer the fallback: install it from
     the TestAtlas repository, and run these when the person agrees. They fetch only the indexer's
     folder from github.com and its dependencies from npmjs.org (about 30 MB), and write only under
     `$HOME/.testatlas`:

     ```bash
     git clone --depth 1 --filter=blob:none --sparse https://github.com/Karzone/TestAtlas.git "$HOME/.testatlas/TestAtlas"
     ```

     ```bash
     git -C "$HOME/.testatlas/TestAtlas" sparse-checkout set indexers/typescript
     ```

     ```bash
     npm ci --omit=dev --prefix "$HOME/.testatlas/TestAtlas/indexers/typescript"
     ```

     To update that copy later: `git -C "$HOME/.testatlas/TestAtlas" pull --ff-only`, then the
     `npm ci` line again.
4. **TypeScript: index.** From the project root run, with the command found in step 3
   (`testatlas-ts`, `npx --yes testatlas-ts`, or `node "$HOME/.testatlas/…/testatlas-ts.js"`):

   ```bash
   testatlas-ts index . --output codemap.db
   ```

   It indexes every `package.json` package under the root as a project and skips `node_modules`,
   build output and playwright-bdd's generated `.features-gen`. Exit code 2 with "nothing to index"
   means it found no TypeScript or JavaScript classes, step definitions or feature files here; an
   error naming FTS5 means the Node.js version is too old.
5. Read the summary line: projects, classes, methods, step definitions, features, scenarios and
   any diagnostics. Diagnostics are files the indexer could not read in full, or (TypeScript) step
   expressions it does not support; report them, they are not fatal.
6. Check the server sees the new map: call the `stats` tool. TestAtlas.Mcp 0.1.12 and later looks
   for the map on every call and re-reads a rebuilt one, so this answers with the counts just
   printed. If it still answers "no map loaded", look at whether the message names a directory:
   - It names no directory: the server is 0.1.11 or older and read the map only at startup.
     `/mcp` → reconnect `testatlas` (or restart the session) loads the map now; offer
     `dotnet tool update --global TestAtlas.Mcp` so it does not happen again.
   - It names a directory other than this project root: the server was started somewhere else, and
     the map must be built there or passed to it by path.
7. Offer the HTML drill-down of what was just indexed: `/testatlas:report`.

Do not commit `codemap.db` unless the repository already tracks one; it is a build artefact and
the repo's `.gitignore` usually excludes `*.db`.
