# Traffic Bot

Generate browser traffic to a list of URLs for authorized labs and customer-consented
Proofs of Concept. Pages load sequentially, scroll, and dwell briefly to allow
analytics to run. Use only against targets you own or have permission to test.

## Quick start

Use Node.js 22.12.0 or newer:

```console
npm ci
npm start -- --validate
npm start
```

Puppeteer manages its matching Chrome by default. No machine-specific browser path
is required. If browser downloads were skipped during installation, provision it:

```console
npx --no-install puppeteer browsers install chrome
```

Default behavior: one pass, headless Chrome, certificate verification and browser
sandboxing enabled, and the existing stealth plugin enabled. The process runs in
the foreground and exits after completing the URL list. Stop it with Ctrl+C or
SIGTERM. Forever and `npm stop` are no longer used.

Edit `data.json`, or keep customer-specific URLs in the ignored `data.local.json`:

```json
{
  "urls": [
    "https://www.example.com/",
    "https://www.example.com/?test=1"
  ]
}
```

Entries must be absolute HTTP(S) URLs without embedded username/password
credentials. URLs and criteria are validated before Chrome starts. Logs and reports
redact URL query values, fragments, and embedded credentials. Requests still use
the original URL; redaction does not change the traffic sent.

## Configuration and precedence

Settings resolve in this order: **CLI > environment > JSON file > defaults**.
Unknown keys, incorrect types, invalid URLs, and out-of-range values are errors.
All supplied settings are checked, including overridden values. No coercion of
JSON strings such as `"false"` to booleans is performed.

The default files are `config.json` and `data.json` beside the tool, independently
of the working directory. Select different files explicitly:

```console
npm start -- --config config.local.json --urls-file data.local.json --validate
npm start -- --config config.local.json --urls-file data.local.json
```

Paths in a configuration file are relative to that file. CLI/environment paths
are relative to the working directory. `--config` overrides `TRAFFIC_BOT_CONFIG`.
JSON files must not contain comments or trailing commas. `config.local.json` and
`data.local.json` are ignored by Git.

A minimal configuration file can be `{}`. For example:

```json
{
  "iterations": 3,
  "intervalMs": 2000,
  "continueOnError": false,
  "logging": true,
  "debug": false,
  "waitTime": 500,
  "urlsFile": "data.local.json"
}
```

| JSON setting | Default | CLI option |
| --- | --- | --- |
| `iterations` | `1`; `0` repeats until stopped | `--iterations N` |
| `intervalMs` | `0` | `--interval-ms MS` |
| `continueOnError` | `false` | `--continue-on-error` |
| `shutdownTimeoutMs` | `5000` | `--shutdown-timeout-ms MS` |
| `waitTime` | `500` | `--wait-ms MS` |
| `logging` | `false` | `--logging` |
| `debug` | `false` | `--debug` |
| `headless` | `true` | `--headless` |
| `devtools` | `false` | `--devtools` |
| `stealth` | `true` | `--stealth` |
| `executablePath` | `null` (managed Chrome) | `--browser-path PATH` or `--browser-path managed` |
| `acceptInsecureCerts` | `false` | `--accept-insecure-certs` |
| `sandbox` | `true` | `--sandbox` |
| `launchTimeoutMs` | `30000` | `--launch-timeout-ms MS` |
| `navigationTimeoutMs` | `30000` | `--navigation-timeout-ms MS` |
| `slowMo` | `0` | `--slow-mo-ms MS` |
| `viewport` | `{"width":1280,"height":720}` | `--viewport 1280x720` or `--viewport native` |
| `browserArgs` | `[]` | Repeat `--browser-arg=--flag` |
| `urlsFile` | Bundled `data.json` | `--urls-file PATH` |
| `sessionMode` | `"shared"` | `--session-mode shared` or `--session-mode isolated` |
| `criteriaTimeoutMs` | `10000` | `--criteria-timeout-ms MS` |
| `reportFile` | `null` (no file) | `--report PATH` or `--report none` |
| `reportMaxVisits` | `1000` | `--report-max-visits N` |

