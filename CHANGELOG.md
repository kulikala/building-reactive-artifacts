# Changelog

This changelog follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-22

### Changed

- Pages with a lot of content show the results of requests sooner. Ask the agent to rebuild an existing page to get this.
- The agent handles new requests alongside long work instead of after it, on existing pages too.

### Fixed

- Pages no longer report a request as finished before its change appears. Existing pages need rebuilding for this too.

## [0.2.0] - 2026-12-22

### Added

- On pages built with the skill, viewers can ask, read the answer and ask again: recent questions stay with their answers after a reload, and the page shows when a new answer arrives.
- On those pages, viewers can revise a question the agent could not answer and send it again.

## [0.1.0] - 2026-12-21

### Added

- First release of the building-reactive-artifacts skill. See the [README](README.md) for what it does.

[Unreleased]: https://github.com/kulikala/building-reactive-artifacts/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/kulikala/building-reactive-artifacts/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kulikala/building-reactive-artifacts/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kulikala/building-reactive-artifacts/releases/tag/v0.1.0
