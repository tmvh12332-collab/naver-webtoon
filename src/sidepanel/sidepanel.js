const titleCount = document.querySelector("#title-count");
const episodeCount = document.querySelector("#episode-count");
const weekCount = document.querySelector("#week-count");
const mostReadTitle = document.querySelector("#most-read-title");
const resumeCard = document.querySelector("#resume-card");
const resumeThumbnail = document.querySelector("#resume-thumbnail");
const resumeEmpty = document.querySelector("#resume-empty");
const resumeTitle = document.querySelector("#resume-title");
const resumeEpisode = document.querySelector("#resume-episode");
const resumeProgress = document.querySelector("#resume-progress");
const resumeProgressFill = document.querySelector("#resume-progress-fill");
const resumeButton = document.querySelector("#resume-button");
const weeklyChart = document.querySelector("#weekly-chart");
const weeklySummary = document.querySelector("#weekly-summary");
const historyHeading = document.querySelector("#history-heading");
const historyFilterLabel = document.querySelector("#history-filter-label");
const historyStatus = document.querySelector("#history-status");
const historyList = document.querySelector("#history-list");
const historySearch = document.querySelector("#history-search");
const historySort = document.querySelector("#history-sort");
const favoritesFilterToggle = document.querySelector("#favorites-filter-toggle");
const showAllHistoryButton = document.querySelector("#show-all-history");
const todayRecommendationsGrid = document.querySelector(
  "#today-recommendations-grid"
);
const todayRecommendationsEmpty = document.querySelector(
  "#today-recommendations-empty"
);
const todayRecommendationsCaption = document.querySelector(
  "#today-recommendations-caption"
);
const bingeRecommendationsTrack = document.querySelector(
  "#binge-recommendations-track"
);
const bingeRecommendationsEmpty = document.querySelector(
  "#binge-recommendations-empty"
);
const bingeRecommendationsCaption = document.querySelector(
  "#binge-recommendations-caption"
);
const popularRecommendationsGrid = document.querySelector(
  "#popular-recommendations-grid"
);
const popularRecommendationsEmpty = document.querySelector(
  "#popular-recommendations-empty"
);
const popularRecommendationsCaption = document.querySelector(
  "#popular-recommendations-caption"
);
const recommendationsStatus = document.querySelector("#recommendations-status");
const recommendationsRefreshButton = document.querySelector(
  "#recommendations-refresh"
);
const recommendationTabs = document.querySelector(
  "#popular-recommendations-tabs"
);
const genreFilters = document.querySelector("#recommendation-genre-filters");
const weekdayControl = document.querySelector("#popular-weekday-control");
const weekdaySelect = document.querySelector("#popular-weekday");
const settingsToggle = document.querySelector("#settings-toggle");
const settingsPanel = document.querySelector("#settings-panel");
const statisticsJump = document.querySelector("#statistics-jump");
const HISTORY_STORAGE_PERMISSION_ERROR =
  "저장소 권한이 없습니다. chrome://extensions에서 확장 프로그램을 새로고침해 주세요.";

let dashboardData = null;
let favoritesOnly = false;
let historyExpanded = false;
let currentResumeUrl = null;
let currentResumeTitleId = null;
let renderedResumeCover = "";
let renderRunId = 0;
const recommendationState = {
  cache: null,
  activeFeed: "realtime",
  selectedGenre: "ALL",
  weekday: [
    "sun",
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat"
  ][new Date().getDay()],
  loading: false,
  pendingRefresh: false,
  refreshError: "",
  cacheWriteFailed: false
};
const RECOMMENDATIONS_CACHE_KEY = "recommendationsCache";
const RECOMMENDATION_GENRES = {
  ACTION: { label: "액션", aliases: ["액션"] },
  FANTASY: { label: "판타지", aliases: ["판타지"] },
  PURE: { label: "로맨스", aliases: ["로맨스"] },
  SPORTS: { label: "스포츠", aliases: ["스포츠"] },
  THRILL: { label: "스릴러", aliases: ["스릴러"] },
  HISTORICAL: { label: "무협", aliases: ["무협", "사극"] },
  DRAMA: { label: "드라마", aliases: ["드라마"] },
  DAILY: { label: "일상", aliases: ["일상"] },
  COMIC: { label: "코미디", aliases: ["코미디", "개그"] }
};
const WEEKDAY_LABELS = {
  sun: "일",
  mon: "월",
  tue: "화",
  wed: "수",
  thu: "목",
  fri: "금",
  sat: "토"
};

const getLocalStorage = () => {
  if (!chrome.storage?.local) {
    throw new Error(HISTORY_STORAGE_PERMISSION_ERROR);
  }
  return chrome.storage.local;
};

const isTrustedThumbnail = (value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      ["image-comic.pstatic.net", "shared-comic.pstatic.net"].includes(
        url.hostname
      ) &&
      url.pathname.length > 1 &&
      !/\/(?:static|icon|badge|logo)\b/i.test(url.pathname)
    );
  } catch {
    return false;
  }
};

const getEpisodeUrl = (entry) => {
  try {
    const url = new URL(entry.url);
    const matchesEpisode =
      url.origin === "https://comic.naver.com" &&
      url.pathname === "/webtoon/detail" &&
      url.searchParams.get("titleId") === String(entry.titleId) &&
      url.searchParams.get("no") === String(entry.no);

    return matchesEpisode ? url.href : null;
  } catch {
    return null;
  }
};

const getResumeUrl = (urlValue) => {
  try {
    const url = new URL(urlValue);
    if (
      url.origin !== "https://comic.naver.com" ||
      url.pathname !== "/webtoon/detail"
    ) {
      return null;
    }
    url.hash = "webtoon-helper-resume";
    return url.href;
  } catch {
    return null;
  }
};

const getUniqueHistory = (history) => {
  const episodes = new Map();

  for (const entry of history) {
    if (
      !entry ||
      typeof entry.titleId !== "string" ||
      !/^\d+$/.test(entry.titleId) ||
      typeof entry.title !== "string" ||
      !entry.title.trim() ||
      !Number.isInteger(Number(entry.no)) ||
      !Number.isFinite(Date.parse(entry.readAt)) ||
      !getEpisodeUrl(entry)
    ) {
      continue;
    }

    const key = `${entry.titleId}:${Number(entry.no)}`;
    const existing = episodes.get(key);
    if (!existing || Date.parse(entry.readAt) > Date.parse(existing.readAt)) {
      episodes.set(key, entry);
    }
  }

  return [...episodes.values()].sort(
    (first, second) => Date.parse(second.readAt) - Date.parse(first.readAt)
  );
};

const groupHistoryByTitle = (history, titles, favorites) => {
  const groups = new Map();

  for (const entry of history) {
    let group = groups.get(entry.titleId);
    if (!group) {
      group = {
        titleId: entry.titleId,
        title: entry.title,
        entries: [],
        latestEntry: entry
      };
      groups.set(entry.titleId, group);
    }

    group.entries.push(entry);
    if (Date.parse(entry.readAt) > Date.parse(group.latestEntry.readAt)) {
      group.latestEntry = entry;
    }
  }

  return [...groups.values()].map((group) => {
    const metadata = titles[group.titleId] || {};
    const lastReadNo = Number(metadata.lastReadNo);
    const lastReadEntry = group.entries.find(
      (entry) => Number(entry.no) === lastReadNo
    ) || group.latestEntry;
    const lastReadUrl =
      getEpisodeUrl({
        ...lastReadEntry,
        url: metadata.lastReadUrl || lastReadEntry.url
      }) || getEpisodeUrl(lastReadEntry);
    const progress = Number(metadata.lastReadProgress);

    return {
      ...group,
      title:
        typeof metadata.title === "string" && metadata.title.trim()
          ? metadata.title
          : group.latestEntry.title,
      episodeCount: group.entries.length,
      lastReadEntry,
      lastReadAt: Number.isFinite(Date.parse(metadata.lastReadAt))
        ? metadata.lastReadAt
        : group.latestEntry.readAt,
      lastReadUrl,
      lastReadProgress: Number.isFinite(progress)
        ? Math.min(100, Math.max(0, Math.round(progress)))
        : 0,
      favorite: favorites.has(group.titleId)
    };
  });
};

