// @ts-check
import ts from 'typescript';

/**
 * Syntax-only extraction from one TypeScript / JavaScript file. No Program, no type checker, no node_modules:
 * like the C# indexer's "works on unrestored projects" guarantee (G3), a repository indexes with its
 * dependencies never installed. Everything here is resolved by simple name, conservatively.
 *
 * What a file yields:
 * - **classes**: `class` declarations with their methods (including arrow-function properties) and the facts
 *   the classifier needs; methods decorated `@Given`/`@When`/`@Then`/`@Step` (playwright-bdd decorators,
 *   cucumber-tsflow's lower-case `@given`…) carry step bindings, `@Before`/`@After`… make hooks.
 * - **module registrations**: top-level `Given(…)`/`When(…)`/`Then(…)`/`defineStep(…)`/`Step(…)` calls
 *   (cucumber-js, playwright-bdd `createBdd`), hooks (`Before`, `AfterAll`, `test.beforeEach`, …) and plain
 *   tests (`test(…)`, `it(…)`, with `describe` titles). The indexer gathers these into one module class per file.
 * - **fixtures / world**: playwright-bdd fixture names → their page-object types (`test.extend<{ cartPage: CartPage }>`
 *   or `cartPage: async ({ page }, use) => use(new CartPage(page))`), and the cucumber World class's member types
 *   (`setWorldConstructor(CustomWorld)`), so a step that reaches a page object through a fixture or `this.cart`
 *   still produces a `uses_type` edge.
 * - **parameter types**: `defineParameterType({ name, regexp })`, for the binder.
 */

const STEP_FUNCTIONS = new Map([
  ['Given', 'Given'], ['When', 'When'], ['Then', 'Then'], ['defineStep', 'StepDefinition'], ['Step', 'StepDefinition'],
]);
const STEP_DECORATORS = new Map([
  ['given', 'Given'], ['when', 'When'], ['then', 'Then'], ['step', 'StepDefinition'], ['definestep', 'StepDefinition'],
]);
const HOOK_FUNCTIONS = new Set(['Before', 'After', 'BeforeAll', 'AfterAll', 'BeforeStep', 'AfterStep',
  'BeforeScenario', 'AfterScenario', 'BeforeWorker', 'AfterWorker']);
const TEST_HOOKS = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'before', 'after']);
const TEST_FUNCTIONS = new Set(['test', 'it']);
const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail', 'slow', 'todo', 'concurrent']);
const SUITE_FUNCTIONS = new Set(['describe', 'suite', 'context']);
const LOCATOR_FACTORIES = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId',
  'getByAltText', 'getByTitle', 'frameLocator', '$', '$$']);
const HTTP_VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head'];
const GENERIC_VERBS = ['get', 'post', 'put', 'patch', 'delete'];
const KNOWN_HTTP_RECEIVERS = new Set(['request', 'apiContext', 'apiRequest', 'requestContext', 'api', 'axios', 'http',
  'httpClient', 'client', 'agent', 'supertest', 'got', 'ky']);

/**
 * @typedef {{ keyword:string, expression:string, expressionKind:'regex'|'cucumber_expression', flags:string,
 *   unsupported?:string }} StepBinding
 * @typedef {{ verb:string, route:string }} EndpointCall
 * @typedef {{ name:string, signature:string, visibility:string, lineStart:number, lineEnd:number,
 *   isStep:boolean, isHook:boolean, isTest:boolean, steps:StepBinding[], parameters:string,
 *   usedTypeNames:Set<string>, endpointCalls:EndpointCall[] }} ScannedMethod
 * @typedef {{ name:string, baseType:string|null, lineStart:number, lineEnd:number,
 *   facts:import('./classify.js').ClassFacts, heldTypeNames:Set<string>, methods:ScannedMethod[],
 *   memberTypes:Map<string,string> }} ScannedClass
 * @typedef {{ classes:ScannedClass[], module:ScannedMethod[], fixtures:Map<string,string>,
 *   worldClasses:string[], parameterTypes:{name:string, regexps:string[]}[], memberTypesByClass:Map<string, Map<string,string>>,
 *   syntaxErrors:number }} ScanResult
 */

/**
 * @param {string} fileName for the script kind only
 * @param {string} text
 * @param {typeof import('./classify.js').DEFAULT_OPTIONS} opts
 * @returns {ScanResult}
 */
