const currentUrl = new URL(location.href);
const titleId = currentUrl.searchParams.get("titleId");
const episodeNo = currentUrl.searchParams.get("no");
const title = document.querySelector("#titleName_toolbar")?.textContent.trim();
const episodeTitle = document.querySelector("#subTitle_toolbar")?.textContent.trim();
const thumbnail = document.querySelector('meta[property="og:image"]')?.content || "";
const genres = [
  ...new Set(
    Array.from(
      document.querySelectorAll(
        '[class*="UserAction__tag_area"] [class*="TagGroup__tag--"]'
      )
    )
      .map((tag) => tag.textContent.trim().replace(/^#/, ""))
      .filter(Boolean)
  )
];

const isEpisodePage =
  currentUrl.pathname === "/webtoon/detail" &&
  /^\d+$/.test(titleId || "") &&
  /^\d+$/.test(episodeNo || "") &&
  Boolean(title) &&
  Boolean(episodeTitle);

if (!isEpisodePage) {
  console.warn("[웹툰 도우미][읽음 기록] 화 정보를 찾지 못했습니다", {
    pathname: currentUrl.pathname,
    hasTitleId: Boolean(titleId),
    hasEpisodeNo: Boolean(episodeNo),
    hasTitle: Boolean(title),
    hasEpisodeTitle: Boolean(episodeTitle)
  });
} else {
  const episode = {
    titleId,
    no: Number(episodeNo),
    title,
    episodeTitle,
    thumbnail,
    genres
  };
  let savedProgress = null;
  let savedScrollY = null;
  let lastLoggedProgressBucket = -1;
  let progressSaveErrorLogged = false;
  let progressTimer = 0;
  let progressSaveQueue = Promise.resolve();
  let episodeSavePromise = Promise.resolve();

  const removeResumeMarker = () => {
    if (location.hash === "#webtoon-helper-resume") {
      history.replaceState(
        history.state,
        "",
        `${location.pathname}${location.search}`
      );
    }
  };

  const restoreSavedPosition = async () => {
    if (location.hash !== "#webtoon-helper-resume") {
      return;
    }

    try {
      const stored = await chrome.storage.local.get("titles");
      const titleData = stored.titles?.[titleId];
      if (!titleData || Number(titleData.lastReadNo) !== episode.no) {
        removeResumeMarker();
        return;
      }

      await new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });

      const maxScrollY = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const storedScrollY = Number(titleData.lastReadScrollY);
      const progress = Number(titleData.lastReadProgress);
      const targetY =
        Number.isFinite(storedScrollY) && storedScrollY > 0
          ? Math.min(maxScrollY, storedScrollY)
          : Math.round(
              maxScrollY *
                (Number.isFinite(progress)
                  ? Math.min(100, Math.max(0, progress))
                  : 0) /
                100
            );

      window.scrollTo(0, targetY);
      removeResumeMarker();
      console.info("[웹툰 도우미][이어보기] 마지막 읽은 위치 복원 완료", {
        titleId,
        episodeNo: episode.no,
        progress: Number.isFinite(progress) ? Math.round(progress) : 0,
        scrollY: targetY
      });
    } catch (error) {
      console.error("[웹툰 도우미][이어보기] 읽은 위치 복원 실패", {
        titleId,
        episodeNo: episode.no,
        message: error.message
      });
    }
  };

  const saveReadingProgress = () => {
    const scrollY = Math.max(0, Math.round(window.scrollY));
    const maxScrollY = Math.max(
      0,
      document.documentElement.scrollHeight - window.innerHeight
    );
    const progress =
      maxScrollY === 0 ? 0 : Math.round((scrollY / maxScrollY) * 100);

    if (
      savedProgress === progress &&
      savedScrollY !== null &&
      Math.abs(savedScrollY - scrollY) < 200
    ) {
      return progressSaveQueue;
    }

    const saveOperation = progressSaveQueue.then(async () => {
      const episodeSaved = await episodeSavePromise;
      if (!episodeSaved) {
        return;
      }
      await restorePromise;
      const response = await chrome.runtime.sendMessage({
        type: "WEBTOON_READING_PROGRESS",
        titleId,
        no: episode.no,
        progress,
        scrollY
      });
      if (!response?.ok) {
        throw new Error(response?.error || "reading_progress_save_failed");
      }

      savedProgress = progress;
      savedScrollY = scrollY;
      progressSaveErrorLogged = false;
      const progressBucket = Math.floor(progress / 10);
      if (progressBucket > lastLoggedProgressBucket) {
        lastLoggedProgressBucket = progressBucket;
        console.info("[웹툰 도우미][읽은 위치] 진행률 저장 완료", {
          titleId,
          episodeNo: episode.no,
          progress
        });
      }
    });

    progressSaveQueue = saveOperation.catch((error) => {
      if (!progressSaveErrorLogged) {
        progressSaveErrorLogged = true;
        console.error("[웹툰 도우미][읽은 위치] 진행률 저장 실패", {
          titleId,
          episodeNo: episode.no,
          message: error.message
        });
      }
    });
    return progressSaveQueue;
  };

  let restorePromise = restoreSavedPosition();

  console.info("[웹툰 도우미][읽음 기록] 화 정보 감지", {
    titleId: episode.titleId,
    episodeNo: episode.no,
    title: episode.title,
    episodeTitle: episode.episodeTitle,
    genres: episode.genres
  });

  episodeSavePromise = chrome.runtime
    .sendMessage({ type: "WEBTOON_EPISODE_READ", episode })
    .then((response) => {
      if (!response?.ok) {
        throw new Error(response?.error || "episode_save_failed");
      }

      console.info("[웹툰 도우미][읽음 기록] 저장 응답 확인", {
        titleId: response.titleId,
        episodeNo: response.episodeNo,
        historyCount: response.historyCount,
        updatedExisting: response.updatedExisting
      });
      return true;
    })
    .catch((error) => {
      console.error("[웹툰 도우미][읽음 기록] 저장 요청 실패", {
        titleId: episode.titleId,
        episodeNo: episode.no,
        message: error.message
      });
      return false;
    });

  const scheduleProgressSave = () => {
    clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      progressTimer = 0;
      saveReadingProgress();
    }, 800);
  };

  window.addEventListener("scroll", scheduleProgressSave, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      clearTimeout(progressTimer);
      progressTimer = 0;
      saveReadingProgress();
    }
  });
  window.addEventListener("pagehide", () => {
    clearTimeout(progressTimer);
    progressTimer = 0;
    saveReadingProgress();
  });

  restorePromise
    .then(() => saveReadingProgress())
    .catch((error) => {
      console.error("[웹툰 도우미][이어보기] 위치 초기화 실패", {
        titleId,
        episodeNo: episode.no,
        message: error.message
      });
    });
}