const getLocalDay = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;

const getDateRange = (now, days) => {
  const dates = [];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    dates.push(date);
  }
  return dates;
};

const getStartOfWeek = (date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const daysSinceMonday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - daysSinceMonday);
  return start;
};

const getStatistics = (history, titles, favorites) => {
  const groups = groupHistoryByTitle(history, titles, favorites);
  const now = new Date();
  const weekStart = getStartOfWeek(now);
  const nextWeekStart = new Date(weekStart);
  nextWeekStart.setDate(nextWeekStart.getDate() + 7);
  const thisWeekCount = history.filter((entry) => {
    const readAt = new Date(entry.readAt);
    return readAt >= weekStart && readAt < nextWeekStart;
  }).length;
  const dailyCounts = new Map();

  for (const entry of history) {
    const date = new Date(entry.readAt);
    const key = getLocalDay(date);
    dailyCounts.set(key, (dailyCounts.get(key) || 0) + 1);
  }

  const recentDays = getDateRange(now, 7).map((date) => ({
    date,
    count: dailyCounts.get(getLocalDay(date)) || 0
  }));
  const mostRead = [...groups].sort(
    (first, second) =>
      second.episodeCount - first.episodeCount ||
      Date.parse(second.lastReadAt) - Date.parse(first.lastReadAt)
  )[0];

  return {
    groups,
    thisWeekCount,
    recentDays,
    mostRead,
    favoriteCount: groups.filter((group) => group.favorite).length
  };
};

const formatReadDate = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "날짜 정보 없음"
    : new Intl.DateTimeFormat("ko-KR", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(date);
};

const renderWeeklyChart = (recentDays, thisWeekCount) => {
  const maxCount = Math.max(1, ...recentDays.map((day) => day.count));
  const dayLabels = [];
  weeklyChart.replaceChildren();

  for (const { date, count } of recentDays) {
    const day = document.createElement("div");
    const countLabel = document.createElement("span");
    const bar = document.createElement("div");
    const fill = document.createElement("span");
    const dayLabel = document.createElement("span");

    day.className = "chart-day";
    countLabel.className = "chart-count";
    countLabel.textContent = count > 0 ? String(count) : "";
    bar.className = "chart-bar";
    fill.style.height = `${count === 0 ? 0 : Math.max(8, (count / maxCount) * 100)}%`;
    dayLabel.textContent = new Intl.DateTimeFormat("ko-KR", {
      weekday: "short"
    }).format(date);
    day.append(countLabel, bar, dayLabel);
    bar.append(fill);
    weeklyChart.append(day);
    dayLabels.push(`${dayLabel.textContent} ${count}회`);
  }

  weeklyChart.setAttribute(
    "aria-label",
    `최근 7일 독서 기록. ${dayLabels.join(", ")}`
  );
  weeklySummary.textContent = `이번 주 ${thisWeekCount}회 · 최근 7일 기준`;
};

const createFavoriteIcon = () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute(
    "d",
    "m12 3 2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6-4.3-4.2 6-.9L12 3Z"
  );
  svg.append(path);
  return svg;
};

const openResumeUrl = async (url, title, episodeNo) => {
  const resumeUrl = getResumeUrl(url);
  if (!resumeUrl) {
    historyStatus.textContent = "이어보기 주소가 올바르지 않습니다.";
    console.error("[웹툰 도우미][이어보기] 유효하지 않은 회차 주소", {
      title,
      episodeNo
    });
    return;
  }

  try {
    await chrome.tabs.create({ url: resumeUrl });
    console.info("[웹툰 도우미][이어보기] 회차 열기 완료", {
      title,
      episodeNo
    });
  } catch (error) {
    historyStatus.textContent = "웹툰 회차를 열지 못했습니다. 다시 시도해 주세요.";
    console.error("[웹툰 도우미][이어보기] 회차 열기 실패", {
      title,
      episodeNo,
      message: error.message
    });
  }
};

const toggleFavorite = async (titleId) => {
  try {
    const storage = getLocalStorage();
    const stored = await storage.get("favorites");
    const favorites = stored.favorites === undefined ? [] : stored.favorites;
    if (
      !Array.isArray(favorites) ||
      favorites.some((favorite) => typeof favorite !== "string")
    ) {
      throw new Error("저장된 즐겨찾기 형식이 올바르지 않습니다.");
    }

    const nextFavorites = new Set(favorites);
    const isFavorite = nextFavorites.has(titleId);
    if (isFavorite) {
      nextFavorites.delete(titleId);
    } else {
      nextFavorites.add(titleId);
    }
    await storage.set({ favorites: [...nextFavorites] });
    if (dashboardData) {
      dashboardData.favorites = nextFavorites;
      for (const group of dashboardData.groups) {
        group.favorite = nextFavorites.has(group.titleId);
      }
      dashboardData.favoriteCount = dashboardData.groups.filter(
        (group) => group.favorite
      ).length;
    }
    renderHistory();
    renderRecommendationSections();
    console.info("[웹툰 도우미][즐겨찾기] 설정 변경 완료", {
      titleId,
      favorite: !isFavorite,
      favoriteCount: nextFavorites.size
    });
  } catch (error) {
    historyStatus.textContent = `즐겨찾기를 변경하지 못했습니다: ${error.message}`;
    console.error("[웹툰 도우미][즐겨찾기] 설정 변경 실패", {
      titleId,
      message: error.message
    });
  }
};

const createHistoryItem = (group) => {
  const item = document.createElement("li");
  const link = document.createElement("a");
  const thumbnailWrap = document.createElement("span");
  const info = document.createElement("span");
  const title = document.createElement("span");
  const episode = document.createElement("span");
  const meta = document.createElement("span");
  const actions = document.createElement("div");
  const favoriteButton = document.createElement("button");
  const resume = document.createElement("button");
  const episodeNo = Number(group.lastReadEntry.no);

  item.className = "history-item";
  link.className = "history-link";
  link.href = getResumeUrl(group.lastReadUrl) || group.lastReadUrl;
  link.target = "_blank";
  link.rel = "noreferrer";
  thumbnailWrap.className = "history-thumbnail-wrap";
  const storedTitle = dashboardData.titles[group.titleId] || {};
  const cachedMetadata =
    recommendationState.cache?.metadataById?.[group.titleId] || {};
  const thumbnail = cachedMetadata.thumbnail || storedTitle.thumbnail;
  if (isTrustedThumbnail(thumbnail)) {
    const image = document.createElement("img");
    image.className = "history-thumbnail";
    image.src = thumbnail;
    image.alt = "";
    image.loading = "lazy";
    thumbnailWrap.append(image);
  } else {
    thumbnailWrap.textContent = group.title.slice(0, 1);
    thumbnailWrap.setAttribute("aria-hidden", "true");
  }
  info.className = "history-info";
  title.className = "history-title";
  title.textContent = group.title;
  episode.className = "episode-title";
  episode.textContent = group.lastReadEntry.episodeTitle || `${episodeNo}화`;
  meta.className = "history-meta";
  meta.textContent = `읽은 날짜 ${formatReadDate(group.lastReadAt)}`;
  info.append(title, episode, meta);
  link.append(thumbnailWrap, info);

  actions.className = "history-actions";
  favoriteButton.className = "favorite-button";
  favoriteButton.type = "button";
  favoriteButton.setAttribute("aria-pressed", String(group.favorite));
  favoriteButton.setAttribute(
    "aria-label",
    group.favorite ? `${group.title} 즐겨찾기 해제` : `${group.title} 즐겨찾기 등록`
  );
  favoriteButton.title = group.favorite ? "즐겨찾기 해제" : "즐겨찾기 등록";
  favoriteButton.append(createFavoriteIcon());
  favoriteButton.addEventListener("click", () => toggleFavorite(group.titleId));

  resume.className = "history-resume-button";
  resume.type = "button";
  resume.textContent = "이어보기";
  resume.addEventListener("click", () =>
    openResumeUrl(group.lastReadUrl, group.title, episodeNo)
  );
  actions.append(favoriteButton, resume);
  item.append(link, actions);
  return item;
};

