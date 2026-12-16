// Named errors for the run lifecycle. Visit outcomes are data (see outcomes.js), not errors.

function asError(value) {
  // AbortSignal.reason and injected dependencies may reject with non-Error values.
  return value instanceof Error ? value : new Error(String(value));
}

/** One error for a primary failure (if any) plus a cleanup failure, keeping both messages. */
function combineErrors(primary, cleanup) {
  const secondary = asError(cleanup);
  return primary === undefined
    ? secondary
    : new AggregateError(
        [asError(primary), secondary],
        `${asError(primary).message}; cleanup failed: ${secondary.message}`
      );
}

/** Closing a page, context, or browser failed. Always stops the run, even with continueOnError. */
class CleanupError extends Error {
  constructor(cause) {
    super(cause.message, { cause });
    this.name = 'CleanupError';
  }
}

/** Writing a report checkpoint failed. */
class ReportError extends Error {
  constructor(cause) {
    super(cause.message, { cause });
    this.name = 'ReportError';
  }
}

/** A visit failed; `category` is the visit's report error category. */
class VisitError extends Error {
  constructor(url, details, options) {
    super(`Visit failed for ${url}: ${details.message}`, options);
    this.name = 'VisitError';
    this.category = details.category;
  }
}

/**
 * The run failed; `report` holds the partial evidence collected so far. The message is
 * redacted with `redact`, which also masks the values a journey filled in.
 */
class RunError extends Error {
  constructor(cause, report, redact = message => message) {
    super(redact(cause.message), { cause });
    this.name = 'RunError';
    this.report = report;
  }
}

module.exports = { asError, combineErrors, CleanupError, ReportError, VisitError, RunError };
