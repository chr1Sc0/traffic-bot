// Scope: pure outcome and category rules; no browser is launched.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CriterionOutcome,
  VisitOutcome,
  Stage,
  ErrorCategory,
  RunStatus,
  stageErrorCategory,
  classifyVisit,
  runStatus
} = require('../core/outcomes');
const { CleanupError } = require('../core/errors');

const criterion = outcome => ({ type: 'http_status', outcome });
const timeout = () => Object.assign(new Error('deadline'), { name: 'TimeoutError' });

test('vocabularies are frozen and keep their report values', () => {
  for (const vocabulary of [CriterionOutcome, VisitOutcome, Stage, ErrorCategory, RunStatus])
    assert.ok(Object.isFrozen(vocabulary));
  assert.deepEqual(Object.values(VisitOutcome), [
    'navigation_completed',
    'criteria_satisfied',
    'criteria_failed',
    'criteria_timeout',
    'error',
    'interrupted'
  ]);
  assert.deepEqual(Object.values(CriterionOutcome), [
    'passed',
    'failed',
    'timed_out',
    'error',
    'interrupted'
  ]);
  assert.ok(!Object.values(ErrorCategory).includes('criteria_mismatch'));
});

test('successful visits have no category', () => {
  assert.deepEqual(classifyVisit({ stage: Stage.INTERACTION }), {
    outcome: 'navigation_completed',
    category: null
  });
  assert.deepEqual(
    classifyVisit({ stage: Stage.CRITERIA, criteria: [criterion('passed'), criterion('passed')] }),
    { outcome: 'criteria_satisfied', category: null }
  );
  // Interruption after every criterion passed does not undo a completed visit.
  assert.deepEqual(
    classifyVisit({ stage: Stage.CRITERIA, criteria: [criterion('passed')], aborted: true }),
    { outcome: 'criteria_satisfied', category: null }
  );
});

test('unmet criteria map to matching outcome and category names', () => {
  for (const [outcome, expected] of [
    ['failed', { outcome: 'criteria_failed', category: 'criteria_failed' }],
    ['timed_out', { outcome: 'criteria_timeout', category: 'criteria_timeout' }],
    ['error', { outcome: 'error', category: 'criteria_error' }],
    ['interrupted', { outcome: 'error', category: 'criteria_error' }]
  ])
    assert.deepEqual(
      classifyVisit({ stage: Stage.CRITERIA, criteria: [criterion('passed'), criterion(outcome)] }),
      expected,
      outcome
    );
  // The first unmet criterion decides.
  assert.deepEqual(
    classifyVisit({
      stage: Stage.CRITERIA,
      criteria: [criterion('timed_out'), criterion('failed')]
    }),
    { outcome: 'criteria_timeout', category: 'criteria_timeout' }
  );
});

test('thrown failures map to their stage category', () => {
  const error = new Error('boom');
  for (const [stage, category] of [
    [Stage.PAGE_CREATION, 'page_creation_error'],
    [Stage.NAVIGATION, 'navigation_error'],
    [Stage.INTERACTION, 'interaction_error'],
    [Stage.CRITERIA, 'criteria_error']
  ])
    assert.deepEqual(classifyVisit({ stage, failure: error }), { outcome: 'error', category });
  assert.deepEqual(classifyVisit({ stage: Stage.NAVIGATION, failure: timeout() }), {
    outcome: 'error',
    category: 'navigation_timeout'
  });
  // A timeout outside navigation is an ordinary stage error.
  assert.deepEqual(classifyVisit({ stage: Stage.INTERACTION, failure: timeout() }), {
    outcome: 'error',
    category: 'interaction_error'
  });
});

test('interruption wins over stage and criteria failures', () => {
  assert.deepEqual(
    classifyVisit({ stage: Stage.NAVIGATION, failure: new Error('closed'), aborted: true }),
    { outcome: 'interrupted', category: 'interrupted' }
  );
  assert.deepEqual(
    classifyVisit({ stage: Stage.CRITERIA, criteria: [criterion('failed')], aborted: true }),
    { outcome: 'interrupted', category: 'interrupted' }
  );
});

test('cleanup failures win over interruption', () => {
  const failure = new CleanupError(new Error('page close failed'));
  for (const aborted of [false, true])
    assert.deepEqual(classifyVisit({ stage: Stage.INTERACTION, failure, aborted }), {
      outcome: 'error',
      category: 'cleanup_error'
    });
});

test('run stages map to run error categories', () => {
  assert.equal(stageErrorCategory(Stage.BROWSER_LAUNCH, new Error('x')), 'browser_launch_error');
  assert.equal(stageErrorCategory(Stage.VISIT, timeout()), 'visit_error');
});

test('run status prefers fatal errors, then interruption, then failed visits', () => {
  for (const [state, status] of [
    [{ fatal: true, interrupted: true, failedVisits: 0 }, 'failed'],
    [{ fatal: false, interrupted: true, failedVisits: 2 }, 'interrupted'],
    [{ fatal: false, interrupted: false, failedVisits: 1 }, 'failed'],
    [{ fatal: false, interrupted: false, failedVisits: 0 }, 'completed']
  ])
    assert.equal(runStatus(state), status);
});
