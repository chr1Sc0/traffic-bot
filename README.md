# Traffic Bot

Generate browser traffic to a list of URLs for authorized labs and customer-consented
Proofs of Concept. Pages load sequentially, scroll, and dwell briefly to allow
analytics to run. Use only against targets you own or have permission to test.

## Quick start

Use Node.js 22.12.0 or newer. `.node-version` pins Node 24.24.0 for development
and CI, matching the container runtime:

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
of the working directory. The bundled `config.json` is an empty object, so every
setting takes the default from the table below. Add only the keys you want to change.
Select different files explicitly:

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
| `visitIntervalMs` | `0` | `--visit-interval-ms MS` |
| `maxVisitsPerHour` | `0` (no cap) | `--max-visits-per-hour N` |
| `allowedHosts` | `[]` (any host) | `--allowed-host HOST`, repeated |
| `markerHeader` | `null` | `--marker-header "Name: value"` |
| `userAgentSuffix` | `null` | `--user-agent-suffix TEXT` |
| `startAt` | `null` (start now) | `--start-at TIMESTAMP` or `--start-at now` |
| `durationMs` | `0` (no duration limit) | `--duration-ms MS` |
| `stepTimeoutMs` | `10000` | `--step-timeout-ms MS` |
| `continueOnError` | `false` | `--continue-on-error` |
| `shutdownTimeoutMs` | `5000` | `--shutdown-timeout-ms MS` |
| `waitTime` | `500` | `--wait-ms MS` |
| `scrollPauseMs` | `250` | `--scroll-pause-ms MS` |
| `scrollMaxSteps` | `100` | `--scroll-max-steps N` |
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
| `networkIdleTimeoutMs` | `5000` | `--network-idle-timeout-ms MS` |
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

### Stealth plugin

`stealth` is on by default and stays on by default. The plugin hides common signs
of an automated browser, so analytics tools record the visits as they would record
a real visitor. That is the purpose of this tool in a lab or a consented PoC. Note
that `puppeteer-extra` and `puppeteer-extra-plugin-stealth` have had no release
since 2023. Both are pinned to exact versions and checked by the real Chrome tests
in CI. Run with `--no-stealth` to see whether a problem comes from the plugin.

Time values are integer milliseconds up to 2147483647. Launch, navigation, and
cleanup/criteria/step timeouts must be positive; other delays may be zero. `iterations` accepts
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

Visit outcomes are `navigation_completed`, `journey_completed`, `criteria_satisfied`,
`criteria_failed` (status mismatch), `criteria_timeout`, `step_timeout`,
`duration_limit`, `error`, or `interrupted`. Per-criterion outcomes are `passed`,
`failed`, `timed_out`, `error`, `interrupted`, or `stopped` (duration limit). When several criteria
fail, all completed checks remain in the report. Navigation and verified-criteria
counts are shown separately in the terminal.

## Navigation

A navigation succeeds when the page fires its `load` event within
`navigationTimeoutMs`. The bot then waits up to `networkIdleTimeoutMs` for the
network to go quiet, meaning at most 2 open connections for 500 ms. This wait never
fails a visit. Pages with polling, streaming or long-lived connections may never go
idle, so each visit records `networkIdle`: `true` when the network went quiet,
`false` when the soft wait timed out, and `null` when `networkIdleTimeoutMs` is `0`
and the wait was skipped.

## Scrolling

After navigation, the bot scrolls down one viewport at a time. It pauses for
`scrollPauseMs` after each step, so lazy-loaded content, scroll-depth analytics
and visibility observers have time to react. Scrolling ends when the bottom of the
page stays in place for one full pause, which means no new content arrived. Then
the `waitTime` dwell starts.

`scrollMaxSteps` bounds the scroll for pages that grow without end, such as an
infinite feed. Each visit records `scroll.steps` and `scroll.reachedEnd` in the
report; `reachedEnd: false` means the step limit stopped the scroll. A pause of
`0` scrolls as fast as the browser responds, which can miss lazy content. Raise the
pause for slow pages. The worst-case scroll time per visit is roughly
`scrollMaxSteps` times `scrollPauseMs`.

## Multi-step journeys

