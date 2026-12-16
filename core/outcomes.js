// The report vocabulary in one place: criterion and step outcomes, visit outcomes, error
// categories, run statuses and stop reasons, plus the pure rules that derive them.
const { CleanupError } = require('./errors');

const CriterionOutcome = Object.freeze({
  PASSED: 'passed',
  FAILED: 'failed',
  TIMED_OUT: 'timed_out',
  ERROR: 'error',
  INTERRUPTED: 'interrupted',
  // The run duration ended while the criterion was being checked: a planned stop.
  STOPPED: 'stopped'
});

const StepOutcome = Object.freeze({
  PASSED: 'passed',
  TIMED_OUT: 'timed_out',
  ERROR: 'error',
  INTERRUPTED: 'interrupted',
  STOPPED: 'stopped'
});

const VisitOutcome = Object.freeze({
  NAVIGATION_COMPLETED: 'navigation_completed',
  JOURNEY_COMPLETED: 'journey_completed',
  CRITERIA_SATISFIED: 'criteria_satisfied',
  CRITERIA_FAILED: 'criteria_failed',
  CRITERIA_TIMEOUT: 'criteria_timeout',
  STEP_TIMEOUT: 'step_timeout',
  DURATION_LIMIT: 'duration_limit',
  ERROR: 'error',
  INTERRUPTED: 'interrupted'
});

/** Where a visit or run was when it failed. */
const Stage = Object.freeze({
  PAGE_CREATION: 'page_creation',
  NAVIGATION: 'navigation',
  INTERACTION: 'interaction',
  JOURNEY: 'journey',
  CRITERIA: 'criteria',
  SCHEDULE: 'schedule',
  BROWSER_LAUNCH: 'browser_launch',
  VISIT: 'visit'
});

const ErrorCategory = Object.freeze({
  PAGE_CREATION_ERROR: 'page_creation_error',
  NAVIGATION_ERROR: 'navigation_error',
  NAVIGATION_TIMEOUT: 'navigation_timeout',
  INTERACTION_ERROR: 'interaction_error',
  JOURNEY_STEP_ERROR: 'journey_step_error',
  JOURNEY_STEP_TIMEOUT: 'journey_step_timeout',
  HOST_NOT_ALLOWED: 'host_not_allowed',
  CRITERIA_FAILED: 'criteria_failed',
  CRITERIA_TIMEOUT: 'criteria_timeout',
  CRITERIA_ERROR: 'criteria_error',
  INTERRUPTED: 'interrupted',
  DURATION_LIMIT: 'duration_limit',
  CLEANUP_ERROR: 'cleanup_error',
  SCHEDULE_ERROR: 'schedule_error',
  BROWSER_LAUNCH_ERROR: 'browser_launch_error',
  VISIT_ERROR: 'visit_error',
  REPORT_ERROR: 'report_error'
});

const RunStatus = Object.freeze({
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted'
});

/** Why the run ended, recorded in report.schedule.stopReason. */
const StopReason = Object.freeze({
  ITERATIONS_COMPLETED: 'iterations_completed',
  DURATION_ELAPSED: 'duration_elapsed',
  SIGNAL: 'signal',
  ERROR: 'error'
});

/** Categories that mean the run was stopped on purpose, not that something failed. */
const CANCELLED_CATEGORIES = Object.freeze([
  ErrorCategory.INTERRUPTED,
  ErrorCategory.DURATION_LIMIT
]);

const STAGE_ERRORS = Object.freeze({
  [Stage.PAGE_CREATION]: ErrorCategory.PAGE_CREATION_ERROR,
  [Stage.NAVIGATION]: ErrorCategory.NAVIGATION_ERROR,
  [Stage.INTERACTION]: ErrorCategory.INTERACTION_ERROR,
  [Stage.JOURNEY]: ErrorCategory.JOURNEY_STEP_ERROR,
  [Stage.CRITERIA]: ErrorCategory.CRITERIA_ERROR,
  [Stage.SCHEDULE]: ErrorCategory.SCHEDULE_ERROR,
  [Stage.BROWSER_LAUNCH]: ErrorCategory.BROWSER_LAUNCH_ERROR,
  [Stage.VISIT]: ErrorCategory.VISIT_ERROR
});

