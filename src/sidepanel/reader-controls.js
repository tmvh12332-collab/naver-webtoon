const darkModeToggle = document.querySelector("#dark-mode-toggle");
const autoScrollToggle = document.querySelector("#auto-scroll-toggle");
const readerStatus = document.querySelector("#reader-status");
const SCROLL_DURATION_MS = 7000;
const READER_STORAGE_PERMISSION_ERROR =
  "저장소 권한이 없습니다. chrome://extensions에서 확장 프로그램을 새로고침해 주세요.";

const getLocalStorage = () => {
  if (!chrome.storage?.local) {
    throw new Error(READER_STORAGE_PERMISSION_ERROR);
  }
  return chrome.storage.local;
};

let darkModeEnabled = false;
let autoScrollActive = false;
let autoScrollRunId = 0;
let autoScrollTabId = null;

const setReaderStatus = (message) => {
  readerStatus.textContent = message;
};

const updateReaderButtons = () => {
  darkModeToggle.setAttribute("aria-pressed", String(darkModeEnabled));
  darkModeToggle.textContent = darkModeEnabled
    ? "다크모드 끄기"
    : "다크모드 켜기";
  autoScrollToggle.setAttribute("aria-pressed", String(autoScrollActive));
  autoScrollToggle.textContent = autoScrollActive
    ? "자동 스크롤 멈춤"
    : "자동 스크롤 시작";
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
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (!response?.ok) {
    throw new Error(response?.error || "웹툰 페이지에서 요청을 처리하지 못했습니다.");
  }
  return response;
};

const saveDarkModeSetting = async (enabled) => {
  const storage = getLocalStorage();
  const stored = await storage.get("settings");
  const settings = stored.settings === undefined ? {} : stored.settings;

  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("저장된 설정 형식이 올바르지 않습니다.");
  }

  await storage.set({
    settings: { ...settings, darkMode: enabled }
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
    await saveDarkModeSetting(nextEnabled);

    darkModeEnabled = nextEnabled;
    updateReaderButtons();
    setReaderStatus(nextEnabled ? "다크모드를 적용했습니다." : "기본 화면으로 돌아왔습니다.");
    console.info("[웹툰 도우미][다크모드] 사용자 설정 변경 완료", {
      enabled: darkModeEnabled
    });
  } catch (error) {
    setReaderStatus(error.message);
    console.error("[웹툰 도우미][다크모드] 설정 변경 실패", {
      enabled: nextEnabled,
      message: error.message
    });
  } finally {
    darkModeToggle.disabled = false;
  }
};

const stopAutoScroll = async () => {
  const stoppedTabId = autoScrollTabId;
  autoScrollRunId += 1;
  autoScrollActive = false;
  autoScrollTabId = null;
  updateReaderButtons();
  setReaderStatus("자동 스크롤을 멈췄습니다.");

  if (stoppedTabId !== null) {
    try {
      await sendToTab(stoppedTabId, { type: "WEBTOON_STOP_SCROLL" });
    } catch (error) {
      console.warn("[웹툰 도우미][자동 스크롤] 중지 상태 전달 실패", {
        message: error.message
      });
    }
  }
};

const runAutoScroll = async () => {
  const runId = ++autoScrollRunId;
  autoScrollActive = true;
  updateReaderButtons();

  try {
    const tab = await getActiveWebtoonTab();
    if (autoScrollRunId !== runId) {
      return;
    }

    autoScrollTabId = tab.id;
    const state = await sendToTab(tab.id, {
      type: "WEBTOON_GET_READER_STATE"
    });

    if (!state.episodePage) {
      throw new Error("자동 스크롤은 네이버 웹툰 화 페이지에서 사용할 수 있습니다.");
    }

    console.info("[웹툰 도우미][자동 스크롤] 장면 단위 스크롤 시작", {
      tabId: tab.id,
      durationMs: SCROLL_DURATION_MS
    });

    while (autoScrollRunId === runId) {
      const scene = await sendToTab(tab.id, {
        type: "WEBTOON_GET_NEXT_SCENE"
      });

      if (scene.done) {
        setReaderStatus("마지막 장면까지 읽었습니다.");
        console.info("[웹툰 도우미][자동 스크롤] 화의 마지막 장면 도달", {
          totalScenes: scene.total
        });
        break;
      }

      setReaderStatus(
        `${scene.index + 1}/${scene.total} 장면을 ${
          SCROLL_DURATION_MS / 1000
        }초 동안 천천히 이동 중입니다.`
      );

      const scrollResult = await sendToTab(tab.id, {
        type: "WEBTOON_SCROLL_SCENE",
        index: scene.index,
        durationMs: SCROLL_DURATION_MS
      });

      if (scrollResult.stopped) {
        break;
      }
    }
  } catch (error) {
    if (autoScrollRunId === runId) {
      setReaderStatus(`자동 스크롤을 시작하지 못했습니다: ${error.message}`);
      console.error("[웹툰 도우미][자동 스크롤] 실행 실패", {
        message: error.message
      });
    }
  } finally {
    if (autoScrollRunId === runId) {
      autoScrollActive = false;
      autoScrollTabId = null;
      updateReaderButtons();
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

const synchronizeReaderControls = async () => {
  try {
    const stored = await getLocalStorage().get("settings");
    darkModeEnabled = stored.settings?.darkMode === true;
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
    updateReaderButtons();
    setReaderStatus(
      state.episodePage
        ? "읽기 도구를 사용할 수 있습니다."
        : "자동 스크롤은 화 페이지에서 사용할 수 있습니다."
    );
    console.info("[웹툰 도우미][읽기 도구] 현재 탭 상태 확인", {
      darkModeEnabled,
      episodePage: state.episodePage,
      autoScrollActive
    });
  } catch (error) {
    setReaderStatus(
      error.message.includes("저장소 권한")
        ? READER_STORAGE_PERMISSION_ERROR
        : "네이버 웹툰 페이지를 새로고침한 뒤 읽기 도구를 사용해 주세요."
    );
    console.warn("[웹툰 도우미][읽기 도구] 페이지 상태 확인 불가", {
      message: error.message
    });
  }
};

darkModeToggle.addEventListener("click", toggleDarkMode);
autoScrollToggle.addEventListener("click", toggleAutoScroll);
window.addEventListener("focus", synchronizeReaderControls);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    synchronizeReaderControls();
  }
});

synchronizeReaderControls();
