# TestAtlas MCP server (v2)

Exposes a TestAtlas map (`codemap.db` / `atlas.db`) to an AI agent over the **Model Context Protocol**, so
a coding agent can ask the questions the CLI/report already answer — *"what breaks if I change this
class?"*, *"which scenarios hit this endpoint?"*, *"does a step for this phrase already exist?"* — without a
human running a query.

Read-only. It never re-indexes or writes; it reads the same map the `report`/`map`/`impact` commands do,
via `MapReader` + `ImpactAnalyzer` + `StepMatcher`. Ship identity: a dotnet tool `testatlas-mcp` (project
`CodeMap.Mcp`, namespace `TestAtlas.Mcp`). Because it reads only the public schema
([`docs/schema.md`](../docs/schema.md)), it serves a map written by any conforming indexer — the C#
indexer or the TypeScript one — unchanged.

## Transport

Hand-rolled **JSON-RPC 2.0 over stdio** — no external MCP SDK, keeping the tool dependency-free and
offline (the same ethos as the syntax-only indexer). Messages are newline-delimited on stdin/stdout;
**stdout carries only protocol frames**, diagnostics go to stderr. `McpServer.HandleLine` is pure — one
request line in, one response line out (or `null` for a notification) — so the entire tool surface is
unit-testable without touching stdio.

Methods: `initialize`, `notifications/initialized` (no reply), `tools/list`, `tools/call`, `ping`.
`initialize` advertises `protocolVersion` (`2024-11-05`), `serverInfo` (name `testatlas`, version read from
the assembly so it tracks `<Version>`), a `tools` capability, and **`instructions`**: a short paragraph hosts
put in the model's context whether or not the tools are loaded yet, telling the agent to use the map —
not grep — for finding, listing and counting tests, checking a step exists before writing one, and impact.
Without it an agent asked to "find the tests for X" greps the feature files and never calls in.

Errors: unknown method → JSON-RPC `-32601`; malformed JSON → `-32700`; unknown tool → `-32602`; any
unexpected fault → `-32603` (the loop never dies). A tool result is a single text content block whose
text is the JSON payload the agent parses. A failure *of the tool* (no map) is a normal result with
`isError: true`, because hosts show that to the model, whereas a JSON-RPC error reads as a transport fault.

## Running

```
testatlas-mcp atlas.db            # map path as the first argument
TESTATLAS_DB=atlas.db testatlas-mcp
testatlas-mcp                     # discovers ./codemap.db, then ./atlas.db, in the working directory
```

Wire it into an agent's MCP config as a stdio server whose command is `testatlas-mcp`, with the map path
as an argument, in `TESTATLAS_DB`, or nothing at all when the map sits in the working directory.

### No map yet, and rebuilt maps

- **No usable map** (no path and nothing discovered, or a configured path that does not exist): the server
  **still starts** (`McpServer.WithoutMap`). The handshake and `tools/list` succeed, and every
  `tools/call` answers `isError: true` with prose saying how to build or point at a map. (Before 0.1.11 it
  exited with code 2, which hosts report only as "server failed".)
- **Map follow:** on every `tools/call` the server looks for the map again (the configured path, or the
  conventional names in its start directory) and re-reads it when the file's write time or length changed.
  A host starts the server with the session, usually before `testatlas index` has run, and nobody
  reconnects it. A rebuilt map that cannot be read leaves the loaded one in place and is retried next call.
- **Unreadable map at start-up** (the file exists but is not a map): exit code `1` — a real fault, not a
  missing configuration.

## Tools

Eleven tools, all read-only. List responses are capped at `MaxRows` (200) so a large map can't flood the
agent; tools with a `limit` argument clamp it to `1..200`. Deterministic: same map in → same bytes out.

| Tool | Arguments | Returns |
|---|---|---|
| `stats` | — | Solution path, schema version, project/class/method counts, class-kind breakdown, step-definition / feature / scenario / endpoint counts, edge tallies by kind. |
| `impact` | `target` (`class`\|`method`\|`step`\|`endpoint`), `value` | Blast radius: affected scenarios (scenario + feature + the connecting step text), step-definition and feature counts, and how many scenarios were truncated past the cap. `ImpactAnalyzer.Analyze`. |
| `search_steps` | `query` | Step definitions matching the FTS5 query over expression + method + class name: expression, keyword, class, `file:line`. `MapReader.SearchSteps`. |
| `search_scenarios` | `query` | Scenarios matching the FTS5 query over feature + scenario + step text + tags: scenario, feature, tags, `file:line`. `MapReader.SearchScenarios`. |
| `list_endpoints` | `limit` (default 50) | Endpoints/operations, highest scenario reach first: verb, route (the real `path` when known, else the route), request type (for operation-level endpoints with a recovered path), API bucket, call sites, scenario blast radius. |
| `resolve_step` | `text`, `keyword` (optional, informational) | Resolves a step phrase the way the runner does — regex / cucumber expression, **keyword-agnostic** — with the same `StepMatcher` the C# indexer binds with. `status` is `exact` (reuse it), `ambiguous` (a conflict) or `none`; each match carries expression, kind, keyword, captured arguments, method parameters, class, method and `file:line`. Several bindings at one location with one expression collapse to one match. On `none`, `suggestions` ranks existing step definitions by how many salient terms (alphanumeric, length > 2) they share with the phrase. |
| `get_scenario` | `name`, `limit` (default 10) | Scenarios whose name contains `name` (case-insensitive), ordered by file then line: feature, kind, tags, example-row count, `file:line`, and the ordered steps (keyword, text, doc-string / data-table flags). |
| `get_step_definition` | `query`, `limit` (default 20) | Step definitions whose expression contains `query` (case-insensitive): keyword, expression kind, method parameters, class, method, signature, `file:line`, usage count, and up to 25 scenario names that bind it. |
| `list_tags` | `limit` (default 200) | Every scenario tag (own + inherited) with the number of scenarios carrying it, most used first. |
| `step_catalog` | `keyword`, `query`, `limit` (default 100) — all optional | The reusable step vocabulary: each step definition with its placeholders — cucumber `{type}` parameters as `typed`, regex alternations like `(Auto\|Allianz)` as `enum` values, other capture groups as `free`. Filters by declared keyword and expression substring. |
| `project_dependencies` | `project` (substring), `limit` (default 200) — both optional | For each project, the projects it depends on and the projects that depend on it, weighted by edge count. Every edge except `unbound` whose two ends resolve to different projects counts — `binds_to`, `uses_type`, `inherits`, `holds` and the build-level `references` — the same derivation the CLI `map` uses. (`calls_endpoint` never counts: endpoints belong to no project.) |

## Later

`resources` for whole-map export, streaming progress for very large maps, and language-neutral wording in
the instructions and tool descriptions (they still say ".NET" and "C# class/method" although the server
serves TypeScript maps too). Each is additive over the same read-only seam.