const renderHistory = () => {
  if (!dashboardData) {
    return;
  }

  const searchTerm = historySearch.value.trim().toLocaleLowerCase("ko-KR");
  const sortBy = historySort.value;
  let groups = dashboardData.groups.filter((group) => {
    const matchesSearch =
      !searchTerm ||
      group.title.toLocaleLowerCase("ko-KR").includes(searchTerm) ||
      (group.lastReadEntry.episodeTitle || "")
        .toLocaleLowerCase("ko-KR")
        .includes(searchTerm);
    return matchesSearch && (!favoritesOnly || group.favorite);
  });

  groups = [...groups].sort((first, second) => {
    if (sortBy === "oldest") {
      return Date.parse(first.lastReadAt) - Date.parse(second.lastReadAt);
    }
    if (sortBy === "title") {
      return first.title.localeCompare(second.title, "ko-KR");
    }
    return Date.parse(second.lastReadAt) - Date.parse(first.lastReadAt);
  });

  historyList.replaceChildren();
  historyHeading.textContent = favoritesOnly ? "즐겨찾기 웹툰" : "최근 읽은 웹툰";
  historyFilterLabel.textContent = favoritesOnly
    ? "즐겨찾기한 작품만 표시 중"
    : "검색 · 정렬 · 즐겨찾기 필터";
  favoritesFilterToggle.setAttribute("aria-pressed", String(favoritesOnly));
  favoritesFilterToggle.querySelector("span").textContent = favoritesOnly
    ? "전체 웹툰"
    : "즐겨찾기만";
  favoritesFilterToggle.setAttribute(
    "aria-label",
    favoritesOnly ? "전체 웹툰 표시" : "즐겨찾기한 웹툰만 표시"
  );
  showAllHistoryButton.hidden = groups.length <= 5;

  if (groups.length === 0) {
    if (favoritesOnly && dashboardData.favoriteCount === 0) {
      historyStatus.textContent = "즐겨찾기한 웹툰이 없습니다. 별표를 눌러 추가해 보세요.";
    } else if (searchTerm) {
      historyStatus.textContent = "검색 결과가 없습니다.";
    } else {
      historyStatus.textContent = "표시할 웹툰 기록이 없습니다.";
    }
    return;
  }

  const visibleGroups = historyExpanded ? groups : groups.slice(0, 5);
  for (const group of visibleGroups) {
    historyList.append(createHistoryItem(group));
  }

  showAllHistoryButton.textContent = historyExpanded ? "접기 ↑" : "전체 보기 →";
  historyStatus.textContent = historyExpanded
    ? `${groups.length}개 작품을 표시하고 있습니다.`
    : `${visibleGroups.length}개 작품을 표시하고 있습니다.${
        groups.length > visibleGroups.length
          ? ` 외 ${groups.length - visibleGroups.length}개`
          : ""
      }`;
};

const normalizeRecommendationItem = (item) => {
  if (
    !item ||
    typeof item.titleId !== "string" ||
    !/^\d+$/.test(item.titleId) ||
    typeof item.title !== "string" ||
    !item.title.trim() ||
    typeof item.url !== "string"
  ) {
    return null;
  }

  try {
    const url = new URL(item.url);
    if (
      url.origin !== "https://comic.naver.com" ||
      url.pathname !== "/webtoon/list" ||
      url.searchParams.get("titleId") !== item.titleId
    ) {
      return null;
    }

    return {
      titleId: item.titleId,
      title: item.title.trim().slice(0, 120),
      url: url.href,
      thumbnail: isTrustedThumbnail(item.thumbnail) ? item.thumbnail : null,
      genres: Array.isArray(item.genres)
        ? [...new Set(
            item.genres
              .filter((genre) => typeof genre === "string")
              .map((genre) => genre.trim())
              .filter(Boolean)
          )].slice(0, 12)
        : [],
      description:
        typeof item.description === "string"
          ? item.description.trim().slice(0, 500)
          : "",
      status:
        typeof item.status === "string"
          ? item.status
              .trim()
              .replace(
                /^(sun|mon|tue|wed|thu|fri|sat)요일/,
                (_, code) => `${WEEKDAY_LABELS[code]}요일`
              )
              .slice(0, 50)
          : "",
      episodeCount:
        Number.isSafeInteger(item.episodeCount) && item.episodeCount >= 0
          ? item.episodeCount
          : null,
      weekday:
        typeof item.weekday === "string" ? item.weekday.trim().slice(0, 20) : null
    };
  } catch {
    return null;
  }
};

const normalizeRecommendationItems = (items) =>
  Array.isArray(items)
    ? [...new Map(
        items
          .map(normalizeRecommendationItem)
          .filter(Boolean)
          .map((item) => [item.titleId, item])
      ).values()].slice(0, 18)
    : [];

const normalizeRecommendationMetadata = (metadataById) => {
  if (
    !metadataById ||
    typeof metadataById !== "object" ||
    Array.isArray(metadataById)
  ) {
    return {};
  }

  const normalized = {};
  for (const [titleId, metadata] of Object.entries(metadataById)) {
    if (!/^\d+$/.test(titleId) || !metadata || typeof metadata !== "object") {
      continue;
    }
    normalized[titleId] = {
      title:
        typeof metadata.title === "string" ? metadata.title.trim().slice(0, 120) : "",
      thumbnail: isTrustedThumbnail(metadata.thumbnail)
        ? metadata.thumbnail
        : null,
      description:
        typeof metadata.description === "string"
          ? metadata.description.trim().slice(0, 500)
          : "",
      genres: Array.isArray(metadata.genres)
        ? [...new Set(
            metadata.genres
              .filter((genre) => typeof genre === "string")
              .map((genre) => genre.trim())
              .filter(Boolean)
          )].slice(0, 12)
        : [],
      episodeCount:
        Number.isSafeInteger(metadata.episodeCount) && metadata.episodeCount >= 0
          ? metadata.episodeCount
          : null,
      weekday:
        typeof metadata.weekday === "string"
          ? metadata.weekday.trim().slice(0, 20)
          : null
    };
  }
  return normalized;
};

const normalizeSnapshot = (snapshot) => {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !["sun", "mon", "tue", "wed", "thu", "fri", "sat"].includes(
      snapshot.weekday
    ) ||
    !Number.isFinite(Date.parse(snapshot.fetchedAt)) ||
    !Array.isArray(snapshot.titleIds)
  ) {
    return null;
  }
  return {
    weekday: snapshot.weekday,
    fetchedAt: snapshot.fetchedAt,
    titleIds: [...new Set(
      snapshot.titleIds.filter((titleId) => /^\d+$/.test(titleId))
    )].slice(0, 18)
  };
};

