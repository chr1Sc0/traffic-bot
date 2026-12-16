// Scope: page navigation for authorized labs and consented PoCs.
// The load event is the hard condition. Pages with polling or streaming may never go idle,
// so network idle is only a bounded soft wait that never fails a visit.

/** Resolves true once at most 2 connections stay open for 500 ms, false at the deadline. */
async function waitForNetworkIdle(page, timeoutMs, signal) {
  if (timeoutMs === 0) return null;
  try {
    await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout: timeoutMs, signal });
    return true;
  } catch (error) {
    if (signal?.aborted || error?.name !== 'TimeoutError') throw error;
    return false;
  }
}

/** Options for page.goto and page.waitForNavigation: wait for load, within the deadline. */
function loadOptions(timeoutMs, signal) {
  return { waitUntil: 'load', timeout: timeoutMs, ...(signal ? { signal } : {}) };
}

module.exports = { waitForNetworkIdle, loadOptions };
