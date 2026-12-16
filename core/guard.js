// Scope: generate browser traffic only for authorized labs and consented PoCs.
// The navigation guard: page navigations to a host outside allowedHosts are blocked, and
// page navigations carry the synthetic-traffic marker header and User-Agent suffix.
// Subresources such as fonts, the CDN, and analytics tags are never touched, so the page
// behaves as it does for a person and cross-origin requests need no CORS preflight.
const { parseHeader } = require('../config/schema');
const { ErrorCategory } = require('./outcomes');

/** A page navigation tried to leave allowedHosts; it was blocked before it was sent. */
class HostNotAllowedError extends Error {
  constructor(host) {
    super(`Navigation to ${host} was blocked: the host is not in allowedHosts`);
    this.name = 'HostNotAllowedError';
    this.category = ErrorCategory.HOST_NOT_ALLOWED;
  }
}

/** Whether the guard has anything to do for this configuration. */
function guardNeeded(config) {
  return (
    config.allowedHosts.length > 0 ||
    config.markerHeader !== null ||
    config.userAgentSuffix !== null
  );
}

/**
 * Install the guard on a fresh page, before its first navigation. Resolves to an object
 * whose `violation` is the first HostNotAllowedError, or null. Frames other than the
 * main frame, such as embedded videos, are subresources here.
 */
async function installGuard(page, config, { runId, userAgent = null } = {}) {
  const guard = { violation: null };
  if (!guardNeeded(config)) return guard;
  const marker =
    config.markerHeader === null
      ? null
      : (({ name, value }) => ({
          name: name.toLowerCase(),
          value: runId ? `${value}; run=${runId}` : value
        }))(parseHeader(config.markerHeader));
  const handle = request => {
    // Request handlers must never throw; a page closing mid-request rejects these calls.
    const settle = action => Promise.resolve(action()).catch(() => {});
    const frame = request.frame();
    const mainFrame = request.isNavigationRequest() && (!frame || frame === page.mainFrame());
    if (!mainFrame) return settle(() => request.continue());
    let host;
    try {
      host = new URL(request.url()).hostname;
    } catch {
      host = '';
    }
    if (config.allowedHosts.length > 0 && !config.allowedHosts.includes(host)) {
      guard.violation ??= new HostNotAllowedError(host || 'an invalid URL');
      return settle(() => request.abort('blockedbyclient'));
    }
    const headers = { ...request.headers() };
    if (marker) headers[marker.name] = marker.value;
    if (config.userAgentSuffix !== null) {
      const key = Object.keys(headers).find(name => name.toLowerCase() === 'user-agent');
      const base = (key && headers[key]) || userAgent || '';
      // Redirects can repeat the request with headers already marked.
      const marked = base.endsWith(config.userAgentSuffix)
        ? base
        : `${base} ${config.userAgentSuffix}`.trim();
      if (key) delete headers[key];
      headers['user-agent'] = marked;
    }
    return settle(() => request.continue({ headers }));
  };
  await page.setRequestInterception(true);
  page.on('request', handle);
  return guard;
}

module.exports = { HostNotAllowedError, guardNeeded, installGuard };