const normalizeRecommendationsCache = (value) => {
  if (
    !value ||
    typeof value !== "object" ||
    value.version !== 1 ||
    !Number.isFinite(Date.parse(value.fetchedAt))
  ) {
    return null;
  }

  return {
    version: 1,
    fetchedAt: value.fetchedAt,
    todayWeekday: value.todayWeekday,
    weekday: value.weekday,
    genreCode: value.genreCode,
    todayItems: normalizeRecommendationItems(value.todayItems),
    weekdayItems: normalizeRecommendationItems(value.weekdayItems),
    finishedItems: normalizeRecommendationItems(value.finishedItems),
    genreItems: normalizeRecommendationItems(value.genreItems),
    metadataById: normalizeRecommendationMetadata(value.metadataById),
    errors: Array.isArray(value.errors)
      ? value.errors.filter((error) => typeof error?.source === "string").slice(0, 30)
      : [],
    snapshot: normalizeSnapshot(value.snapshot),
    previousSnapshot: normalizeSnapshot(value.previousSnapshot)
  };
};

const getRecommendationMetadata = (titleId) =>
  recommendationState.cache?.metadataById?.[titleId] || {};

const getItemGenreCodes = (item) => {
  const genres = Array.isArray(item.genres) ? item.genres : [];
  return Object.entries(RECOMMENDATION_GENRES)
    .filter(([, genre]) =>
      genres.some(
        (label) =>
          typeof label === "string" &&
          genre.aliases.some((alias) =>
            label.toLocaleLowerCase("ko-KR").includes(alias)
          )
      )
    )
    .map(([code]) => code);
};

const getPersonalGenrePreferences = () => {
  const preferences = new Map();
  if (!dashboardData) {
    return preferences;
  }

  const now = Date.now();
  for (const group of dashboardData.groups) {
    const storedGenres = dashboardData.titles[group.titleId]?.genres;
    const historyGenres = group.entries.flatMap((entry) =>
      Array.isArray(entry.genres) ? entry.genres : []
    );
    const metadata = getRecommendationMetadata(group.titleId);
    const genreCodes = new Set(
      getItemGenreCodes({
        genres:
          historyGenres.length > 0
            ? historyGenres
            : Array.isArray(storedGenres) && storedGenres.length > 0
              ? storedGenres
              : metadata.genres || []
      })
    );
    const lastReadTime = Date.parse(group.lastReadAt);
    const daysSinceRead = Number.isFinite(lastReadTime)
      ? Math.max(0, (now - lastReadTime) / 86400000)
      : 365;
    const recencyWeight = 0.5 + 0.5 * Math.exp(-daysSinceRead / 90);
    const workWeight = group.episodeCount * recencyWeight;
    for (const code of genreCodes) {
      preferences.set(
        code,
        (preferences.get(code) || 0) + workWeight
      );
    }
  }
  return preferences;
};

const enrichRecommendationItem = (item) => {
  const metadata = getRecommendationMetadata(item.titleId);
  return {
    ...item,
    title: metadata.title || item.title,
    thumbnail: metadata.thumbnail || item.thumbnail,
    description: metadata.description || item.description,
    genres:
      metadata.genres?.length > 0
        ? metadata.genres
        : item.genres,
    episodeCount:
      Number.isSafeInteger(metadata.episodeCount) && metadata.episodeCount >= 0
        ? metadata.episodeCount
        : item.episodeCount,
    weekday: metadata.weekday || item.weekday
  };
};

const personalizeRecommendations = (items) => {
  const preferences = getPersonalGenrePreferences();
  if (preferences.size === 0) {
    return items;
  }

  return items
    .map((item, index) => ({
      item,
      index,
      score: getItemGenreCodes(item).reduce(
        (score, code) => score + (preferences.get(code) || 0),
        0
      )
    }))
    .sort(
      (first, second) =>
        second.score - first.score || first.index - second.index
    )
    .map(({ item }) => item);
};

const getUnreadUniqueRecommendations = (items) => {
  const readTitleIds = new Set(
    dashboardData?.groups.map((group) => group.titleId) || []
  );
  const uniqueItems = new Map();
  for (const item of items) {
    if (!readTitleIds.has(item.titleId) && !uniqueItems.has(item.titleId)) {
      uniqueItems.set(item.titleId, enrichRecommendationItem(item));
    }
  }
  return personalizeRecommendations([...uniqueItems.values()]);
};

const getRisingRecommendations = (cache) => {
  const current = cache?.snapshot;
  const previous = cache?.previousSnapshot;
  if (
    !current ||
    !previous ||
    current.weekday !== previous.weekday ||
    Date.now() - Date.parse(previous.fetchedAt) > 8 * 24 * 60 * 60 * 1000
  ) {
    return { comparable: false, items: [] };
  }

  const currentRanks = new Map(
    current.titleIds.map((titleId, index) => [titleId, index])
  );
  const previousRanks = new Map(
    previous.titleIds.map((titleId, index) => [titleId, index])
  );
  const rises = [...currentRanks.entries()]
    .map(([titleId, currentRank]) => ({
      titleId,
      rise: (previousRanks.get(titleId) ?? currentRank) - currentRank
    }))
    .filter(({ titleId, rise }) => rise > 0 && previousRanks.has(titleId))
    .sort((first, second) => second.rise - first.rise)
    .map(({ titleId }) =>
      cache.todayItems.find((item) => item.titleId === titleId)
    )
    .filter((item) => item && cache.metadataById[item.titleId]);

  return { comparable: true, items: rises };
};

const createRecommendationCard = (unmergedItem) => {
  const item = enrichRecommendationItem(unmergedItem);
  const card = document.createElement("article");
  const poster = document.createElement("div");
  const body = document.createElement("div");
  const title = document.createElement("a");
  const badges = document.createElement("div");
  const description = document.createElement("p");
  const actions = document.createElement("div");
  const openLink = document.createElement("a");
  const favoriteButton = document.createElement("button");

  card.className = "recommendation-card";
  poster.className = "recommendation-poster";
  if (isTrustedThumbnail(item.thumbnail)) {
    const image = document.createElement("img");
    image.src = item.thumbnail;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener(
      "error",
      () => {
        console.error("[웹툰 도우미][추천] 작품 썸네일 표시 실패", {
          titleId: item.titleId
        });
        image.remove();
        poster.textContent = item.title.slice(0, 1);
      },
      { once: true }
    );
    poster.append(image);
  } else {
    poster.textContent = item.title.slice(0, 1);
    poster.setAttribute("aria-hidden", "true");
  }

  body.className = "recommendation-card-body";
  title.className = "recommendation-title";
  title.href = item.url;
  title.target = "_blank";
  title.rel = "noopener noreferrer";
  title.textContent = item.title;
  badges.className = "recommendation-meta";
  const isFavorite = dashboardData?.favorites?.has(item.titleId) || false;
  const badgeLabels = [
    ...(item.genres || []).slice(0, 2),
    item.status,
    Number.isSafeInteger(item.episodeCount) ? `${item.episodeCount}화` : ""
  ].filter(Boolean);
  if (isFavorite) {
    const favoriteBadge = document.createElement("span");
    favoriteBadge.className = "recommendation-badge is-favorite";
    favoriteBadge.textContent = "즐겨찾기";
    badges.append(favoriteBadge);
  }
  for (const label of badgeLabels) {
    const badge = document.createElement("span");
    badge.className = "recommendation-badge";
    if (/미확인|확인 중/.test(label)) {
      badge.classList.add("is-muted");
    }
    badge.textContent = label;
    badges.append(badge);
  }

  description.className = "recommendation-summary";
  description.textContent =
    item.description || "네이버 웹툰 공개 목록에서 확인한 작품입니다.";
  actions.className = "recommendation-card-actions";
  openLink.className = "recommendation-open-link";
  openLink.href = item.url;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  openLink.textContent = "네이버 웹툰 보기";
  favoriteButton.className = "recommendation-favorite";
  favoriteButton.type = "button";
  favoriteButton.setAttribute("aria-pressed", String(isFavorite));
  favoriteButton.setAttribute(
    "aria-label",
    isFavorite ? `${item.title} 즐겨찾기 해제` : `${item.title} 즐겨찾기 등록`
  );
  favoriteButton.title = isFavorite ? "즐겨찾기 해제" : "즐겨찾기 등록";
  favoriteButton.append(createFavoriteIcon());
  favoriteButton.addEventListener("click", () =>
    toggleFavorite(item.titleId)
  );
  actions.append(openLink, favoriteButton);
  body.append(title, badges, description, actions);
  card.append(poster, body);
  return card;
};

