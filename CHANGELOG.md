# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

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

[2.0.0]: https://github.com/chr1Sc0/traffic-bot/compare/ebee4cf...main