export function scanFile(fileName, text, opts) {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const ui = new Set(opts.uiMarkerTypes);
  const api = new Set(opts.apiMarkerTypes);
  const line = (/** @type {number} */ pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const consts = moduleStringConstants(sf);
  const moduleVarTypes = moduleVariableTypes(sf);
  const aliases = registrationAliases(sf);
  /** The canonical name of a registration function or decorator: `CucumberGiven` → `Given`. @param {string} n */
  const canonical = (n) => aliases.get(n) ?? n;

  /** @type {ScanResult} */
  const result = {
    classes: [], module: [], fixtures: new Map(), worldClasses: [], parameterTypes: [], memberTypesByClass: new Map(),
    syntaxErrors: /** @type {any} */ (sf).parseDiagnostics?.length ?? 0,
  };

  // ---- classes ----
  /** @param {ts.Node} node */
  function visitClasses(node) {
    if (ts.isClassDeclaration(node) && node.name) result.classes.push(scanClass(node));
    ts.forEachChild(node, visitClasses);
  }
  visitClasses(sf);
  for (const c of result.classes) result.memberTypesByClass.set(c.name, c.memberTypes);

  // ---- module-level registrations, fixtures, world, parameter types ----
  /** @param {ts.Node} node @param {string[]} suites */
  function visitModule(node, suites) {
    if (ts.isClassLike(node)) return; // class bodies are scanned above
    if (ts.isCallExpression(node)) {
      const handled = moduleCall(node, suites);
      if (handled === 'test') return; // a test's body is not searched for further tests
      if (handled && handled.startsWith('suite:')) {
        const title = handled.slice('suite:'.length);
        for (const arg of node.arguments) visitModule(arg, [...suites, title]);
        return;
      }
    }
    ts.forEachChild(node, (child) => visitModule(child, suites));
  }
  visitModule(sf, []);

  return result;

  // =========================================================================================

  /**
   * @param {ts.CallExpression} call
   * @param {string[]} suites
   * @returns {string|null} what the call was
   */
  function moduleCall(call, suites) {
    const callee = call.expression;
    const name = ts.isIdentifier(callee) ? canonical(callee.text)
      : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (!name) return null;
    const owner = ts.isPropertyAccessExpression(callee) ? rootIdentifier(callee.expression) : null;

    // Step registration: Given('…', fn) / bdd.When(/…/, fn)
    if (STEP_FUNCTIONS.has(name) && call.arguments.length >= 2) {
      const binding = stepBinding(STEP_FUNCTIONS.get(name) ?? 'StepDefinition', call.arguments[0]);
      const fn = call.arguments[call.arguments.length - 1];
      if (binding && isFunctionLike(fn)) {
        if (usesBddExpressions(call.arguments)) binding.unsupported = BDD_EXPRESSIONS;
        const m = moduleMethod(`${binding.keyword} ${binding.expression}`, call, fn, { isStep: true });
        m.steps.push(binding);
        result.module.push(m);
        return 'step';
      }
    }

    // Hooks: Before(fn) / After({ tags }, fn) / test.beforeEach(fn) / beforeAll(fn)
    // Cucumber hooks: Before(fn), bdd.After(fn) — never this.Before. Test-runner hooks: beforeEach(fn), test.afterAll(fn).
    const isCucumberHook = HOOK_FUNCTIONS.has(name) && (ts.isIdentifier(callee) || (owner !== null && owner !== 'this'));
    const isTestHook = TEST_HOOKS.has(name) && (ts.isIdentifier(callee) || (owner !== null && TEST_FUNCTIONS.has(owner)));
    if (isCucumberHook || isTestHook) {
      const fn = call.arguments[call.arguments.length - 1];
      if (fn && isFunctionLike(fn)) {
        const tags = hookTags(call);
        result.module.push(moduleMethod(tags ? `${name} ${tags}` : name, call, fn, { isHook: true }));
        return 'hook';
      }
    }

    // Suites: describe('title', fn) / test.describe('title', fn) / test.describe.serial(...)
    if (SUITE_FUNCTIONS.has(name) || (ts.isPropertyAccessExpression(callee) && isDescribeChain(callee))) {
      const title = call.arguments[0] ? stringValue(call.arguments[0]) : null;
      return `suite:${title ?? ''}`;
    }

    // Tests: test('title', fn) / it.only('title', fn) / test.skip('title', fn)
    const isTestCall = (ts.isIdentifier(callee) && TEST_FUNCTIONS.has(name))
      || (ts.isPropertyAccessExpression(callee) && TEST_MODIFIERS.has(name) && owner !== null && TEST_FUNCTIONS.has(owner)
        && ts.isIdentifier(callee.expression));
    if (isTestCall && call.arguments.length >= 2) {
      const title = stringValue(call.arguments[0]);
      const fn = call.arguments[call.arguments.length - 1];
      if (title !== null && isFunctionLike(fn)) {
        const full = [...suites.filter((s) => s.length > 0), title].join(' › ');
        result.module.push(moduleMethod(full, call, fn, { isTest: true }));
        return 'test';
      }
    }

    // playwright-bdd fixtures: base.extend<{ cartPage: CartPage }>({ cartPage: async ({ page }, use) => use(new CartPage(page)) })
    if (name === 'extend' && ts.isPropertyAccessExpression(callee)) {
      for (const typeArg of call.typeArguments ?? [])
        if (ts.isTypeLiteralNode(typeArg))
          for (const member of typeArg.members)
            if (ts.isPropertySignature(member) && member.type && member.name && ts.isIdentifier(member.name)) {
              const t = simpleTypeName(member.type);
              if (t) result.fixtures.set(member.name.text, t);
            }
      const obj = call.arguments[0];
      if (obj && ts.isObjectLiteralExpression(obj))
        for (const prop of obj.properties) {
          const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : null;
          if (!key || result.fixtures.has(key)) continue;
          const created = firstNewExpressionName(prop);
          if (created) result.fixtures.set(key, created);
        }
    }

    if (name === 'setWorldConstructor' && call.arguments[0] && ts.isIdentifier(call.arguments[0]))
      result.worldClasses.push(call.arguments[0].text);

    if (name === 'defineParameterType' && call.arguments[0] && ts.isObjectLiteralExpression(call.arguments[0])) {
      let typeName = null;
      /** @type {string[]} */
      let regexps = [];
      for (const prop of call.arguments[0].properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
        if (prop.name.text === 'name') typeName = stringValue(prop.initializer);
        if (prop.name.text === 'regexp') {
          const init = prop.initializer;
          const items = ts.isArrayLiteralExpression(init) ? [...init.elements] : [init];
          regexps = items.map(regexSource).filter((r) => r !== null).map((r) => /** @type {string} */ (r));
        }
      }
      if (typeName && regexps.length > 0) result.parameterTypes.push({ name: typeName, regexps });
    }
    return null;
  }

  /**
   * A synthetic method for a module-level registration.
   * @param {string} name @param {ts.CallExpression} call @param {ts.Expression} fn
   * @param {{isStep?:boolean,isHook?:boolean,isTest?:boolean}} kind
   * @returns {ScannedMethod}
   */
  function moduleMethod(name, call, fn, kind) {
    const fnNode = /** @type {ts.FunctionLikeDeclaration} */ (/** @type {unknown} */ (fn));
    const params = fnNode.parameters ?? ts.factory.createNodeArray();
    return {
      name,
      signature: signatureOf(name, params),
      visibility: 'public',
      lineStart: line(call.getStart(sf)),
      lineEnd: line(call.getEnd()),
      isStep: !!kind.isStep, isHook: !!kind.isHook, isTest: !!kind.isTest,
      steps: [],
      parameters: parametersOf(params),
      usedTypeNames: usedTypes(fn, null, /* fixtures: */ true),
      endpointCalls: endpointCalls(fn, null),
    };
  }

  /** @param {ts.ClassDeclaration} cls */
  function scanClass(cls) {
    const name = /** @type {ts.Identifier} */ (cls.name).text;
    const heritage = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    const baseType = heritage ? heritage.getText(sf) : null;
    const baseTypeName = heritage ? rightmostName(heritage.expression) : null;

    /** member name → declared (or constructed) type, for `this.x` dereferences */
    /** @type {Map<string,string>} */
    const memberTypes = new Map();
    /** @type {Set<string>} */
    const heldTypeNames = new Set();
    let instanceMembers = 0, uiMembers = 0, apiMethods = 0, methodCount = 0, staticMembers = 0, members = 0;
    let referencesUi = false, referencesApi = false, holdsApi = false;
    let stepMethods = 0, hookMethods = 0;

    const ctor = cls.members.find(ts.isConstructorDeclaration);
    /** @type {{ node:ts.Node, name:string, isStatic:boolean, typeNode?:ts.TypeNode, init?:ts.Expression }[]} */
    const fields = [];
    for (const p of ctor?.parameters ?? [])
      if (ts.isIdentifier(p.name) && ts.getModifiers(p)?.some((m) => isAccessibility(m.kind) || m.kind === ts.SyntaxKind.ReadonlyKeyword))
        fields.push({ node: p, name: p.name.text, isStatic: false, typeNode: p.type });
    for (const m of cls.members)
      if (ts.isPropertyDeclaration(m) && m.name && (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name))
          && !(m.initializer && isFunctionLike(m.initializer)))
        fields.push({ node: m, name: m.name.text, isStatic: hasModifier(m, ts.SyntaxKind.StaticKeyword), typeNode: m.type, init: m.initializer });

    for (const f of fields) {
      members++;
      if (f.isStatic) staticMembers++; else instanceMembers++;
      const t = f.typeNode ? simpleTypeName(f.typeNode) : f.init ? constructedName(f.init) : null;
      if (t) memberTypes.set(f.name, t);
      const typeNames = f.typeNode ? typeReferenceNames(f.typeNode) : new Set();
      if (f.init) for (const n of newExpressionNames(f.init)) typeNames.add(n);
      for (const n of typeNames) heldTypeNames.add(n);
      const isUi = [...typeNames].some((n) => ui.has(n)) || (f.init ? callsLocatorFactory(f.init) : false);
      const isApi = [...typeNames].some((n) => api.has(n)) || (f.init ? createsHttpClient(f.init) : false);
      if (isUi) { referencesUi = true; if (!f.isStatic) uiMembers++; }
      if (isApi) { referencesApi = true; holdsApi = true; }
    }
    // Constructor parameters (not only parameter properties) are held collaborators, as in C#.
    for (const p of ctor?.parameters ?? []) if (p.type) for (const n of typeReferenceNames(p.type)) heldTypeNames.add(n);

    const uiMembersByName = new Set([...memberTypes].filter(([, t]) => ui.has(t)).map(([n]) => n));
    const apiMembersByName = new Set([...memberTypes].filter(([, t]) => api.has(t)).map(([n]) => n));

    /** @type {ScannedMethod[]} */
    const methods = [];
    /** @type {string[]} */
    const constructed = [];
    for (const n of newExpressionNames(cls)) constructed.push(n);
    if (callsAny(cls, createsHttpClient) || [...newExpressionNames(cls)].some((n) => api.has(n))) holdsApi = true;

    for (const m of cls.members) {
      const fn = ts.isMethodDeclaration(m) ? m
        : ts.isPropertyDeclaration(m) && m.initializer && isFunctionLike(m.initializer) ? m.initializer : null;
      if (!fn || !m.name) continue;
      const mName = ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : m.name.getText(sf);
      const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword);
      members++;
      methodCount++;
      if (isStatic) staticMembers++; else instanceMembers++;
      const params = /** @type {ts.FunctionLikeDeclaration} */ (fn).parameters;
      const ret = /** @type {ts.FunctionLikeDeclaration} */ (fn).type;
      for (const p of params) if (p.type) for (const n of typeReferenceNames(p.type)) heldTypeNames.add(n);
      if (ret) for (const n of typeReferenceNames(ret)) heldTypeNames.add(n);

      const typeNames = typeReferenceNames(m);
      const thisMembers = thisMemberNames(m);
      const calls = endpointCalls(m, memberTypes);
      const isUi = [...typeNames].some((n) => ui.has(n)) || [...thisMembers].some((n) => uiMembersByName.has(n)) || callsAny(m, callsLocatorFactory);
      const isApi = [...typeNames].some((n) => api.has(n)) || [...thisMembers].some((n) => apiMembersByName.has(n)) || calls.length > 0;
      if (isUi) { referencesUi = true; if (!isStatic) uiMembers++; }
      if (isApi) { referencesApi = true; apiMethods++; }

      /** @type {StepBinding[]} */
      const steps = [];
      let isHook = false;
      for (const d of ts.canHaveDecorators(m) ? ts.getDecorators(m) ?? [] : []) {
        const call = ts.isCallExpression(d.expression) ? d.expression : null;
        const rawName = call ? rightmostName(call.expression) : rightmostName(d.expression);
        if (!rawName) continue;
        const dName = canonical(rawName);
        const kw = STEP_DECORATORS.get(dName.toLowerCase());
        if (kw && call?.arguments[0]) {
          const b = stepBinding(kw, call.arguments[0]);
          if (b && usesBddExpressions(call.arguments)) b.unsupported = BDD_EXPRESSIONS;
          if (b) steps.push(b);
        } else if (HOOK_FUNCTIONS.has(dName) || ['before', 'after', 'beforeall', 'afterall'].includes(dName.toLowerCase())) {
          isHook = true;
        }
      }
      if (steps.length > 0) stepMethods++;
      else if (isHook) hookMethods++;

      methods.push({
        name: mName,
        signature: signatureOf(mName, params),
        visibility: visibilityOf(m),
        lineStart: line(m.name.getStart(sf)),
        lineEnd: line(m.getEnd()),
        isStep: steps.length > 0, isHook: steps.length === 0 && isHook, isTest: false,
        steps,
        parameters: parametersOf(params),
        usedTypeNames: usedTypes(m, memberTypes, steps.length > 0),
        endpointCalls: calls,
      });
    }

    return {
      name,
      baseType,
      lineStart: line(/** @type {ts.Identifier} */ (cls.name).getStart(sf)),
      lineEnd: line(cls.getEnd()),
      heldTypeNames,
      methods,
      memberTypes,
      facts: {
        name,
        baseTypeName,
        methodCount,
        stepMethodCount: stepMethods,
        testMethodCount: 0,
        hookMethodCount: hookMethods,
        instanceMemberCount: instanceMembers,
        uiReferencingMembers: uiMembers,
        apiReferencingMembers: apiMethods,
        referencesUiType: referencesUi,
        referencesApiType: referencesApi,
        holdsOrConstructsApiMarker: holdsApi,
        constructedTypeNames: constructed,
        isStatic: members > 0 && staticMembers === members,
      },
    };
  }

  // ---- step expressions ----

  /** @param {string} keyword @param {ts.Expression} arg @returns {StepBinding|null} */
  function stepBinding(keyword, arg) {
    if (ts.isRegularExpressionLiteral(arg)) {
      const { source, flags } = splitRegex(arg.text);
      if (source.length === 0) return null;
      // .NET reads (?i) inline; cucumber-js reads the /i flag. Store what the consumers' matcher understands.
      return { keyword, expression: flags.includes('i') ? `(?i)${source}` : source, expressionKind: 'regex', flags };
    }
    if (ts.isNewExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'RegExp' && arg.arguments?.[0]) {
      const source = stringValue(arg.arguments[0]);
      const flags = arg.arguments[1] ? stringValue(arg.arguments[1]) ?? '' : '';
      return source ? { keyword, expression: flags.includes('i') ? `(?i)${source}` : source, expressionKind: 'regex', flags } : null;
    }
    const text = stringValue(arg);
    if (text === null || text.length === 0) return null;
    return { keyword, expression: text, expressionKind: 'cucumber_expression', flags: '' };
  }

  // ---- types used by a method (uses_type) ----

  /**
   * Simple type names a function mentions: type positions, `new X`, the declared types of `this.x` members it
   * dereferences, module variables with a known type, and — for step callbacks — playwright-bdd fixtures it
   * destructures and cucumber World members (`this.cart`), resolved later against the repository-wide maps.
   * @param {ts.Node} node @param {Map<string,string>|null} memberTypes @param {boolean} stepCallback
   */
  function usedTypes(node, memberTypes, stepCallback) {
    const names = typeReferenceNames(node);
    for (const n of newExpressionNames(node)) names.add(n);
    for (const m of thisMemberNames(node)) {
      const t = memberTypes?.get(m);
      if (t) names.add(t);
      else if (stepCallback) names.add(`this.${m}`); // World member, resolved by the indexer
    }
    for (const id of identifiers(node)) {
      const t = moduleVarTypes.get(id);
      if (t) names.add(t);
    }
    if (stepCallback) {
      const fn = isFunctionLike(/** @type {ts.Expression} */ (node)) ? /** @type {ts.FunctionLikeDeclaration} */ (node)
        : ts.isMethodDeclaration(node) ? node : null;
      const first = fn?.parameters[0];
      if (first && ts.isObjectBindingPattern(first.name))
        for (const el of first.name.elements)
          names.add(`fixture:${ts.isIdentifier(el.propertyName ?? el.name) ? /** @type {ts.Identifier} */ (el.propertyName ?? el.name).text : ''}`);
    }
    return names;
  }

  // ---- endpoints (calls_endpoint) ----

  /**
   * HTTP calls in a function body, mirroring the C# ladder (spec §5.1) for the TypeScript stacks:
   * 1. a known client receiver (`request`, `page.request`, `axios`, `this.api` typed APIRequestContext, a
   *    supertest `request(app)`) calling a verb method — relaxed route check;
   * 2. `fetch(url, { method })`, `request.fetch(url, { method })`, `axios({ url, method })` — relaxed;
   * 3. any other verb-named call (`getOrder('/api/orders/{id}')`) — strict route check.
   * Routes: string / template literals (holes → `{expr}`), module or class string constants, and `+`
   * concatenations. XPath-shaped strings are rejected.
   * @param {ts.Node} node @param {Map<string,string>|null} memberTypes
   * @returns {EndpointCall[]}
   */
  function endpointCalls(node, memberTypes) {
    /** @type {EndpointCall[]} */
    const found = [];
    const classConsts = memberTypes ? classStringConstants(node) : new Map();
    /** @param {ts.Expression|undefined} e */
    const route = (e) => (e ? routeOf(e, classConsts) : null);

    /** @param {ts.Node} n */
    function visit(n) {
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
        const lower = name.toLowerCase();
        const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : null;
        const known = receiver !== null && isKnownHttpReceiver(receiver, memberTypes);

        if (name === 'fetch' || (lower === 'fetch' && known)) {
          const r = route(n.arguments[0]);
          if (r && isRouteLike(r, false)) found.push({ verb: verbFromOptions(n.arguments[1]) ?? 'GET', route: r });
        } else if ((ts.isIdentifier(callee) && callee.text === 'axios') || (known && lower === 'request')) {
          const cfg = n.arguments[0];
          if (cfg && ts.isObjectLiteralExpression(cfg)) {
            const r = route(propertyValue(cfg, 'url'));
            if (r && isRouteLike(r, false)) found.push({ verb: verbFromOptions(cfg) ?? 'GET', route: r });
          }
        } else if (known && HTTP_VERBS.includes(lower)) {
          const r = route(n.arguments[0]);
          if (r && isRouteLike(r, false)) found.push({ verb: lower.toUpperCase(), route: r });
        } else {
          const verb = GENERIC_VERBS.find((v) => lower.startsWith(v) && (name.length === v.length || !isLowerCase(name[v.length])));
          const r = verb ? route(n.arguments[0]) : null;
          if (verb && r && isRouteLike(r, true)) found.push({ verb: verb.toUpperCase(), route: r });
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(node);
    return found;
  }

  /** @param {ts.Expression} e @param {Map<string,string>|null} memberTypes */
  function isKnownHttpReceiver(e, memberTypes) {
    if (ts.isCallExpression(e)) return rightmostName(e.expression) === 'request' || rightmostName(e.expression) === 'supertest';
    const last = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null;
    if (!last) return false;
    if (KNOWN_HTTP_RECEIVERS.has(last)) return true;
    if (ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const t = memberTypes?.get(last);
      return !!t && api.has(t);
    }
    const t = moduleVarTypes.get(last);
    return !!t && api.has(t);
  }

  /** @param {ts.Expression} e @param {Map<string,string>} classConsts @returns {string|null} */
  function routeOf(e, classConsts) {
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isTemplateExpression(e))
      return e.head.text + e.templateSpans.map((s) => `{${s.expression.getText(sf)}}${s.literal.text}`).join('');
    if (ts.isIdentifier(e)) return consts.get(e.text) ?? null;
    if (ts.isPropertyAccessExpression(e)) {
      const key = e.name.text;
      if (e.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(e.expression)) return classConsts.get(key) ?? null;
      return null;
    }
    if (ts.isParenthesizedExpression(e)) return routeOf(e.expression, classConsts);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = routeOf(e.left, classConsts) ?? `{${e.left.getText(sf)}}`;
      const r = routeOf(e.right, classConsts) ?? `{${e.right.getText(sf)}}`;
      return l + r;
    }
    return null;
  }

  // ---- small syntax helpers that need the source file ----

  /** @param {readonly ts.ParameterDeclaration[]} params */
  function parametersOf(params) {
    return realParameters(params).map((p) => {
      const nameText = ts.isIdentifier(p.name) ? p.name.text : p.name.getText(sf).replace(/\s+/g, ' ');
      return p.type ? `${p.type.getText(sf).replace(/\s+/g, ' ')} ${nameText}` : nameText;
    }).join(', ');
  }

  /** @param {string} name @param {readonly ts.ParameterDeclaration[]} params */
  function signatureOf(name, params) {
    return `${name}(${realParameters(params).map((p) => (p.type ? p.type.getText(sf).replace(/\s+/g, ' ') : '?')).join(', ')})`;
  }

  /** @param {ts.CallExpression} call */
  function hookTags(call) {
    const first = call.arguments[0];
    if (!first) return null;
    if (ts.isStringLiteral(first)) return first.text;
    if (ts.isObjectLiteralExpression(first)) {
      const tags = propertyValue(first, 'tags');
      return tags && ts.isStringLiteralLike(tags) ? tags.text : null;
    }
    return null;
  }

  /** @param {ts.Node} n @returns {Map<string,string>} string constants of the enclosing class */
  function classStringConstants(n) {
    let cls = n.parent;
    while (cls && !ts.isClassLike(cls)) cls = cls.parent;
    /** @type {Map<string,string>} */
    const map = new Map();
    if (!cls || !ts.isClassLike(cls)) return map;
    for (const m of cls.members)
      if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.initializer) {
        const v = ts.isStringLiteral(m.initializer) || ts.isNoSubstitutionTemplateLiteral(m.initializer) ? m.initializer.text : null;
        if (v !== null) map.set(m.name.text, v);
      }
    return map;
  }
}

