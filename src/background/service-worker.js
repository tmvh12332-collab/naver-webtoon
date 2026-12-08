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

  return {
    titleId,
    no: Number(episodeNo),
    title: episode.title.trim(),
    episodeTitle: episode.episodeTitle.trim(),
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
    ...(titles[episode.titleId] || {}),
    title: episode.title,
    genres: episode.genres,
    lastReadNo: episode.no,
    lastReadAt: readAt,
    lastReadUrl: episode.url
  };

  await chrome.storage.local.set({ history, titles });

  return {
    titleId: episode.titleId,
    episodeNo: episode.no,
    historyCount: history.length,
    updatedExisting: isUpdate
  };
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "WEBTOON_EPISODE_READ") {
    return false;
  }

  const saveOperation = writeQueue.then(() => {
    const episode = validateEpisodeMessage(message, sender);
    return saveEpisodeRead(episode);
  });
  writeQueue = saveOperation.then(
    () => undefined,
    () => undefined
  );

  saveOperation
    .then((result) => {
      console.info("[웹툰 도우미][읽음 기록] 저장 완료", result);
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      console.error("[웹툰 도우미][읽음 기록] 저장 실패", {
        message: error.message
      });
      sendResponse({ ok: false, error: "episode_save_failed" });
    });

  return true;
});