const renderRecommendationList = (container, emptyElement, items, emptyText) => {
  container.replaceChildren(...items.map(createRecommendationCard));
  emptyElement.hidden = items.length > 0;
  emptyElement.textContent = items.length > 0 ? "" : emptyText;
};

const renderRecommendationSections = () => {
  const cache = recommendationState.cache;
  const hasCache = Boolean(cache);
  const hasPersonalTaste = getPersonalGenrePreferences().size > 0;
  const sourceFailed = (source) =>
    Boolean(cache?.errors.some((error) => error.source === source));
  const unavailableMessage = recommendationState.loading
    ? "공식 추천 목록을 불러오는 중입니다."
    : recommendationState.refreshError
      ? "네이버 웹툰 탭을 새로고침한 뒤 추천 목록을 다시 불러오세요."
      : "공식 추천 목록을 불러오는 중입니다.";
  const todayItems = getUnreadUniqueRecommendations(
    cache?.todayItems || []
  ).slice(0, 8);
  const finishedItems = getUnreadUniqueRecommendations(
    cache?.finishedItems || []
  ).slice(0, 8);
  renderRecommendationList(
    todayRecommendationsGrid,
    todayRecommendationsEmpty,
    todayItems,
    hasCache && sourceFailed("today")
      ? "오늘의 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요."
      : hasCache
      ? "읽지 않은 추천 작품이 없습니다."
      : unavailableMessage
  );
  todayRecommendationsCaption.textContent =
    hasPersonalTaste
      ? "네이버 웹툰 오늘의 인기순 · 오래 읽은 작품과 최근 취향을 반영했습니다."
      : "네이버 웹툰 오늘의 인기순 목록에서 추천합니다.";
  bingeRecommendationsCaption.textContent = hasPersonalTaste
    ? "완결 웹툰 인기순 · 오래 읽은 작품의 취향을 반영했습니다."
    : "네이버 완결 웹툰의 인기순 목록";
  renderRecommendationList(
    bingeRecommendationsTrack,
    bingeRecommendationsEmpty,
    finishedItems,
    hasCache && sourceFailed("finished")
      ? "완결 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요."
      : hasCache
      ? "표시할 미열람 완결작이 없습니다."
      : unavailableMessage
  );

  const rising = getRisingRecommendations(cache);
  let popularSourceItems = [];
  if (recommendationState.selectedGenre !== "ALL") {
    popularSourceItems =
      cache?.genreCode === recommendationState.selectedGenre
        ? cache.genreItems
        : [];
    popularRecommendationsCaption.textContent =
      `${RECOMMENDATION_GENRES[recommendationState.selectedGenre]?.label || "선택한 장르"} · 네이버 웹툰 공개 작품 목록`;
  } else {
    switch (recommendationState.activeFeed) {
      case "rising":
        popularSourceItems = rising.items;
        popularRecommendationsCaption.textContent =
          "같은 요일의 이전 조회보다 순위가 상승했고 작품 정보를 확인한 작품";
        break;
      case "weekday":
        popularSourceItems =
          cache?.weekday === recommendationState.weekday
            ? cache.weekdayItems
            : [];
        popularRecommendationsCaption.textContent =
          `${WEEKDAY_LABELS[recommendationState.weekday]}요일 네이버 웹툰 인기순 목록`;
        break;
      case "finished":
        popularSourceItems = cache?.finishedItems || [];
        popularRecommendationsCaption.textContent =
          "네이버 웹툰 완결 작품의 인기순 목록";
        break;
      default:
        popularSourceItems = cache?.todayItems || [];
        popularRecommendationsCaption.textContent =
          "네이버 웹툰 오늘의 인기순 목록";
    }
  }

  const popularItems = getUnreadUniqueRecommendations(popularSourceItems).slice(
    0,
    8
  );
  if (hasPersonalTaste) {
    popularRecommendationsCaption.textContent += " · 오래 읽은 작품의 취향 반영";
  }
  let popularEmptyText = "읽지 않은 추천 작품이 없습니다.";
  if (!hasCache) {
    popularEmptyText = unavailableMessage;
  } else if (
    recommendationState.selectedGenre !== "ALL" &&
    sourceFailed("genre")
  ) {
    popularEmptyText =
      "선택한 장르의 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요.";
  } else if (
    recommendationState.selectedGenre !== "ALL" &&
    cache.genreCode !== recommendationState.selectedGenre
  ) {
    popularEmptyText = "선택한 장르의 공식 목록을 불러오는 중입니다.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "weekday" &&
    sourceFailed("weekday")
  ) {
    popularEmptyText =
      "선택한 요일의 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "finished" &&
    sourceFailed("finished")
  ) {
    popularEmptyText =
      "완결 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "realtime" &&
    sourceFailed("today")
  ) {
    popularEmptyText =
      "오늘의 공식 목록을 갱신하지 못했습니다. 새로고침해 주세요.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "rising" &&
    sourceFailed("today")
  ) {
    popularEmptyText =
      "오늘의 공식 목록을 갱신하지 못해 순위 상승을 확인할 수 없습니다.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "weekday" &&
    cache.weekday !== recommendationState.weekday
  ) {
    popularEmptyText = "선택한 요일의 공식 목록을 불러오는 중입니다.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "rising" &&
    !rising.comparable
  ) {
    popularEmptyText =
      "급상승 순위를 계산할 이전 공식 목록이 없습니다. 다음 조회 후 비교할 수 있습니다.";
  } else if (
    recommendationState.selectedGenre === "ALL" &&
    recommendationState.activeFeed === "rising" &&
    rising.comparable &&
    rising.items.length === 0
  ) {
    popularEmptyText =
      "표시 가능한 작품 정보가 확인된 순위 상승 작품이 없습니다.";
  }
  renderRecommendationList(
    popularRecommendationsGrid,
    popularRecommendationsEmpty,
    popularItems,
    popularEmptyText
  );

  weekdayControl.hidden = recommendationState.activeFeed !== "weekday";
  if (weekdaySelect.value !== recommendationState.weekday) {
    weekdaySelect.value = recommendationState.weekday;
  }
  for (const tab of recommendationTabs.querySelectorAll('[role="tab"]')) {
    tab.setAttribute(
      "aria-selected",
      String(tab.dataset.feed === recommendationState.activeFeed)
    );
  }
  for (const button of genreFilters.querySelectorAll("[data-genre]")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.genre === recommendationState.selectedGenre)
    );
  }

  if (recommendationState.loading) {
    recommendationsStatus.textContent =
      "네이버 웹툰의 공개 목록에서 최신 정보를 확인하고 있습니다.";
  } else if (recommendationState.refreshError) {
    recommendationsStatus.textContent = recommendationState.cache
      ? `${recommendationState.refreshError} 저장된 목록을 표시합니다.`
      : recommendationState.refreshError;
  } else if (cache) {
    const checkedAt = new Intl.DateTimeFormat("ko-KR", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(cache.fetchedAt));
    const sourceNote = recommendationState.cacheWriteFailed
      ? " 로컬 캐시에 저장하지 못했습니다."
      : cache.errors.length
      ? " 일부 작품 정보를 확인하지 못해 공개 목록의 데이터만 표시합니다."
      : "";
    recommendationsStatus.textContent =
      `공식 공개 목록 확인 ${checkedAt}${sourceNote}`;
  } else if (!recommendationState.loading && recommendationsStatus.textContent === "") {
    recommendationsStatus.textContent =
      "네이버 웹툰 탭을 열고 새로고침을 눌러 추천 목록을 불러오세요.";
  }
};

