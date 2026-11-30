// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanFile, isRouteLike } from '../src/scan.js';
import { DEFAULT_OPTIONS } from '../src/classify.js';

const scan = (/** @type {string} */ text, file = 'x.ts') => scanFile(file, text, DEFAULT_OPTIONS);
const steps = (/** @type {string} */ text) => scan(text).module.flatMap((m) => m.steps);

test('step registrations: cucumber expressions, regex literals, new RegExp, flags', () => {
  const s = steps(`
    Given('I have {int} cukes', async function (n: number) {});
    When(/^I eat (\\d+)$/, async function (n) {});
    Then(new RegExp('^done$'), () => {});
    defineStep('anything goes', () => {});
    Then(/^Case Insensitive$/i, () => {});
  `);
  assert.deepEqual(s.map((x) => [x.keyword, x.expression, x.expressionKind]), [
    ['Given', 'I have {int} cukes', 'cucumber_expression'],
    ['When', '^I eat (\\d+)$', 'regex'],
    ['Then', '^done$', 'regex'],
    ['StepDefinition', 'anything goes', 'cucumber_expression'],
    ['Then', '(?i)^Case Insensitive$', 'regex'],
  ]);
  assert.equal(s[4].flags, 'i');
});

test('step registrations need an expression and a function; other Given-like calls are ignored', () => {
  assert.deepEqual(steps(`
    Given(someVariable, () => {});
    Given('no callback');
    Given('', () => {});
    this.Given('not a registration', () => {}).toString();
    obj.Step;
  `).map((x) => x.expression), ['not a registration']);
});

test('playwright-bdd createBdd steps resolve fixtures to page-object types', () => {
  const r = scan(`
    import { test as base, createBdd } from 'playwright-bdd';
    export const test = base.extend<{ cartPage: CartPage }>({
      cartPage: async ({ page }, use) => use(new CartPage(page)),
      header: async ({ page }, use) => use(new HeaderComponent(page.locator('header'))),
    });
    export const { Given } = createBdd(test);
    Given('the cart is open', async ({ cartPage, header }) => { await cartPage.open(); });
  `);
  assert.deepEqual([...r.fixtures], [['cartPage', 'CartPage'], ['header', 'HeaderComponent']]);
  assert.deepEqual([...r.module[0].usedTypeNames].sort(), ['fixture:cartPage', 'fixture:header']);
});

test('cucumber World: setWorldConstructor and `this.member` placeholders', () => {
  const r = scan(`
    class ShopWorld extends World { cart!: CartPage; orders = new OrdersClient(); }
    setWorldConstructor(ShopWorld);
    When('I check out', async function () { await this.cart.checkout(); await this.orders.create(); });
  `);
  assert.deepEqual(r.worldClasses, ['ShopWorld']);
  assert.deepEqual([...(r.memberTypesByClass.get('ShopWorld') ?? [])], [['cart', 'CartPage'], ['orders', 'OrdersClient']]);
  assert.deepEqual([...r.module[0].usedTypeNames].sort(), ['this.cart', 'this.orders']);
});

test('decorator steps (playwright-bdd, cucumber-tsflow) make step methods in a step class', () => {
  const r = scan(`
    @Fixture('checkout')
    export class CheckoutSteps {
      constructor(private readonly checkout: CheckoutPage) {}
      @When('I place the order') async place() { await this.checkout.placeOrder(); }
      @given(/^a (\\w+) basket$/) basket() {}
      @before() setUp() {}
      helper() {}
    }
  `);
  const cls = r.classes[0];
  assert.equal(cls.facts.stepMethodCount, 2);
  assert.equal(cls.facts.hookMethodCount, 1);
  const place = cls.methods.find((m) => m.name === 'place');
  assert.deepEqual(place?.steps.map((s) => [s.keyword, s.expression]), [['When', 'I place the order']]);
  assert.ok(place?.usedTypeNames.has('CheckoutPage'), 'this.checkout resolves through the parameter property type');
  assert.deepEqual(cls.methods.find((m) => m.name === 'basket')?.steps.map((s) => s.keyword), ['Given']);
  assert.equal(cls.methods.find((m) => m.name === 'setUp')?.isHook, true);
});

test('hooks: cucumber and test-runner hooks, with tags in the name; this.Before is not a hook', () => {
  const r = scan(`
    Before(async function () {});
    After({ tags: '@ui' }, async function () {});
    BeforeAll(() => {});
    test.beforeEach(async ({ page }) => {});
    afterAll(() => {});
    this.Before(() => {});
  `);
  assert.deepEqual(r.module.map((m) => [m.name, m.isHook]), [
    ['Before', true], ['After @ui', true], ['BeforeAll', true], ['beforeEach', true], ['afterAll', true],
  ]);
});

