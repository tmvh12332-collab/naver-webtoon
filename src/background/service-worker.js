let writeQueue = Promise.resolve();

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .then(() => {
    console.info("[웹툰 도우미][사이드 패널] 툴바 클릭 열기 설정 완료");
  })
  .catch((error) => {
    console.error(
      "[웹툰 도우미][사이드 패널] 툴바 클릭 동작 설정 실패",
      error
    );
  });

const validateEpisodeMessage = (message, sender) => {
  if (!sender.url) {
    throw new Error("발신 페이지 주소를 확인할 수 없습니다.");
  }

  const senderUrl = new URL(sender.url);
  const episode = message.episode;
  const titleId = senderUrl.searchParams.get("titleId");
  const episodeNo = senderUrl.searchParams.get("no");

  if (
    senderUrl.origin !== "https://comic.naver.com" ||
    senderUrl.pathname !== "/webtoon/detail" ||
    !/^\d+$/.test(titleId || "") ||
    !/^\d+$/.test(episodeNo || "")
  ) {
    throw new Error("지원하지 않는 웹툰 화 페이지입니다.");
  }

  if (
    !episode ||
    episode.titleId !== titleId ||
    String(episode.no) !== episodeNo ||
    typeof episode.title !== "string" ||
    !episode.title.trim() ||
    typeof episode.episodeTitle !== "string" ||
    !episode.episodeTitle.trim() ||
    episode.title.length > 200 ||
    episode.episodeTitle.length > 200 ||
    !Array.isArray(episode.genres) ||
    episode.genres.length > 30 ||
    episode.genres.some(
      (genre) => typeof genre !== "string" || genre.length > 60
    )
  ) {
    throw new Error("웹툰 화 정보가 올바르지 않습니다.");
  }

  let thumbnail = null;
  if (typeof episode.thumbnail === "string" && episode.thumbnail) {
    try {
      const thumbnailUrl = new URL(episode.thumbnail);
      if (
        thumbnailUrl.protocol === "https:" &&
        ["image-comic.pstatic.net", "shared-comic.pstatic.net"].includes(
          thumbnailUrl.hostname
        ) &&
        thumbnailUrl.pathname.length > 1 &&
        !/\/(?:static|icon|badge|logo)\b/i.test(thumbnailUrl.pathname)
      ) {
        thumbnail = thumbnailUrl.href;
      }
    } catch {
      thumbnail = null;
    }
  }

  return {
    titleId,
    no: Number(episodeNo),
    title: episode.title.trim(),
    episodeTitle: episode.episodeTitle.trim(),
    thumbnail,
    genres: [
      ...new Set(episode.genres.map((genre) => genre.trim()).filter(Boolean))
    ],
    url: senderUrl.href
  };
};

const saveEpisodeRead = async (episode) => {
  const stored = await chrome.storage.local.get(["history", "titles"]);
  const history = stored.history === undefined ? [] : stored.history;
  const titles = stored.titles === undefined ? {} : stored.titles;

  if (
    !Array.isArray(history) ||
    !titles ||
    typeof titles !== "object" ||
    Array.isArray(titles)
  ) {
    throw new Error("저장된 읽기 기록 형식이 올바르지 않습니다.");
  }

  const existingTitle = titles[episode.titleId] || {};
  if (
    !existingTitle ||
    typeof existingTitle !== "object" ||
    Array.isArray(existingTitle)
  ) {
    throw new Error("저장된 웹툰 정보 형식이 올바르지 않습니다.");
  }
  const isSameEpisode = Number(existingTitle.lastReadNo) === episode.no;
  const previousProgress = Number(existingTitle.lastReadProgress);
  const previousScrollY = Number(existingTitle.lastReadScrollY);
  if (
    isSameEpisode &&
    ((existingTitle.lastReadProgress !== undefined &&
      (!Number.isFinite(previousProgress) ||
        previousProgress < 0 ||
        previousProgress > 100)) ||
      (existingTitle.lastReadScrollY !== undefined &&
        (!Number.isFinite(previousScrollY) || previousScrollY < 0)))
  ) {
    throw new Error("저장된 읽은 위치 형식이 올바르지 않습니다.");
  }

  const readAt = new Date().toISOString();
  const entry = { ...episode, readAt };
  const existingIndex = history.findIndex(
    (item) =>
      item &&
      item.titleId === episode.titleId &&
      Number(item.no) === episode.no
  );
  const isUpdate = existingIndex !== -1;

  if (isUpdate) {
    history[existingIndex] = entry;
  } else {
    history.push(entry);
  }

  titles[episode.titleId] = {
    ...existingTitle,
    title: episode.title,
    thumbnail: episode.thumbnail || existingTitle.thumbnail || null,
    genres: episode.genres,
    lastReadNo: episode.no,
    lastReadAt: readAt,
    lastReadUrl: episode.url,
    lastReadProgress:
      isSameEpisode
        ? existingTitle.lastReadProgress === undefined
          ? 0
          : previousProgress
        : 0,
    lastReadScrollY:
      isSameEpisode
        ? existingTitle.lastReadScrollY === undefined
          ? 0
          : previousScrollY
        : 0
  };

  await chrome.storage.local.set({ history, titles });

  return {
    titleId: episode.titleId,
    episodeNo: episode.no,
    historyCount: history.length,
    updatedExisting: isUpdate
  };
};

