# testatlas-ts — the TestAtlas indexer for TypeScript

`testatlas-ts` indexes a TypeScript or JavaScript test-automation repository — **cucumber-js**,
**playwright-bdd** and plain **Playwright Test** — into a TestAtlas map. The map is the same SQLite schema the
C# indexer writes ([`docs/schema.md`](https://github.com/Karzone/TestAtlas/blob/main/docs/schema.md)), so every TestAtlas consumer reads it unchanged:
`testatlas stats`, `report`, `map`, `impact`, `search`, and the `testatlas-mcp` server for AI agents.

Like the C# indexer it is static, offline and deterministic. It parses syntax only — no TypeScript program, no
type checker, no `node_modules` — so a repository indexes before `npm install` has ever run.

```bash
npm install --global testatlas-ts
testatlas-ts index path/to/repo --output codemap.db
```

Or without installing: `npx testatlas-ts index path/to/repo --output codemap.db`. From a clone of the
repository: `npm ci` in `indexers/typescript`, then `node bin/testatlas-ts.js index …`.

Then read the map with the .NET tools:

```bash
testatlas report codemap.db
```

```bash
testatlas impact codemap.db --class CartPage
```

```bash
testatlas-mcp codemap.db
```

Requires **Node.js 22.16+ or 24+**. It writes the map with the built-in `node:sqlite`, so there is no native
module to build; its search tables need FTS5, which Node's SQLite has from 22.16 and 24.0 but not in 23.x. On an older
Node the indexer stops before indexing and says so.

## Command line

```
testatlas-ts index [<repo-dir>] [options]   index a repository (default: the current directory)
    --output <file>    map path (default: ./codemap.db, replaced atomically)
    --include <glob>   only projects (package name or package.json path) matching; repeatable
    --exclude <glob>   skip projects matching; repeatable
    --verbose          progress on stderr
    --quiet            errors only
```

Exit codes are TestAtlas's: `0` ok · `1` completed with warnings · `2` fatal (nothing to index, unreadable
root) · `3` bad arguments. Diagnostics are also written to the map's `diagnostics` table.