// ===========================================================================================================

/** @param {string} fileName */
function scriptKind(fileName) {
  if (/\.tsx$/i.test(fileName)) return ts.ScriptKind.TSX;
  if (/\.[mc]?ts$/i.test(fileName)) return ts.ScriptKind.TS;
  if (/\.jsx$/i.test(fileName)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** @param {ts.Node} n @returns {n is ts.ArrowFunction | ts.FunctionExpression} */
function isFunctionLike(n) {
  return !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
}

/** A TypeScript `this: World` annotation is not a parameter. @param {readonly ts.ParameterDeclaration[]} params */
function realParameters(params) {
  return params.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === 'this'));
}

/** @param {ts.SyntaxKind} k */
function isAccessibility(k) {
  return k === ts.SyntaxKind.PublicKeyword || k === ts.SyntaxKind.PrivateKeyword || k === ts.SyntaxKind.ProtectedKeyword;
}

/** @param {ts.Node} n @param {ts.SyntaxKind} kind */
function hasModifier(n, kind) {
  return (ts.canHaveModifiers(n) ? ts.getModifiers(n) ?? [] : []).some((m) => m.kind === kind);
}

/** TypeScript members are public unless marked; `#name` is private. @param {ts.ClassElement} m */
function visibilityOf(m) {
  if (m.name && ts.isPrivateIdentifier(m.name)) return 'private';
  if (hasModifier(m, ts.SyntaxKind.PrivateKeyword)) return 'private';
  if (hasModifier(m, ts.SyntaxKind.ProtectedKeyword)) return 'protected';
  return 'public';
}