An entry can add a `name` and a non-empty `steps` array. The initial `url` opens
first. The steps then run in order in the same page and browser context. `expect`
checks the result after all steps and the configured `waitTime` dwell. A journey
with steps replaces the automatic scroll; add a `scroll` step when you need one.
Plain strings and entries without steps keep the normal scroll and dwell.

```json
{
  "urls": [
    {
      "name": "Accept consent and browse",
      "url": "https://www.example.com/",
      "steps": [
        { "action": "wait", "ms": 1000 },
        { "action": "click", "selector": "#accept-cookies", "timeoutMs": 10000 },
        { "action": "scroll", "delayMs": 400 },
        { "action": "navigate", "url": "/products" },
        { "action": "fill", "selector": "#search", "value": { "env": "LAB_SEARCH_TERM" } },
        { "action": "click", "selector": "button[type=submit]", "waitForNavigation": true },
        { "action": "wait", "selector": "#results" }
      ],
      "expect": { "status": 200, "selector": "#results" }
    }
  ]
}
```

| Action | Required fields | Behavior |
| --- | --- | --- |
| `navigate` | `url` | Open an absolute HTTP(S) URL, or a root-relative path resolved against the current page. Waits for `load`, then the soft network-idle wait. |
| `fill` | `selector`, `value` | Replace a field's contents with a Puppeteer locator. A value is a string or an environment reference such as `{ "env": "LAB_PASSWORD" }`. |
| `click` | `selector` | Click with a locator. Set `waitForNavigation: true` for a click that loads a new page. |
| `wait` | Exactly one of `selector` or `ms` | Wait for a visible element, or pause for a fixed time. |
| `scroll` | None | Stepped scroll, as described in "Scrolling". Optional `maxScrolls` (default `scrollMaxSteps`) and `delayMs` (default `scrollPauseMs`). |

The navigation wait is armed before the click, so a fast form submission is not
missed. For an in-page update without a new document, leave out `waitForNavigation`
and follow the click with a selector wait. Locator actions wait for a usable
element. Steps that navigate get `navigationTimeoutMs` plus `networkIdleTimeoutMs`;
a scroll gets `stepTimeoutMs` plus its planned pauses (`maxScrolls` × `delayMs`);
other steps get `stepTimeoutMs`. A positive `timeoutMs` on a step overrides that
deadline. A fixed wait uses its `ms` and does not accept `timeoutMs`. Every step can
still be cancelled by a signal or by the duration limit.

The first failed step stops that journey and closes its page or context. With
`continueOnError`, the next entry can run; a cleanup failure still stops the run.
Reports keep the completed steps and the step that failed or stopped. Steps that
never started are absent. A journey can hold up to 1000 steps. `maxScrolls` is a
positive integer up to 10000.

The final HTTP status criterion uses the last awaited HTTP navigation, including a
form submission that redirects. A same-document navigation does not replace it.
Response criteria observe the whole journey, from before the first navigation.
`summary.navigationCompleted` counts every awaited navigation, including those
inside journeys.

Set referenced variables in your shell or deployment before you run or validate.
A missing variable fails before the browser starts. Values are read once per run.
`LAB_*` names keep inputs apart from the strict `TRAFFIC_BOT_*` configuration
namespace. No `.env` file is loaded. With Compose, forward only the variables you
need:

```console
docker compose run --rm -e LAB_PASSWORD traffic-bot --urls-file /config/data.json
```

Filled values are never stored in step records. Known filled values are also masked
in error text, requested and final URLs, criteria observations and log lines.
Selectors and inputs are left out of step records; `index` and `action` identify the
step in your file. The usual URL and credential redaction still applies. Use
environment references for secrets, not values in a JSON file or on the command line.

## Guardrails

Three settings keep unattended runs on their intended targets and make the traffic
easy to recognize in your own tools. All three are off by default.

`allowedHosts` lists the exact host names that page navigations may reach, such as
`["christianscotti.com", "www.christianscotti.com"]`. Each host is listed on its
own; there are no wildcards. The check runs twice. First, validation refuses a URL
list whose URLs or absolute journey `navigate` steps name another host, before
Chrome starts. Second, during a visit, a top-level navigation or redirect to another
host is blocked before its request is sent. The visit then fails with the error
category `host_not_allowed`. Only page navigations in the main frame are checked.
Fonts, CDN files, analytics tags and embedded frames load normally.

