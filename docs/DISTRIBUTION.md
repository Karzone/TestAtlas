# Distribution & listings

Where TestAtlas is published, and the status of pending directory/registry submissions.

## Live

| Channel | Identifier | Status |
| --- | --- | --- |
| NuGet — server | [`TestAtlas.Mcp`](https://www.nuget.org/packages/TestAtlas.Mcp) | v0.1.16 |
| NuGet — CLI | [`TestAtlas.Cli`](https://www.nuget.org/packages/TestAtlas.Cli) | v0.1.16 (map schema contract, faster step binding, configured feature languages; 0.1.15 made the report's solution path relative, 0.1.14 brought the layered project map) |
| Official MCP Registry | `io.github.Karzone/TestAtlas.Mcp` | v0.1.16, active |
| Anthropic Directory (Claude Code + Cowork) | TestAtlas, by Karzone | Plugin v0.1.1 live since 2026-10-03. v0.1.2 (`/testatlas:report`) and v0.1.3 (finding tests goes to the map; the session note survives `/clear`) pushed 2026-10-04; their directory scans were not checked at the time of writing |
| GitHub MCP Registry (VS Code / Visual Studio *Browse* gallery) | Karzone Test Atlas | Listed 2026-07-30 (ticket #152789 approved); one-click Install live |

## Articles & posts

| Channel | Title | URL | Status |
| --- | --- | --- | --- |
| Medium | The blind spot in AI-driven test automation | [medium.com/@karthikawaiting](https://medium.com/@karthikawaiting/the-blind-spot-in-ai-driven-test-automation-the-agent-cant-see-your-existing-tests-so-it-559e2f19d002) | Published 2026-07-27; tags: Test Automation, Software Testing, Dotnet, AI, MCP |
| dev.to | The blind spot in AI-driven test automation | [dev.to/karzone](https://dev.to/karzone/the-blind-spot-in-ai-driven-test-automation-the-agent-cant-see-your-existing-tests-2381) | Published 2026-07-27 (cross-post) |

## Community posts

| Forum | Reference | URL | Status |
| --- | --- | --- | --- |
| Reqnroll GitHub Discussions | Show and tell #1104 | [reqnroll/discussions/1104](https://github.com/orgs/reqnroll/discussions/1104) | Posted 2026-07-30 |

## Pending submissions

| Channel | Reference | Status | Notes |
| --- | --- | --- | --- |
| Glama | [glama.ai/mcp/servers/Karzone/TestAtlas](https://glama.ai/mcp/servers/Karzone/TestAtlas) | Release 0.1.11 published 2026-09-26 (0.1.10 on 2026-09-05). GitHub releases v0.1.12 and v0.1.13 made 2026-10-04; the auto-release build's `serverInfo` version was not checked at the time of writing. 0.1.14 went to NuGet and the MCP Registry on 2026-10-11 by a hand-run `publish.yml` (workflow_dispatch) from `main`; the GitHub release v0.1.14 followed the same day, its Publish run went red only on the registry's "cannot publish duplicate version" (now accepted, #6), and the GitHub release v0.1.15 followed on 2026-10-11 with a green Publish run. Neither produced a Glama release: on 2026-10-11 Glama's Releases tab still showed 0.1.13 as Latest (published 2026-10-05 02:58), with 0.1.12 dated 2026-09-28, before the GitHub v0.1.12 release, so Glama releases do not follow GitHub releases one for one; a Glama release for 0.1.15 is still owed. The GitHub release v0.1.16 followed on 2026-12-01, but its Publish run failed twice on a 300 s upload timeout for `TestAtlas.Cli`, so NuGet kept serving 0.1.15; Glama then emailed a failed build for TestAtlas (seen 2026-12-03; the build log was not read, and the documented build steps pass locally with both the 0.1.15 and the 0.1.16 tools). 0.1.16 reached NuGet and the MCP Registry on 2026-12-03 by a hand-run `publish.yml` from `main` (#18's per-package push; the first attempt uploaded both packages and then failed its 15-minute wait for NuGet's listing, the re-run went green). A hand rebuild on Glama for 0.1.16 is still owed | The first submission failed with an orphaned-duplicate record (resubmitted 2026-07-30); the server was then claimed and a release made. Glama ignores the repo `Dockerfile` and generates its own Debian image from the build spec on `/admin/dockerfile`: build steps install libicu, the .NET 8 SDK (dotnet-install.sh), `TestAtlas.Cli` + `TestAtlas.Mcp` from NuGet, then index `samples/SampleShop` to `/app/codemap.db`; CMD is `/root/.dotnet/tools/testatlas-mcp /app/codemap.db`; no environment variables. Glama **Auto-Release is on** (Releases tab): every GitHub release triggers a Glama build + publish. The build installs whatever NuGet's index serves at that moment, and `publish.yml` itself waits up to 45 min for NuGet (0.1.16 took between 16 and 24 min to be listed), so an auto-build may run before the new version is indexed and ship the previous one — check the build log's `serverInfo` version after each release and rebuild by hand if it is stale. |
| Claude Code plugin marketplace | `claude plugin marketplace add Karzone/TestAtlas` then `claude plugin install testatlas@testatlas` | Live: the repo marketplace, and the Anthropic Directory since 2026-10-03 | The repo is its own marketplace (`.claude-plugin/marketplace.json`); the plugin is `claude-plugin/` (server with no args + skill + `/testatlas:index` + SessionStart map check). Installing clones the whole repo into the plugin cache. Submitted to Anthropic's plugin directory 2026-09-26 (claude.ai/directory/manage, source `Karzone/TestAtlas` @ main, path `claude-plugin`, listed on Claude Code + Cowork only): the first scan refused the commit ("files the scanner won't accept") because `.gitattributes` carried a raw carriage-return byte inside a comment; with that byte removed (11cc824) the scan passed and the version is In review, held on three findings (hook script calls another file, server is a PATH tool not a bundled file, name near the connector "nextatlas"). GitHub push webhook set up 2026-09-26 (repo hook 686233018, push events, JSON; ping delivered 200), so the directory scans a push within minutes. Approved by a reviewer about 2026-09-28 and published 2026-10-03 (v0.1.0, then v0.1.1 the same evening, which says when the two .NET tools are missing). v0.1.2, pushed 2026-10-04, adds `/testatlas:report` and drops the reconnect-after-indexing step, which TestAtlas.Mcp 0.1.12 makes unnecessary. v0.1.3, the same day, makes "find the tests for X" a map question: the session note also runs after `/clear` and compaction and covers finding, listing and counting tests, the skill's description says the same, and TestAtlas.Mcp 0.1.13 returns usage instructions in its handshake. Before it, an agent asked to find tests searched the feature files and called the connected server only when told to. The terminal's `/plugin` Discover tab does not search the Anthropic Directory (the CLI lists it as browse-on-claude.ai only), so terminal users add the repo marketplace; the desktop app and claude.ai find the listing by name. |
| npm — TypeScript indexer | [`testatlas-ts`](https://www.npmjs.com/package/testatlas-ts) | Not yet published (name free on 2026-12-01). Package prepared in Karzone/TestAtlas#15: 0.1.0, 13 files, packed and installed from the tarball in a sandbox | Published by `.github/workflows/publish-npm.yml` (Actions tab, or a release tagged `testatlas-ts-v<version>`), with provenance. First publish needs the `NPM_TOKEN` repository secret or a local `npm publish --access public` from `indexers/typescript`, because npm Trusted Publishing can only be configured for an existing package; then configure the trusted publisher (repository Karzone/TestAtlas, workflow `publish-npm.yml`) and delete the secret. |
| awesome-mcp-servers | — | Unblocked | Was waiting on an installable Glama listing (see row above); PR can be resubmitted. |

## Notes

- The Official MCP Registry is the source of truth; the GitHub MCP Registry is a **separate curated** gallery and does not auto-ingest Official Registry entries — it required the manual nomination (ticket #152789), now approved and live in the VS / VS Code *Browse* gallery.
- Manual install is still possible via `.mcp.json` if needed (pass the map path explicitly — with no
  `codemap.db` in the agent's working dir the bare command has no map, and every tool call says so):
  `{ "servers": { "testatlas": { "type": "stdio", "command": "testatlas-mcp", "args": ["C:\\path\\to\\codemap.db"] } } }`
