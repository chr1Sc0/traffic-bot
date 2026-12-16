// Scope: URL lists for authorized lab traffic and customer-consented PoCs.
// The URL-list schema: HTTP(S) targets, optional journey steps, and success criteria (expect).
const { MAX_DELAY, object, deepFreeze } = require('./schema');
const { readJson } = require('./json');

function validateHttpUrl(value, label) {
  try {
    if (typeof value !== 'string' || value.trim() !== value || !/^https?:\/\//i.test(value))
      throw new Error();
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      throw new Error();
    return value;
  } catch {
    throw new Error(`${label} must be an absolute HTTP(S) URL without embedded credentials`);
  }
}

function validateExpectation(expect, label) {
  object(expect, label);
  if (Object.keys(expect).length === 0)
    throw new Error(`${label} must specify at least one criterion`);
  for (const key of Object.keys(expect)) {
    if (!['status', 'selector', 'response'].includes(key))
      throw new Error(`${label}: unknown criterion ${key}`);
  }
  const status = (value, name) => {
    if (!Number.isInteger(value) || value < 100 || value > 599)
      throw new Error(`${name} must be an HTTP status integer between 100 and 599`);
  };
  if (expect.status !== undefined) status(expect.status, `${label}.status`);
  if (
    expect.selector !== undefined &&
    (typeof expect.selector !== 'string' || expect.selector.trim() === '')
  ) {
    throw new Error(`${label}.selector must be a non-empty selector string`);
  }
  if (expect.response !== undefined) {
    object(expect.response, `${label}.response`);
    if (Object.keys(expect.response).some(key => !['urlIncludes', 'status'].includes(key)))
      throw new Error(`${label}.response: unknown setting`);
    if (
      typeof expect.response.urlIncludes !== 'string' ||
      expect.response.urlIncludes.trim() === ''
    ) {
      throw new Error(`${label}.response.urlIncludes must be a non-empty URL substring`);
    }
    if (expect.response.status !== undefined)
      status(expect.response.status, `${label}.response.status`);
  }
  return structuredClone(expect);
}

// The settings each journey action accepts, besides action and timeoutMs.
const STEP_FIELDS = Object.freeze({
  navigate: ['url'],
  click: ['selector', 'waitForNavigation'],
  fill: ['selector', 'value'],
  wait: ['ms', 'selector'],
  scroll: ['maxScrolls', 'delayMs']
});
const MAX_STEPS = 1000;

function validateStep(step, name) {
  object(step, name);
  if (!Object.hasOwn(STEP_FIELDS, step.action))
    throw new Error(`${name}.action must be ${Object.keys(STEP_FIELDS).join(', ')}`);
  const allowed = ['action', 'timeoutMs', ...STEP_FIELDS[step.action]];
  if (Object.keys(step).some(key => !allowed.includes(key)))
    throw new Error(`${name}: unknown step setting`);
  const integer = (value, key, min, max = MAX_DELAY) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`${name}.${key} must be an integer between ${min} and ${max}`);
  };
  const selector = () => {
    if (typeof step.selector !== 'string' || step.selector.trim() === '')
      throw new Error(`${name}.selector must be a non-empty string`);
  };
  if (step.timeoutMs !== undefined) integer(step.timeoutMs, 'timeoutMs', 1);
  if (step.action === 'navigate') {
    // A root-relative path resolves against the current page; anything else must be absolute.
    const relative =
      typeof step.url === 'string' &&
      step.url.startsWith('/') &&
      !step.url.startsWith('//') &&
      !step.url.includes('\\');
    validateHttpUrl(relative ? `https://validation.invalid${step.url}` : step.url, `${name}.url`);
  }
  if (step.action === 'click' || step.action === 'fill') selector();
  if (step.waitForNavigation !== undefined && typeof step.waitForNavigation !== 'boolean')
    throw new Error(`${name}.waitForNavigation must be a boolean`);
  if (step.action === 'fill' && typeof step.value !== 'string') {
    object(step.value, `${name}.value`);
    if (
      Object.keys(step.value).length !== 1 ||
      typeof step.value.env !== 'string' ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(step.value.env)
    ) {
      throw new Error(`${name}.value must be a string or {"env": "VARIABLE_NAME"}`);
    }
  }
  if (step.action === 'wait') {
    if ((step.ms !== undefined) === (step.selector !== undefined))
      throw new Error(`${name} must specify either ms or selector`);
    if (step.ms !== undefined) {
      integer(step.ms, 'ms', 0);
      if (step.timeoutMs !== undefined)
        throw new Error(`${name}: fixed waits use ms, not timeoutMs`);
    } else selector();
  }
  if (step.maxScrolls !== undefined) integer(step.maxScrolls, 'maxScrolls', 1, 10000);
  if (step.delayMs !== undefined) integer(step.delayMs, 'delayMs', 0);
  return structuredClone(step);
}

