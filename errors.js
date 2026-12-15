// Named errors for the run lifecycle. Visit outcomes are data (see outcomes.js), not errors.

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

/** The run failed; `report` holds the partial evidence collected so far. */
class RunError extends Error {
  constructor(cause, report) {
    super(cause.message, { cause });
    this.name = 'RunError';
    this.report = report;
  }
}

module.exports = { CleanupError, ReportError, VisitError, RunError };
