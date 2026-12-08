const darkModeAttribute = "data-webtoon-helper-dark";
const darkModeStyleId = "webtoon-helper-dark-mode";
let darkModeEnabled = false;
let scrollSceneIndex = null;
let activeScroll = null;
let autoScrollActive = false;

const darkModeCss = `
  html[${darkModeAttribute}="true"],
  html[${darkModeAttribute}="true"] body,
  html[${darkModeAttribute}="true"] #wrap,
  html[${darkModeAttribute}="true"] #content,
  html[${darkModeAttribute}="true"] .content,
  html[${darkModeAttribute}="true"] .viewer,
  html[${darkModeAttribute}="true"] .wt_viewer,
  html[${darkModeAttribute}="true"] header,
  html[${darkModeAttribute}="true"] main,
  html[${darkModeAttribute}="true"] nav,
  html[${darkModeAttribute}="true"] section,
  html[${darkModeAttribute}="true"] article,
  html[${darkModeAttribute}="true"] aside,
  html[${darkModeAttribute}="true"] footer {
    background-color: #17191c !important;
  }

  html[${darkModeAttribute}="true"] {
    color-scheme: dark;
  }

  html[${darkModeAttribute}="true"] body,
  html[${darkModeAttribute}="true"] body :not(img):not(video):not(canvas):not(svg) {
    color: #e6e8eb !important;
    border-color: #41454a !important;
  }

  html[${darkModeAttribute}="true"] a {
    color: #8ab4f8 !important;
  }

  html[${darkModeAttribute}="true"] img,
  html[${darkModeAttribute}="true"] video,
  html[${darkModeAttribute}="true"] canvas {
    filter: none !important;
  }
`;

const applyDarkMode = (enabled) => {
  darkModeEnabled = enabled;
  document.documentElement.setAttribute(darkModeAttribute, String(enabled));

  if (enabled && !document.getElementById(darkModeStyleId)) {
    const style = document.createElement("style");
    style.id = darkModeStyleId;
    style.textContent = darkModeCss;
    document.documentElement.append(style);
  }

  console.info("[웹툰 도우미][다크모드] 페이지 설정 적용", { enabled });
};