`markerHeader` adds a header such as `X-Synthetic-Traffic: traffic-bot; region=eu`
to every page navigation, with `; run=<runId>` appended so a log line leads back to
its report. `userAgentSuffix` appends text such as
`TrafficBot/2.2 (+https://example.com/bot)` to the `User-Agent` header of those same
requests. Both reach your CDN and server logs. Neither touches subresource requests,
so cross-origin analytics calls need no CORS preflight. The JavaScript
`navigator.userAgent` is unchanged, so the page behaves as it does for a person.

`maxVisitsPerHour` caps how many visits start in any 60 minutes. The time from one
visit start to the next is random, between half and one and a half times
`3600000 / maxVisitsPerHour` ms, so the average rate is the cap when visits are
shorter than the gap. Random gaps avoid a regular pattern in analytics. A sliding
window then makes sure no 60 minutes hold more starts than the cap. `visitIntervalMs`
still acts as a minimum gap. The cap is at most 3600.

```console
npm start -- --session-mode isolated --iterations 0 --max-visits-per-hour 30 \
  --allowed-host christianscotti.com --allowed-host www.christianscotti.com \
  --marker-header "X-Synthetic-Traffic: traffic-bot" --user-agent-suffix "TrafficBot/2.2"
```

The guard uses Puppeteer request interception, but only when one of
`allowedHosts`, `markerHeader` or `userAgentSuffix` is set. Request interception turns
off Chrome's HTTP cache for that page, which matters little in `isolated` mode.

## Session modes

`shared` is the default: all pages and passes use the browser's default context,
sharing cookies and local storage. This models a returning visitor or journey.
`isolated` creates a fresh browser context for each visit or journey and closes it afterward,
including after errors. Cookies/cache/storage are separated between visits, even
when the same URL is repeated. The steps of one journey always share a context, so
a login carries across its pages. Both modes reuse one browser process and support
the existing stealth option; isolation does not change the machine's network identity.

In visible mode, Chrome shows isolated contexts in separate windows. The runner
closes its unused `about:blank` startup tab once the first visit page opens, and
brings each visit page to the front.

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
- `visits`: iteration/index, optional journey `name`, redacted requested/final URLs,
  HTTP status, awaited navigation count and duration, total duration, whether the
  network went idle, scroll steps and whether the page end was reached, outcome,
  per-step timings and outcomes (`steps`, journeys only), criteria results, and
  categorized errors.
- `schedule`: planned start, actual active start, duration deadline, and stop
  reason (`iterations_completed`, `duration_elapsed`, `signal`, or `error`).
  `summary.durationReached` tells a planned duration stop apart from an interruption.
- `errors`: fatal run/cleanup/report errors; `omittedVisits`: number of older visit
  details discarded by the retention limit.

The current `schemaVersion` is 3. Schema 3 adds the `schedule` block,
`summary.durationReached`, `settings.visitIntervalMs`, `startAt`, `durationMs` and
`stepTimeoutMs`, and the visit fields `name`, `navigationCount` and `steps`. It also
adds the journey outcomes and the `journey_step_error`, `journey_step_timeout`,
`duration_limit` and `schedule_error` error categories. Version 2.2.0 adds, within
schema 3, the settings `maxVisitsPerHour`, `allowedHosts`, `markerHeader` and
`userAgentSuffix` and the error category `host_not_allowed`. Schema 2 renamed the `criteria_mismatch` error
category to `criteria_failed`, matching the visit outcome of the same name. The
criteria error categories are `criteria_failed`, `criteria_timeout`, and `criteria_error`.

The JSON file is checkpointed before waiting for a scheduled start, before browser
launch, and after every complete or stopped visit, then
finalized on completion, failure, or handled interruption. Each checkpoint is
written to a temporary file with owner-only permissions and renamed into place,
so readers see complete JSON. A hard kill or power loss can leave the last
checkpoint with `status: "running"`; it cannot contain a finalized interrupted visit.
A report-write failure stops execution and is reported as an error.

`reportMaxVisits` bounds memory and file size by retaining the latest visits
(default 1000). Aggregate counts still cover the entire run. Increase this limit
when a finite experiment needs every visit recorded; this is a bounded snapshot,
not an unlimited event archive. Journey steps stay in memory until their journey
ends; they are not checkpointed one by one.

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

