// Scope: evidence reports for authorized labs and consented PoCs; no headers or bodies are captured.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { version } = require('../package.json');
const { RunStatus } = require('../core/outcomes');

function redactUrl(value) {
  if (!value || value === 'about:blank') return value;
  try {
    const absolute = /^https?:\/\//i.test(value);
    const url = new URL(value, 'https://redaction.invalid');
    url.username = '';
    url.password = '';
    // Redact every query value: custom parameter names can carry credentials too.
    for (const key of new Set(url.searchParams.keys())) url.searchParams.set(key, 'REDACTED');
    if (url.hash) url.hash = 'REDACTED';
    return absolute ? url.href : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '[invalid URL]';
  }
}

function redactText(value) {
  return String(value)
    .replace(/https?:\/\/[^\s<>"']+/gi, match => redactUrl(match))
    .replace(/[^\s<>"']*\?[^\s<>"']*=[^\s<>"']*/g, match => redactUrl(match))
    .replace(/\bBearer\s+[^\s,"']+/gi, 'Bearer REDACTED')
    .replace(
      /\b(password|passwd|token|api[_-]?key|secret|authorization|cookie)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1=REDACTED'
    );
}

function errorDetails(error, category, redact = redactText) {
  return { category, message: redact(error?.message ?? error) };
}

/**
 * Redaction that also masks known secret values, such as the values a journey fills in.
 * Each value is masked as written, URL-encoded (both space forms) and JSON-escaped,
 * longest first so a value containing another is masked whole.
 */
function createRedactor(values = []) {
  const variants = [
    ...new Set(
      values
        .filter(Boolean)
        .flatMap(value => [
          value,
          encodeURIComponent(value),
          encodeURIComponent(value).replace(/%20/g, '+'),
          JSON.stringify(value).slice(1, -1)
        ])
    )
  ].sort((a, b) => b.length - a.length);
  const mask = value =>
    variants.reduce((text, secret) => text.split(secret).join('REDACTED'), value);
  return {
    text: value => mask(redactText(value)),
    url: value => (value ? mask(redactUrl(value)) : value)
  };
}

function createReport(config) {
  return {
    // Schema 2 renamed the criteria_mismatch error category to criteria_failed. Schema 3
    // added journey steps, scheduling, and the outcomes and categories that go with them.
    schemaVersion: 3,
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    status: RunStatus.RUNNING,
    runtime: {
      toolVersion: version,
      nodeVersion: process.version,
      platform: process.platform,
      architecture: process.arch,
      browserVersion: null
    },
    // An allowlist deliberately excludes raw browser arguments and customer file paths.
    settings: Object.fromEntries(
      [
        'iterations',
        'intervalMs',
        'visitIntervalMs',
        'maxVisitsPerHour',
        'allowedHosts',
        'markerHeader',
        'userAgentSuffix',
        'startAt',
        'durationMs',
        'continueOnError',
        'waitTime',
        'scrollPauseMs',
        'scrollMaxSteps',
        'launchTimeoutMs',
        'navigationTimeoutMs',
        'networkIdleTimeoutMs',
        'shutdownTimeoutMs',
        'criteriaTimeoutMs',
        'stepTimeoutMs',
        'sessionMode',
        'stealth',
        'headless',
        'devtools',
        'slowMo',
        'viewport',
        'sandbox',
        'acceptInsecureCerts',
        'reportMaxVisits'
      ].map(key => [key, config[key]])
    ),
    summary: {
      iterations: 0,
      succeeded: 0,
      failed: 0,
      interrupted: false,
      navigationCompleted: 0,
      criteriaSatisfied: 0,
      durationReached: false
    },
    schedule: {
      plannedStartAt: config.startAt,
      activeStartedAt: null,
      deadlineAt: null,
      stopReason: null
    },
    visits: [],
    omittedVisits: 0,
    errors: []
  };
}

function appendVisit(report, visit, limit) {
  report.visits.push(visit);
  if (report.visits.length > limit) {
    report.visits.shift();
    report.omittedVisits++;
  }
}

async function writeReport(filename, report) {
  const temporary = path.join(
    path.dirname(filename),
    `.${path.basename(filename)}.${randomUUID()}.tmp`
  );
  try {
    await fs.writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600
    });
    // Readers see a complete checkpoint, even if the process stops during a write.
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

module.exports = {
  redactUrl,
  redactText,
  errorDetails,
  createRedactor,
  createReport,
  appendVisit,
  writeReport
};
