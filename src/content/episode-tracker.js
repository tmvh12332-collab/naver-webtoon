(() => {
  let activeSession = null;
  let lastCheckedHref = "";
  let routeVersion = 0;

  const parseEpisodeRoute = (href) => {
    try {
      const url = new URL(href);
      const titleId = url.searchParams.get("titleId");
      const episodeNo = url.searchParams.get("no");
      if (
        url.origin !== "https://comic.naver.com" ||
        url.pathname !== "/webtoon/detail" ||
        !/^\d+$/.test(titleId || "") ||
        !/^\d+$/.test(episodeNo || "")
      ) {
        return null;
      }
      return {
        url,
        titleId,
        no: Number(episodeNo),
        episodeNoText: episodeNo
      };
    } catch {
      return null;
    }
  };

  const readEpisodeMetadata = () => {
    const title = document
      .querySelector("#titleName_toolbar")
      ?.textContent.trim();
    const episodeTitle = document
      .querySelector("#subTitle_toolbar")
      ?.textContent.trim();
    const thumbnail =
      document.querySelector('meta[property="og:image"]')?.content || "";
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

    return {
      title: title || "",
      episodeTitle: episodeTitle || "",
      thumbnail,
      genres
    };
  };

  const waitForEpisodeMetadata = async (
    route,
    previousEpisodeTitle,
    version
  ) => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (version !== routeVersion || location.href !== route.url.href) {
        return null;
      }
      const metadata = readEpisodeMetadata();
      const subtitleChanged =
        !previousEpisodeTitle ||
        metadata.episodeTitle !== previousEpisodeTitle ||
        attempt >= 6;
      if (metadata.title && metadata.episodeTitle && subtitleChanged) {
        return metadata;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 200));
    }

    if (version !== routeVersion || location.href !== route.url.href) {
      return null;
    }
    const fallbackMetadata = readEpisodeMetadata();
    return fallbackMetadata.title && fallbackMetadata.episodeTitle
      ? fallbackMetadata
      : null;
  };

  const flushActiveProgress = () => {
    if (!activeSession) {
      return;
    }
    clearTimeout(activeSession.progressTimer);
    activeSession.progressTimer = 0;
    void activeSession.saveReadingProgress();
  };

  const startEpisodeSession = async (route, previousEpisodeTitle, version) => {
    const metadata = await waitForEpisodeMetadata(
      route,
      previousEpisodeTitle,
      version
    );
    if (!metadata) {
      if (version === routeVersion && location.href === route.url.href) {
        const current = readEpisodeMetadata();
        console.warn("[웹툰 도우미][읽음 기록] 화 정보를 찾지 못했습니다", {
          pathname: route.url.pathname,
          hasTitleId: Boolean(route.titleId),
          hasEpisodeNo: Boolean(route.episodeNoText),
          hasTitle: Boolean(current.title),
          hasEpisodeTitle: Boolean(current.episodeTitle)
        });
      }
      return;
    }

    const episode = {
      titleId: route.titleId,
      no: route.no,
      title: metadata.title,
      episodeTitle: metadata.episodeTitle,
      thumbnail: metadata.thumbnail,
      genres: metadata.genres
    };

    const session = {
      episode,
      savedProgress: null,
      savedScrollY: null,
      lastLoggedProgressBucket: -1,
      progressSaveErrorLogged: false,
      progressTimer: 0,
      progressSaveQueue: Promise.resolve(),
      episodeSavePromise: Promise.resolve(false),
      restorePromise: Promise.resolve(),
      saveReadingProgress: async () => undefined
    };
    activeSession = session;

    const isCurrentSession = () =>
      activeSession === session && version === routeVersion;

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
        if (!isCurrentSession()) {
          return;
        }
        const titleData = stored.titles?.[episode.titleId];
        if (!titleData || Number(titleData.lastReadNo) !== episode.no) {
          removeResumeMarker();
          return;
        }

        await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
        if (!isCurrentSession()) {
          return;
        }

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
                (maxScrollY *
                  (Number.isFinite(progress)
                    ? Math.min(100, Math.max(0, progress))
                    : 0)) /
                  100
              );

        window.scrollTo(0, targetY);
        removeResumeMarker();
        console.info("[웹툰 도우미][이어보기] 마지막 읽은 위치 복원 완료", {
          titleId: episode.titleId,
          episodeNo: episode.no,
          progress: Number.isFinite(progress) ? Math.round(progress) : 0,
          scrollY: targetY
        });
      } catch (error) {
        console.error("[웹툰 도우미][이어보기] 읽은 위치 복원 실패", {
          titleId: episode.titleId,
          episodeNo: episode.no,
          message: error.message
        });
      }
    };

    session.saveReadingProgress = () => {
      if (!isCurrentSession()) {
        return session.progressSaveQueue;
      }

      const scrollY = Math.max(0, Math.round(window.scrollY));
      const maxScrollY = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const progress =
        maxScrollY === 0 ? 0 : Math.round((scrollY / maxScrollY) * 100);

      if (
        session.savedProgress === progress &&
        session.savedScrollY !== null &&
        Math.abs(session.savedScrollY - scrollY) < 200
      ) {
        return session.progressSaveQueue;
      }

      const saveOperation = session.progressSaveQueue.then(async () => {
        const episodeSaved = await session.episodeSavePromise;
        if (!episodeSaved || !isCurrentSession()) {
          return;
        }
        await session.restorePromise;
        if (!isCurrentSession()) {
          return;
        }
        const response = await chrome.runtime.sendMessage({
          type: "WEBTOON_READING_PROGRESS",
          titleId: episode.titleId,
          no: episode.no,
          progress,
          scrollY
        });
        if (!response?.ok) {
          throw new Error(response?.error || "reading_progress_save_failed");
        }

        session.savedProgress = progress;
        session.savedScrollY = scrollY;
        session.progressSaveErrorLogged = false;
        const progressBucket = Math.floor(progress / 10);
        if (progressBucket > session.lastLoggedProgressBucket) {
          session.lastLoggedProgressBucket = progressBucket;
          console.info("[웹툰 도우미][읽은 위치] 진행률 저장 완료", {
            titleId: episode.titleId,
            episodeNo: episode.no,
            progress
          });
        }
      });

      session.progressSaveQueue = saveOperation.catch((error) => {
        if (!session.progressSaveErrorLogged) {
          session.progressSaveErrorLogged = true;
          console.error("[웹툰 도우미][읽은 위치] 진행률 저장 실패", {
            titleId: episode.titleId,
            episodeNo: episode.no,
            message: error.message
          });
        }
      });
      return session.progressSaveQueue;
    };

    session.restorePromise = restoreSavedPosition();

    console.info("[웹툰 도우미][읽음 기록] 화 정보 감지", {
      titleId: episode.titleId,
      episodeNo: episode.no,
      title: episode.title,
      episodeTitle: episode.episodeTitle,
      genres: episode.genres
    });

    session.episodeSavePromise = chrome.runtime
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

    session.restorePromise
      .then(() => session.saveReadingProgress())
      .catch((error) => {
        console.error("[웹툰 도우미][이어보기] 위치 초기화 실패", {
          titleId: episode.titleId,
          episodeNo: episode.no,
          message: error.message
        });
      });
  };

  const syncRoute = () => {
    if (location.href === lastCheckedHref) {
      return;
    }
    lastCheckedHref = location.href;
    const previousEpisodeTitle = activeSession?.episode.episodeTitle || "";
    flushActiveProgress();
    activeSession = null;
    routeVersion += 1;
    const version = routeVersion;

    const route = parseEpisodeRoute(location.href);
    if (!route) {
      return;
    }
    void startEpisodeSession(route, previousEpisodeTitle, version);
  };

  const scheduleProgressSave = () => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    clearTimeout(session.progressTimer);
    session.progressTimer = setTimeout(() => {
      session.progressTimer = 0;
      void session.saveReadingProgress();
    }, 800);
  };

  window.addEventListener("scroll", scheduleProgressSave, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushActiveProgress();
    }
  });
  window.addEventListener("pagehide", flushActiveProgress);
  window.addEventListener("popstate", syncRoute);
  window.addEventListener("hashchange", syncRoute);
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener("currententrychange", syncRoute);
  }
  const routeObserver = new MutationObserver(() => {
    if (location.href !== lastCheckedHref) {
      syncRoute();
    }
  });
  routeObserver.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  syncRoute();
})();