A second Ctrl+C or SIGTERM during shutdown exits at once with the same exit code,
without waiting for cleanup. The bot's Chrome is still killed when Node exits, but
the report keeps its last checkpoint and is not finalized.

Exit codes are `0` for success, `1` for failures (including when continuing after
visit errors), `130` for Ctrl+C, and `143` for SIGTERM. Failures are printed even
when `logging` is false. Completed, interrupted, and failed runs print a summary
when a report has been initialized; an interrupted
pass is not counted as a completed iteration.

## Traffic scheduling

Scheduling runs inside the CLI or container process. Keep that process running
while it waits; settings and environment inputs are read at startup.

```console
npm start -- --iterations 3 --visit-interval-ms 1000 --interval-ms 5000
npm start -- --iterations 0 --duration-ms 60000 --visit-interval-ms 2000
npm start -- --start-at 2027-01-15T09:00:00+01:00 --duration-ms 60000
```

`visitIntervalMs` adds a gap after one visit or journey ends and before the next
starts, also across pass boundaries. `intervalMs` stays an extra gap between passes,
so both delays add up at a pass boundary. Neither adds a trailing delay once the
iteration count is complete. Visits never run in parallel; these settings pace
visits, they do not set an HTTP request rate.

`startAt` takes a complete ISO timestamp with seconds and an explicit `Z` or numeric
offset. It is stored in UTC. Invalid dates and local times without an offset are
rejected. A start time in the past starts at once. `--start-at now` clears a
scheduled start from a lower-precedence source. Long waits are split so Node timers
do not overflow. No browser runs while waiting, and an interruption writes an
interrupted report without sending traffic.

`durationMs: 0` disables the limit. A positive duration starts after the scheduled
wait and covers browser launch, visits, dwell and pacing delays. The first bound
reached, iteration count or duration, ends the work. When the duration ends, the
active visit is cancelled and Chrome stops. This is a planned stop: a run with no
other errors exits 0 with `status: "completed"`, `schedule.stopReason:
"duration_elapsed"` and `summary.durationReached: true`. The partial visit has
`outcome: "duration_limit"`, and an active step or criterion is `stopped`. That visit
counts neither as a success nor as a failure. Earlier failures still fail the run.
A signal stays distinct and keeps exit code 130 or 143.

The duration is a cancellation deadline, not a hard kill. Browser launch may need to
settle, and bounded cleanup and the final report write can finish afterward. Report
timestamps cover the whole process run, including the scheduled wait and cleanup;
`schedule.activeStartedAt` marks when the duration budget began.

## Configuration removed in 2.0.0

The legacy `browserOptions.headless` / `browserOptions.debug` profiles were removed
in 2.0.0. A configuration file that still contains `browserOptions` fails
validation. Move `executablePath`, `headless`, `devtools`, and `slowMo` to the top
level; rename `defaultViewport` to `viewport`, `timeout` to `launchTimeoutMs`,
`args` to `browserArgs`, and `ignoreHTTPSErrors` to `acceptInsecureCerts` (a JSON
boolean). Use `sandbox: false` and `acceptInsecureCerts: true` instead of the
sandbox and certificate Chrome flags, which `browserArgs` rejects. Use `debug`,
or the `headless`/`devtools` settings, to choose a visible browser.

## Container deployment

Use Docker with BuildKit and Compose v2. Build the image on Linux amd64 or arm64,
including Docker Desktop on Apple Silicon:

```console
docker build --target runtime -t traffic-bot:local .
docker run --rm --network none traffic-bot:local
```

The second command validates fixed placeholder configuration and exits without
launching Chrome or making requests. Actual experiments need mounted configuration
and URL files. The image does not include your workspace's `config.json`,
`data.json`, customer files, browser cache, or reports. `.dockerignore` uses an
allowlist; the only bundled URL is `https://example.invalid/`.

The Dockerfile pins the Node/Debian base by its multi-platform digest, installs
locked packages with `npm ci --omit=dev --ignore-scripts`, and explicitly downloads
Puppeteer's matching Chrome during the build. Chrome's dependency manifest installs
the required Debian libraries. Runtime browser downloads are unnecessary. Debian
package updates are resolved at build time; this is not a bit-for-bit OS snapshot.

