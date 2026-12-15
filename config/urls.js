// Scope: URL lists for authorized lab traffic and customer-consented PoCs.
// The URL-list schema: HTTP(S) targets and their optional success criteria (expect).
const { object, deepFreeze } = require('./schema');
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

/** Validate a URL list; the result is a frozen copy. */
function validateUrls(urls) {
  if (!Array.isArray(urls) || urls.length === 0)
    throw new Error('data.urls must be a non-empty array of HTTP(S) URLs or visit objects');
  const list = Array.from(urls, (entry, index) => {
    const label = `data.urls[${index}]`;
    if (typeof entry === 'string') return validateHttpUrl(entry, label);
    object(entry, label);
    if (Object.keys(entry).some(key => !['url', 'expect'].includes(key)))
      throw new Error(`${label}: unknown visit setting`);
    return {
      url: validateHttpUrl(entry.url, `${label}.url`),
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

module.exports = { validateUrls, loadUrls };