/** @param {string} c */
function isLowerCase(c) {
  return c !== c.toUpperCase() && c === c.toLowerCase();
}

/** `/abc/gi` → { source: 'abc', flags: 'gi' } @param {string} literal */
function splitRegex(literal) {
  const end = literal.lastIndexOf('/');
  return { source: literal.slice(1, end), flags: literal.slice(end + 1) };
}

/** @param {ts.Expression} e @returns {string|null} */
function regexSource(e) {
  if (ts.isRegularExpressionLiteral(e)) return splitRegex(e.text).source;
  if (ts.isStringLiteralLike(e)) return e.text;
  return null;
}

/** A string or no-substitution template literal's value; a template with holes keeps `${…}` as written. @param {ts.Expression} e */
function stringValue(e) {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.getText().slice(1, -1);
  return null;
}

/** @param {ts.ObjectLiteralExpression} obj @param {string} key */
function propertyValue(obj, key) {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === key) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return p.name;
  }
  return undefined;
}

/** `{ method: 'POST' }` → POST. @param {ts.Expression|undefined} opts */
function verbFromOptions(opts) {
  if (!opts || !ts.isObjectLiteralExpression(opts)) return null;
  const m = propertyValue(opts, 'method');
  return m && ts.isStringLiteralLike(m) && /^[a-z]+$/i.test(m.text) ? m.text.toUpperCase() : null;
}

