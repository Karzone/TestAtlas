# TestAtlas map schema — the contract

A TestAtlas map is one SQLite file (`codemap.db` by default). This page is its **public contract**
(spec G5): an indexer in any language that writes a file matching it can be read by every TestAtlas
consumer — `stats`, `report`, `map`, `impact`, `search` and the MCP server — unchanged. The two
indexers in this repository are the C# one (`testatlas index`) and the TypeScript one
(`indexers/typescript`).

The contract is executable. Check a map with:

```bash
testatlas validate path/to/codemap.db --contract
```

Exit `0` means it conforms, `1` that it conforms with warnings, and `2` that it does not, with one line
per finding (`error [code] …`). The checks live in
[`MapContract`](../src/CodeMap.Core/Storage/MapContract.cs), and a test keeps this page, that class and the
C# writer's DDL in step.

**Current version: `user_version = 5`**, stamped with `PRAGMA user_version`.

---

## Conventions

- **Ids** are positive integers, unique per table. They are assigned in a canonical order (see
  *Determinism*), so they are stable across runs on unchanged input, not across edits.
- **Paths** (`projects.path`, every `file_path`) are relative to the solution or repository root, with
  forward slashes: `Tests/Login/LoginSteps.cs`, `packages/e2e/steps/cart.steps.ts`. A committed map or
  report then carries no machine-specific path. (The one absolute path is `meta.solution_path`.) An
  absolute path is a warning; a backslash is an error.
- **Lines** are 1-based. `line_start` is the line of the declared name (`class X`, `def`, the step
  call), not of a leading attribute or decorator; `line_end` is the closing line and is never less than
  `line_start`. Line `0` is reserved for the C# indexer's `<parse-error>` placeholder class.
- **Text vocabularies** are lower-case `snake_case` and closed: a value outside the lists below is an
  error. An unrecognised construct is mapped to `other`, never invented.
- **Storage classes are exact.** SQLite accepts anything in any column, so the contract checks values,
  not declarations: an `integer` column holds integers, a `text` column text, and NULL appears only
  where *Null* says yes.
- **Extra tables and columns are allowed** — consumers ignore what they don't know. Missing or retyped
  ones are not.
- **Determinism.** The same input produces the same rows in the same id order. The only volatile value
  is `meta.generated_utc`; `MapReader.LogicalDump` omits it, and the repeat-run tests diff that dump.
- **Atomic write.** Build into a temporary file beside the target, then rename it over the target, so a
  consumer (the MCP server follows the file on disk) never reads a half-written map.

---

## Tables

### `meta`

Key/value facts about the run.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `key` | text | no | Primary key. |
| `value` | text | yes | The value. |

Required keys, all non-empty:

| Key | Value |
|---|---|
| `tool_version` | The indexer's version, e.g. `0.1.15.0` or `testatlas-ts 0.1.0`. |
| `generated_utc` | `yyyy-MM-ddTHH:mm:ssZ`, UTC. The only volatile value in a map. |
| `solution_path` | Absolute path of the indexed input: the `.sln` / `.csproj`, or the TypeScript repository root. `report` shows it relative to where it runs. |
| `input_hash` | A content hash of every input file the run read, so consumers can detect a stale map. Format is the indexer's own. |

Optional keys consumers read:

| Key | Value |
|---|---|
| `step_regex_match` | How a `regex` step expression matches a step's text: `anchored` (the whole text — Reqnroll and SpecFlow; the default when the key is absent) or `unanchored` (anywhere in it — cucumber-js and playwright-bdd, where `/cart/` matches "the cart is empty"). `resolve_step` and the contract's agreement check honour it. Any other value is an error. |
| `language` | The indexed language, e.g. `typescript`. Informational. |

An indexer may add keys of its own; consumers ignore keys they don't know.

### `projects`

One row per build unit: a `.csproj`, or a `package.json` package in a TypeScript repository.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `name` | text | no | Project / package name. |
| `path` | text | no | Path of the project file (`.csproj`, `package.json`). |
| `target_framework` | text | yes | TFM(s) for .NET (`net8.0`); for TypeScript the `target` from `tsconfig.json`, if any. |
| `kind` | text | no | `bdd_tests` · `unit_tests` · `shared_library` · `other` — see below. |

`kind` summarises the project's classes (spec §5.1): **any** `step_class` ⇒ `bdd_tests`; otherwise any
`test_class` ⇒ `unit_tests`; otherwise any class ⇒ `shared_library`; no classes ⇒ `other`. A map whose
kinds disagree with that rule gets a `project_kind` warning.

### `classes`

Type declarations, plus the containers a language uses in their place (see *Mapping other languages*).

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `project_id` | integer | no | → `projects.id`. |
| `name` | text | no | Simple name. Edges resolve by it. |
| `namespace` | text | no | Namespace or module path; empty when there is none. |
| `base_type` | text | yes | The first base type as written in source. |
| `kind` | text | no | `step_class` · `page_object` · `api_client` · `test_class` · `hook_class` · `helper` · `other`. |
| `file_path` | text | no | Source file. |
| `line_start` | integer | no | Line of the name. |
| `line_end` | integer | no | Closing line. |

