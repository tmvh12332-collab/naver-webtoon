const currentUrl = new URL(location.href);
const titleId = currentUrl.searchParams.get("titleId");
const episodeNo = currentUrl.searchParams.get("no");
const title = document.querySelector("#titleName_toolbar")?.textContent.trim();
const episodeTitle = document.querySelector("#subTitle_toolbar")?.textContent.trim();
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

if (
  currentUrl.pathname !== "/webtoon/detail" ||
  !/^\d+$/.test(titleId || "") ||
  !/^\d+$/.test(episodeNo || "") ||
  !title ||
  !episodeTitle
) {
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
    genres
  };

  console.info("[웹툰 도우미][읽음 기록] 화 정보 감지", {
    titleId: episode.titleId,
    episodeNo: episode.no,
    title: episode.title,
    episodeTitle: episode.episodeTitle,
    genres: episode.genres
  });

  chrome.runtime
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
    })
    .catch((error) => {
      console.error("[웹툰 도우미][읽음 기록] 저장 요청 실패", {
        titleId: episode.titleId,
        episodeNo: episode.no,
        message: error.message
      });
    });
}