const getRecommendationSnapshot = (items, weekday, fetchedAt) => ({
  weekday,
  fetchedAt,
  titleIds: items.map((item) => item.titleId).slice(0, 18)
});

const getCandidateWebtoonTabs = async () => {
  const candidates = [];
  const seenIds = new Set();
  const addIfWebtoon = (tab) => {
    if (!tab?.id || typeof tab.url !== "string" || seenIds.has(tab.id)) {
      return;
    }
    try {
      if (new URL(tab.url).origin === "https://comic.naver.com") {
        seenIds.add(tab.id);
        candidates.push(tab);
      }
    } catch {
      // Ignore non-HTTP URLs.
    }
  };

  const [activeTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true
  });
  addIfWebtoon(activeTab);

  const webtoonTabs = await chrome.tabs.query({
    url: "https://comic.naver.com/*"
  });
  for (const tab of webtoonTabs) {
    addIfWebtoon(tab);
  }
  return candidates;
};

const refreshRecommendations = async () => {
  if (recommendationState.loading) {
    recommendationState.pendingRefresh = true;
    return;
  }

  recommendationState.loading = true;
  recommendationsRefreshButton.disabled = true;
  recommendationsStatus.textContent =
    "네이버 웹툰의 공개 목록에서 추천 정보를 확인하고 있습니다.";
  renderRecommendationSections();

  try {
    const candidateTabs = await getCandidateWebtoonTabs();
    if (candidateTabs.length === 0) {
      throw new Error("active_naver_webtoon_tab_required");
    }

    const historyTitleIds = [...(dashboardData?.groups || [])]
      .sort(
        (first, second) =>
          second.episodeCount - first.episodeCount ||
          Date.parse(second.lastReadAt) - Date.parse(first.lastReadAt)
      )
      .map((group) => group.titleId);
    const historyTitleIdsNeedingMetadata = [
      ...new Set([currentResumeTitleId, ...historyTitleIds].filter(Boolean))
    ]
      .filter((titleId) => {
        const storedTitle = dashboardData?.titles?.[titleId] || {};
        const cachedMetadata =
          recommendationState.cache?.metadataById?.[titleId] || {};
        const hasThumbnail =
          isTrustedThumbnail(storedTitle.thumbnail) ||
          isTrustedThumbnail(cachedMetadata.thumbnail);
        const hasGenres =
          (Array.isArray(storedTitle.genres) && storedTitle.genres.length > 0) ||
          (Array.isArray(cachedMetadata.genres) &&
            cachedMetadata.genres.length > 0);
        return !hasThumbnail || !hasGenres;
      })
      .slice(0, 6);
    const readTitleIds = [...(dashboardData?.groups || [])]
      .map((group) => group.titleId)
      .slice(0, 500);
    console.info("[웹툰 도우미][추천] 공개 목록 요청 시작", {
      weekday: recommendationState.weekday,
      genreCode:
        recommendationState.selectedGenre === "ALL"
          ? null
          : recommendationState.selectedGenre,
      readCount: readTitleIds.length
    });
    const requestPayload = {
      type: "WEBTOON_GET_RECOMMENDATIONS",
      weekday: recommendationState.weekday,
      genreCode:
        recommendationState.selectedGenre === "ALL"
          ? null
          : recommendationState.selectedGenre,
      includeToday: true,
      includeWeekday: true,
      includeFinished: true,
      includeGenre: recommendationState.selectedGenre !== "ALL",
      readTitleIds,
      historyTitleIds: historyTitleIdsNeedingMetadata
    };
    let response = null;
    let lastConnectionError = null;
    for (const tab of candidateTabs) {
      try {
        response = await chrome.tabs.sendMessage(tab.id, requestPayload);
        if (response) {
          break;
        }
      } catch (error) {
        if (
          /receiving end does not exist|could not establish connection/i.test(
            error.message
          )
        ) {
          lastConnectionError = error;
          continue;
        }
        throw error;
      }
    }
    if (!response && lastConnectionError) {
      throw new Error("recommendation_content_script_unavailable");
    }
    if (!response?.ok || !response.data) {
      throw new Error(response?.error || "recommendation_content_script_unavailable");
    }
    recommendationState.refreshError = "";
    recommendationState.cacheWriteFailed = false;

    const data = response.data;
    const validWeekdays = new Set([
      "sun",
      "mon",
      "tue",
      "wed",
      "thu",
      "fri",
      "sat"
    ]);
    if (!validWeekdays.has(data.todayWeekday) || !validWeekdays.has(data.weekday)) {
      throw new Error("recommendation_response_invalid");
    }
    const previousCache = recommendationState.cache;
    const errors = Array.isArray(data.errors) ? [...data.errors] : [];
    const markEmptyFeed = (source, items) => {
      if (Array.isArray(items) && items.length === 0) {
        errors.push({ source, message: "official_catalog_empty" });
      }
    };
    markEmptyFeed("today", data.todayItems);
    markEmptyFeed("weekday", data.weekdayItems);
    markEmptyFeed("finished", data.finishedItems);
    markEmptyFeed("genre", data.genreItems);
    const todayFetched =
      Array.isArray(data.todayItems) && data.todayItems.length > 0;
    const weekdayFetched =
      Array.isArray(data.weekdayItems) && data.weekdayItems.length > 0;
    const finishedFetched =
      Array.isArray(data.finishedItems) && data.finishedItems.length > 0;
    const genreFetched =
      Array.isArray(data.genreItems) && data.genreItems.length > 0;
    const todayItems = todayFetched
      ? normalizeRecommendationItems(data.todayItems)
      : previousCache?.todayItems || [];
    const weekdayItems = weekdayFetched
      ? normalizeRecommendationItems(data.weekdayItems)
      : previousCache?.weekday === data.weekday
        ? previousCache.weekdayItems
        : [];
    const finishedItems = finishedFetched
      ? normalizeRecommendationItems(data.finishedItems)
      : previousCache?.finishedItems || [];
    const genreItems = genreFetched
      ? normalizeRecommendationItems(data.genreItems)
      : previousCache?.genreCode === recommendationState.selectedGenre
        ? previousCache.genreItems
        : [];
    if (
      todayItems.length === 0 &&
      weekdayItems.length === 0 &&
      finishedItems.length === 0
    ) {
      throw new Error("official_recommendation_lists_empty");
    }

    const fetchedAt = new Date().toISOString();
    const currentWeekday = data.todayWeekday;
    const previousSnapshot = previousCache?.snapshot || null;
    const previousDate = previousSnapshot
      ? Date.parse(previousSnapshot.fetchedAt)
      : NaN;
    const canCompareSnapshot =
      previousSnapshot?.weekday === currentWeekday &&
      Number.isFinite(previousDate) &&
      Date.now() - previousDate <= 8 * 24 * 60 * 60 * 1000;
    const cache = normalizeRecommendationsCache({
      version: 1,
      fetchedAt,
      todayWeekday: currentWeekday,
      weekday: data.weekday,
      genreCode:
        typeof data.genreCode === "string"
          ? data.genreCode
          : previousCache?.genreCode === recommendationState.selectedGenre
            ? previousCache.genreCode
            : null,
      todayItems,
      weekdayItems,
      finishedItems,
      genreItems,
      metadataById: {
        ...(previousCache?.metadataById || {}),
        ...normalizeRecommendationMetadata(data.metadataById)
      },
      errors,
      snapshot: todayFetched
        ? getRecommendationSnapshot(todayItems, currentWeekday, fetchedAt)
        : previousCache?.snapshot,
      previousSnapshot: todayFetched
        ? canCompareSnapshot
          ? previousSnapshot
          : null
        : previousCache?.previousSnapshot
    });
    if (!cache) {
      throw new Error("recommendation_response_invalid");
    }

    recommendationState.cache = cache;
    renderResumeCard(dashboardData?.groups || []);
    renderHistory();
    renderRecommendationSections();
    console.info("[웹툰 도우미][추천] 공개 목록 표시 완료", {
      todayCount: cache.todayItems.length,
      todayThumbnailCount: cache.todayItems.filter((item) => item.thumbnail).length,
      weekday: cache.weekday,
      weekdayCount: cache.weekdayItems.length,
      finishedCount: cache.finishedItems.length,
      finishedThumbnailCount: cache.finishedItems.filter((item) => item.thumbnail).length,
      genreCode: cache.genreCode,
      genreCount: cache.genreItems.length,
      metadataCount: Object.keys(cache.metadataById).length,
      personalized: getPersonalGenrePreferences().size > 0,
      errorCount: cache.errors.length,
      risingComparable: Boolean(cache.previousSnapshot)
    });

    try {
      await getLocalStorage().set({
        [RECOMMENDATIONS_CACHE_KEY]: cache
      });
      console.info("[웹툰 도우미][추천] 공개 목록 캐시 저장 완료", {
        fetchedAt: cache.fetchedAt,
        feedCount: [
          cache.todayItems,
          cache.weekdayItems,
          cache.finishedItems,
          cache.genreItems
        ].filter((feed) => feed.length > 0).length
      });
    } catch (error) {
      recommendationState.cacheWriteFailed = true;
      console.error("[웹툰 도우미][추천] 공개 목록 캐시 저장 실패", {
        message: error.message
      });
    }
  } catch (error) {
    const messages = {
      active_naver_webtoon_tab_required:
        "네이버 웹툰 탭을 활성화한 뒤 새로고침을 눌러 주세요.",
      recommendation_content_script_unavailable:
        "네이버 탭의 추천 스크립트를 사용할 수 없습니다. 페이지를 새로고침해 주세요.",
      official_recommendation_lists_empty:
        "네이버 웹툰 공개 목록에서 추천 작품을 확인하지 못했습니다."
    };
    recommendationState.refreshError =
      messages[error.message] ||
      "추천 정보를 불러오지 못했습니다. 네이버 웹툰 페이지와 연결을 확인해 주세요.";
    renderRecommendationSections();
    const isExpectedTabState =
      error.message === "active_naver_webtoon_tab_required" ||
      error.message === "recommendation_content_script_unavailable";
    if (isExpectedTabState) {
      console.info(
        `[웹툰 도우미][추천] 공개 목록 갱신 대기: ${error.message}`
      );
    } else {
      console.error(
        `[웹툰 도우미][추천] 공개 목록 갱신 실패: ${error.message}`
      );
    }
  } finally {
    recommendationState.loading = false;
    recommendationsRefreshButton.disabled = false;
    renderRecommendationSections();
    if (recommendationState.pendingRefresh) {
      recommendationState.pendingRefresh = false;
      void refreshRecommendations();
    }
  }
};