To know when the map has gone stale, run `python scripts/check-map-age.py codemap.db` from the TestAtlas
repository: it reads the map's language and checks the TypeScript and JavaScript sources, `.feature` files
and `package.json` files the indexer reads. The Claude Code plugin's session-start note does the same for a
`codemap.db` at the root of the project
([keeping the map fresh](https://github.com/Karzone/TestAtlas/blob/main/docs/keeping-the-map-fresh.md)).

## What it recognises

| In the repository | In the map |
|---|---|
| Every `package.json` (each workspace package) | a **project**; dependencies on sibling packages become `references` edges. A workspace root with no code of its own is skipped, as a `.sln` is not a project. |
| `Given` / `When` / `Then` / `defineStep` / `Step` calls with a string or regex — cucumber-js, and playwright-bdd's `createBdd()` | **step definitions**. A string is a `cucumber_expression` and a regex literal (or `new RegExp`) is a `regex`, as cucumber-js decides. Renamed imports (`Given as CucumberGiven`, `{ Given: PwGiven } = createBdd()`) are followed. |
| `@Given` / `@When` / `@Then` / `@Step` decorators (playwright-bdd), and lower-case `@given`… (cucumber-tsflow) | step definitions on a class method, in a `step_class` |
| `Before` / `After` / `BeforeAll` / `AfterAll` / `BeforeStep` / `AfterStep`, `test.beforeEach` / `afterAll`… | **hooks** (`After @ui` keeps the tag expression in the name) |
| `test(…)`, `it(…)`, `test.skip(…)`…, inside `describe` / `test.describe` | **test methods**, titled `Suite › test` |
| Step, hook and test calls at the top of a file | one **module class** per file, named after it (`cart.steps`), kind `step_class` / `hook_class` / `test_class` |
| `class` declarations | **classes**, classified by the C# rules (spec §6) with TypeScript markers: Playwright `Page` / `Locator` / … for page objects, `APIRequestContext` / axios / supertest / got / ky for API clients. Members initialised with `page.locator(…)` / `getByRole(…)` count as UI members. |
| `extends`, member / constructor-parameter / return types | `inherits` and `holds` edges |
| Types a method or step mentions, constructs or reaches through `this.x` | `uses_type` edges to page objects and API clients — including through **playwright-bdd fixtures** (`base.extend<{ cartPage: CartPage }>`, `use(new CartPage(page))`) and the **cucumber World** (`setWorldConstructor(ShopWorld)`, `this.cart`) |
| `request.get('/api/x')`, `this.request.post(…)` on an `APIRequestContext`, `axios.get` / `axios({ url, method })`, `fetch(url, { method })`, supertest `request(app).get`, other verb-named calls with a strict route | **endpoints** and `calls_endpoint` edges. Routes may be literals, templates (`` `/orders/${id}` `` → `/orders/{id}`), module or class string constants, or `+` concatenations. XPath-shaped strings are rejected, by the C# rules. |
| `defineParameterType({ name, regexp })` | custom parameter types, used when binding |
| `.feature` files | features, scenarios and steps, parsed as the C# indexer does. A file in a dialect set by the runner's config rather than a `# language:` header (playwright-bdd `language: 'ru'`) is read in the dialect its `Feature` keyword belongs to — the same fallback the C# indexer uses after reading `reqnroll.json`. |

Steps bind keyword-agnostically and repository-wide, using the official `@cucumber/cucumber-expressions` —
the matcher cucumber-js and playwright-bdd run. Two runtime facts differ from Reqnroll, and the map records
them rather than hiding them:

- **A regex step matches anywhere in the text** in cucumber-js. The map sets `meta.step_regex_match =
  unanchored`, and the TestAtlas consumers (`resolve_step`, the contract) honour it.
- **A declared custom parameter type binds only its own regexp.** The .NET consumers' matcher treats any
  custom `{type}` as non-empty text, so they can bind more broadly than the map.
  `testatlas validate --contract` reports any step where that changes the answer (`binding_disagreement`).

## Limitations

- **playwright-bdd v10 "BDD expressions"** (`:name{type}`, enabled with `{ bddExpr: true }`; v10 is
  pre-release) are not read yet. A step that opts in per call is kept but binds nothing, and is reported
  as `step_expression_unsupported`. One enabled by a file or `createBdd` default fails to compile as a
  cucumber expression and is reported as `step_expression_invalid`.
- **Scenario Outline steps bind on their placeholder text** (`I add <count> items`), so a placeholder where a
  typed parameter is expected stays `unbound`. The C# indexer does the same today.
- Resolution is by **simple name**, without a type checker: two classes with one name are `ambiguous`, a
  fixture or World member with no declared or constructed type is not followed, and a fixture name used by
  two `extend` calls takes the first in file order.
- Cypress (`@badeball/cypress-cucumber-preprocessor`) step files are indexed as cucumber-js ones, but
  Cypress page objects (`cy.get`) have no type marker, so they classify as `other`.

## Evaluation

**Hand-labelled sample — [`samples/TsShop`](https://github.com/Karzone/TestAtlas/blob/main/samples/TsShop).** A five-package workspace covering
cucumber-js (World, hooks, regex and cucumber expressions, a custom parameter type, a `Rule`, an outline, an
ambiguous step and an unbound one), playwright-bdd (fixtures and a decorator step class), an
`APIRequestContext` / axios / `fetch` client package and plain Playwright API tests. The expected map was
written down from reading the sample. [`test/e2e.test.js`](https://github.com/Karzone/TestAtlas/blob/main/indexers/typescript/test/e2e.test.js) asserts **exact equality** on project kinds,
all 19 class kinds, all 26 step bindings and every `uses_type`, `holds`, `inherits`, `references` and
`calls_endpoint` edge: 100% precision and recall on each labelled dimension. The map passes
`testatlas validate --contract` with no findings, and the .NET suite
([`TypeScriptIndexerTests`](https://github.com/Karzone/TestAtlas/blob/main/tests/CodeMap.Tests/TypeScriptIndexerTests.cs)) checks `impact`, the
report, the project map and the MCP tools against it.

**Foreign repositories, never seen during development** (spec acceptance A2), indexed untouched with zero
config on 2026-11-30:

| Repository | Projects | Features | Steps | Bound | Step defs | Time | Contract |
|---|---|---|---|---|---|---|---|
| [Tallyb/cucumber-playwright](https://github.com/Tallyb/cucumber-playwright) @ `e2b38e1` | 1 | 2 | 9 | 9 (100%) | 9 | 0.2 s | passed, no findings |
| [vitalets/playwright-bdd](https://github.com/vitalets/playwright-bdd) @ `45e2163` | 108 | 212 | 805 | 709 (88%) | 604 | 1.2 s | passed, 1 warning |

Time is wall-clock for the whole command, Node start-up and map write included.

What the playwright-bdd run turned up:

- **All 96 unbound steps are explained.** 30 are outline steps with placeholders (above), and 46 are in
  test projects that use BDD expressions (above). The remaining 20 are steps the repository leaves undefined
  on purpose: missing-step snippets, locks, skipped scenarios and `@skip` paths.
- **The contract warning** is 2 of 805 steps where the .NET matcher accidentally binds a BDD-expression
  step that the map leaves unbound.
- **It drove four fixes.** The first run found aliased imports (63 step definitions missed), a feature whose
  dialect comes from the runner's config, cucumber-js's unanchored regex matching, and a .NET `{string}`
  that rejected escaped quotes. With all four fixed, consumer disagreements fell from 6 to 2.

## Development

```bash
npm ci
```

```bash
npm test
```

```bash
npm run typecheck
```

The source is plain ES modules with JSDoc types, checked by `tsc --checkJs`, so it runs without a build step.
The cross-language tests live in the .NET suite and run when `node_modules` is present; CI sets
`TESTATLAS_REQUIRE_TS_INDEXER=1` to make them mandatory.