Boolean CLI options support negation, such as `--no-stealth`, `--no-debug`, and
`--no-continue-on-error`. This lets the CLI override `true` in lower-precedence
sources. `--debug` is shorthand for a visible browser with DevTools; `--no-debug`
selects headless mode without DevTools. Explicit `headless`/`devtools` settings in
the same source override that shorthand. DevTools requires headless mode disabled.

Time values are integer milliseconds up to 2147483647. Launch, navigation, and
cleanup/criteria timeouts must be positive; other delays may be zero. `iterations` accepts
non-negative safe integers. Viewport dimensions must be integers from 1 to 16384;
JSON `null` selects the native browser window size.

## CLI and environment examples

```console
npm start -- --iterations 3 --interval-ms 2000
npm start -- --iterations 0 --interval-ms 10000 --continue-on-error
npm start -- --debug --slow-mo-ms 100 --no-stealth
npm start -- --navigation-timeout-ms 15000 --wait-ms 1000
npm start -- --help
```

Every setting also accepts an environment variable named `TRAFFIC_BOT_` followed
by its JSON key in upper snake case: `intervalMs` becomes
`TRAFFIC_BOT_INTERVAL_MS`, and `executablePath` becomes
`TRAFFIC_BOT_EXECUTABLE_PATH`. Booleans must be exactly `true` or `false`, numbers
must be decimal integers, `viewport` uses `WIDTHxHEIGHT` or `native`, and
`browserArgs` uses a JSON array. Unknown `TRAFFIC_BOT_*` variables are rejected.

Example for bash/zsh:

```bash
TRAFFIC_BOT_ITERATIONS=3 TRAFFIC_BOT_LOGGING=true npm start
```

The tool does not automatically load `.env` files. Export variables in your shell,
set them in your deployment environment, or use Node's `--env-file` support.
Native Puppeteer variables for browser download/cache configuration remain
available; use the `TRAFFIC_BOT_*` options for the tool's validated runtime settings.

`--validate` checks configuration, URL/criteria files, report paths, and any explicit executable path,
then exits without loading Puppeteer, launching Chrome, visiting URLs, or downloading
anything. It does not prove that the managed browser is installed or that targets
are reachable. `--help` works without reading configuration files.

## Installed browsers and platform portability

To use a system-installed Chromium, provide its actual executable path:

```bash
TRAFFIC_BOT_EXECUTABLE_PATH="$(command -v chromium)" npm start -- --validate
TRAFFIC_BOT_EXECUTABLE_PATH="$(command -v chromium)" npm start
```

On Windows or macOS, use `--browser-path` with the full executable path appropriate
to the machine. Custom browser paths must identify an existing executable file;
they are not command names looked up on `PATH`. Use `--browser-path managed` (or
`TRAFFIC_BOT_EXECUTABLE_PATH=managed`) to override a lower-precedence custom path
and restore managed Chrome. Browser/Puppeteer compatibility is
verified at launch, not by `--validate`.