test('plain tests: test / it / modifiers, titled with their describe chain; a test body is not searched for tests', () => {
  const r = scan(`
    test.describe('Orders', () => {
      describe('create', () => {
        test('works', async () => { test('nested is not a test', () => {}); });
        it.only('fast path', () => {});
      });
      test.skip('later', () => {});
    });
    test('top level', () => {});
    regex.test('not a test', () => {});
  `, 'orders.spec.ts');
  assert.deepEqual(r.module.map((m) => m.name), ['Orders › create › works', 'Orders › create › fast path', 'Orders › later', 'top level']);
  assert.ok(r.module.every((m) => m.isTest));
});

test('defineParameterType yields custom types for the binder', () => {
  const r = scan(`
    defineParameterType({ name: 'color', regexp: /red|blue/ });
    defineParameterType({ name: 'sku', regexp: [/SKU-\\d+/, 'ITEM-\\\\d+'], transformer: (s) => s });
    defineParameterType({ name: 'nope' });
  `);
  assert.deepEqual(r.parameterTypes, [{ name: 'color', regexps: ['red|blue'] }, { name: 'sku', regexps: ['SKU-\\d+', 'ITEM-\\d+'] }]);
});

test('class facts: page object signals — typed members, locator-factory initializers, this.page dereferences', () => {
  const r = scan(`
    export class LoginPage extends BasePage {
      readonly email = this.page.locator('#email');
      readonly password: Locator;
      constructor(page: Page) { super(page); this.password = page.locator('#password'); }
      async login(u: string) { await this.email.fill(u); }
      async title() { return this.page.title(); }
      static create(page: Page) { return new LoginPage(page); }
    }
  `);
  const f = r.classes[0].facts;
  assert.equal(f.baseTypeName, 'BasePage');
  assert.equal(r.classes[0].baseType, 'BasePage');
  assert.equal(f.methodCount, 3);
  assert.equal(f.instanceMemberCount, 4); // email, password, login, title
  assert.ok(f.referencesUiType);
  assert.ok(f.uiReferencingMembers >= 2, `ui members ${f.uiReferencingMembers}`);
  assert.equal(f.isStatic, false);
});

test('class facts: API client signals and a static utility', () => {
  const r = scan(`
    class CatalogApi { private readonly http = axios.create(); async search() { return this.http.get('/api/search'); } }
    class Orders { constructor(private readonly request: APIRequestContext) {} }
    class Money { static parse(s: string) { return 1; } static zero = 0; }
  `);
  const [catalog, orders, money] = r.classes;
  assert.equal(catalog.facts.holdsOrConstructsApiMarker, true);
  assert.equal(catalog.facts.apiReferencingMembers, 1);
  assert.equal(orders.facts.holdsOrConstructsApiMarker, true);
  assert.equal(money.facts.isStatic, true);
});

test('holds: member, constructor-parameter, return and property-initializer types', () => {
  const r = scan(`
    class Flow {
      cart: CartPage;
      checkout = new CheckoutPage();
      constructor(api: OrdersClient) {}
      next(): Promise<ReceiptPage> { return null!; }
    }
  `);
  assert.deepEqual([...r.classes[0].heldTypeNames].sort(), ['CartPage', 'CheckoutPage', 'OrdersClient', 'Promise', 'ReceiptPage']);
});

test('endpoints: known receivers, fetch, axios config, generic verb fallback, route forms', () => {
  const r = scan(`
    const ORDERS = '/api/orders';
    class C {
      static readonly ITEMS = '/api/items';
      constructor(private readonly request: APIRequestContext) {}
      a(id: string) { return this.request.get(\`/api/orders/\${id}\`); }
      b() { return this.request.post(ORDERS, { data: {} }); }
      c() { return fetch('/api/me'); }
      d() { return fetch(ORDERS + '/export', { method: 'put' }); }
      e() { return axios({ url: '/api/upload', method: 'post' }); }
      f() { return getThing('/api/things/{id}'); }
      g() { return this.request.delete(C.ITEMS); }
      h() { return page.request.patch('/api/flags'); }
      i() { return request(app).get('/api/ping'); }
    }
  `);
  const calls = r.classes[0].methods.flatMap((m) => m.endpointCalls.map((c) => `${m.name} ${c.verb} ${c.route}`));
  assert.deepEqual(calls, [
    'a GET /api/orders/{id}',
    'b POST /api/orders',
    'c GET /api/me',
    'd PUT /api/orders/export',
    'e POST /api/upload',
    'f GET /api/things/{id}',
    'g DELETE /api/items',
    'h PATCH /api/flags',
    'i GET /api/ping',
  ]);
});

