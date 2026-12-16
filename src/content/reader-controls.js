const darkModeAttribute = "data-webtoon-helper-dark";
const darkModeStyleId = "webtoon-helper-dark-mode";
let darkModeEnabled = false;
let scrollSceneIndex = null;
let activeScroll = null;
let autoScrollActive = false;
let autoScrollPausedByUser = false;
let autoScrollRunId = 0;
const SCROLL_DURATIONS_MS = new Set([3000, 5000, 7000]);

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
  autoScrollRunId += 1;
  autoScrollPausedByUser = false;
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

const startAutoScroll = (durationMs) => {
  if (location.pathname !== "/webtoon/detail") {
    return { ok: false, error: "episode_page_required" };
  }
  if (!SCROLL_DURATIONS_MS.has(durationMs)) {
    return { ok: false, error: "invalid_scroll_duration" };
  }
  if (autoScrollActive) {
    return { ok: false, error: "auto_scroll_already_active" };
  }

  const runId = ++autoScrollRunId;
  autoScrollActive = true;
  autoScrollPausedByUser = false;
  let movedScenes = 0;
  let reachedEnd = false;
  console.info("[웹툰 도우미][자동 스크롤] 장면 단위 스크롤 시작", {
    durationMs,
    secondsPerScene: durationMs / 1000
  });

  void (async () => {
    try {
      while (runId === autoScrollRunId) {
        const scene = findNextScene();
        if (!scene.ok) {
          throw new Error(scene.error);
        }
        if (scene.done) {
          reachedEnd = true;
          break;
        }

        const result = await scrollThroughScene({
          index: scene.index,
          durationMs
        });
        if (result.stopped) {
          return;
        }
        movedScenes += 1;
      }
    } catch (error) {
      console.error("[웹툰 도우미][자동 스크롤] 실행 중 오류", {
        message: error.message,
        movedScenes
      });
    } finally {
      if (runId === autoScrollRunId) {
        autoScrollActive = false;
        scrollSceneIndex = null;
        if (reachedEnd) {
          console.info("[웹툰 도우미][자동 스크롤] 화의 마지막 장면 도달", {
            totalScenes: movedScenes
          });
        }
      }
    }
  })();

  return { ok: true, autoScrollActive: true, durationMs };
};

const getReaderSettings = async () => {
  if (!chrome.storage?.local) {
    throw new Error("저장소 권한이 없습니다.");
  }

  const stored = await chrome.storage.local.get("settings");
  const settings = stored.settings === undefined ? {} : stored.settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("저장된 설정 형식이 올바르지 않습니다.");
  }
  return settings;
};

const saveReaderSettings = async (changes) => {
  const settings = await getReaderSettings();
  await chrome.storage.local.set({
    settings: { ...settings, ...changes }
  });
};

let shortcutToastTimeout = 0;
const showShortcutToast = (message) => {
  let toast = document.querySelector("#webtoon-helper-shortcut-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "webtoon-helper-shortcut-toast";
    toast.setAttribute("role", "status");
    toast.style.cssText =
      "position:fixed;z-index:2147483647;top:20px;left:50%;transform:translateX(-50%);padding:10px 16px;border-radius:20px;color:#fff;background:#202522;font:600 13px Arial,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.2);pointer-events:none;";
    document.documentElement.append(toast);
  }

  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(shortcutToastTimeout);
  shortcutToastTimeout = setTimeout(() => {
    toast.hidden = true;
  }, 1400);
};

const USER_SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " "
]);

// 자동 스크롤은 window.scrollTo로 움직이므로 scroll 이벤트로는 사용자 조작과
// 구분할 수 없다. 그래서 사용자 입력(휠, 키보드, 스크롤바, 터치)을 직접 감지한다.
const pauseAutoScrollByUser = (source) => {
  if (!autoScrollActive) {
    return;
  }

  stopScrollAnimation();
  autoScrollPausedByUser = true;
  console.info("[웹툰 도우미][자동 스크롤] 사용자 스크롤 감지로 일시정지", {
    source
  });
  showShortcutToast(
    "직접 스크롤해서 자동 스크롤을 일시정지했습니다. S 키로 다시 시작하세요."
  );
};

const handleUserWheel = (event) => {
  if (event.ctrlKey || event.deltaY === 0) {
    return;
  }
  pauseAutoScrollByUser("wheel");
};

