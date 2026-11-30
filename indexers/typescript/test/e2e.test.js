// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, '..', 'bin', 'testatlas-ts.js');
const TSSHOP = path.join(here, '..', '..', '..', 'samples', 'TsShop');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'testatlas-ts-'));

/** @param {string[]} args */
function cli(...args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** @param {string} repo @param {string[]} extra */
function indexTo(repo, ...extra) {
  const db = path.join(tempDir(), 'map.db');
  const r = cli('index', repo, '--output', db, '--quiet', ...extra);
  return { ...r, db };
}

/** @param {string} db @param {string} sql */
function rows(db, sql) {
  const d = new DatabaseSync(db, { readOnly: true });
  try { return /** @type {any[]} */ (d.prepare(sql).all()); } finally { d.close(); }
}

/** Every table's rows, generated_utc excluded — the same idea as MapReader.LogicalDump. @param {string} db */
function logicalDump(db) {
  const tables = ['meta', 'projects', 'classes', 'methods', 'step_definitions', 'features', 'scenarios', 'scenario_steps',
    'endpoints', 'edges', 'diagnostics'];
  return tables.map((t) => JSON.stringify(rows(db, `SELECT * FROM ${t} ${t === 'meta' ? "WHERE key <> 'generated_utc'" : ''} ORDER BY 1`))).join('\n');
}

// ---- the hand-labelled evaluation: samples/TsShop ------------------------------------------------------------
// Written down from reading the sample, before looking at the indexer's output. Exact equality on each set means
// 100% precision and recall on every labelled dimension.

const EXPECTED_PROJECTS = {
  '@ts-shop/api-clients': 'shared_library', '@ts-shop/api-tests': 'unit_tests', '@ts-shop/e2e-bdd': 'bdd_tests',
  '@ts-shop/e2e-cucumber': 'bdd_tests', '@ts-shop/pages': 'shared_library',
};

const EXPECTED_CLASS_KINDS = {
  BasePage: 'page_object', LoginPage: 'page_object', CartPage: 'page_object', CheckoutPage: 'page_object',
  HeaderComponent: 'page_object', HomePage: 'page_object', Money: 'other',
  OrdersClient: 'api_client', CatalogApi: 'api_client', IdentityService: 'api_client',
  ShopWorld: 'other', 'login.steps': 'step_class', 'cart.steps': 'step_class', 'legacy.steps': 'step_class',
  hooks: 'hook_class', 'search.steps': 'step_class', CheckoutSteps: 'step_class',
  'orders.spec': 'test_class', 'health.spec': 'test_class',
};

/** scenario › step text → the step-definition expressions it binds (empty = unbound). Background steps are not stored. */
const EXPECTED_BINDINGS = {
  'Successful sign-in › I am on the login page': ['I am on the login page'],
  'Successful sign-in › I sign in as "alice" with password "s3cret"': ['I sign in as {string} with password {string}'],
  'Successful sign-in › I see my account page': ['I see my account page'],
  'Wrong password › I am on the login page': ['I am on the login page'],
  'Wrong password › I sign in as "alice" with password "nope"': ['I sign in as {string} with password {string}'],
  'Wrong password › I see the error "Invalid credentials"': ['I see the error {string}'],
  'Adding items › my cart is empty': ['my cart is empty'],
  'Adding items › I add <count> items of "SKU-1"': [], // outlines are not expanded: <count> is not an {int}
  'Adding items › the cart total is <total>': [],
  'Cart total for two items › my cart has 2 items': ['my cart has {int} item(s)'],
  'Cart total for two items › the cart total is 20': ['the cart total is {int}', '^the cart total is (\\d+)$'], // ambiguous
  'Open a product › my cart is empty': ['my cart is empty'],
  'Open a product › I open product SKU-42': ['I open product {sku}'],
  'Open a product › I see the product page': ['(?i)^I see the product page$'],
  'Checkout an order › my cart has 2 items': ['my cart has {int} item(s)'],
  'Checkout an order › I check out': ['I check out'],
  'Checkout an order › an order is created': ['^an order is created$'],
  'Checkout an order › I receive a confirmation email': [],
  'Search by name › I open the home page': ['I open the home page'],
  'Search by name › I search for "lamp"': ['I search for {string}'],
  'Search by name › I see 3 results': ['I see {int} results'],
  'Open the cart from the header › I open the home page': ['I open the home page'],
  'Open the cart from the header › I open the cart from the header': ['I open the cart from the header'],
  'Open the cart from the header › I see the cart page': ['I see the cart page'],
  'Place an order › I open the home page': ['I open the home page'],
  'Place an order › I place the order': ['I place the order'],
};

/** class (or module class) . method → the page objects / API clients it drives */
const EXPECTED_USES = [
  'CartPage.checkout → CheckoutPage',
  'CheckoutSteps.placeOrder → CheckoutPage',
  'cart.steps.Given my cart has {int} item(s) → CartPage',
  'cart.steps.Given my cart is empty → CartPage',
  'cart.steps.Then ^an order is created$ → OrdersClient',
  'cart.steps.Then the cart total is {int} → CartPage',
  'cart.steps.When I add {int} items of {string} → CartPage',
  'cart.steps.When I check out → CartPage',
  'hooks.Before → OrdersClient',
  'legacy.steps.Then ^the cart total is (\\d+)$ → CartPage',
  'login.steps.Given I am on the login page → LoginPage',
  'login.steps.Then I see the error {string} → LoginPage',
  'login.steps.When I sign in as {string} with password {string} → LoginPage',
  'orders.spec.Orders API › cancels an order → OrdersClient',
  'orders.spec.Orders API › creates an order → OrdersClient',
  'search.steps.Given I open the home page → HomePage',
  'search.steps.Then I see the cart page → CartPage',
  'search.steps.Then I see {int} results → HomePage',
  'search.steps.When I open the cart from the header → HeaderComponent',
  'search.steps.When I search for {string} → HomePage',
];

const EXPECTED_HOLDS = ['CartPage → CheckoutPage', 'CheckoutSteps → CheckoutPage', 'ShopWorld → CartPage',
  'ShopWorld → LoginPage', 'ShopWorld → OrdersClient'];
const EXPECTED_INHERITS = ['CartPage → BasePage', 'CheckoutPage → BasePage', 'HomePage → BasePage', 'LoginPage → BasePage'];
const EXPECTED_REFERENCES = ['@ts-shop/api-tests → @ts-shop/api-clients', '@ts-shop/e2e-bdd → @ts-shop/pages',
  '@ts-shop/e2e-cucumber → @ts-shop/api-clients', '@ts-shop/e2e-cucumber → @ts-shop/pages'];
const EXPECTED_CALLS = [
  'CatalogApi.product → GET /api/catalog/products/{sku}',
  'CatalogApi.search → GET /api/catalog/search',
  'IdentityService.me → GET /api/identity/me',
  'IdentityService.token → POST /api/identity/token',
  'OrdersClient.cancel → DELETE /api/orders/{id}',
  'OrdersClient.create → POST /api/orders',
  'OrdersClient.get → GET /api/orders/{id}',
  'health.spec.health is ok → GET /health',
  'orders.spec.Orders API › lists orders → GET /api/orders?page=1',
  'orders.spec.beforeEach → GET /health',
];

test('TsShop: the map matches the hand-labelled expectations exactly', () => {
  const { code, db, stderr } = indexTo(TSSHOP);
  assert.equal(code, 0, stderr);

  const sorted = (/** @type {string[]} */ a) => [...a].sort();

  assert.deepEqual(Object.fromEntries(rows(db, 'SELECT name, kind FROM projects').map((r) => [r.name, r.kind])), EXPECTED_PROJECTS);
  assert.deepEqual(Object.fromEntries(rows(db, 'SELECT name, kind FROM classes').map((r) => [r.name, r.kind])), EXPECTED_CLASS_KINDS);

  const bindings = {};
  for (const r of rows(db, `SELECT sc.name AS scenario, st.text, st.id FROM scenario_steps st JOIN scenarios sc ON sc.id = st.scenario_id`))
    /** @type {any} */ (bindings)[`${r.scenario} › ${r.text}`] = rows(db,
      `SELECT sd.expression FROM edges e JOIN step_definitions sd ON sd.id = e.to_id WHERE e.edge_kind = 'binds_to' AND e.from_id = ${r.id} ORDER BY sd.id`)
      .map((x) => x.expression).sort();
  const expectedBindings = Object.fromEntries(Object.entries(EXPECTED_BINDINGS).map(([k, v]) => [k, [...v].sort()]));
  assert.deepEqual(bindings, expectedBindings);

  const ambiguous = rows(db, `SELECT DISTINCT from_id FROM edges WHERE edge_kind = 'binds_to' AND confidence = 'ambiguous'`);
  assert.equal(ambiguous.length, 1);
  assert.equal(rows(db, `SELECT count(*) AS n FROM edges WHERE edge_kind = 'unbound'`)[0].n, 3);

  const edge = (/** @type {string} */ kind, /** @type {string} */ from, /** @type {string} */ to) => sorted(rows(db,
    `SELECT ${from} AS a, ${to} AS b FROM edges e
       LEFT JOIN methods m ON e.from_kind = 'method' AND m.id = e.from_id
       LEFT JOIN classes mc ON mc.id = m.class_id
       LEFT JOIN classes fc ON e.from_kind = 'class' AND fc.id = e.from_id
       LEFT JOIN classes tc ON e.to_kind = 'class' AND tc.id = e.to_id
       LEFT JOIN projects fp ON e.from_kind = 'project' AND fp.id = e.from_id
       LEFT JOIN projects tp ON e.to_kind = 'project' AND tp.id = e.to_id
       LEFT JOIN endpoints ep ON e.to_kind = 'endpoint' AND ep.id = e.to_id
     WHERE e.edge_kind = '${kind}'`).map((r) => `${r.a} → ${r.b}`));

  assert.deepEqual(edge('uses_type', "mc.name || '.' || m.name", 'tc.name'), sorted(EXPECTED_USES));
  assert.deepEqual(edge('holds', 'fc.name', 'tc.name'), sorted(EXPECTED_HOLDS));
  assert.deepEqual(edge('inherits', 'fc.name', 'tc.name'), sorted(EXPECTED_INHERITS));
  assert.deepEqual(edge('references', 'fp.name', 'tp.name'), sorted(EXPECTED_REFERENCES));
  assert.deepEqual(edge('calls_endpoint', "mc.name || '.' || m.name", "ep.verb || ' ' || ep.route"), sorted(EXPECTED_CALLS));

  assert.deepEqual(rows(db, 'SELECT count(*) AS n FROM diagnostics')[0].n, 0);
  const meta = Object.fromEntries(rows(db, 'SELECT key, value FROM meta').map((r) => [r.key, r.value]));
  assert.equal(meta.language, 'typescript');
  assert.match(meta.tool_version, /^testatlas-ts \d+\.\d+\.\d+$/);
  assert.match(meta.input_hash, /^sha256:[0-9a-f]{64}$/);
  assert.match(meta.generated_utc, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(rows(db, 'PRAGMA user_version')[0].user_version, 5);
});

test('determinism: two runs, and a run from another location, give the same logical map', () => {
  const a = indexTo(TSSHOP);
  const b = indexTo(TSSHOP);
  assert.equal(logicalDump(a.db), logicalDump(b.db));

  const copy = path.join(tempDir(), 'moved');
  fs.cpSync(TSSHOP, copy, { recursive: true });
  const c = indexTo(copy);
  const withoutRoot = (/** @type {string} */ d) => d.replace(/"key":"solution_path","value":"[^"]*"/, '');
  assert.equal(withoutRoot(logicalDump(c.db)), withoutRoot(logicalDump(a.db)), 'paths in the map are relative to the repository root');
});

test('the input hash follows the content', () => {
  const copy = path.join(tempDir(), 'edited');
  fs.cpSync(TSSHOP, copy, { recursive: true });
  const before = rows(indexTo(copy).db, `SELECT value FROM meta WHERE key = 'input_hash'`)[0].value;
  fs.appendFileSync(path.join(copy, 'packages', 'pages', 'src', 'Money.extra.ts'), 'export const x = 1;\n');
  const after = rows(indexTo(copy).db, `SELECT value FROM meta WHERE key = 'input_hash'`)[0].value;
  assert.notEqual(before, after);
});

test('--include / --exclude select projects by name or package.json path', () => {
  const only = indexTo(TSSHOP, '--include', '@ts-shop/pages');
  assert.deepEqual(rows(only.db, 'SELECT name FROM projects').map((r) => r.name), ['@ts-shop/pages']);
  const without = indexTo(TSSHOP, '--exclude', 'packages/e2e-*/package.json');
  assert.deepEqual(rows(without.db, 'SELECT name FROM projects ORDER BY id').map((r) => r.name),
    ['@ts-shop/api-clients', '@ts-shop/api-tests', '@ts-shop/pages']);
});

test('robustness: a syntax error and a broken feature are warnings; the rest is indexed', () => {
  const repo = tempDir();
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'robust' }));
  fs.mkdirSync(path.join(repo, 'features'));
  fs.writeFileSync(path.join(repo, 'features', 'ok.feature'), 'Feature: ok\n  Scenario: s\n    Given a step\n');
  fs.writeFileSync(path.join(repo, 'features', 'broken.feature'), 'Scenario: outside any feature\n  Given a\n');
  fs.writeFileSync(path.join(repo, 'steps.ts'), "Given('a step', () => {});\nclass Broken { m( {\n");
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), "Given('from a dependency', () => {});");
  fs.mkdirSync(path.join(repo, '.features-gen'));
  fs.writeFileSync(path.join(repo, '.features-gen', 'ok.feature.spec.js'), "test('generated', () => {});");

  const r = indexTo(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(rows(r.db, 'SELECT code FROM diagnostics ORDER BY code').map((x) => x.code), ['feature_parse_error', 'source_parse_error']);
  assert.deepEqual(rows(r.db, 'SELECT expression FROM step_definitions').map((x) => x.expression), ['a step']);
  assert.equal(rows(r.db, `SELECT count(*) AS n FROM edges WHERE edge_kind = 'binds_to'`)[0].n, 1);
});

