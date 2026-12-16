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
    auto-next-episode.js
    recommendations.js
    resume-button.js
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
- Auto-scroll advances one comic image at a time with a selectable 3-, 5-, or
  7-second animation per image (default: 7 seconds). It does not inspect image
  contents.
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
  validates and persists unique `(titleId, episodeNo)` records.
- The side panel calculates reading counts and a seven-day chart from local
  history, supports title search, sorting, and favorites, and offers a
  resume action that restores the latest saved reading position.
- Reading progress is stored for the latest episode of each title. Favorites
  and dark-mode/scroll-speed settings are kept in `chrome.storage.local`.
- The side panel controls dark mode and image-by-image auto-scroll at a
  selectable 3, 5, or 7 seconds per image (default: 7 seconds). The reader
  supports `S` to toggle auto-scroll, `N` / `P` to move to a verified next /
  previous episode,
  `D` to toggle dark mode, `]` to speed up, and `[` to slow down.
- Auto-scroll pauses when the user scrolls manually (mouse wheel, scroll keys
  such as arrows/PageUp/PageDown/Home/End/Space, scrollbar drag, middle-click,
  or touch). Input events are used instead of `scroll` events because the
  auto-scroll itself moves the page with `window.scrollTo`. After a pause,
  `S` or the side panel button resumes from the scene at the current viewport
  position; the content script reports `autoScrollPausedByUser` so the side
  panel can show a pause message instead of an end-of-scroll message.
- The side panel stores automatic next-episode, free-episode, delay, and
  completion-notice settings. The content scripts run across `comic.naver.com/*`
  to handle SPA navigation between episodes, and only consider an episode
  complete after every comic image has loaded and the final image has been
  passed or the page bottom is reached stably. Duplicate completion handling
  is scoped to the current episode route so reloads or route changes work
  cleanly. Both automatic-movement switches default to on (3-second delay,
  end notice on) and must be enabled for free episodes. It navigates only when
  an explicit same-title next-episode link is found in the official title list
  (including across paginated pages) and the row does not show a paid/preview
  label. The preview-list disclosure is expanded only to read official status
  labels. Paid episodes require a confirmation dialog; its action opens the
  official title list and never clicks a purchase or cookie-use control.
- Naver's currently observed detail-page `다음화` control is a button without a
  destination URL. When no verifiable next-episode link/status is present, the
  automatic end-of-episode flow stays on the current episode and reports why.
  The `N` shortcut offers the official episode list when access status is
  unknown; it does not guess an episode number or trigger cookie use/payment.
  The `P` shortcut reuses the same verification path with `episodeNo - 1`: it
  reports that no previous episode exists on episode 1 or when the official
  `이전화` button is disabled, and otherwise only navigates when the official
  list verifies a free previous episode.
- On a title list page (`/webtoon/list?titleId=...`), `resume-button.js` shows
  an "이어보기" button next to the official "첫 화 보기" link (found by its text, not
  by hashed class names) when `titles[titleId].lastReadNo` exists. It opens the
  last read episode with the `#webtoon-helper-resume` marker so
  `episode-tracker.js` restores the saved position. If the official link is not
  found within a few seconds, it falls back to a fixed bottom-right button
  rendered in a closed shadow root, so host-page markup changes never break the
  page.
- New-episode notifications are not implemented: no verified, supported
  no-key Webtoon update API is available, and undocumented endpoints must not
  be treated as stable sources.
- Recommendations use official, rendered Naver Webtoon catalog and title pages
  through same-origin frames; no verified public Webtoon catalog API is
  available. Catalog/metadata parsing is isolated in
  `src/content/recommendations.js`, and the side panel stores a validated local
  cache. Read works are excluded and known reading genres influence ranking.
  “인기 급상승” is shown only when two same-weekday official ranking snapshots
  can be compared; without a prior snapshot the UI says comparison data is
  unavailable instead of inventing a ranking.

## Running in VS Code

- Run **Terminal: Run Task** and select
  **네이버 웹툰 도우미: Chrome에서 실행** to open Chrome with the unpacked
  extension and Naver Webtoon.
- The task uses a separate development profile under the Windows temporary
  directory. Click the extension toolbar icon to open the side panel.
- For JavaScript syntax checks, run `node --check` against each changed `.js`
  file.
