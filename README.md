# Traffic Bot

A small bot to generate artificial traffic to a set of predefined URLs

:warning: **Disclaimer**: Use of this bot is neither legal nor illegal. Be sure to check the laws in your country first. You are responsible for you own actions and should never blame maintainers/contributors.

## How-to

You need Node.js 22.12.0 or newer (required by Puppeteer 25). You can install it [here](https://nodejs.org/en/download/).
It's also recommended to install a standalone version of Chromium (See Puppeteer on Linux)

Open the console and type

```console
cd [directory of the project, e.g /usr/app/ or C://app]
```

Then install the node modules with the command

```console
npm ci
```

on the project folder. You need to edit the URL list in the data.json file in the root directory.

```javascript
{
    "urls": [
        "https://www.example.com/",
        "https://www.example.com/?test=1",
        "https://www.example.com/?user=jdoe&password=abc123"
    ]
}
```
and adapt these settings according to your needs in the config.json file:

```json
"logging": true,      # Enable logging output 
"debug": false,       # Enable debug mode to run in non headlesss mode
"waitTime": 500,    # Wait milliseconds after page loaded event
"stealth": true      # Run stealth mode plugin to mask bots
```

Finally run `npm start`. It runs in the foreground, visits the URL list once, and exits.
Use Ctrl+C to stop; `SIGTERM` is also supported. Forever and `npm stop` are no longer used.

## Repetition and failure handling

Each iteration visits every URL sequentially. One browser is shared across all
iterations, so cookies and session state persist until the run ends. Configure
these settings at the top level of `config.json`:

```json
{
  "iterations": 1,
  "intervalMs": 0,
  "continueOnError": false,
  "shutdownTimeoutMs": 5000
}
```

- `iterations`: number of complete passes. `1` is the default; `0` repeats until stopped.
- `intervalMs`: delay between passes, measured after the previous pass finishes.
  There is no delay after the final pass. This does not impose an HTTP request rate.
- `continueOnError`: by default, a failed visit stops the run. Set this to `true`
  to report the failure and continue with the remaining URLs and passes. Failed
  visits are not retried automatically. Cleanup failures always stop the run.
- `shutdownTimeoutMs`: deadline for each page/browser close operation. If browser
  close exceeds the deadline, the bot attempts to kill its own browser process
  and reports a cleanup error. The default is 5000 ms.

Command-line options override the corresponding repetition settings:

```console
npm start -- --iterations 3 --interval-ms 2000
npm start -- --iterations 0 --interval-ms 10000 --continue-on-error
npm start -- --help
```

The bot closes each page after a visit and the browser after the run. On interruption,
new visits stop, dwell/interval timers are cancelled, and browser close interrupts
active navigation. If interrupted during browser launch, cleanup runs once launch
settles (subject to Puppeteer's launch timeout).

Exit codes are `0` for success, `1` for failures (including when continuing after
visit errors), `130` for Ctrl+C, and `143` for `SIGTERM`. Failures are printed even
when `logging` is `false`; the CLI always prints a summary for a completed or
interrupted run. An interrupted pass is not counted as a completed iteration.

Run `npm test` for local lifecycle, repetition, cleanup, and CLI checks. These tests
use fake browsers and do not send traffic to external targets.

## Dependency security

Run `npm audit` to check the locked dependencies against current security advisories.
Puppeteer 25 removes the vulnerable `extract-zip`, FTP proxy, and `js-yaml` dependency chains.
Removing Forever eliminates its legacy watcher and configuration dependency chains.
The Glob 14 override fixes GHSA-c6wh-w8c3-cv3g. Legacy Rimraf callers still
support existing literal directories (including temporary browser profiles), but
wildcard deletion through their old callback API is no longer supported.
The ws 8.23.2 override fixes GHSA-37g9-w4hg-h9qr (unbounded automatic pong responses).

## Known errors

### Puppeteer on Linux

If you are working with the bot on ARM architecture you possibly won't be able to work with the chromium build provided by puppeteer itself. To solve it you will need to install Chromium from an external source. You can do it with the default package manager on your Linux flavour. By default, on Ubuntu/Debin you can do it like this:

```
sudo apt install chromium-browser
```

Once you have Chromium installed you will need to tell the bot where is it. You can check out the path of the installation with this command (on Ubuntu/Debian):

```
which chromium-browser
```

Once you've got Chromium's path (by default it's /usr/bin/chromium-browser), you need to add it in the headless section behind browserOptions in `config.json`. It looks like this:

```json
{
  "browserOptions": {
    "headless": {
      "headless": true,
      "defaultViewport": null,
      "executablePath": "/usr/bin/chromium-browser"
    },
    "debug": {
      "headless": false,
      "args": ["--start-maximized"],
      "defaultViewport": null
    }
  }
}
```

The bot should now work properly.
