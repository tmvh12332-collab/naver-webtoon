const darkModeToggle = document.querySelector("#dark-mode-toggle");
const autoScrollToggle = document.querySelector("#auto-scroll-toggle");
const autoScrollSpeed = document.querySelector("#auto-scroll-speed");
const readerStatus = document.querySelector("#reader-status");
const autoNextToggle = document.querySelector("#auto-next-enabled");
const autoFreeNextToggle = document.querySelector("#auto-free-next-enabled");
const nextEpisodeDelay = document.querySelector("#next-episode-delay");
const episodeEndNoticeToggle = document.querySelector(
  "#episode-end-notice-enabled"
);
const SCROLL_DURATIONS_MS = new Set([3000, 5000, 7000]);
const DEFAULT_SCROLL_DURATION_MS = 7000;
const DEFAULT_NEXT_EPISODE_SETTINGS = {
  autoNextEpisode: true,
  autoFreeNextEpisode: true,
  nextEpisodeDelaySeconds: 3,
  episodeEndNotification: true
};
const VALID_NEXT_EPISODE_DELAYS = new Set(
  Array.from({ length: 11 }, (_, seconds) => seconds)
);
const READER_STORAGE_PERMISSION_ERROR =
  "저장소 권한이 없습니다. chrome://extensions에서 확장 프로그램을 새로고침해 주세요.";

const getLocalStorage = () => {
  if (!chrome.storage?.local) {
    throw new Error(READER_STORAGE_PERMISSION_ERROR);
  }
  return chrome.storage.local;
};

const getErrorMessage = (error) => {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error.message === "string") {
    return error.message;
  }
  try {
    return JSON.stringify(error) || String(error);
  } catch {
    return String(error);
  }
};

let darkModeEnabled = false;
let autoScrollActive = false;
let autoScrollRunId = 0;
let autoScrollTabId = null;
let autoScrollPollTimer = 0;
let selectedScrollDurationMs = DEFAULT_SCROLL_DURATION_MS;
let pollRequestActive = false;
let synchronizationPromise = null;
let lastSynchronizationError = "";

const setReaderStatus = (message) => {
  readerStatus.textContent = message;
};

const updateReaderButtons = () => {
  document.documentElement.dataset.theme = darkModeEnabled ? "dark" : "light";
  darkModeToggle.setAttribute("aria-pressed", String(darkModeEnabled));
  autoScrollToggle.setAttribute("aria-pressed", String(autoScrollActive));
  autoScrollSpeed.disabled = autoScrollActive;
};

const getSelectedScrollDuration = () => {
  const durationMs = Number(autoScrollSpeed.value);
  if (!SCROLL_DURATIONS_MS.has(durationMs)) {
    throw new Error("자동 스크롤 속도를 다시 선택해 주세요.");
  }
  return durationMs;
};

const updateNextEpisodeControls = (settings) => {
  for (const key of [
    "autoNextEpisode",
    "autoFreeNextEpisode",
    "episodeEndNotification"
  ]) {
    if (settings[key] !== undefined && typeof settings[key] !== "boolean") {
      throw new Error("저장된 다음 회차 설정 형식이 올바르지 않습니다.");
    }
  }

  autoNextToggle.checked =
    settings.autoNextEpisode === undefined
      ? DEFAULT_NEXT_EPISODE_SETTINGS.autoNextEpisode
      : settings.autoNextEpisode === true;
  autoFreeNextToggle.checked =
    settings.autoFreeNextEpisode === undefined
      ? DEFAULT_NEXT_EPISODE_SETTINGS.autoFreeNextEpisode
      : settings.autoFreeNextEpisode === true;
  episodeEndNoticeToggle.checked =
    settings.episodeEndNotification === undefined
      ? DEFAULT_NEXT_EPISODE_SETTINGS.episodeEndNotification
      : settings.episodeEndNotification === true;

  const delaySeconds =
    settings.nextEpisodeDelaySeconds === undefined
      ? DEFAULT_NEXT_EPISODE_SETTINGS.nextEpisodeDelaySeconds
      : Number(settings.nextEpisodeDelaySeconds);
  if (!VALID_NEXT_EPISODE_DELAYS.has(delaySeconds)) {
    throw new Error("저장된 다음 회차 대기 시간이 올바르지 않습니다.");
  }
  nextEpisodeDelay.value = String(delaySeconds);
};

