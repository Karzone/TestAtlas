// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBinder } from '../src/bind.js';
import { parseFeature } from '../src/gherkin.js';
import { classifyClass, summariseProject, DEFAULT_OPTIONS } from '../src/classify.js';

/** @param {[string, 'regex'|'cucumber_expression', string?][]} defs */
const binder = (defs, custom = /** @type {{name:string, regexps:string[]}[]} */ ([])) =>
  createBinder(defs.map(([expression, expressionKind, flags], i) => ({ id: i + 1, expression, expressionKind, flags: flags ?? '' })), custom);

test('binding: one match is one id, several are all returned, none is empty', () => {
  const b = binder([['I have {int} cukes', 'cucumber_expression'], ['^I have (\\d+) cukes$', 'regex'], ['nothing', 'cucumber_expression']]);
  assert.deepEqual(b.match('I have 3 cukes'), [1, 2]);
  assert.deepEqual(b.match('nothing'), [3]);
  assert.deepEqual(b.match('something else'), []);
});

test('binding: cucumber-expression features — optional text, alternation, {string}, {word}, {float}, anonymous', () => {
  const b = binder([
    ['I have {int} cuke(s)', 'cucumber_expression'],
    ['I pick red/blue', 'cucumber_expression'],
    ['I type {string}', 'cucumber_expression'],
    ['user {word} logs in', 'cucumber_expression'],
    ['it costs {float}', 'cucumber_expression'],
    ['anything {} here', 'cucumber_expression'],
  ]);
  assert.deepEqual(b.match('I have 1 cuke'), [1]);
  assert.deepEqual(b.match('I have 2 cukes'), [1]);
  assert.deepEqual(b.match('I pick blue'), [2]);
  assert.deepEqual(b.match('I type "hello world"'), [3]);
  assert.deepEqual(b.match("I type 'single'"), [3]);
  assert.deepEqual(b.match('user alice logs in'), [4]);
  assert.deepEqual(b.match('it costs 4.5'), [5]);
  assert.deepEqual(b.match('anything at all here'), [6]);
});

test('binding: regex follows cucumber-js — unanchored unless the author anchors, flags honoured', () => {
  const b = binder([['cart', 'regex'], ['^exact$', 'regex'], ['^shout$', 'regex', 'i']]);
  assert.deepEqual(b.match('the cart is empty'), [1]);
  assert.deepEqual(b.match('not exact here'), []);
  assert.deepEqual(b.match('SHOUT'), [3]);
});

test('binding: declared custom parameter types bind only their regexp; undeclared ones bind any text', () => {
  const b = binder([['I open {sku}', 'cucumber_expression'], ['I paint it {color}', 'cucumber_expression']],
    [{ name: 'sku', regexps: ['SKU-\\d+'] }]);
  assert.deepEqual(b.match('I open SKU-42'), [1]);
  assert.deepEqual(b.match('I open banana'), []);
  assert.deepEqual(b.match('I paint it teal'), [2]);
});

test('binding: an expression that does not compile is reported and binds nothing', () => {
  const b = binder([['([unclosed', 'regex'], ['ok', 'cucumber_expression']]);
  assert.deepEqual(b.uncompilable, [1]);
  assert.deepEqual(b.match('ok'), [2]);
});

test('gherkin: rules included, background skipped, outline rows counted, keywords trimmed, tags kept', () => {
  const f = parseFeature(`@feat
Feature: F
  Some description.

  Background:
    Given setup

  Scenario: plain
    Given a
    And b
      """
      doc
      """

  @outline
  Scenario Outline: outline
    When I use <x>
      | a |
    Examples:
      | x |
      | 1 |
      | 2 |
    Examples:
      | x |
      | 3 |

  Rule: R
    Scenario: in rule
      * star step
`);
  assert.ok(f);
  assert.equal(f.name, 'F');
  assert.deepEqual(f.tags, ['@feat']);
  assert.deepEqual(f.scenarios.map((s) => [s.name, s.kind, s.exampleRowCount, s.ownTags]), [
    ['plain', 'scenario', 0, []], ['outline', 'scenario_outline', 3, ['@outline']], ['in rule', 'scenario', 0, []],
  ]);
  assert.deepEqual(f.scenarios[0].steps.map((s) => [s.keyword, s.text, s.hasDocString]), [['Given', 'a', false], ['And', 'b', true]]);
  assert.equal(f.scenarios[1].steps[0].hasDataTable, true);
  assert.equal(f.scenarios[2].steps[0].keyword, '*');
});