// The first unmet criterion decides the category; error and interrupted share criteria_error.
const CRITERION_ERRORS = Object.freeze({
  [CriterionOutcome.FAILED]: ErrorCategory.CRITERIA_FAILED,
  [CriterionOutcome.TIMED_OUT]: ErrorCategory.CRITERIA_TIMEOUT
});

// Categories with their own visit outcome; every other category is a plain `error` visit.
const CATEGORY_OUTCOMES = Object.freeze({
  [ErrorCategory.INTERRUPTED]: VisitOutcome.INTERRUPTED,
  [ErrorCategory.DURATION_LIMIT]: VisitOutcome.DURATION_LIMIT,
  [ErrorCategory.JOURNEY_STEP_TIMEOUT]: VisitOutcome.STEP_TIMEOUT,
  [ErrorCategory.CRITERIA_FAILED]: VisitOutcome.CRITERIA_FAILED,
  [ErrorCategory.CRITERIA_TIMEOUT]: VisitOutcome.CRITERIA_TIMEOUT
});

/** Report category for an error thrown at `stage`. */
function stageErrorCategory(stage, error) {
  if (stage === Stage.NAVIGATION && error?.name === 'TimeoutError')
    return ErrorCategory.NAVIGATION_TIMEOUT;
  return STAGE_ERRORS[stage];
}

function failureCategory({ stage, failure, criteria, aborted, durationLimit }) {
  // Cleanup failures win over interruption: they always stop the run.
  if (failure instanceof CleanupError) return ErrorCategory.CLEANUP_ERROR;
  if (aborted) return durationLimit ? ErrorCategory.DURATION_LIMIT : ErrorCategory.INTERRUPTED;
  // Journey steps classify their own failures (step error or step timeout).
  if (failure?.category) return failure.category;
  if (failure) return stageErrorCategory(stage, failure);
  const unmet = criteria.find(check => check.outcome !== CriterionOutcome.PASSED);
  return CRITERION_ERRORS[unmet.outcome] ?? ErrorCategory.CRITERIA_ERROR;
}

/**
 * Derives a visit's outcome and error category (null on success).
 * `stage` is the last stage reached, `failure` the error thrown (if any), `criteria` the
 * criterion results, `journey` whether the entry had steps, `aborted` whether the run was
 * already stopped when the visit failed, and `durationLimit` whether that stop was the
 * planned end of the run duration rather than a signal.
 */
function classifyVisit({
  stage,
  failure,
  criteria = [],
  journey = false,
  aborted = false,
  durationLimit = false
}) {
  const unmet = criteria.some(check => check.outcome !== CriterionOutcome.PASSED);
  if (!failure && !unmet) {
    let outcome = VisitOutcome.NAVIGATION_COMPLETED;
    if (stage === Stage.CRITERIA) outcome = VisitOutcome.CRITERIA_SATISFIED;
    else if (journey) outcome = VisitOutcome.JOURNEY_COMPLETED;
    return { outcome, category: null };
  }
  const category = failureCategory({ stage, failure, criteria, aborted, durationLimit });
  return { outcome: CATEGORY_OUTCOMES[category] ?? VisitOutcome.ERROR, category };
}

/** Final run status: a fatal error or failed visit means failed; otherwise interrupted or completed. */
function runStatus({ fatal, interrupted, failedVisits }) {
  if (fatal) return RunStatus.FAILED;
  if (interrupted) return RunStatus.INTERRUPTED;
  if (failedVisits) return RunStatus.FAILED;
  return RunStatus.COMPLETED;
}

/** Why the run ended: an error first, then the duration, a signal, or the iteration count. */
function stopReason({ fatal, durationReached, interrupted }) {
  if (fatal) return StopReason.ERROR;
  if (durationReached) return StopReason.DURATION_ELAPSED;
  if (interrupted) return StopReason.SIGNAL;
  return StopReason.ITERATIONS_COMPLETED;
}

module.exports = {
  CriterionOutcome,
  StepOutcome,
  VisitOutcome,
  Stage,
  ErrorCategory,
  RunStatus,
  StopReason,
  CANCELLED_CATEGORIES,
  stopReason,
  stageErrorCategory,
  classifyVisit,
  runStatus
};