const saveNextEpisodeSetting = async (key, value, control) => {
  control.disabled = true;
  try {
    if (
      (key === "nextEpisodeDelaySeconds" &&
        !VALID_NEXT_EPISODE_DELAYS.has(value)) ||
      (key !== "nextEpisodeDelaySeconds" && typeof value !== "boolean")
    ) {
      throw new Error("다음 회차 설정 값이 올바르지 않습니다.");
    }

    await saveSettings({ [key]: value });
    setReaderStatus("자동 다음 회차 설정을 저장했습니다.");
    console.info("[웹툰 도우미][자동 다음 화] 설정 저장 완료", {
      setting: key,
      value
    });
  } catch (error) {
    const message = getErrorMessage(error);
    setReaderStatus(`다음 회차 설정을 저장하지 못했습니다: ${message}`);
    console.error("[웹툰 도우미][자동 다음 화] 설정 저장 실패", {
      setting: key,
      message
    });
    try {
      updateNextEpisodeControls(
        (await getLocalStorage().get("settings")).settings || {}
      );
    } catch (refreshError) {
      console.error("[웹툰 도우미][자동 다음 화] 설정 복원 실패", {
        message: getErrorMessage(refreshError)
      });
    }
  } finally {
    control.disabled = false;
  }
};

const getActiveWebtoonTab = async () => {
  const [tab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true
  });

  if (
    !tab?.id ||
    !tab.url ||
    new URL(tab.url).origin !== "https://comic.naver.com"
  ) {
    throw new Error("네이버 웹툰 탭을 선택해 주세요.");
  }

  return tab;
};

const sendToTab = async (tabId, message) => {
  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    throw new Error(
      `페이지 메시지 전송 실패 (${message.type}): ${getErrorMessage(error)}`
    );
  }
  if (!response?.ok) {
    throw new Error(
      response?.error === undefined
        ? "웹툰 페이지에서 요청을 처리하지 못했습니다."
        : getErrorMessage(response.error)
    );
  }
  return response;
};

const saveSettings = async (changes) => {
  const storage = getLocalStorage();
  const stored = await storage.get("settings");
  const settings = stored.settings === undefined ? {} : stored.settings;

  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("저장된 설정 형식이 올바르지 않습니다.");
  }

  await storage.set({
    settings: { ...settings, ...changes }
  });
};

const toggleDarkMode = async () => {
  darkModeToggle.disabled = true;
  const nextEnabled = !darkModeEnabled;

  try {
    const tab = await getActiveWebtoonTab();
    await sendToTab(tab.id, {
      type: "WEBTOON_SET_DARK_MODE",
      enabled: nextEnabled
    });
    await saveSettings({ darkMode: nextEnabled });

    darkModeEnabled = nextEnabled;
    updateReaderButtons();
    setReaderStatus(
      nextEnabled ? "다크모드를 적용했습니다." : "라이트모드로 전환했습니다."
    );
    console.info("[웹툰 도우미][다크모드] 사용자 설정 변경 완료", {
      enabled: darkModeEnabled
    });
  } catch (error) {
    const message = getErrorMessage(error);
    setReaderStatus(message);
    console.error("[웹툰 도우미][다크모드] 설정 변경 실패", {
      enabled: nextEnabled,
      message
    });
  } finally {
    darkModeToggle.disabled = false;
  }
};

const updateScrollSpeed = async () => {
  let nextDuration;
  try {
    nextDuration = getSelectedScrollDuration();
    await saveSettings({ scrollSpeed: nextDuration });
    selectedScrollDurationMs = nextDuration;
    setReaderStatus(
      `자동 스크롤 속도를 ${nextDuration / 1000}초/장면으로 저장했습니다.`
    );
    console.info("[웹툰 도우미][읽기 도구] 자동 스크롤 속도 저장 완료", {
      durationMs: nextDuration,
      secondsPerScene: nextDuration / 1000
    });
  } catch (error) {
    const message = getErrorMessage(error);
    autoScrollSpeed.value = String(selectedScrollDurationMs);
    setReaderStatus(`스크롤 속도를 저장하지 못했습니다: ${message}`);
    console.error("[웹툰 도우미][읽기 도구] 자동 스크롤 속도 저장 실패", {
      durationMs: nextDuration,
      message
    });
  }
};

const stopAutoScroll = async () => {
  const stoppedTabId = autoScrollTabId;
  autoScrollRunId += 1;
  clearInterval(autoScrollPollTimer);
  autoScrollPollTimer = 0;
  autoScrollActive = false;
  autoScrollTabId = null;
  updateReaderButtons();
  setReaderStatus("자동 스크롤을 멈췄습니다.");

  if (stoppedTabId !== null) {
    try {
      await sendToTab(stoppedTabId, { type: "WEBTOON_STOP_SCROLL" });
    } catch (error) {
      const message = getErrorMessage(error);
      console.warn("[웹툰 도우미][자동 스크롤] 중지 상태 전달 실패", {
        message
      });
    }
  }
};

