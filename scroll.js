// Scope: page interaction for authorized labs and consented PoCs.
const { setTimeout: sleep } = require('node:timers/promises');

// Runs in the page. Moves down one viewport and reports where the page now stands.
// document.scrollingElement also covers pages without a body, such as SVG or XML.
function scrollOneViewport() {
  const root = document.scrollingElement || document.documentElement;
  window.scrollBy(0, window.innerHeight);
  return {
    height: root.scrollHeight,
    atBottom: window.scrollY + window.innerHeight >= root.scrollHeight - 2
  };
}

/**
 * Scroll down one viewport at a time, pausing after each step so lazy content,
 * scroll-depth events and visibility observers have time to react. Stops once the
 * bottom is reached and the page height stays the same for one pause, or after maxSteps.
 * Each step is one page.evaluate call, so pauseMs of 0 still yields between steps.
 */
async function scrollPage(page, { pauseMs, maxSteps }, signal) {
  let previous;
  for (let step = 1; step <= maxSteps; step++) {
    signal?.throwIfAborted();
    const state = await page.evaluate(scrollOneViewport);
    // Done when the bottom held still across a full pause: no lazy content arrived.
    if (previous?.atBottom && state.atBottom && state.height === previous.height) {
      return { steps: step, reachedEnd: true };
    }
    previous = state;
    await sleep(pauseMs, undefined, { signal });
  }
  return { steps: maxSteps, reachedEnd: false };
}

module.exports = { scrollPage };
