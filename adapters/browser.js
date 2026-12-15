// Scope: generate browser traffic only for authorized labs and consented PoCs.
// The only module that loads Puppeteer. The runner calls launch(launchOptions(config),
// stealth); tests inject a fake launch with the same shape.
const { combineErrors } = require('../core/errors');

/** Map a resolved configuration to Puppeteer launch options. */
function launchOptions(config) {
  return {
    headless: config.headless,
    devtools: config.devtools,
    acceptInsecureCerts: config.acceptInsecureCerts,
    timeout: config.launchTimeoutMs,
    slowMo: config.slowMo,
    // A copy: the configuration is frozen and Puppeteer owns its options.
    defaultViewport: structuredClone(config.viewport),
    ...(config.executablePath === null ? {} : { executablePath: config.executablePath }),
    args: [
      ...(config.sandbox ? [] : ['--no-sandbox', '--disable-setuid-sandbox']),
      ...config.browserArgs
    ],
    handleSIGINT: false,
    handleSIGTERM: false
  };
}

/** Launch Chrome with options from launchOptions(), adding the stealth plugin if asked. */
async function launchBrowser(options, stealth) {
  // Loaded on first launch, so --validate never loads Puppeteer. Each run gets its own
  // plugin registry, so repeated runs do not accumulate plugins.
  const { addExtra } = require('puppeteer-extra');
  const puppeteer = addExtra(require('puppeteer'));
  if (stealth) puppeteer.use(require('puppeteer-extra-plugin-stealth')());
  return puppeteer.launch(options);
}

/** Close a page, context, or browser within timeoutMs; kill the browser if that fails. */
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

module.exports = { launchOptions, launchBrowser, closeResource };