const watchAutoScrollState = (tabId, runId) => {
  clearInterval(autoScrollPollTimer);
  autoScrollPollTimer = window.setInterval(async () => {
    if (autoScrollRunId !== runId || pollRequestActive) {
      return;
    }

    pollRequestActive = true;
    try {
      const state = await sendToTab(tabId, {
        type: "WEBTOON_GET_READER_STATE"
      });
      if (!state.autoScrollActive) {
        clearInterval(autoScrollPollTimer);
        autoScrollPollTimer = 0;
        autoScrollActive = false;
        autoScrollTabId = null;
        updateReaderButtons();
        setReaderStatus(
          state.autoScrollPausedByUser
            ? "직접 스크롤해서 일시정지했습니다. 버튼이나 S 키로 다시 시작하세요."
            : "자동 스크롤이 끝났습니다."
        );
        console.info("[웹툰 도우미][자동 스크롤] 실행 종료 확인", {
          tabId,
          pausedByUser: state.autoScrollPausedByUser === true
        });
      }
    } catch (error) {
      const message = getErrorMessage(error);
      clearInterval(autoScrollPollTimer);
      autoScrollPollTimer = 0;
      if (autoScrollRunId === runId) {
        autoScrollActive = false;
        autoScrollTabId = null;
        updateReaderButtons();
        setReaderStatus(
          `자동 스크롤 상태를 확인하지 못했습니다: ${message}`
        );
        console.error("[웹툰 도우미][자동 스크롤] 상태 확인 실패", {
          tabId,
          message
        });
      }
    } finally {
      pollRequestActive = false;
    }
  }, 1000);
};

const runAutoScroll = async () => {
  const runId = ++autoScrollRunId;
  autoScrollActive = true;
  updateReaderButtons();

  try {
    const durationMs = getSelectedScrollDuration();
    const tab = await getActiveWebtoonTab();
    if (autoScrollRunId !== runId) {
      return;
    }

    autoScrollTabId = tab.id;
    const state = await sendToTab(tab.id, {
      type: "WEBTOON_GET_READER_STATE"
    });

    if (!state.episodePage) {
      throw new Error("자동 스크롤은 네이버 웹툰 화 페이지에서 사용할 수 없습니다.");
    }

    if (state.autoScrollActive) {
      autoScrollActive = true;
      setReaderStatus(
        `자동 스크롤 중 · ${durationMs / 1000}초/장면 · S 키로 정지`
      );
      watchAutoScrollState(tab.id, runId);
      updateReaderButtons();
      return;
    }

    const started = await sendToTab(tab.id, {
      type: "WEBTOON_START_SCROLL",
      durationMs
    });
    if (autoScrollRunId !== runId) {
      try {
        await sendToTab(tab.id, { type: "WEBTOON_STOP_SCROLL" });
      } catch (error) {
        console.warn("[웹툰 도우미][자동 스크롤] 취소 요청 정리 실패", {
          message: getErrorMessage(error)
        });
      }
      return;
    }

    autoScrollTabId = tab.id;
    if (!started.autoScrollActive) {
      throw new Error("페이지에서 자동 스크롤을 시작하지 못했습니다.");
    }

    autoScrollActive = true;
    updateReaderButtons();
    console.info("[웹툰 도우미][자동 스크롤] 장면 단위 스크롤 시작", {
      tabId: tab.id,
      durationMs,
      secondsPerScene: durationMs / 1000
    });
    setReaderStatus(
      `자동 스크롤 중 · ${durationMs / 1000}초/장면 · S 키로 정지`
    );
    watchAutoScrollState(tab.id, runId);
  } catch (error) {
    if (autoScrollRunId === runId) {
      const message = getErrorMessage(error);
      autoScrollActive = false;
      autoScrollTabId = null;
      updateReaderButtons();
      setReaderStatus(`자동 스크롤을 시작하지 못했습니다: ${message}`);
      console.error("[웹툰 도우미][자동 스크롤] 실행 실패", {
        message
      });
    }
  }
};

const toggleAutoScroll = () => {
  if (autoScrollActive) {
    stopAutoScroll();
  } else {
    runAutoScroll();
  }
};