const loadRecommendations = async () => {
  try {
    const stored = await getLocalStorage().get(RECOMMENDATIONS_CACHE_KEY);
    if (stored[RECOMMENDATIONS_CACHE_KEY] !== undefined) {
      recommendationState.cache = normalizeRecommendationsCache(
        stored[RECOMMENDATIONS_CACHE_KEY]
      );
      if (!recommendationState.cache) {
        throw new Error("recommendation_cache_invalid");
      }
      renderHistory();
      renderRecommendationSections();
      console.info("[웹툰 도우미][추천] 로컬 공개 목록 캐시 표시", {
        fetchedAt: recommendationState.cache.fetchedAt,
        todayCount: recommendationState.cache.todayItems.length,
        finishedCount: recommendationState.cache.finishedItems.length
      });
      renderResumeCard(dashboardData?.groups || []);
    }
  } catch (error) {
    recommendationState.refreshError =
      "저장된 추천 정보를 읽지 못했습니다. 새로고침으로 다시 시도해 주세요.";
    console.error("[웹툰 도우미][추천] 로컬 캐시 조회 실패", {
      message: error.message
    });
  }

  await refreshRecommendations();
};

const renderResumeCard = (groups) => {
  const latestGroup = [...groups].sort(
    (first, second) => Date.parse(second.lastReadAt) - Date.parse(first.lastReadAt)
  )[0];

  if (!latestGroup || !latestGroup.lastReadUrl) {
    currentResumeUrl = null;
    currentResumeTitleId = null;
    renderedResumeCover = "";
    resumeCard.hidden = true;
    resumeEmpty.hidden = false;
    resumeEmpty.textContent = groups.length
      ? "이어보기 주소를 확인할 수 있는 기록이 없습니다."
      : "아직 읽은 기록이 없습니다. 웹툰 화를 열면 자동으로 저장됩니다.";
    resumeButton.disabled = true;
    return;
  }

  currentResumeUrl = latestGroup.lastReadUrl;
  currentResumeTitleId = latestGroup.titleId;
  resumeEmpty.hidden = true;
  resumeCard.hidden = false;
  resumeButton.disabled = false;
  const storedTitle = dashboardData?.titles?.[latestGroup.titleId] || {};
  const cachedMetadata =
    recommendationState.cache?.metadataById?.[latestGroup.titleId] || {};
  const thumbnail = cachedMetadata.thumbnail || storedTitle.thumbnail;
  const coverSignature = `${latestGroup.titleId}:${isTrustedThumbnail(thumbnail) ? thumbnail : ""}`;
  if (renderedResumeCover !== coverSignature) {
    console.info("[웹툰 도우미][이어보기] 최근 작품 표시 완료", {
      titleId: latestGroup.titleId,
      hasThumbnail: isTrustedThumbnail(thumbnail)
    });
    renderedResumeCover = coverSignature;
    resumeThumbnail.replaceChildren();
    if (isTrustedThumbnail(thumbnail)) {
      const image = document.createElement("img");
      image.src = thumbnail;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener(
        "error",
        () => {
          console.error("[웹툰 도우미][이어보기] 작품 썸네일 표시 실패", {
            titleId: latestGroup.titleId
          });
          image.remove();
          resumeThumbnail.textContent = latestGroup.title.slice(0, 1);
        },
        { once: true }
      );
      resumeThumbnail.append(image);
    } else {
      resumeThumbnail.textContent = latestGroup.title.slice(0, 1);
    }
  }
  resumeTitle.textContent = latestGroup.title;
  resumeEpisode.textContent = `${latestGroup.lastReadEntry.no}화 · 마지막 읽은 위치 ${latestGroup.lastReadProgress}%`;
  resumeProgress.setAttribute("aria-valuenow", String(latestGroup.lastReadProgress));
  resumeProgressFill.style.width = `${latestGroup.lastReadProgress}%`;
};

