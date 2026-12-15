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

function errorDetails(error, category) {
  return { category, message: redactText(error?.message ?? error) };
}

function createReport(config) {
  return {
    // Schema 2 renamed the criteria_mismatch error category to criteria_failed.
    schemaVersion: 2,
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
        'continueOnError',
        'waitTime',
        'scrollPauseMs',
        'scrollMaxSteps',
        'launchTimeoutMs',
        'navigationTimeoutMs',
        'networkIdleTimeoutMs',
        'shutdownTimeoutMs',
        'criteriaTimeoutMs',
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
      criteriaSatisfied: 0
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

module.exports = { redactUrl, redactText, errorDetails, createReport, appendVisit, writeReport };