const synchronizeReaderControls = () => {
  if (synchronizationPromise) {
    return synchronizationPromise;
  }

  synchronizationPromise = (async () => {
    try {
      const stored = await getLocalStorage().get("settings");
      const settings = stored.settings === undefined ? {} : stored.settings;
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
        throw new Error("저장된 설정 형식이 올바르지 않습니다.");
      }

      const savedDuration =
        settings.scrollSpeed === undefined
          ? DEFAULT_SCROLL_DURATION_MS
          : Number(settings.scrollSpeed);
      if (!SCROLL_DURATIONS_MS.has(savedDuration)) {
        throw new Error("저장된 자동 스크롤 속도가 올바르지 않습니다.");
      }

      darkModeEnabled = settings.darkMode === true;
      selectedScrollDurationMs = savedDuration;
      autoScrollSpeed.value = String(savedDuration);
      updateNextEpisodeControls(settings);
      updateReaderButtons();

      const tab = await getActiveWebtoonTab();
      const state = await sendToTab(tab.id, {
        type: "WEBTOON_GET_READER_STATE"
      });

      if (state.darkModeEnabled !== darkModeEnabled) {
        await sendToTab(tab.id, {
          type: "WEBTOON_SET_DARK_MODE",
          enabled: darkModeEnabled
        });
      }

      autoScrollActive = state.autoScrollActive;
      autoScrollTabId = state.autoScrollActive ? tab.id : null;
      updateReaderButtons();
      setReaderStatus(
        state.episodePage
          ? state.autoScrollActive
            ? `자동 스크롤 중 · ${savedDuration / 1000}초/장면 · S 키로 정지`
            : state.autoScrollPausedByUser
              ? "직접 스크롤해서 일시정지했습니다. 버튼이나 S 키로 다시 시작하세요."
              : "읽기 도구를 사용할 수 있습니다."
          : "자동 스크롤은 화 페이지에서 사용할 수 없습니다."
      );
      if (state.autoScrollActive) {
        watchAutoScrollState(tab.id, autoScrollRunId);
      } else {
        clearInterval(autoScrollPollTimer);
        autoScrollPollTimer = 0;
      }
      console.info("[웹툰 도우미][읽기 도구] 현재 탭 상태 확인", {
        darkModeEnabled,
        episodePage: state.episodePage,
        autoScrollActive,
        secondsPerScene: savedDuration / 1000
      });
      lastSynchronizationError = "";
    } catch (error) {
      const message = getErrorMessage(error);
      const needsPageReload =
        /페이지 메시지 전송 실패|Receiving end does not exist|message port closed/i.test(
          message
        );
      setReaderStatus(
        message.includes("저장소 권한")
          ? READER_STORAGE_PERMISSION_ERROR
          : needsPageReload
            ? "웹툰 탭을 새로고침한 뒤 읽기 도구를 다시 사용해 주세요."
            : message
      );
      if (message !== lastSynchronizationError) {
        lastSynchronizationError = message;
        const isExpectedInactiveState =
          needsPageReload || message.includes("네이버 웹툰 탭을 선택해 주세요");
        if (isExpectedInactiveState) {
          console.info(
            `[웹툰 도우미][읽기 도구] 페이지 상태 대기: ${message}`
          );
        } else {
          console.warn(
            `[웹툰 도우미][읽기 도구] 페이지 상태 확인 불가: ${message}`
          );
        }
      }
    }
  })().finally(() => {
    synchronizationPromise = null;
  });
  return synchronizationPromise;
};

darkModeToggle.addEventListener("click", toggleDarkMode);
autoScrollToggle.addEventListener("click", toggleAutoScroll);
autoScrollSpeed.addEventListener("change", updateScrollSpeed);
autoNextToggle.addEventListener("change", () =>
  saveNextEpisodeSetting(
    "autoNextEpisode",
    autoNextToggle.checked,
    autoNextToggle
  )
);
autoFreeNextToggle.addEventListener("change", () =>
  saveNextEpisodeSetting(
    "autoFreeNextEpisode",
    autoFreeNextToggle.checked,
    autoFreeNextToggle
  )
);
nextEpisodeDelay.addEventListener("change", () =>
  saveNextEpisodeSetting(
    "nextEpisodeDelaySeconds",
    Number(nextEpisodeDelay.value),
    nextEpisodeDelay
  )
);
episodeEndNoticeToggle.addEventListener("change", () =>
  saveNextEpisodeSetting(
    "episodeEndNotification",
    episodeEndNoticeToggle.checked,
    episodeEndNoticeToggle
  )
);
window.addEventListener("focus", synchronizeReaderControls);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    synchronizeReaderControls();
  }
});

if (chrome.storage?.onChanged?.addListener) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.settings) {
      return;
    }

    const settings = changes.settings.newValue || {};
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      console.error("[웹툰 도우미][읽기 도구] 저장된 설정 형식이 올바르지 않습니다.");
      return;
    }

    darkModeEnabled = settings.darkMode === true;
    try {
      updateNextEpisodeControls(settings);
    } catch (error) {
      console.error("[웹툰 도우미][자동 다음 화] 저장된 설정을 읽지 못했습니다.", {
        message: getErrorMessage(error)
      });
    }
    const durationMs =
      settings.scrollSpeed === undefined
        ? DEFAULT_SCROLL_DURATION_MS
        : Number(settings.scrollSpeed);
    if (SCROLL_DURATIONS_MS.has(durationMs)) {
      selectedScrollDurationMs = durationMs;
      autoScrollSpeed.value = String(durationMs);
    } else {
      console.error("[웹툰 도우미][읽기 도구] 저장된 속도 값을 사용할 수 없습니다.", {
        scrollSpeed: settings.scrollSpeed
      });
    }
    updateReaderButtons();
  });
}

synchronizeReaderControls();