The runtime runs as UID/GID `1000:1000`. Tini manages subprocess reaping and forwards
signals to Node, which closes Chrome and finalizes reports. Temporary browser
profiles and XDG configuration/cache files use `/tmp`; application files and the
managed browser can remain on a read-only filesystem. No inbound ports are needed.

### Compose

From the repository directory, create the output directory and build:

```console
mkdir reports
docker compose build
docker compose run --rm traffic-bot --validate
```

For an engagement, select your ignored local files (bash/zsh example):

```bash
CONFIG_FILE=./config.local.json URLS_FILE=./data.local.json \
LOCAL_UID="$(id -u)" LOCAL_GID="$(id -g)" \
docker compose run --rm traffic-bot --session-mode isolated --iterations 3
```

The input files must already exist. `CONFIG_FILE` and `URLS_FILE` default to the
repository's example files; `REPORTS_DIR` defaults to `./reports`. Bind mounts are
read-only for inputs and writable for reports. Compose passes their container
paths through the tool's environment settings, so additional CLI options retain
those mounted inputs. Relative paths in a mounted JSON file resolve inside
`/config`; mount any additional files it references explicitly.

On Linux, set `LOCAL_UID`/`LOCAL_GID` to the host account that owns the report
directory, as above, or make it writable by UID/GID 1000. These values configure
the container user; they are not tool settings. Docker Desktop handles shared
filesystem permissions differently, so use the defaults or your local IDs as
appropriate. Compose never changes host ownership or permissions automatically.

Compose enables Chrome's sandbox, requests `SYS_ADMIN`, uses a read-only root
filesystem, allocates a 1 GiB temporary filesystem and shared memory, and gives
shutdown 45 seconds. The image defaults to headless mode and does not include a
graphical desktop.

### Plain Docker

The equivalent explicit mounts are:

```bash
docker run --rm --name traffic-bot-lab --stop-timeout 45 \
  --user "$(id -u):$(id -g)" \
  --cap-add SYS_ADMIN --shm-size=1g \
  --read-only --tmpfs /tmp:rw,size=1g \
  --mount "type=bind,source=$(pwd)/config.local.json,target=/config/config.json,readonly" \
  --mount "type=bind,source=$(pwd)/data.local.json,target=/config/data.json,readonly" \
  --mount "type=bind,source=$(pwd)/reports,target=/reports" \
  traffic-bot:local \
  --config /config/config.json --urls-file /config/data.json --report /reports/run.json
```