const XPATH_SEGMENT = /\/[A-Za-z_][\w.-]*:[A-Za-z]/;

/**
 * The C# IsRouteLike, verbatim: relaxed = contains '/', no whitespace; strict additionally starts with '/' or
 * contains '://' or '/{'. XPath (leading '//', 'text()'-style calls, 'ns:element' segments) is never a route.
 * @param {string} s @param {boolean} strict
 */
export function isRouteLike(s, strict) {
  if (s.length === 0 || /\s/.test(s) || !s.includes('/')) return false;
  if (s.startsWith('//') || s.includes('()')) return false;
  if (XPATH_SEGMENT.test(s.replaceAll('://', ''))) return false;
  return !strict || s.startsWith('/') || s.includes('://') || s.includes('/{');
}

/** @param {ts.Expression} e @returns {string|null} */
function rightmostName(e) {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  if (ts.isCallExpression(e)) return rightmostName(e.expression);
  return null;
}

/** @param {ts.Expression} e @returns {string|null} */
function rootIdentifier(e) {
  if (ts.isIdentifier(e)) return e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (ts.isPropertyAccessExpression(e)) return rootIdentifier(e.expression);
  if (ts.isCallExpression(e)) return rootIdentifier(e.expression);
  return null;
}

/** test.describe / test.describe.serial / describe.only @param {ts.PropertyAccessExpression} e */
function isDescribeChain(e) {
  /** @type {ts.Expression} */
  let cur = e;
  while (ts.isPropertyAccessExpression(cur)) {
    if (SUITE_FUNCTIONS.has(cur.name.text)) return true;
    cur = cur.expression;
  }
  return false;
}

