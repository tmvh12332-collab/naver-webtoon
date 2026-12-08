# Project Guide

## Project

This is a personal-use Chrome extension for Naver Webtoon (`comic.naver.com`).
The product requirements are documented in
[`네이버 웹툰 이어보기&읽기 도우미.md`](./네이버%20웹툰%20이어보기%26읽기%20도우미.md).
The current milestone is reading-history, side-panel, and reading-convenience
functionality for the Manifest V3 extension.

## Structure

```text
manifest.json
src/
  background/
    service-worker.js
  sidepanel/
    index.html
    sidepanel.css
    sidepanel.js
    reader-controls.js
  content/
    episode-tracker.js
    reader-controls.js
  shared/               # Small helpers shared between extension contexts
```

- `manifest.json` declares the extension entry points and only the permissions
  needed by implemented features.
- `src/background/` contains the Manifest V3 service worker. It coordinates
  browser events and extension APIs; it must not rely on in-memory state
  surviving worker shutdown.
- `src/sidepanel/` contains the side panel UI as standard HTML, CSS, and
  JavaScript.
- `src/content/` contains scripts that interact with Naver Webtoon pages. Keep
  site-specific DOM selectors and parsing isolated there.
- `src/shared/` is reserved for small, context-safe utilities. Do not assume
  that content scripts, the service worker, and the side panel share a global
  scope.

## Technical constraints

- Target desktop Chrome and Manifest V3. The Side Panel API requires Chrome
  114 or later; toolbar-click panel behavior requires a compatible current
  Chrome release.
- Use plain JavaScript, HTML, and CSS. Do not add a framework, transpiler,
  bundler, or runtime dependency without an explicit product need.
- Auto-scroll advances one comic image at a time with the same seven-second
  animation for every image. It does not inspect image contents.
- Use extension APIs through the `chrome` namespace and declare each required
  permission and host permission in `manifest.json`.
- Keep data in `chrome.storage.local` when persistence is introduced. Reading
  history and settings must remain local; do not send them to a server.
- Do not add network access or scrape undocumented endpoints unless a specific
  feature requires it and its behavior has been verified against the live site.
- Treat Naver Webtoon markup as changeable. Isolate selectors/parsers, validate
  extracted values, and fail without breaking the host page.
- Keep extension pages self-contained; do not load remote scripts or styles.

## Coding rules

- Prefer small, focused files and functions with names that describe their
  behavior.
- Use modern browser JavaScript supported by the target Chrome version; avoid
  TypeScript and build-time syntax.
- Use `const` by default and `let` only when reassignment is needed. Avoid
  implicit globals and unnecessary abstractions.
- Handle rejected extension API promises explicitly and report actionable
  failures to the console; do not silently pretend an operation succeeded.
- Check URL paths and query parameters before treating a page as a supported
  episode or title page. Do not make assumptions about undocumented DOM
  structure.
- Do not register broad permissions preemptively. Add permissions alongside
  the feature that needs them.
- Keep user-facing text in Korean and preserve keyboard and screen-reader
  accessibility when adding controls.
- Make changes narrowly, update this guide when the project structure or
  technical constraints change, and verify the affected behavior in Chrome.

## Current implementation

- Clicking the extension toolbar action opens `src/sidepanel/index.html`.
- The content script records the title, episode, genres, and read time for
  Naver Webtoon episode pages in `chrome.storage.local`; the service worker
  validates and persists those records.
- The side panel displays recent reading history and opens a selected episode
  in a new tab.
- The side panel toggles persistent dark mode and controls image-by-image
  auto-scroll with a uniform seven-second duration per image.
- New-episode notifications and reading statistics are not implemented yet.

## Running in VS Code

- Run **Terminal: Run Task** and select
  **네이버 웹툰 도우미: Chrome에서 실행** to open Chrome with the unpacked
  extension and Naver Webtoon.
- The task uses a separate development profile under the Windows temporary
  directory. Click the extension toolbar icon to open the side panel.
- For JavaScript syntax checks, run `node --check` against each changed `.js`
  file.