A class hosting step definitions must be `step_class` (warning `step_class_kind` otherwise).

### `methods`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `class_id` | integer | no | → `classes.id`. |
| `project_id` | integer | no | → `projects.id`; equals the class's `project_id`. |
| `name` | text | no | Simple name. |
| `signature` | text | no | `Name(Type1, Type2)` — the parameter types as written, `?` when untyped. |
| `visibility` | text | no | `public` · `protected` · `internal` · `protected internal` · `private`. |
| `kind` | text | no | `step_definition` · `hook` · `test_method` · `page_object_method` · `api_method` · `helper_method` · `other`. |
| `file_path` | text | no | Source file. |
| `line_start` | integer | no | Line of the name. |
| `line_end` | integer | no | Closing line. |

A method is `step_definition` exactly when it has `step_definitions` rows (warning `step_method_kind`).

### `step_definitions`

One row per binding: a method with `[Given]` and `[When]` yields two rows.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. Also the `search_steps` rowid. |
| `method_id` | integer | no | → `methods.id`. |
| `class_id` | integer | no | → `classes.id`; equals the method's. |
| `project_id` | integer | no | → `projects.id`; equals the method's. |
| `keyword` | text | no | `Given` · `When` · `Then` · `StepDefinition` (keyword-neutral, e.g. cucumber-js `defineStep`). Metadata only: matching ignores it. |
| `expression` | text | no | The expression as written, without regex delimiters or flags. Never empty. |
| `expression_kind` | text | no | `regex` · `cucumber_expression`. |
| `parameters` | text | yes | The method's parameters, `type name` comma-joined (`string user, int count`). |
| `file_path` | text | no | Source file. |
| `line_start` | integer | no | Line of the binding. |