const renderDashboard = async () => {
  const runId = ++renderRunId;
  historyStatus.textContent = "기록을 불러오는 중입니다.";

  try {
    const stored = await getLocalStorage().get(["history", "titles", "favorites"]);
    if (runId !== renderRunId) {
      return;
    }

    const rawHistory = stored.history === undefined ? [] : stored.history;
    const titles = stored.titles === undefined ? {} : stored.titles;
    const rawFavorites = stored.favorites === undefined ? [] : stored.favorites;
    if (
      !Array.isArray(rawHistory) ||
      !titles ||
      typeof titles !== "object" ||
      Array.isArray(titles) ||
      !Array.isArray(rawFavorites) ||
      rawFavorites.some((favorite) => typeof favorite !== "string")
    ) {
      throw new Error("저장된 독서 데이터 형식이 올바르지 않습니다.");
    }

    const history = getUniqueHistory(rawHistory);
    const favorites = new Set(rawFavorites);
    const statistics = getStatistics(history, titles, favorites);
    dashboardData = {
      history,
      groups: statistics.groups,
      favoriteCount: statistics.favoriteCount,
      titles,
      favorites
    };

    titleCount.textContent = new Intl.NumberFormat("ko-KR").format(
      statistics.groups.length
    );
    episodeCount.textContent = new Intl.NumberFormat("ko-KR").format(
      history.length
    );
    weekCount.textContent = new Intl.NumberFormat("ko-KR").format(
      statistics.thisWeekCount
    );
    mostReadTitle.textContent = statistics.mostRead
      ? `${statistics.mostRead.title} · ${statistics.mostRead.episodeCount}화`
      : "-";

    renderResumeCard(statistics.groups);
    renderWeeklyChart(statistics.recentDays, statistics.thisWeekCount);
    renderHistory();
    renderRecommendationSections();

    console.info("[웹툰 도우미][대시보드] 데이터 표시 완료", {
      titleCount: statistics.groups.length,
      episodeCount: history.length,
      thisWeekCount: statistics.thisWeekCount,
      favoriteCount: statistics.favoriteCount
    });
  } catch (error) {
    if (runId !== renderRunId) {
      return;
    }
    historyStatus.textContent = error.message.includes("저장소 권한")
      ? HISTORY_STORAGE_PERMISSION_ERROR
      : "독서 데이터를 불러오지 못했습니다. 사이드 패널을 다시 열어 주세요.";
    resumeCard.hidden = true;
    resumeEmpty.hidden = false;
    resumeEmpty.textContent = "저장된 독서 데이터를 불러오지 못했습니다.";
    console.error("[웹툰 도우미][대시보드] 데이터 조회 실패", {
      message: error.message
    });
  }
};

resumeButton.addEventListener("click", () => {
  const group = dashboardData?.groups.find(
    (item) => item.lastReadUrl === currentResumeUrl
  );
  if (group) {
    openResumeUrl(
      currentResumeUrl,
      group.title,
      Number(group.lastReadEntry.no)
    );
  }
});

historySearch.addEventListener("input", renderHistory);
historySort.addEventListener("change", renderHistory);
favoritesFilterToggle.addEventListener("click", () => {
  favoritesOnly = !favoritesOnly;
  renderHistory();
});

showAllHistoryButton.addEventListener("click", () => {
  historyExpanded = !historyExpanded;
  showAllHistoryButton.setAttribute(
    "aria-expanded",
    String(historyExpanded)
  );
  renderHistory();
});

recommendationsRefreshButton.addEventListener("click", () => {
  void refreshRecommendations();
});

recommendationTabs.addEventListener("click", (event) => {
  const tab = event.target.closest('[role="tab"][data-feed]');
  if (!tab) {
    return;
  }
  recommendationState.activeFeed = tab.dataset.feed;
  renderRecommendationSections();
  if (
    recommendationState.activeFeed === "weekday" &&
    recommendationState.cache?.weekday !== recommendationState.weekday
  ) {
    void refreshRecommendations();
  }
});

genreFilters.addEventListener("click", (event) => {
  const button = event.target.closest("[data-genre]");
  if (!button) {
    return;
  }
  recommendationState.selectedGenre = button.dataset.genre;
  renderRecommendationSections();
  if (
    recommendationState.selectedGenre !== "ALL" &&
    recommendationState.cache?.genreCode !== recommendationState.selectedGenre
  ) {
    void refreshRecommendations();
  }
});

weekdaySelect.addEventListener("change", () => {
  recommendationState.weekday = weekdaySelect.value;
  renderRecommendationSections();
  void refreshRecommendations();
});

document
  .querySelector("#binge-recommendations-prev")
  .addEventListener("click", () => {
    bingeRecommendationsTrack.scrollBy({
      left: -bingeRecommendationsTrack.clientWidth * 0.8,
      behavior: "smooth"
    });
  });

document
  .querySelector("#binge-recommendations-next")
  .addEventListener("click", () => {
    bingeRecommendationsTrack.scrollBy({
      left: bingeRecommendationsTrack.clientWidth * 0.8,
      behavior: "smooth"
    });
  });

settingsToggle.addEventListener("click", () => {
  const expanded = settingsToggle.getAttribute("aria-expanded") !== "true";
  settingsToggle.setAttribute("aria-expanded", String(expanded));
  settingsPanel.hidden = !expanded;
});

statisticsJump.addEventListener("click", () => {
  document.querySelector("#reading-stats").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
});

const refreshResumeThumbnailForNewTitle = async () => {
  const previousTitleId = currentResumeTitleId;
  await renderDashboard();
  if (!currentResumeTitleId || currentResumeTitleId === previousTitleId) {
    return;
  }

  const storedThumbnail =
    dashboardData?.titles?.[currentResumeTitleId]?.thumbnail;
  const cachedThumbnail =
    recommendationState.cache?.metadataById?.[currentResumeTitleId]?.thumbnail;
  if (
    !isTrustedThumbnail(storedThumbnail) &&
    !isTrustedThumbnail(cachedThumbnail)
  ) {
    console.info("[웹툰 도우미][이어보기] 새 최근 작품 사진 조회 시작", {
      titleId: currentResumeTitleId
    });
    void refreshRecommendations();
  }
};

if (chrome.storage?.onChanged?.addListener) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (
      areaName === "local" &&
      (changes.history || changes.titles || changes.favorites)
    ) {
      void refreshResumeThumbnailForNewTitle();
    }
  });
} else {
  console.warn("[웹툰 도우미][대시보드] 저장소 변경 이벤트를 사용할 수 없습니다.", {
    fallback: "refresh-on-focus"
  });
  window.addEventListener("focus", () => {
    void refreshResumeThumbnailForNewTitle();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void refreshResumeThumbnailForNewTitle();
    }
  });
}

const initializeSidePanel = async () => {
  await renderDashboard();
  console.info("[웹툰 도우미][추천] 사이드패널 초기 추천 조회 시작");
  await loadRecommendations();
};

void initializeSidePanel();