const validateProgressMessage = (message, sender) => {
  if (!sender.url) {
    throw new Error("발신 페이지 주소를 확인할 수 없습니다.");
  }

  const senderUrl = new URL(sender.url);
  const titleId = senderUrl.searchParams.get("titleId");
  const episodeNo = senderUrl.searchParams.get("no");

  if (
    senderUrl.origin !== "https://comic.naver.com" ||
    senderUrl.pathname !== "/webtoon/detail" ||
    !/^\d+$/.test(titleId || "") ||
    !/^\d+$/.test(episodeNo || "") ||
    message.titleId !== titleId ||
    String(message.no) !== episodeNo ||
    typeof message.progress !== "number" ||
    !Number.isFinite(message.progress) ||
    message.progress < 0 ||
    message.progress > 100 ||
    typeof message.scrollY !== "number" ||
    !Number.isFinite(message.scrollY) ||
    message.scrollY < 0
  ) {
    throw new Error("읽은 위치 정보가 올바르지 않습니다.");
  }

  return {
    titleId,
    no: Number(episodeNo),
    progress: Math.round(message.progress),
    scrollY: Math.round(message.scrollY),
    url: senderUrl.href
  };
};

const saveEpisodeProgress = async (position) => {
  const stored = await chrome.storage.local.get("titles");
  const titles = stored.titles === undefined ? {} : stored.titles;
  if (!titles || typeof titles !== "object" || Array.isArray(titles)) {
    throw new Error("저장된 웹툰 정보 형식이 올바르지 않습니다.");
  }

  const title = titles[position.titleId];
  if (
    !title ||
    typeof title !== "object" ||
    Array.isArray(title) ||
    Number(title.lastReadNo) !== position.no
  ) {
    return { titleId: position.titleId, episodeNo: position.no, ignored: true };
  }

  titles[position.titleId] = {
    ...title,
    lastReadProgress: position.progress,
    lastReadScrollY: position.scrollY,
    lastReadUrl: position.url
  };
  await chrome.storage.local.set({ titles });

  return {
    titleId: position.titleId,
    episodeNo: position.no,
    progress: position.progress,
    updated: true
  };
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message?.type !== "WEBTOON_EPISODE_READ" &&
    message?.type !== "WEBTOON_READING_PROGRESS"
  ) {
    return false;
  }

  const saveOperation = writeQueue.then(() => {
    if (message.type === "WEBTOON_READING_PROGRESS") {
      const position = validateProgressMessage(message, sender);
      return saveEpisodeProgress(position);
    }

    const episode = validateEpisodeMessage(message, sender);
    return saveEpisodeRead(episode);
  });
  writeQueue = saveOperation.then(
    () => undefined,
    () => undefined
  );

  saveOperation
    .then((result) => {
      if (message.type === "WEBTOON_EPISODE_READ") {
        console.info("[웹툰 도우미][읽음 기록] 저장 완료", result);
      }
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      console.error("[웹툰 도우미][읽기 데이터] 저장 실패", {
        operation: message.type,
        message: error.message
      });
      sendResponse({
        ok: false,
        error:
          message.type === "WEBTOON_READING_PROGRESS"
            ? "reading_progress_save_failed"
            : "episode_save_failed"
      });
    });

  return true;
});