const handleUserScrollKey = (event) => {
  if (
    !autoScrollActive ||
    event.altKey ||
    event.metaKey ||
    event.isComposing ||
    !USER_SCROLL_KEYS.has(event.key) ||
    event.target?.closest?.(
      "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']"
    ) ||
    (event.key === " " &&
      event.target?.closest?.("button, a, summary, [role='button']"))
  ) {
    return;
  }
  pauseAutoScrollByUser("keyboard");
};

const handleUserMouseDown = (event) => {
  if (!autoScrollActive) {
    return;
  }

  const root = document.documentElement;
  if (
    event.button === 0 &&
    event.target === root &&
    event.clientX >= root.clientWidth
  ) {
    pauseAutoScrollByUser("scrollbar");
    return;
  }
  if (event.button === 1 && !event.target?.closest?.("a")) {
    pauseAutoScrollByUser("middle_click");
  }
};

const handleUserTouchMove = () => {
  pauseAutoScrollByUser("touch");
};

const handleReaderShortcut = async (event) => {
  if (
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.target?.closest?.("input, textarea, select, [contenteditable='true']")
  ) {
    return;
  }

  const key = event.key.toLowerCase();
  if (!["s", "d", "[", "]"].includes(key)) {
    return;
  }
  event.preventDefault();

  try {
    if (key === "s") {
      if (autoScrollActive) {
        stopScrollAnimation();
        console.info("[웹툰 도우미][자동 스크롤] 단축키로 중지");
        showShortcutToast("자동 스크롤을 멈췄습니다.");
        return;
      }

      const settings = await getReaderSettings();
      const durationMs =
        settings.scrollSpeed === undefined ? 7000 : Number(settings.scrollSpeed);
      if (!SCROLL_DURATIONS_MS.has(durationMs)) {
        throw new Error("저장된 자동 스크롤 속도가 올바르지 않습니다.");
      }
      const result = startAutoScroll(durationMs);
      if (!result.ok) {
        throw new Error(result.error);
      }
      showShortcutToast(`자동 스크롤 시작 · ${durationMs / 1000}초/장면`);
      return;
    }

    if (key === "d") {
      const nextEnabled = !darkModeEnabled;
      await saveReaderSettings({ darkMode: nextEnabled });
      applyDarkMode(nextEnabled);
      showShortcutToast(nextEnabled ? "다크모드를 켰습니다." : "라이트모드로 전환했습니다.");
      return;
    }

    const settings = await getReaderSettings();
    const currentDuration =
      settings.scrollSpeed === undefined ? 7000 : Number(settings.scrollSpeed);
    const durations = [...SCROLL_DURATIONS_MS].sort((first, second) => first - second);
    const currentIndex = durations.indexOf(currentDuration);
    if (currentIndex === -1) {
      throw new Error("저장된 자동 스크롤 속도가 올바르지 않습니다.");
    }

    const nextIndex =
      key === "]"
        ? Math.max(0, currentIndex - 1)
        : Math.min(durations.length - 1, currentIndex + 1);
    const nextDuration = durations[nextIndex];
    if (nextDuration !== currentDuration) {
      await saveReaderSettings({ scrollSpeed: nextDuration });
    }
    showShortcutToast(
      `${autoScrollActive ? "다음 시작 속도" : "스크롤 속도"} · ${nextDuration / 1000}초/장면`
    );
  } catch (error) {
    console.error("[웹툰 도우미][단축키] 동작 실패", {
      key,
      message: error.message
    });
    showShortcutToast("단축키 동작에 실패했습니다.");
  }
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
      autoScrollPausedByUser,
      episodePage: location.pathname === "/webtoon/detail"
    });
    return false;
  }

  if (message?.type === "WEBTOON_GET_NEXT_SCENE") {
    sendResponse(findNextScene());
    return false;
  }

  if (message?.type === "WEBTOON_START_SCROLL") {
    const result = startAutoScroll(message.durationMs);
    sendResponse(result);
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

document.addEventListener("keydown", handleReaderShortcut, true);
document.addEventListener("keydown", handleUserScrollKey, true);
document.addEventListener("mousedown", handleUserMouseDown, true);
window.addEventListener("wheel", handleUserWheel, {
  capture: true,
  passive: true
});
window.addEventListener("touchmove", handleUserTouchMove, {
  capture: true,
  passive: true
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