/** The simple name of a type: `Page`, `pw.Page` → Page, `Promise<CartPage>` → CartPage, `CartPage[]` → CartPage. @param {ts.TypeNode} t */
function simpleTypeName(t) {
  if (ts.isTypeReferenceNode(t)) {
    const n = ts.isIdentifier(t.typeName) ? t.typeName.text : t.typeName.right.text;
    if ((n === 'Promise' || n === 'Array' || n === 'Readonly') && t.typeArguments?.length === 1) return simpleTypeName(t.typeArguments[0]);
    return n;
  }
  if (ts.isArrayTypeNode(t)) return simpleTypeName(t.elementType);
  if (ts.isParenthesizedTypeNode(t)) return simpleTypeName(t.type);
  return null;
}

/** Every type-reference simple name under a node (type positions only). @param {ts.Node} node */
function typeReferenceNames(node) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {ts.Node} n */
  function visit(n) {
    if (ts.isTypeReferenceNode(n)) names.add(ts.isIdentifier(n.typeName) ? n.typeName.text : n.typeName.right.text);
    else if (ts.isExpressionWithTypeArguments(n) && n.parent && ts.isHeritageClause(n.parent)) { /* base types are inherits, not uses */ }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return names;
}

/** @param {ts.Node} node */
function newExpressionNames(node) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {ts.Node} n */
  function visit(n) {
    if (ts.isNewExpression(n)) {
      const name = rightmostName(n.expression);
      if (name) names.add(name);
    }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return names;
}

