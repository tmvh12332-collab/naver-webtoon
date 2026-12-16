(() => {
  const HOST_ID = "webtoon-helper-resume-button";
  const RESUME_HASH = "webtoon-helper-resume";
  const SYNC_DELAY_MS = 150;
  // 공식 "첫 화 보기" 링크가 늦게 렌더링될 수 있어, 이 시간 동안은 기다린 뒤에
  // 찾지 못했을 때만 화면 고정(플로팅) 버튼으로 대체한다.
  const ANCHOR_WAIT_MS = 2500;
  const ANCHOR_RETRY_MS = 500;

  const BUTTON_CSS = `
    :host {
      all: initial;
      display: inline-block;
      margin-left: 8px;
      vertical-align: middle;
    }
    :host(.floating) {
      position: fixed;
      right: 24px;
      bottom: 24px;
      z-index: 2147483646;
      margin: 0;
    }
    a {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: var(--helper-button-height, 44px);
      padding: 0 18px;
      border-radius: var(--helper-button-radius, 8px);
      color: #fff;
      background: #03c75a;
      font: 700 var(--helper-button-font-size, 15px)/1.2 "Malgun Gothic", Arial, sans-serif;
      text-decoration: none;
      white-space: nowrap;
      cursor: pointer;
    }
    :host(.floating) a {
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);
    }
    a:hover {
      background: #02b350;
    }
    a:focus-visible {
      outline: 3px solid rgba(3, 199, 90, 0.4);
      outline-offset: 2px;
    }
    .detail {
      font-weight: 600;
      opacity: 0.9;
    }
  `;

  let host = null;
  let shadowRoot = null;
  let syncTimer = 0;
  let observedHref = "";
  let routeStartedAt = 0;
  let loadedTitleId = "";
  let loadingTitleId = "";
  let resumeTarget = null;
  let loadFailureLogged = false;

  const getListTitleId = () => {
    try {
      const url = new URL(location.href);
      const titleId = url.searchParams.get("titleId");
      if (
        url.origin === "https://comic.naver.com" &&
        url.pathname === "/webtoon/list" &&
        /^\d+$/.test(titleId || "")
      ) {
        return titleId;
      }
      return null;
    } catch {
      return null;
    }
  };

  const buildResumeTarget = (titleId, title) => {
    if (!title || typeof title !== "object" || Array.isArray(title)) {
      return null;
    }

    const episodeNo = Number(title.lastReadNo);
    if (!Number.isInteger(episodeNo) || episodeNo < 1) {
      return null;
    }

    let url = null;
    if (typeof title.lastReadUrl === "string") {
      try {
        const stored = new URL(title.lastReadUrl);
        if (
          stored.origin === "https://comic.naver.com" &&
          stored.pathname === "/webtoon/detail" &&
          stored.searchParams.get("titleId") === titleId &&
          stored.searchParams.get("no") === String(episodeNo)
        ) {
          url = stored;
        }
      } catch {
        url = null;
      }
    }
    if (!url) {
      url = new URL("/webtoon/detail", "https://comic.naver.com");
      url.searchParams.set("titleId", titleId);
      url.searchParams.set("no", String(episodeNo));
    }
    // 화 페이지의 episode-tracker.js가 이 해시를 보고 마지막 읽은 위치를 복원한다.
    url.hash = RESUME_HASH;

    const progress = Number(title.lastReadProgress);
    return {
      episodeNo,
      href: url.href,
      progress: Number.isFinite(progress)
        ? Math.min(100, Math.max(0, Math.round(progress)))
        : 0
    };
  };

  const readResumeTarget = async (titleId) => {
    if (!chrome.storage?.local) {
      throw new Error("storage_permission_unavailable");
    }

    const stored = await chrome.storage.local.get("titles");
    const titles = stored.titles === undefined ? {} : stored.titles;
    if (!titles || typeof titles !== "object" || Array.isArray(titles)) {
      throw new Error("titles_format_invalid");
    }
    return buildResumeTarget(titleId, titles[titleId]);
  };

  const scheduleSync = (delay = SYNC_DELAY_MS) => {
    clearTimeout(syncTimer);
    syncTimer = window.setTimeout(sync, delay);
  };

  const loadResumeTarget = async (titleId) => {
    if (loadingTitleId === titleId) {
      return;
    }
    loadingTitleId = titleId;

    try {
      resumeTarget = await readResumeTarget(titleId);
      loadFailureLogged = false;
    } catch (error) {
      resumeTarget = null;
      if (!loadFailureLogged) {
        loadFailureLogged = true;
        console.error("[웹툰 도우미][이어보기] 목록 페이지 읽은 기록 조회 실패", {
          titleId,
          message: error.message
        });
      }
    } finally {
      loadedTitleId = titleId;
      loadingTitleId = "";
    }
    scheduleSync();
  };

  // 공식 "첫 화 보기" 링크를 문구로 찾는다. 해시된 클래스명에 의존하지 않기 위해서다.
  const findFirstEpisodeLink = (titleId) =>
    Array.from(document.querySelectorAll('a[href*="/webtoon/detail"]')).find(
      (link) => {
        if (!/첫\s*화\s*보기/.test(link.textContent)) {
          return false;
        }
        try {
          const url = new URL(link.href, location.href);
          return (
            url.origin === location.origin &&
            url.pathname === "/webtoon/detail" &&
            url.searchParams.get("titleId") === titleId
          );
        } catch {
          return false;
        }
      }
    ) || null;

  const removeButton = () => {
    host?.remove();
    host = null;
    shadowRoot = null;
  };

  const rebuildButton = (titleId, target, anchor) => {
    const style = document.createElement("style");
    style.textContent = BUTTON_CSS;

    const link = document.createElement("a");
    link.href = target.href;
    link.setAttribute(
      "aria-label",
      `${target.episodeNo}화 이어보기, 마지막 읽은 위치 ${target.progress}%`
    );
    const label = document.createElement("span");
    label.textContent = "이어보기";
    const detail = document.createElement("span");
    detail.className = "detail";
    detail.textContent = `· ${target.episodeNo}화`;
    link.append(label, detail);
    link.addEventListener("click", () => {
      console.info("[웹툰 도우미][이어보기] 목록 페이지에서 이어보기 이동", {
        titleId,
        episodeNo: target.episodeNo,
        progress: target.progress
      });
    });
    shadowRoot.replaceChildren(style, link);

    // 옆의 "첫 화 보기" 버튼과 높이·모서리·글자 크기를 맞춘다.
    const sizeProperties = [
      "--helper-button-height",
      "--helper-button-radius",
      "--helper-button-font-size"
    ];
    for (const property of sizeProperties) {
      host.style.removeProperty(property);
    }
    if (anchor) {
      const height = Math.round(anchor.getBoundingClientRect().height);
      const computed = getComputedStyle(anchor);
      if (height >= 30 && height <= 72) {
        host.style.setProperty("--helper-button-height", `${height}px`);
      }
      if (computed.borderRadius) {
        host.style.setProperty("--helper-button-radius", computed.borderRadius);
      }
      if (computed.fontSize) {
        host.style.setProperty("--helper-button-font-size", computed.fontSize);
      }
    }
  };

  const renderButton = (titleId, target, anchor) => {
    const placement = anchor ? "inline" : "floating";
    const renderKey = [titleId, target.episodeNo, target.progress, target.href].join(
      "|"
    );

    const created = !host;
    if (created) {
      host = document.createElement("div");
      host.id = HOST_ID;
      shadowRoot = host.attachShadow({ mode: "closed" });
    }

    if (
      created ||
      host.dataset.renderKey !== renderKey ||
      host.dataset.placement !== placement
    ) {
      host.dataset.renderKey = renderKey;
      host.dataset.placement = placement;
      host.className = placement === "floating" ? "floating" : "";
      rebuildButton(titleId, target, anchor);
      console.info("[웹툰 도우미][이어보기] 목록 페이지 이어보기 버튼 표시", {
        titleId,
        episodeNo: target.episodeNo,
        placement
      });
    }

    if (anchor) {
      if (anchor.nextElementSibling !== host) {
        anchor.insertAdjacentElement("afterend", host);
      }
    } else if (host.parentElement !== document.documentElement) {
      document.documentElement.append(host);
    }
  };

  function sync() {
    syncTimer = 0;
    const titleId = getListTitleId();
    if (!titleId) {
      removeButton();
      return;
    }

    if (location.href !== observedHref) {
      observedHref = location.href;
      routeStartedAt = Date.now();
    }

    if (loadedTitleId !== titleId) {
      removeButton();
      void loadResumeTarget(titleId);
      return;
    }
    if (!resumeTarget) {
      removeButton();
      return;
    }

    const anchor = findFirstEpisodeLink(titleId);
    if (!anchor && Date.now() - routeStartedAt < ANCHOR_WAIT_MS) {
      scheduleSync(ANCHOR_RETRY_MS);
      return;
    }
    renderButton(titleId, resumeTarget, anchor);
  }

  const observer = new MutationObserver(() => {
    // 목록 페이지가 아니고 표시 중인 버튼도 없으면 아무 일도 하지 않는다.
    if (!host && location.pathname !== "/webtoon/list") {
      return;
    }
    scheduleSync();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  window.addEventListener("popstate", () => scheduleSync());
  window.addEventListener("hashchange", () => scheduleSync());
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener("currententrychange", () =>
      scheduleSync()
    );
  }

  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes.titles) {
        return;
      }
      const titleId = getListTitleId();
      if (titleId) {
        void loadResumeTarget(titleId);
      }
    });
  }

  sync();
})();
