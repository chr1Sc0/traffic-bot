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
credentials. URLs are validated before Chrome starts. Verbose visit/error logs
include URLs, so keep secrets out of query strings as well.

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

Boolean CLI options support negation, such as `--no-stealth`, `--no-debug`, and
`--no-continue-on-error`. This lets the CLI override `true` in lower-precedence
sources. `--debug` is shorthand for a visible browser with DevTools; `--no-debug`
selects headless mode without DevTools. Explicit `headless`/`devtools` settings in
the same source override that shorthand. DevTools requires headless mode disabled.

Time values are integer milliseconds up to 2147483647. Launch, navigation, and
cleanup timeouts must be positive; other delays may be zero. `iterations` accepts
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

`--validate` checks configuration, URL files, and any explicit executable path,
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

## Repetition, errors, and shutdown

Each iteration visits every URL sequentially. One browser is shared across all
iterations, so cookies and session state persist until the run ends.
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
when `logging` is false. A completed/interrupted run prints a summary; an interrupted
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
They cover configuration, precedence, CLI options, repetition, failure handling,
resource cleanup, and OS-signal handling.

Puppeteer 25 removes the vulnerable `extract-zip`, FTP proxy, and `js-yaml` chains.
Removing Forever eliminates its legacy watcher/configuration chains. The Glob 14
override fixes GHSA-c6wh-w8c3-cv3g; legacy Rimraf callers support existing literal
directories, including temporary browser profiles, but wildcard deletion through
their old callback API is unsupported. The ws override fixes
GHSA-37g9-w4hg-h9qr (unbounded automatic pong responses).