A visible browser (`--debug` or `--no-headless`) requires a graphical session.
For platforms/architectures without a supported managed Chrome build, install a
compatible system browser and use the explicit path. See Puppeteer's
[installation requirements](https://pptr.dev/guides/system-requirements) and
[troubleshooting guide](https://pptr.dev/troubleshooting) for platform libraries
and sandbox setup.

For a lab with invalid TLS certificates, use `--accept-insecure-certs`. If a lab
runtime explicitly requires disabling Chrome's sandbox, use `--no-sandbox`.
Neither exception is enabled by default. Use these typed options rather than
passing the corresponding raw Chrome flags through `browserArgs`.

## Success criteria

Plain URL strings keep their navigation-only behavior. A resolved navigation is
recorded as `navigation_completed`, even if the server returned 404 or 500. It is
not evidence of an application-level success. Use a structured entry to assert the
outcome needed by the PoC:

```json
{
  "urls": [
    "https://www.example.com/",
    {
      "url": "https://www.example.com/protected",
      "expect": { "status": 403, "selector": "#challenge" }
    },
    {
      "url": "https://www.example.com/instrumented",
      "expect": {
        "status": 200,
        "selector": "#ready",
        "response": { "urlIncludes": "/collect", "status": 204 }
      }
    }
  ]
}
```

All criteria on an entry must pass. `status` checks the final main-navigation
response after redirects; an expected block status such as 403 is a valid success.
`selector` uses Puppeteer's selector syntax and must become visible.
`response.urlIncludes` matches a substring of a response URL from this page;
`response.status` is optional. Choose a specific substring to avoid matching an
unrelated response. This observes the response, not server-side processing of an
analytics event. No response headers or bodies are captured.

The response observer is attached before navigation, so early beacons are retained.
After navigation, scrolling, and the configured dwell time, dynamic criteria are
checked concurrently for up to `criteriaTimeoutMs`. This timeout is separate from
`navigationTimeoutMs`; it does not include navigation/scroll/dwell time. Malformed
selector syntax produces a criterion error at runtime; `--validate` checks the
configuration shape without loading a browser.

Visit outcomes are `navigation_completed`, `criteria_satisfied`, `criteria_failed`
(status mismatch), `criteria_timeout`, `error`, or `interrupted`. Per-criterion
outcomes are `passed`, `failed`, `timed_out`, `error`, or `interrupted`. When several criteria
fail, all completed checks remain in the report. Navigation and verified-criteria
counts are shown separately in the terminal.

## Session modes

`shared` is the default: all pages and passes use the browser's default context,
sharing cookies and local storage. This models a returning visitor or journey.
`isolated` creates a fresh browser context for each visit and closes it afterward,
including after errors. Cookies/cache/storage are separated between visits, even
when the same URL is repeated. Both modes reuse one browser process and support
the existing stealth option; isolation does not change the machine's network identity.

```console
npm start -- --session-mode isolated --iterations 3
```

## Structured reports

The runner always returns a versioned report in memory. To save it as JSON:

```console
mkdir reports
npm start -- --report reports/run.json
npm start -- --session-mode isolated --report reports/run.json --continue-on-error
```

`reportFile` uses the same path rules as other settings. Its parent directory must
already exist and be writable. It must not be the selected configuration file,
URL-list file, or browser executable. Existing report files are replaced. Use
`--report none` to disable a report path from a lower-precedence source. The
`reports/` directory is ignored by Git if you choose to create it for outputs.

Each report contains:

- `schemaVersion`, unique `runId`, UTC start/finish timestamps, duration, and run status.
- `runtime`: tool, Node and browser versions, operating system, and CPU architecture.
- `settings`: execution settings including session mode, stealth, timeouts, viewport,
  and TLS/sandbox exceptions. Raw browser arguments and customer file locations are omitted.
- `summary`: completed iterations, succeeded/failed visits, interruption state,
  total completed navigations, and visits satisfying explicit criteria.
- `visits`: iteration/index, redacted requested/final URLs, HTTP status, navigation
  and total duration, outcome, criteria results, and categorized errors.
- `errors`: fatal run/cleanup/report errors; `omittedVisits`: number of older visit
  details discarded by the retention limit.

The JSON file is checkpointed before browser launch and after every visit, then
finalized on completion, failure, or handled interruption. Each checkpoint is
written to a temporary file with owner-only permissions and renamed into place,
so readers see complete JSON. A hard kill or power loss can leave the last
checkpoint with `status: "running"`; it cannot contain a finalized interrupted visit.
A report-write failure stops execution and is reported as an error.

`reportMaxVisits` bounds memory and file size by retaining the latest visits
(default 1000). Aggregate counts still cover the entire run. Increase this limit
when a finite experiment needs every visit recorded; this is a bounded snapshot,
not an unlimited event archive.

Redaction removes all query values, URL fragments, and URL username/password
fields, including in browser errors and matching network-response URLs. Common
plain-text credential assignments and bearer tokens are also redacted. URL paths
and selector text remain useful diagnostic evidence and can contain sensitive
application-specific information; do not put secrets in those fields. Raw request
headers, bodies, cookies, browser arguments, and stacks are not written to reports.

For programmatic use, `await bot.run()` now returns the full report; counts are
under `report.summary`. Fail-fast errors still reject and expose partial evidence
as `error.report`. With `continueOnError`, visit failures return a report with
`status: "failed"`. The CLI preserves a nonzero exit status in either case.

## Repetition, errors, and shutdown

Each iteration visits every URL sequentially. Session state follows `sessionMode`.
`intervalMs` is a delay after a pass completes; no interval is added after the
last pass. It does not impose an HTTP request rate: one page may make many requests.

The default error policy stops at the first failed visit. `continueOnError: true`
reports failures and continues through remaining URLs and passes. Visits are not
automatically retried. Cleanup failures always stop the run.

The bot closes each page after a visit and the browser after the run. On interruption,
new visits stop, dwell/interval timers are cancelled, and browser close interrupts
active navigation. If interrupted during browser launch, cleanup runs once launch
settles, subject to `launchTimeoutMs`. Each close operation has a
`shutdownTimeoutMs` deadline. If browser close stalls or fails, the bot attempts to
kill only its own browser process and reports the cleanup error.

Exit codes are `0` for success, `1` for failures (including when continuing after
visit errors), `130` for Ctrl+C, and `143` for SIGTERM. Failures are printed even
when `logging` is false. Completed, interrupted, and failed runs print a summary
when a report has been initialized; an interrupted
pass is not counted as a completed iteration.

## Migrating older configuration

The previous `browserOptions.headless` / `browserOptions.debug` profiles are still
recognized and generate a migration notice. The effective `debug` setting selects
the profile. Flat settings override profile values; environment/CLI settings
override both. Both profiles are validated, including the inactive profile.

Move `executablePath`, `headless`, `devtools`, and `slowMo` to the top level;
rename `defaultViewport` to `viewport`, `timeout` to `launchTimeoutMs`, and `args`
to `browserArgs`. A boolean `ignoreHTTPSErrors` maps to `acceptInsecureCerts`.
The old string `"true"` is rejected; use a JSON boolean. The misspelled
`--ignore-certifcate-errors` flag is rejected with guidance to use
`acceptInsecureCerts`. Correct legacy certificate/sandbox flags are normalized to
the matching typed settings. Remove old platform-specific executable paths to use
managed Chrome, and remove sandbox/TLS exceptions when they are no longer needed.

## Checks and dependency security

```console
npm test
npm audit
```

Tests use fake browsers and temporary files and send no traffic to external targets.
They cover configuration, precedence, CLI options, criteria, session/context cleanup,
reporting/redaction, repetition, failure handling, and OS-signal handling.

For real Chrome checks against a localhost fixture (no external website traffic):

```console
npm run test:browser
```

This requires the matching managed Chrome to be installed. If you use an alternate
Puppeteer cache directory, set `PUPPETEER_CACHE_DIR` for both browser installation
and the test command. The integration suite verifies real cookies/local-storage
isolation, selector/response criteria, redirects, JSON reports, and CLI interruption.

Puppeteer 25 removes the vulnerable `extract-zip`, FTP proxy, and `js-yaml` chains.
Removing Forever eliminates its legacy watcher/configuration chains. The Glob 14
override fixes GHSA-c6wh-w8c3-cv3g; legacy Rimraf callers support existing literal
directories, including temporary browser profiles, but wildcard deletion through
their old callback API is unsupported. The ws override fixes
GHSA-37g9-w4hg-h9qr (unbounded automatic pong responses).
