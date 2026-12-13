// Scope: generate browser traffic only for authorized labs and consented PoCs.
const { setTimeout: sleep } = require('node:timers/promises');
const { resolveConfig, validateUrls, loadUrls, browserOptions } = require('./configuration');

async function launchBrowser(options, stealth) {
  // Each run gets its own plugin registry, so repeated runs do not accumulate plugins.
  const { addExtra } = require('puppeteer-extra');
  const puppeteer = addExtra(require('puppeteer'));
  if (stealth) puppeteer.use(require('puppeteer-extra-plugin-stealth')());
  return puppeteer.launch(options);
}

function combineErrors(primary, cleanup) {
  return primary
    ? new AggregateError([primary, cleanup], `${primary.message}; cleanup failed: ${cleanup.message}`)
    : cleanup;
}

class CleanupError extends Error {
  constructor(cause) {
    super(cause.message, { cause });
    this.name = 'CleanupError';
  }
}

async function closeResource(resource, label, timeoutMs) {
  let timer;
  try {
    await Promise.race([
      resource.close(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} cleanup exceeded ${timeoutMs} ms`));
        }, timeoutMs);
      })
    ]);
  } catch (error) {
    // Kill only this run's browser if close stalls or fails; pages have no process.
    try {
      resource.process?.()?.kill('SIGKILL');
    } catch (killError) {
      throw combineErrors(error, killError);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = class Bot {
  constructor({ config = require('./config.json'), urls,
    launch = launchBrowser, logger = console } = {}) {
    this.config = config;
    this.urls = urls;
    this.launch = launch;
    this.logger = logger;
  }

  async visit(browser, url, signal) {
    let page;
    let failure;
    try {
      signal?.throwIfAborted();
      page = await browser.newPage();
      signal?.throwIfAborted();
      if (this.config.logging) this.logger.log(`Opening URL ${url}`);
      await page.goto(url, {
        waitUntil: ['load', 'networkidle2'], timeout: this.config.navigationTimeoutMs
      });

      // Preserve the existing scroll behavior used to trigger page analytics.
      let previousHeight = -1;
      for (let count = 0; count < 100; count++) {
        signal?.throwIfAborted();
        await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
        const height = await page.evaluate('document.body.scrollHeight');
        if (height === previousHeight) break;
        previousHeight = height;
      }
      await sleep(this.config.waitTime ?? 500, undefined, { signal });
    } catch (error) {
      failure = error;
    } finally {
      if (page) {
        try {
          await closeResource(page, 'Page', this.config.shutdownTimeoutMs ?? 5000);
        } catch (error) {
          // Closing the browser on interruption can already have closed this page.
          if (!signal?.aborted) failure = new CleanupError(combineErrors(failure, error));
        }
      }
    }
    if (failure) throw failure;
  }

  async run({ signal } = {}) {
    this.config = resolveConfig({ file: this.config });
    this.urls = this.urls === undefined ? loadUrls(this.config.urlsFile) : validateUrls(this.urls);
    const { iterations, intervalMs, continueOnError, shutdownTimeoutMs } = this.config;

    const summary = { iterations: 0, succeeded: 0, failed: 0, interrupted: false };
    if (signal?.aborted) return { ...summary, interrupted: true };
    let browser;
    let closing;
    let failure;
    const close = () => closing ??= closeResource(browser, 'Browser', shutdownTimeoutMs);
    const interrupt = () => {
      // Observe rejection here; the finally block awaits and reports cleanup errors.
      void close().catch(() => {});
    };
    try {
      if (this.config.logging) this.logger.log('Puppeteer starting');
      browser = await this.launch(browserOptions(this.config), this.config.stealth);
      signal?.addEventListener('abort', interrupt, { once: true });
      signal?.throwIfAborted();
      for (let iteration = 0; iterations === 0 || iteration < iterations; iteration++) {
        for (const url of this.urls) {
          signal?.throwIfAborted();
          try {
            await this.visit(browser, url, signal);
            signal?.throwIfAborted();
            summary.succeeded++;
          } catch (cause) {
            if (signal?.aborted) throw cause;
            summary.failed++;
            const error = new Error(`Visit failed for ${url}: ${cause.message}`, { cause });
            // A leaked page is a lifecycle failure, not a recoverable visit failure.
            if (!continueOnError || cause instanceof CleanupError) throw error;
            this.logger.error(error.message);
          }
        }
        summary.iterations++;
        if (iterations === 0 || iteration + 1 < iterations) {
          await sleep(intervalMs, undefined, { signal });
        }
      }
    } catch (error) {
      if (!signal?.aborted) failure = error;
    } finally {
      signal?.removeEventListener('abort', interrupt);
      if (browser) {
        try {
          await close();
        } catch (error) {
          failure = combineErrors(failure, error);
        }
      }
    }
    if (failure) throw failure;
    return { ...summary, interrupted: Boolean(signal?.aborted) };
  }
};