test('exit codes: 3 bad arguments, 2 nothing to index, 0 ok', () => {
  assert.equal(cli().code, 3);
  assert.equal(cli('frobnicate').code, 3);
  assert.equal(cli('index', '--bogus').code, 3);
  assert.equal(cli('index', TSSHOP, '--output').code, 3);

  const missing = indexTo(path.join(tempDir(), 'does-not-exist'));
  assert.equal(missing.code, 2);
  assert.ok(fs.existsSync(missing.db), 'a fatal run still writes a map carrying the diagnostic');
  assert.deepEqual(rows(missing.db, 'SELECT code FROM diagnostics').map((x) => x.code), ['open_failed']);

  const empty = indexTo(tempDir());
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /nothing_to_index/);

  const ok = cli('index', TSSHOP, '--output', path.join(tempDir(), 'm.db'));
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /Indexed 5 project\(s\): 19 class\(es\)/);
  assert.equal(ok.stderr, '', 'no ExperimentalWarning noise on stderr');
  assert.match(cli('--version').stdout, /^testatlas-ts \d/);
});

test('the map is replaced atomically: no temp files are left beside it', () => {
  const dir = tempDir();
  const out = path.join(dir, 'codemap.db');
  cli('index', TSSHOP, '--output', out, '--quiet');
  cli('index', TSSHOP, '--output', out, '--quiet');
  assert.deepEqual(fs.readdirSync(dir), ['codemap.db']);
});