const getEpisodeImages = () =>
  Array.from(document.querySelectorAll('img[alt="comic content"]'))
    .map((image) => {
      const source = image.currentSrc || image.src;
      if (!source) {
        return null;
      }

      try {
        const url = new URL(source, location.href);
        if (url.origin !== "https://image-comic.pstatic.net") {
          return null;
        }

        const bounds = image.getBoundingClientRect();
        return {
          top: bounds.top + window.scrollY,
          bottom: bounds.bottom + window.scrollY
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);

const findNextScene = () => {
  if (location.pathname !== "/webtoon/detail") {
    return { ok: false, error: "episode_page_required" };
  }

  const images = getEpisodeImages();
  if (images.length === 0) {
    return { ok: false, error: "episode_images_not_found" };
  }

  if (scrollSceneIndex === null) {
    const viewportCenter = window.scrollY + window.innerHeight / 2;
    const currentIndex = images.findIndex(
      (scene) => scene.top <= viewportCenter && scene.bottom > viewportCenter
    );
    scrollSceneIndex =
      currentIndex >= 0
        ? currentIndex
        : images.findIndex((scene) => scene.top >= window.scrollY);
  }

  if (scrollSceneIndex < 0 || scrollSceneIndex >= images.length) {
    autoScrollActive = false;
    scrollSceneIndex = null;
    return { ok: true, done: true, total: images.length };
  }

  const scene = images[scrollSceneIndex];
  return {
    ok: true,
    done: false,
    index: scrollSceneIndex,
    total: images.length
  };
};

const stopScrollAnimation = () => {
  if (!activeScroll) {
    autoScrollActive = false;
    scrollSceneIndex = null;
    return;
  }

  const run = activeScroll;
  activeScroll = null;
  autoScrollActive = false;
  scrollSceneIndex = null;
  cancelAnimationFrame(run.frameId);
  run.resolve({ ok: true, stopped: true });
};

const scrollThroughScene = ({ index, durationMs }) => {
  if (location.pathname !== "/webtoon/detail") {
    throw new Error("웹툰 화 페이지에서만 자동 스크롤을 사용할 수 있습니다.");
  }

  const scene = getEpisodeImages()[index];
  if (!scene || index !== scrollSceneIndex) {
    throw new Error("스크롤할 장면을 찾지 못했습니다. 다시 시작해 주세요.");
  }

  const targetY = Math.min(
    document.documentElement.scrollHeight - window.innerHeight,
    Math.max(0, scene.bottom)
  );
  const startY = window.scrollY;
  const distance = targetY - startY;

  if (distance <= 0) {
    scrollSceneIndex += 1;
    autoScrollActive = true;
    return Promise.resolve({ ok: true, index });
  }

  autoScrollActive = true;

  return new Promise((resolve) => {
    const run = { frameId: 0, resolve };
    const startTime = performance.now();
    activeScroll = run;

    const animate = (now) => {
      if (activeScroll !== run) {
        return;
      }

      const progress = Math.min(1, (now - startTime) / durationMs);
      const easedProgress = 1 - (1 - progress) ** 3;
      window.scrollTo(0, startY + distance * easedProgress);

      if (progress === 1) {
        activeScroll = null;
        scrollSceneIndex += 1;
        resolve({ ok: true, index });
        return;
      }

      run.frameId = requestAnimationFrame(animate);
    };

    run.frameId = requestAnimationFrame(animate);
  });
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "WEBTOON_SET_DARK_MODE") {
    if (typeof message.enabled !== "boolean") {
      sendResponse({ ok: false, error: "invalid_dark_mode_value" });
      return false;
    }

    applyDarkMode(message.enabled);
    sendResponse({ ok: true, enabled: darkModeEnabled });
    return false;
  }

  if (message?.type === "WEBTOON_GET_READER_STATE") {
    sendResponse({
      ok: true,
      darkModeEnabled,
      autoScrollActive,
      episodePage: location.pathname === "/webtoon/detail"
    });
    return false;
  }

  if (message?.type === "WEBTOON_GET_NEXT_SCENE") {
    sendResponse(findNextScene());
    return false;
  }

  if (message?.type === "WEBTOON_SCROLL_SCENE") {
    if (
      !Number.isInteger(message.index) ||
      typeof message.durationMs !== "number" ||
      message.durationMs < 1000 ||
      message.durationMs > 15000
    ) {
      sendResponse({ ok: false, error: "invalid_scroll_parameters" });
      return false;
    }

    scrollThroughScene(message)
      .then(sendResponse)
      .catch((error) => {
        console.error("[웹툰 도우미][자동 스크롤] 장면 이동 실패", {
          index: message.index,
          message: error.message
        });
        sendResponse({ ok: false, error: "scroll_scene_failed" });
      });
    return true;
  }

  if (message?.type === "WEBTOON_STOP_SCROLL") {
    stopScrollAnimation();
    console.info("[웹툰 도우미][자동 스크롤] 사용자가 중지함");
    sendResponse({ ok: true, autoScrollActive });
    return false;
  }

  return false;
});

if (chrome.storage?.local) {
  chrome.storage.local
    .get("settings")
    .then(({ settings }) => {
      applyDarkMode(settings?.darkMode === true);
    })
    .catch((error) => {
      console.error("[웹툰 도우미][다크모드] 설정 조회 실패", {
        message: error.message
      });
    });
} else {
  console.error("[웹툰 도우미][다크모드] 저장소 API를 사용할 수 없습니다.", {
    requiredPermission: "storage"
  });
}

if (chrome.storage?.onChanged?.addListener) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.settings) {
      applyDarkMode(changes.settings.newValue?.darkMode === true);
    }
  });
}
