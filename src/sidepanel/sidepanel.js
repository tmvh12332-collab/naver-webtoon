const historyStatus = document.querySelector("#history-status");
const historyList = document.querySelector("#history-list");
const refreshHistoryButton = document.querySelector("#refresh-history");
const HISTORY_LIMIT = 20;
const HISTORY_STORAGE_PERMISSION_ERROR =
  "저장소 권한이 없습니다. chrome://extensions에서 확장 프로그램을 새로고침한 뒤 네이버 웹툰 탭도 새로고침해 주세요.";

const getEpisodeUrl = (entry) => {
  try {
    const url = new URL(entry.url);
    const matchesEpisode =
      url.origin === "https://comic.naver.com" &&
      url.pathname === "/webtoon/detail" &&
      url.searchParams.get("titleId") === entry.titleId &&
      url.searchParams.get("no") === String(entry.no);

    return matchesEpisode ? url.href : null;
  } catch {
    return null;
  }
};

const createHistoryItem = (entry) => {
  const item = document.createElement("li");
  const url = getEpisodeUrl(entry);

  if (!url) {
    return null;
  }

  const link = document.createElement("a");
  const title = document.createElement("span");
  const episodeTitle = document.createElement("span");
  const readAt = document.createElement("time");
  const readDate = new Date(entry.readAt);

  link.href = url;
  link.target = "_blank";
  link.rel = "noreferrer";

  title.className = "history-title";
  title.textContent = entry.title;
  episodeTitle.className = "episode-title";
  episodeTitle.textContent = entry.episodeTitle;
  readAt.className = "read-at";
  readAt.dateTime = entry.readAt;
  readAt.textContent = Number.isNaN(readDate.getTime())
    ? "읽은 날짜 정보 없음"
    : new Intl.DateTimeFormat("ko-KR", {
        dateStyle: "medium",
        timeStyle: "short"
      }).format(readDate);

  link.append(title, episodeTitle, readAt);
  item.className = "history-item";
  item.append(link);
  return item;
};

const renderHistory = async () => {
  historyStatus.textContent = "기록을 불러오는 중입니다.";
  historyList.replaceChildren();

  try {
    if (!chrome.storage?.local) {
      throw new Error(HISTORY_STORAGE_PERMISSION_ERROR);
    }

    const stored = await chrome.storage.local.get("history");
    const history = stored.history === undefined ? [] : stored.history;

    if (!Array.isArray(history)) {
      throw new Error("저장된 읽기 기록 형식이 올바르지 않습니다.");
    }

    const seenTitles = new Set();
    const latestEntries = [...history]
      .sort((first, second) => Date.parse(second.readAt) - Date.parse(first.readAt))
      .filter((entry) => {
        if (!getEpisodeUrl(entry) || seenTitles.has(entry.titleId)) {
          return false;
        }

        seenTitles.add(entry.titleId);
        return true;
      })
      .slice(0, HISTORY_LIMIT);
    let displayedCount = 0;

    for (const entry of latestEntries) {
      const item = createHistoryItem(entry);
      if (item) {
        historyList.append(item);
        displayedCount += 1;
      }
    }

    if (displayedCount === 0) {
      historyStatus.textContent =
        history.length === 0
          ? "아직 읽은 기록이 없습니다. 네이버 웹툰 화 페이지를 열면 자동으로 저장됩니다."
          : "표시할 수 있는 읽기 기록이 없습니다.";
    } else {
      historyStatus.textContent = `최근 ${displayedCount}개 작품의 기록입니다.`;
    }

    console.info("[웹툰 도우미][이어보기] 목록 표시 완료", {
      historyCount: history.length,
      displayedCount
    });
  } catch (error) {
    historyStatus.textContent = error.message.includes("저장소 권한")
      ? HISTORY_STORAGE_PERMISSION_ERROR
      : "읽기 기록을 불러오지 못했습니다. 사이드 패널을 다시 열어 주세요.";
    console.error("[웹툰 도우미][이어보기] 기록 조회 실패", {
      message: error.message
    });
  }
};

refreshHistoryButton.addEventListener("click", renderHistory);

if (chrome.storage?.onChanged?.addListener) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.history) {
      renderHistory();
    }
  });
} else {
  console.warn("[웹툰 도우미][이어보기] 저장소 변경 이벤트를 사용할 수 없습니다.", {
    fallback: "refresh-button-and-focus"
  });
  window.addEventListener("focus", renderHistory);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      renderHistory();
    }
  });
}

renderHistory();