test('endpoints: selectors and non-routes are not endpoints', () => {
  const r = scan(`
    class P {
      a() { return this.page.locator('//div[@id="x"]'); }
      b() { return getText('/html/body/text()'); }
      c() { return getValue('no slash'); }
      d() { return getElement('a/b'); }          // strict fallback: not route-like enough
      e() { return this.page.goto('/login'); }   // navigation, not an HTTP call
      f() { return getNode('/soap:Envelope/x'); }
    }
  `);
  assert.deepEqual(r.classes[0].methods.flatMap((m) => m.endpointCalls), []);
});

test('isRouteLike matches the C# rules', () => {
  const cases = [
    ['/api/x', false, true], ['api/x', false, true], ['api/x', true, false], ['/api/{id}', true, true],
    ['https://h/api', true, true], ['a/{b}', true, true], ['//div', false, false], ['/a/text()', false, false],
    ['/ns:el', false, false], ['https://host/ns:x', false, false], ['https://host/api/v1', false, true], ['has space/x', false, false], ['', false, false],
  ];
  for (const [s, strict, expected] of cases)
    assert.equal(isRouteLike(/** @type {string} */ (s), /** @type {boolean} */ (strict)), expected, `${s} strict=${strict}`);
});

test('method rows: signatures, parameters, visibility; the this: pseudo-parameter is dropped', () => {
  const r = scan(`
    class A {
      public a(x: number, y) {}
      private b(): void {}
      protected c = async (s: string) => {};
      #d() {}
    }
    Given('x {int}', async function (this: World, n: number) {});
  `);
  assert.deepEqual(r.classes[0].methods.map((m) => [m.name, m.signature, m.visibility]), [
    ['a', 'a(number, ?)', 'public'], ['b', 'b()', 'private'], ['c', 'c(string)', 'protected'], ['#d', '#d()', 'private'],
  ]);
  assert.equal(r.module[0].parameters, 'number n');
  assert.equal(r.module[0].signature, 'Given x {int}(number)');
});

test('JavaScript (CommonJS) step files are scanned too', () => {
  const r = scanFile('steps.js', `
    const { Given } = require('@cucumber/cucumber');
    Given('a js step', function () {});
  `, DEFAULT_OPTIONS);
  assert.equal(r.module[0].steps[0].expression, 'a js step');
});

test('syntax errors are counted, and what parsed is still scanned', () => {
  const r = scan(`Given('still here', () => {});\nclass Broken { method( {`);
  assert.ok(r.syntaxErrors > 0);
  assert.equal(r.module[0].steps[0].expression, 'still here');
});

test('renamed registrations: aliased imports, destructured createBdd, aliased decorators', () => {
  const r = scan(`
    import { Given as CucumberGiven, Before as CucumberBefore } from '@cucumber/cucumber';
    import { Given as DecoratorGiven } from 'playwright-bdd/decorators';
    import { test as base } from 'playwright-bdd';
    const { Given: PwGiven } = createBdd(test);
    CucumberGiven('a cucumber step', async function () {});
    PwGiven('a playwright step', async () => {});
    CucumberBefore(async function () {});
    export class S { @DecoratorGiven('a decorator step') step() {} }
    notAnAlias('not a step', () => {});
  `);
  assert.deepEqual(r.module.flatMap((m) => m.steps).map((s) => [s.keyword, s.expression]),
    [['Given', 'a cucumber step'], ['Given', 'a playwright step']]);
  assert.deepEqual(r.module.filter((m) => m.isHook).map((m) => m.name), ['Before']);
  assert.deepEqual(r.classes[0].methods[0].steps.map((s) => s.expression), ['a decorator step']);
});

test('playwright-bdd v10 BDD expressions are recognised and flagged, not mis-read as cucumber expressions', () => {
  const r = scan(`
    Given('pick :color{red/blue}', { bddExpr: true }, async () => {});
    Given('plain {int}', { timeout: 50 }, async () => {});
    class S { @When('add :product', { bddExpr: true }) add() {} }
  `);
  const [bdd, plain] = r.module.flatMap((m) => m.steps);
  assert.match(bdd.unsupported ?? '', /bddExpr/);
  assert.equal(plain.unsupported, undefined);
  assert.match(r.classes[0].methods[0].steps[0].unsupported ?? '', /bddExpr/);
});