Every expression must compile in the consumers' matcher
([`StepMatcher`](../src/CodeMap.Core/Binding/StepMatcher.cs), .NET regex semantics; a regex is anchored to the
whole text unless `meta.step_regex_match` says `unanchored`) or `resolve_step` can never return it (warning
`expression_uncompilable`). Its cucumber expression support covers `{int} {float} {word} {string} {}` and
custom `{type}` (matched as any non-empty text), optional text `(s)`, alternation `a/b` and `\` escapes; a
`{string}` may contain escaped quotes (`"say \"hi\""`). A regex with the `/i` flag is stored with a leading
`(?i)`, which .NET reads inline.

### `features`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `project_id` | integer | no | → `projects.id`: the project whose directory holds the file. |
| `name` | text | no | Feature name. |
| `description` | text | yes | Free-text description. |
| `tags` | text | yes | Feature tags, space-separated, with `@`. |
| `file_path` | text | no | The `.feature` file. |

### `scenarios`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. Also the `search_scenarios` rowid. |
| `feature_id` | integer | no | → `features.id`. |
| `project_id` | integer | no | → `projects.id`; equals the feature's. |
| `name` | text | no | Scenario name. |
| `kind` | text | no | `scenario` · `scenario_outline` (has `Examples`). |
| `tags` | text | yes | Feature tags then the scenario's own, space-separated — inheritance is materialised (spec Q4). |
| `example_row_count` | integer | no | Example body rows across all `Examples` tables; `0` for a plain scenario. |
| `file_path` | text | no | The `.feature` file. |
| `line_start` | integer | no | Line of the `Scenario:` keyword. |

Scenarios inside a `Rule:` are included. `Background:` steps are not a scenario and are not stored.

### `scenario_steps`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `scenario_id` | integer | no | → `scenarios.id`. |
| `project_id` | integer | no | → `projects.id`; equals the scenario's. |
| `keyword` | text | no | As written, trimmed: `Given` `When` `Then` `And` `But` `*`, or a dialect's word. |
| `text` | text | no | Step text without the keyword. Outline steps keep their `<placeholder>`s. |
| `ordinal` | integer | no | Position in the scenario, `0..n-1` with no gaps. |
| `has_docstring` | integer | no | `1` if the step carries a doc string, else `0`. |
| `has_table` | integer | no | `1` if the step carries a data table, else `0`. |
| `file_path` | text | no | The `.feature` file. |
| `line_start` | integer | no | Line of the step. |

### `endpoints`

HTTP endpoints the test code calls, unique on (`verb`, `route`).

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `verb` | text | no | Upper-case HTTP verb, or `ANY` when the call shape does not say. |
| `route` | text | no | A URL route template (contains `/`, e.g. `/api/orders/{id}`), or for operation-level calls the request type name (no `/`). Never empty. |
| `path` | text | yes | Operation-level only: the real route recovered from the request type. |
| `target_api` | text | yes | Operation-level only: the logical API bucket. |

Holes in an interpolated route become `{expr}`: `` `/api/orders/${id}` `` → `/api/orders/{id}`.

### `edges`

Every relationship in the map.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `from_kind` | text | no | Entity kind of the source (table below). |
| `from_id` | integer | no | Id in the source's table. |
| `to_kind` | text | no | Entity kind of the target. |
| `to_id` | integer | yes | Id in the target's table; NULL only for `unbound`. |
| `edge_kind` | text | no | One of the kinds below. |
| `confidence` | text | yes | Per kind, below. Empty string and NULL are equivalent where empty is allowed. |

| `edge_kind` | from → to | `confidence` | Meaning |
|---|---|---|---|
| `binds_to` | `scenario_step` → `step_definition` | `exact` · `ambiguous` | The step text matches the expression. One match ⇒ `exact`; several ⇒ one `ambiguous` row each. |
| `unbound` | `scenario_step` → `step_definition` (NULL) | empty | No step definition matches. |
| `inherits` | `class` → `class` | `exact` · `ambiguous` | Base type resolved by simple name; `ambiguous` when the name matches several classes. |
| `uses_type` | `method` → `class` | `exact` · `ambiguous` | The method constructs, receives or dereferences a page object / API client. |
| `holds` | `class` → `class` | `exact` | The class declares a page object / API client as a field, property, return or parameter type. |
| `references` | `project` → `project` | empty | A build-level project reference (`ProjectReference`, a workspace package dependency). |
| `calls_endpoint` | `method` → `endpoint` | empty | The method makes an HTTP call to the endpoint. |

Entity kinds map to tables: `project` → `projects`, `class` → `classes`, `method` → `methods`,
`step_definition` → `step_definitions`, `scenario_step` → `scenario_steps`, `endpoint` → `endpoints`.

Rules the contract enforces:

- Both ends exist. No exact duplicates. No `inherits` / `holds` / `references` edge points at its own source.
- **Every scenario step is resolved exactly once:** one `unbound` row, *or* one or more `binds_to` rows,
  `exact` when there is one and `ambiguous` when there are several. The report's coverage counts this.
- **Binding is keyword-agnostic and solution-wide**, as in Reqnroll, SpecFlow and Cucumber: a step binds
  on its text alone, against step definitions in any project. The contract re-binds every step with
  `StepMatcher`; when the map's edges say something else it warns `binding_disagreement`, because
  `resolve_step` would then answer differently from the report.
- `uses_type` and `holds` point only at `page_object` / `api_client` classes. That keeps the edge set
  small and is what `impact` walks.

### `diagnostics`

Warnings and errors from the run, so CI need not parse the console.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | integer | no | Primary key. |
| `severity` | text | no | `warning` · `error`. |
| `code` | text | no | A stable code, e.g. `feature_parse_error`, `project_load_failed`, `feature_language_unknown`, `source_parse_error`, `step_expression_invalid`, `step_expression_unsupported`. |
| `message` | text | no | Human-readable detail. |
| `location` | text | yes | A path or path:line, when there is one. |

### `search_steps`

FTS5 virtual table: `CREATE VIRTUAL TABLE search_steps USING fts5(expression, method_name, class_name)`.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `expression` | text | no | Copied from `step_definitions.expression`. |
| `method_name` | text | no | The step's method name. |
| `class_name` | text | no | The step's class name. |

One row per step definition, `rowid` = `step_definitions.id`.

### `search_scenarios`

FTS5 virtual table: `CREATE VIRTUAL TABLE search_scenarios USING fts5(feature_name, scenario_name, step_text, tags)`.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `feature_name` | text | no | The feature's name. |
| `scenario_name` | text | no | Copied from `scenarios.name`. |
| `step_text` | text | no | The scenario's step texts in ordinal order, space-joined. |
| `tags` | text | no | Copied from `scenarios.tags` (empty when none). |

One row per scenario, `rowid` = `scenarios.id`.

---

## Mapping other languages

The schema's words come from .NET; other languages map onto them. The TypeScript indexer's mapping:

| Schema | TypeScript (cucumber-js, playwright-bdd, Playwright) |
|---|---|
| project | A `package.json` package (each workspace package is one). |
| class | A `class` declaration. A step file, hook file or spec file whose steps, hooks or tests are top-level calls becomes one **module class** named after the file (`cart.steps`), kind `step_class` / `hook_class` / `test_class`, `namespace` = its directory. |
| method | A class method; or, in a module class, one synthetic method per step / hook / test call, named after what it registers (`Given the cart is empty`). |
| `regex` / `cucumber_expression` | Decided by syntax: a regex literal `/…/` is `regex`, a string is a cucumber expression — exactly what cucumber-js does. |
| `references` | A dependency in `package.json` on another package of the same workspace. |

The full mapping and its limits are in [`indexers/typescript/README.md`](../indexers/typescript/README.md).

---

## Changelog

- `user_version = 1` — projects / classes / methods / diagnostics / meta.
- `user_version = 2` — `step_definitions`, and real class/method `kind` values.
- `user_version = 3` — `features`, `scenarios`, `scenario_steps`, `edges` (`binds_to`, `unbound`), FTS5
  `search_steps` / `search_scenarios`.
- `user_version = 4` — `endpoints` and `calls_endpoint` edges.
- `user_version = 5` — nullable `endpoints.path` / `target_api`.

Any breaking change increments `user_version`; the migration is always "re-run the indexer". Readers
tolerate older maps (missing tables read as empty, and `report` shows a stale-schema banner), but the
contract checks the current version only.