/** @param {ts.Node} node @returns {string|null} */
function firstNewExpressionName(node) {
  const names = [...newExpressionNames(node)];
  return names.length > 0 ? names[0] : null;
}

/** `new X(...)`, `await new X()` → X @param {ts.Expression} e @returns {string|null} */
function constructedName(e) {
  if (ts.isNewExpression(e)) return rightmostName(e.expression);
  if (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e)) return constructedName(e.expression);
  return null;
}

/** Names of `this.x` accesses. @param {ts.Node} node */
function thisMemberNames(node) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {ts.Node} n */
  function visit(n) {
    if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) names.add(n.name.text);
    ts.forEachChild(n, visit);
  }
  visit(node);
  return names;
}

/** Identifier names used as values. @param {ts.Node} node */
function identifiers(node) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {ts.Node} n */
  function visit(n) {
    if (ts.isIdentifier(n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) names.add(n.text);
    ts.forEachChild(n, visit);
  }
  visit(node);
  return names;
}

/** @param {ts.Node} node @param {(e: ts.Expression) => boolean} pred */
function callsAny(node, pred) {
  let hit = false;
  /** @param {ts.Node} n */
  function visit(n) {
    if (hit) return;
    if (ts.isCallExpression(n) && pred(n)) { hit = true; return; }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return hit;
}

/** `page.locator('#x')`, `this.page.getByRole(…)` @param {ts.Expression} e */
function callsLocatorFactory(e) {
  return ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && LOCATOR_FACTORIES.has(e.expression.name.text);
}

/** `axios.create(…)`, `request.newContext(…)`, `supertest(app)` @param {ts.Expression} e */
function createsHttpClient(e) {
  if (!ts.isCallExpression(e)) return false;
  const callee = e.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    const owner = rightmostName(callee.expression);
    return (owner === 'axios' && callee.name.text === 'create') || (owner === 'request' && callee.name.text === 'newContext');
  }
  return ts.isIdentifier(callee) && callee.text === 'supertest';
}