Chrome sandboxing remains enabled. `SYS_ADMIN` permits the sandbox's namespace
operations under Docker's default isolation policy; it is a broad capability.
This runtime requirement follows [Puppeteer's Docker guidance](https://pptr.dev/guides/docker).
If your platform disallows it, establish a compatible sandbox policy before using
this recipe. Validation and help commands do not launch Chrome and need no added
capability. Tini is already inside the image, so `docker run --init` is optional.

Use Ctrl+C for a foreground run, or `docker stop --time 45 traffic-bot-lab` from
another terminal. For a service started with `docker compose up`, use
`docker compose stop --timeout 45 traffic-bot`. Allow the stop timeout to cover
`launchTimeoutMs` plus `shutdownTimeoutMs` and time for the final report write;
a stop during launch must wait for launch to settle. The 45-second default covers
the bundled 30-second launch and 5-second cleanup deadlines with a margin. Exit status 143
indicates handled SIGTERM. Compose has no automatic restart policy; choose the
iteration controls explicitly for repeated runs.

A target at `localhost` refers to the container itself. Use a reachable hostname
on your Docker network, or Docker Desktop's `host.docker.internal` for a host
fixture where supported. The image supports `linux/amd64` and `linux/arm64`;
other architectures fail the build early. Native builds/tests are preferred over
emulating Chrome across architectures.

## Continuous integration

`.github/workflows/ci.yml` runs on pull requests, pushes to `main`, and manual
workflow dispatch. It uses read-only repository permissions and SHA-pinned actions.
It builds and tests locally within the runner; it does not publish an image or
deploy anything.

The fast checks perform clean installs, validate the example configuration, and
run unit/configuration/lifecycle/report tests on minimum Node 22.12.0 on Linux
and the pinned Node version on Linux and Windows. The POSIX process-signal test
is skipped on Windows, where `process.kill` has different semantics. A production
dependency audit on the pinned Linux job fails for high/critical advisories.

Container jobs run natively on Linux amd64 and arm64. They build the runtime and
`checks` targets, verify the non-root user and pinned Node version, exercise the
packaged entry point, and run unit plus real-Chrome integration checks. A runtime
smoke check mounts temporary inputs/reports and verifies shutdown through Tini
using `docker stop`. Test
containers have external networking disabled; their fixture server uses loopback.
Builds and dependency/advisory downloads still require internet access.

To reproduce the container checks locally:

```console
docker build --target checks -t traffic-bot:checks .
docker run --rm --network none --read-only --tmpfs /tmp:rw,size=1g --entrypoint /usr/bin/tini traffic-bot:checks -- node --test
docker run --rm --network none --cap-add SYS_ADMIN --read-only --tmpfs /tmp:rw,size=1g --shm-size=1g --entrypoint /usr/bin/tini traffic-bot:checks -- node --test integration/browser.smoke.js
node integration/container.smoke.js
```

The runtime smoke check expects the previously built `traffic-bot:local` image;
set `CONTAINER_IMAGE` to test another local tag. It creates and removes only its
own temporary containers/files and uses an isolated fixture network namespace.

The `checks` target shares the runtime's application, browser, dependencies, and
user and adds test fixtures. The default `runtime` target excludes those fixtures.
When updating Node, update the Dockerfile base digest/comment and `.node-version`
together; CI checks that the image's actual Node version matches the file.
Updating Puppeteer and regenerating the lockfile automatically changes the Chrome
version installed by the next image build.

## Checks and dependency security

```console
npm test
npm run lint
npm run format:check
npm audit
```

ESLint checks correctness and Prettier owns layout. Run `npm run format` to
reformat before committing. Both need Node 22.13 or newer; CI runs them on the
pinned Node version. To hide the one-time formatting commit from `git blame`, run
`git config blame.ignoreRevsFile .git-blame-ignore-revs` once.

Tests use fake browsers and temporary files and send no traffic to external targets.
They cover configuration, precedence, CLI options, criteria, journeys, scheduling,
session/context cleanup,
reporting/redaction, repetition, failure handling, and OS-signal handling.

For real Chrome checks against a localhost fixture (no external website traffic):

```console
npm run test:browser
```

This requires the matching managed Chrome to be installed. If you use an alternate
Puppeteer cache directory, set `PUPPETEER_CACHE_DIR` for both browser installation
and the test command. The integration suite verifies real cookies/local-storage
isolation, a login journey with environment inputs, startup tab cleanup,
selector/response criteria, redirects, JSON reports, duration limits, and CLI
interruption.

Puppeteer 25 and later remove the vulnerable `extract-zip`, FTP proxy, and `js-yaml` chains.
Removing Forever eliminates its legacy watcher/configuration chains. The Glob 14
override fixes GHSA-c6wh-w8c3-cv3g; legacy Rimraf callers support existing literal
directories, including temporary browser profiles, but wildcard deletion through
their old callback API is unsupported. The ws override fixes
GHSA-37g9-w4hg-h9qr (unbounded automatic pong responses).

## Code layout

- `index.js`: the CLI entry point.
- `config/`: `schema.js` (settings catalog, defaults, validation, help text),
  `sources.js` (file, environment, and CLI layers merged by precedence), `urls.js`
  (URL lists and success criteria), and `index.js`, the public facade.
- `core/`: `runner.js` (the run loop), `visit.js` (one visit), `journeys.js`
  (journey steps), `scheduling.js` (start time and duration), `navigation.js`
  (load and network-idle waits), `guard.js` (allowed hosts and traffic markers),
  `pacing.js` (hourly cap with random gaps), `scroll.js`, `criteria.js`, `outcomes.js` (report vocabulary), and `errors.js`.
- `adapters/browser.js`: the only module that loads Puppeteer; it maps settings to
  launch options and closes browser resources with a deadline.
- `report/reporting.js`: JSON reports and redaction.

The configuration is resolved and validated once, then frozen; a run cannot change it.
The Dockerfile copies these directories whole, so a new module in them needs no
Dockerfile change. `test/container.test.js` fails if a module that `index.js` loads
would be missing from the image.

## License

Released under the MIT License. See `LICENSE`.