function validateSteps(steps, label) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS)
    throw new Error(`${label} must contain 1 to ${MAX_STEPS} steps`);
  return Array.from(steps, (step, index) => validateStep(step, `${label}[${index}]`));
}

/** Validate a URL list; the result is a frozen copy. */
function validateUrls(urls) {
  if (!Array.isArray(urls) || urls.length === 0)
    throw new Error('data.urls must be a non-empty array of HTTP(S) URLs or visit objects');
  const list = Array.from(urls, (entry, index) => {
    const label = `data.urls[${index}]`;
    if (typeof entry === 'string') return validateHttpUrl(entry, label);
    object(entry, label);
    if (Object.keys(entry).some(key => !['url', 'name', 'steps', 'expect'].includes(key)))
      throw new Error(`${label}: unknown visit setting`);
    if (entry.name !== undefined && (typeof entry.name !== 'string' || entry.name.trim() === ''))
      throw new Error(`${label}.name must be a non-empty string`);
    return {
      url: validateHttpUrl(entry.url, `${label}.url`),
      ...(entry.name === undefined ? {} : { name: entry.name }),
      ...(entry.steps === undefined ? {} : { steps: validateSteps(entry.steps, `${label}.steps`) }),
      ...(entry.expect === undefined
        ? {}
        : { expect: validateExpectation(entry.expect, `${label}.expect`) })
    };
  });
  return deepFreeze(list);
}

function loadUrls(filename) {
  const data = readJson(filename, 'URL-list');
  object(data, 'data');
  if (Object.keys(data).some(key => key !== 'urls'))
    throw new Error('URL-list file supports only the urls setting');
  return validateUrls(data.urls);
}

/**
 * Replace each fill step's {"env": NAME} reference with the variable's value, once per run.
 * Returns new entries (the validated list stays frozen and unchanged) and the filled values,
 * which reports must mask. A missing variable fails before any browser is launched.
 */
function resolveJourneyInputs(urls, env = process.env) {
  const secretValues = [];
  const entries = urls.map(entry => {
    if (typeof entry === 'string' || entry.steps === undefined) return entry;
    const steps = entry.steps.map(step => {
      if (step.action !== 'fill') return step;
      let value = step.value;
      if (typeof value !== 'string') {
        if (typeof env[value.env] !== 'string')
          throw new Error(`Missing journey input environment variable ${value.env}`);
        value = env[value.env];
      }
      if (value) secretValues.push(value);
      return { ...step, value };
    });
    return { ...entry, steps };
  });
  return { entries, secretValues };
}

/**
 * Refuse a URL list that names a host outside allowedHosts, before any browser starts.
 * Root-relative journey URLs stay on the current page's host, which the visit guard checks.
 * An empty allowedHosts allows every host.
 */
function checkAllowedHosts(urls, allowedHosts) {
  if (allowedHosts.length === 0) return;
  const check = (value, label) => {
    const host = new URL(value).hostname;
    if (!allowedHosts.includes(host))
      throw new Error(`${label} host ${host} is not in allowedHosts`);
  };
  urls.forEach((entry, index) => {
    const label = `data.urls[${index}]`;
    if (typeof entry === 'string') return check(entry, label);
    check(entry.url, `${label}.url`);
    entry.steps?.forEach((step, stepIndex) => {
      if (step.action === 'navigate' && !step.url.startsWith('/'))
        check(step.url, `${label}.steps[${stepIndex}].url`);
    });
  });
}

module.exports = { validateUrls, loadUrls, resolveJourneyInputs, checkAllowedHosts };
