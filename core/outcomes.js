// The report vocabulary in one place: criterion outcomes, visit outcomes, error categories,
// and run statuses, plus the pure rules that derive them.
const { CleanupError } = require('./errors');

const CriterionOutcome = Object.freeze({
  PASSED: 'passed',
  FAILED: 'failed',
  TIMED_OUT: 'timed_out',
  ERROR: 'error',
  INTERRUPTED: 'interrupted'
});

const VisitOutcome = Object.freeze({
  NAVIGATION_COMPLETED: 'navigation_completed',
  CRITERIA_SATISFIED: 'criteria_satisfied',
  CRITERIA_FAILED: 'criteria_failed',
  CRITERIA_TIMEOUT: 'criteria_timeout',
  ERROR: 'error',
  INTERRUPTED: 'interrupted'
});

/** Where a visit or run was when it failed. */
const Stage = Object.freeze({
  PAGE_CREATION: 'page_creation',
  NAVIGATION: 'navigation',
  INTERACTION: 'interaction',
  CRITERIA: 'criteria',
  BROWSER_LAUNCH: 'browser_launch',
  VISIT: 'visit'
});

const ErrorCategory = Object.freeze({
  PAGE_CREATION_ERROR: 'page_creation_error',
  NAVIGATION_ERROR: 'navigation_error',
  NAVIGATION_TIMEOUT: 'navigation_timeout',
  INTERACTION_ERROR: 'interaction_error',
  CRITERIA_FAILED: 'criteria_failed',
  CRITERIA_TIMEOUT: 'criteria_timeout',
  CRITERIA_ERROR: 'criteria_error',
  INTERRUPTED: 'interrupted',
  CLEANUP_ERROR: 'cleanup_error',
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

const STAGE_ERRORS = Object.freeze({
  [Stage.PAGE_CREATION]: ErrorCategory.PAGE_CREATION_ERROR,
  [Stage.NAVIGATION]: ErrorCategory.NAVIGATION_ERROR,
  [Stage.INTERACTION]: ErrorCategory.INTERACTION_ERROR,
  [Stage.CRITERIA]: ErrorCategory.CRITERIA_ERROR,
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
  [ErrorCategory.CRITERIA_FAILED]: VisitOutcome.CRITERIA_FAILED,
  [ErrorCategory.CRITERIA_TIMEOUT]: VisitOutcome.CRITERIA_TIMEOUT
});

/** Report category for an error thrown at `stage`. */
function stageErrorCategory(stage, error) {
  if (stage === Stage.NAVIGATION && error?.name === 'TimeoutError')
    return ErrorCategory.NAVIGATION_TIMEOUT;
  return STAGE_ERRORS[stage];
}

function failureCategory({ stage, failure, criteria, aborted }) {
  // Cleanup failures win over interruption: they always stop the run.
  if (failure instanceof CleanupError) return ErrorCategory.CLEANUP_ERROR;
  if (aborted) return ErrorCategory.INTERRUPTED;
  if (failure) return stageErrorCategory(stage, failure);
  const unmet = criteria.find(check => check.outcome !== CriterionOutcome.PASSED);
  return CRITERION_ERRORS[unmet.outcome] ?? ErrorCategory.CRITERIA_ERROR;
}

/**
 * Derives a visit's outcome and error category (null on success).
 * `stage` is the last stage reached, `failure` the error thrown (if any), `criteria` the
 * criterion results, and `aborted` whether the run was interrupted.
 */
function classifyVisit({ stage, failure, criteria = [], aborted = false }) {
  const unmet = criteria.some(check => check.outcome !== CriterionOutcome.PASSED);
  if (!failure && !unmet) {
    const outcome =
      stage === Stage.CRITERIA
        ? VisitOutcome.CRITERIA_SATISFIED
        : VisitOutcome.NAVIGATION_COMPLETED;
    return { outcome, category: null };
  }
  const category = failureCategory({ stage, failure, criteria, aborted });
  return { outcome: CATEGORY_OUTCOMES[category] ?? VisitOutcome.ERROR, category };
}

/** Final run status: a fatal error or failed visit means failed; otherwise interrupted or completed. */
function runStatus({ fatal, interrupted, failedVisits }) {
  if (fatal) return RunStatus.FAILED;
  if (interrupted) return RunStatus.INTERRUPTED;
  if (failedVisits) return RunStatus.FAILED;
  return RunStatus.COMPLETED;
}

module.exports = {
  CriterionOutcome,
  VisitOutcome,
  Stage,
  ErrorCategory,
  RunStatus,
  stageErrorCategory,
  classifyVisit,
  runStatus
};
