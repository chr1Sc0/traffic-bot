# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [2.2.0] - 2026-12-16

### Added

- `allowedHosts`: a URL list naming another host is refused before Chrome starts, and a
  page navigation or redirect to another host is blocked and reported as
  `host_not_allowed`.
- `markerHeader` and `userAgentSuffix`: page navigations carry a synthetic-traffic
  header, with the run id, and a User-Agent suffix. Subresources are untouched.
- `maxVisitsPerHour`: an hourly cap on visit starts with random gaps between visits.

## [2.1.0] - 2026-12-16

### Added

- Multi-step journeys: a URL entry can carry a `name` and `steps` with the actions
  `navigate`, `click`, `fill`, `wait` and `scroll`. Fill values can reference
  environment variables, and those values are masked in reports and logs.
- Scheduling: `startAt`, `durationMs` and `visitIntervalMs`. A duration that ends is
  a planned stop with exit code 0.
- `stepTimeoutMs` for journey steps that do not navigate.
- The unused `about:blank` startup tab is closed, and visible runs bring each visit
  page to the front.

### Changed

- Reports use `schemaVersion` 3, with a `schedule` block, `summary.durationReached`,
  per-step records and new outcomes and error categories. See "Structured reports".
- A `scroll` step defaults to `scrollPauseMs` and `scrollMaxSteps` (250 ms, 100
  steps) instead of the 100 ms pause of the earlier unreleased journey work.

## [2.0.0] - 2026-12-15

### Breaking changes

- The legacy `browserOptions` configuration block is removed. A file that still uses
  it fails with a message that lists the new top-level keys. See "Configuration
  removed in 2.0.0" in the README.
- Reports use `schemaVersion` 2. The error category `criteria_mismatch` is now
  `criteria_failed`.
- The source files moved into `config/`, `core/`, `adapters/` and `report/`. Code that
  required the old root modules, such as `app.js` or `configuration.js`, must use the
  new paths.

### Added

- Stepped scrolling that waits for lazy-loaded content, with the `scrollPauseMs` and
  `scrollMaxSteps` settings.
- A soft network-idle wait after the `load` event, with the `networkIdleTimeoutMs`
  setting. A page that never goes idle is recorded, not failed.
- A second Ctrl+C or SIGTERM exits at once with code 130 or 143.
- ESLint and Prettier, checked in CI.
- A test that fails when a module the CLI loads would be missing from the container
  image.
- Dependabot updates for npm, Docker and GitHub Actions.
- A `traffic-bot` command through the `bin` entry in `package.json`.

### Changed

- Puppeteer 26.2.0 (Chrome 160). `puppeteer-extra` and the stealth plugin are pinned
  to exact versions. The stealth plugin stays on by default.
- Visits return their outcome as data. Only the run loop turns a failure into an error.
- Configuration is resolved once and deeply frozen.
- The bundled `config.json` is an empty object, so the documented defaults apply.
- The project is licensed under MIT, matching `package.json`.

### Fixed

- Scrolling reached only the first screen on pages that load content while scrolling.
- Pages with long-lived requests, such as analytics beacons, timed out waiting for
  `networkidle2`.
- A stop signal could end with exit code 1 because of unhandled rejections from the
  stealth plugin.

## [1.0.0]

- Configuration validation, a portable browser CLI, success criteria, session modes,
  structured JSON reports, container packaging and CI.

[2.2.0]: https://github.com/chr1Sc0/traffic-bot/compare/cd1fba3...main
[2.1.0]: https://github.com/chr1Sc0/traffic-bot/compare/90d1498...cd1fba3
[2.0.0]: https://github.com/chr1Sc0/traffic-bot/compare/ebee4cf...90d1498