const BDD_EXPRESSIONS = 'a playwright-bdd v10 BDD expression ({ bddExpr: true }), which this indexer does not read yet';

/** playwright-bdd v10's opt-in step syntax: `Given('pick :color{red/blue}', { bddExpr: true }, fn)`. @param {readonly ts.Expression[]} args */
function usesBddExpressions(args) {
  return args.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) =>
    ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'bddExpr' && p.initializer.kind === ts.SyntaxKind.TrueKeyword));
}

const REGISTRATION_NAMES = new Set([...STEP_FUNCTIONS.keys(), ...HOOK_FUNCTIONS, 'given', 'when', 'then', 'step', 'before', 'after']);

/**
 * Renamed registrations: `import { Given as CucumberGiven } from '@cucumber/cucumber'`,
 * `import { Given as DecoratorGiven } from 'playwright-bdd/decorators'`, `const { Given: PwGiven } = createBdd(test)`
 * or `= require(...)`. Files that mix frameworks rename one side's functions. Local name → canonical name.
 * @param {ts.SourceFile} sf
 */
function registrationAliases(sf) {
  /** @type {Map<string,string>} */
  const map = new Map();
  /** @param {ts.Node} n */
  function visit(n) {
    if (ts.isImportSpecifier(n) && n.propertyName && REGISTRATION_NAMES.has(n.propertyName.text))
      map.set(n.name.text, n.propertyName.text);
    else if (ts.isBindingElement(n) && n.propertyName && ts.isIdentifier(n.propertyName) && ts.isIdentifier(n.name)
      && REGISTRATION_NAMES.has(n.propertyName.text))
      map.set(n.name.text, n.propertyName.text);
    ts.forEachChild(n, visit);
  }
  for (const st of sf.statements) if (ts.isImportDeclaration(st) || ts.isVariableStatement(st)) visit(st);
  return map;
}

/** Module-scope `const X = '…'` strings, for routes. @param {ts.SourceFile} sf */
function moduleStringConstants(sf) {
  /** @type {Map<string,string>} */
  const map = new Map();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer && (ts.isStringLiteral(d.initializer) || ts.isNoSubstitutionTemplateLiteral(d.initializer)))
          map.set(d.name.text, d.initializer.text);
  return map;
}

/** Module-scope variables with a known type: `let cart: CartPage;`, `const api = new OrdersClient()`. @param {ts.SourceFile} sf */
function moduleVariableTypes(sf) {
  /** @type {Map<string,string>} */
  const map = new Map();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const t = d.type ? simpleTypeName(d.type) : d.initializer ? constructedName(d.initializer) : null;
        if (t) map.set(d.name.text, t);
      }
  return map;
}