test('gherkin: unparseable and empty files yield null', () => {
  assert.equal(parseFeature('Feature: x\n  Scenario: y\n    Given a\n    \"\"\"\n    never closed\n'), null);
  assert.equal(parseFeature('Scenario: outside any feature\n  Given a\n'), null);
  assert.equal(parseFeature(''), null);
});

/** @param {Partial<import('../src/classify.js').ClassFacts>} f @returns {import('../src/classify.js').ClassFacts} */
const facts = (f) => ({
  name: 'X', baseTypeName: null, methodCount: 0, stepMethodCount: 0, testMethodCount: 0, hookMethodCount: 0,
  instanceMemberCount: 0, uiReferencingMembers: 0, apiReferencingMembers: 0, referencesUiType: false, referencesApiType: false,
  holdsOrConstructsApiMarker: false, constructedTypeNames: [], isStatic: false, ...f,
});

test('classifier: the C# rule order — step first, inheritance before ratios, static never a collaborator, name gate on composition', () => {
  const none = () => null;
  assert.equal(classifyClass(facts({ stepMethodCount: 1, uiReferencingMembers: 9, instanceMemberCount: 9 }), DEFAULT_OPTIONS, none), 'step_class');
  assert.equal(classifyClass(facts({ baseTypeName: 'BaseApi', uiReferencingMembers: 3, instanceMemberCount: 3 }), DEFAULT_OPTIONS,
    (n) => (n === 'BaseApi' ? 'api_client' : null)), 'api_client');
  assert.equal(classifyClass(facts({ uiReferencingMembers: 2, instanceMemberCount: 4 }), DEFAULT_OPTIONS, none), 'page_object');
  assert.equal(classifyClass(facts({ uiReferencingMembers: 1, instanceMemberCount: 4 }), DEFAULT_OPTIONS, none), 'other');
  assert.equal(classifyClass(facts({ name: 'HeaderComponent', referencesUiType: true, instanceMemberCount: 9 }), DEFAULT_OPTIONS, none), 'page_object');
  assert.equal(classifyClass(facts({ isStatic: true, holdsOrConstructsApiMarker: true }), DEFAULT_OPTIONS, none), 'other');
  const wraps = (/** @type {string|null} */ n) => (n === 'Http' ? 'api_client' : null);
  assert.equal(classifyClass(facts({ name: 'OrderService', constructedTypeNames: ['Http'] }), DEFAULT_OPTIONS, wraps), 'api_client');
  assert.equal(classifyClass(facts({ name: 'OrderUtilities', constructedTypeNames: ['Http'] }), DEFAULT_OPTIONS, wraps), 'other');
  assert.equal(classifyClass(facts({ testMethodCount: 2 }), DEFAULT_OPTIONS, none), 'test_class');
  assert.equal(classifyClass(facts({ hookMethodCount: 1 }), DEFAULT_OPTIONS, none), 'hook_class');
});

test('project kind summary', () => {
  assert.equal(summariseProject([]), 'other');
  assert.equal(summariseProject([{ kind: 'test_class' }, { kind: 'step_class' }]), 'bdd_tests');
  assert.equal(summariseProject([{ kind: 'test_class' }, { kind: 'page_object' }]), 'unit_tests');
  assert.equal(summariseProject([{ kind: 'page_object' }]), 'shared_library');
});

test('gherkin: a dialect set outside the file (runner config) is found from the Feature keyword', () => {
  const ru = parseFeature('Функция: русский язык\n\n  Сценарий: первый\n    Дано шаг\n    И ещё шаг\n');
  assert.ok(ru);
  assert.equal(ru.name, 'русский язык');
  assert.deepEqual(ru.scenarios[0].steps.map((s) => [s.keyword, s.text]), [['Дано', 'шаг'], ['И', 'ещё шаг']]);
  const header = parseFeature('# language: fr\nFonctionnalité: f\n  Scénario: s\n    Soit un pas\n');
  assert.equal(header?.scenarios[0].steps[0].text, 'un pas');
});
