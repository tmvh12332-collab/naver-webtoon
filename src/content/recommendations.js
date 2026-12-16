(() => {
  if (location.origin !== "https://comic.naver.com") {
    return;
  }

  const ROOT_URL = "https://comic.naver.com";
  const VALID_WEEKDAYS = new Set([
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat",
    "sun"
  ]);
  const GENRE_LABELS = {
    PURE: "로맨스",
    FANTASY: "판타지",
    ACTION: "액션",
    DAILY: "일상",
    THRILL: "스릴러",
    COMIC: "코미디",
    HISTORICAL: "무협",
    DRAMA: "드라마",
    SPORTS: "스포츠"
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
  const MAX_ITEMS_PER_FEED = 18;
  const MAX_METADATA_PER_FEED = 12;
  const MAX_HISTORY_METADATA = 6;
  const MAX_READ_IDS = 500;
  const FRAME_TIMEOUT_MS = 12000;
  const frameRequests = new Map();

  const getCurrentWeekday = () => {
    const weekdayByDay = [
      "sun",
      "mon",
      "tue",
      "wed",
      "thu",
      "fri",
      "sat"
    ];
    return weekdayByDay[new Date().getDay()];
  };

  const wait = (milliseconds) =>
    new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  const getOfficialUrl = (path) => {
    const url = new URL(path, ROOT_URL);
    if (url.origin !== ROOT_URL) {
      throw new Error("official_url_origin_invalid");
    }
    return url;
  };

  const getTrustedThumbnail = (value) => {
    try {
      const url = new URL(value, ROOT_URL);
      if (
        url.protocol !== "https:" ||
        !["image-comic.pstatic.net", "shared-comic.pstatic.net"].includes(
          url.hostname
        ) ||
        url.pathname.length <= 1 ||
        /\/(?:static|icon|badge|logo)\b/i.test(url.pathname)
      ) {
        return null;
      }
      return url.href;
    } catch {
      return null;
    }
  };

  const withOfficialFrame = async (url, readPage) => {
    const frame = document.createElement("iframe");
    frame.title = "네이버 웹툰 공개 정보";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1280px;height:1600px;border:0;";

    let timeoutId = 0;
    try {
      const loaded = new Promise((resolve, reject) => {
        timeoutId = window.setTimeout(
          () => reject(new Error("official_page_load_timeout")),
          FRAME_TIMEOUT_MS
        );
        frame.addEventListener(
          "load",
          () => {
            clearTimeout(timeoutId);
            timeoutId = 0;
            resolve();
          },
          { once: true }
        );
        frame.addEventListener(
          "error",
          () => {
            clearTimeout(timeoutId);
            timeoutId = 0;
            reject(new Error("official_page_load_failed"));
          },
          { once: true }
        );
      });

      frame.src = url.href;
      document.documentElement.append(frame);
      await loaded;

      const frameDocument = frame.contentDocument;
      let frameOrigin = "";
      try {
        frameOrigin = frame.contentWindow?.location.origin || "";
      } catch {
        frameOrigin = "";
      }
      if (!frameDocument || frameOrigin !== location.origin) {
        throw new Error("official_page_origin_unavailable");
      }

      return await readPage(frameDocument);
    } finally {
      clearTimeout(timeoutId);
      frame.remove();
    }
  };

  const waitForCatalogItems = async (frameDocument) => {
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const items = Array.from(frameDocument.querySelectorAll("li.item"));
      if (items.length > 0) {
        return items;
      }
      await wait(250);
    }
    throw new Error("official_catalog_not_rendered");
  };

  const waitForCatalogImages = async (frameDocument) => {
    const getTopItems = () =>
      Array.from(frameDocument.querySelectorAll("li.item")).slice(
        0,
        MAX_ITEMS_PER_FEED
      );

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const topItems = getTopItems();
      const targetIndex = Math.min(
        topItems.length - 1,
        Math.max(0, attempt * 4 + 3)
      );
      topItems[targetIndex]?.scrollIntoView?.({ block: "center" });
      const missingCount = topItems.filter((item) => {
        const hasThumbnail = Array.from(item.querySelectorAll("img")).some(
          (candidate) =>
            [
              candidate.currentSrc,
              candidate.getAttribute("src"),
              candidate.getAttribute("data-src"),
              candidate.getAttribute("data-lazy-src")
            ].some((source) => Boolean(getTrustedThumbnail(source)))
        );
        return !hasThumbnail;
      }).length;
      if (missingCount === 0) {
        break;
      }
      await wait(250);
    }
  };
  const getCatalogCards = (items, status) =>
    items
      .map((item) => {
        const titleLinks = Array.from(
          item.querySelectorAll('a[href*="/webtoon/list?titleId="]')
        );
        const titleLink =
          titleLinks.find((link) => link.querySelector('[class*="title"]')) ||
          [...titleLinks].reverse().find((link) => link.textContent.trim()) ||
          titleLinks[0];
        const images = Array.from(
          item.querySelectorAll('a[href*="/webtoon/list?titleId="] img, img')
        );
        const image = images.find((candidate) => candidate.alt.trim());
        if (!titleLink?.href) {
          return null;
        }

        try {
          const url = new URL(titleLink.href, ROOT_URL);
          const titleId = url.searchParams.get("titleId");
          const titleElement = titleLink.querySelector('[class*="title"]');
          const title = (
            image?.alt ||
            titleElement?.textContent ||
            titleLink.textContent ||
            ""
          )
            .replace(/^\s*(?:UP|NEW)\s*/i, "")
            .trim();
          if (
            url.origin !== ROOT_URL ||
            url.pathname !== "/webtoon/list" ||
            !/^\d+$/.test(titleId || "") ||
            !title
          ) {
            return null;
          }

          const rowText = String(item.innerText || item.textContent || "");
          const itemStatus = /휴재/.test(rowText)
            ? "휴재"
            : status;
          const thumbnail = images
            .flatMap((candidate) => [
              candidate.currentSrc,
              candidate.getAttribute("src"),
              candidate.getAttribute("data-src"),
              candidate.getAttribute("data-lazy-src")
            ])
            .map(getTrustedThumbnail)
            .find(Boolean);
          return {
            titleId,
            title,
            url: url.href,
            thumbnail: thumbnail || null,
            genres: [],
            description: "",
            status: itemStatus,
            episodeCount: null
          };
        } catch (error) {
          console.warn("[웹툰 도우미][추천] 작품 주소 해석 실패", {
            message: error.message
          });
          return null;
        }
      })
      .filter(Boolean)
      .slice(0, MAX_ITEMS_PER_FEED);

  const readCatalogPage = async ({ weekday, genreCode, finished }) => {
    const pageUrl = new URL("/webtoon", ROOT_URL);
    if (finished) {
      pageUrl.searchParams.set("tab", "finish");
    } else if (genreCode) {
      pageUrl.searchParams.set("tab", "genre");
      pageUrl.searchParams.set("genre", genreCode);
    } else {
      pageUrl.searchParams.set("tab", weekday);
    }

    return withOfficialFrame(pageUrl, async (frameDocument) => {
      let items = await waitForCatalogItems(frameDocument);
      const popularTab = Array.from(
        frameDocument.querySelectorAll('[role="tab"]')
      ).find((tab) => tab.textContent.trim() === "인기순");

      if (popularTab && popularTab.getAttribute("aria-selected") !== "true") {
        popularTab.click();
        for (let attempt = 0; attempt < 24; attempt += 1) {
          if (popularTab.getAttribute("aria-selected") === "true") {
            await wait(250);
            break;
          }
          await wait(250);
        }
        items = Array.from(frameDocument.querySelectorAll("li.item"));
      }

      await waitForCatalogImages(frameDocument);
      items = Array.from(frameDocument.querySelectorAll("li.item"));

      const status = finished
        ? "완결"
        : genreCode
          ? "연재 상태는 작품 페이지에서 확인"
          : `${WEEKDAY_LABELS[weekday] || weekday}요일 연재`;
      return getCatalogCards(items, status);
    });
  };

  const normalizeOfficialGenres = (text) => {
    const tags = [...text.matchAll(/#\s*([^#\s]+)/g)].map((match) => match[1]);
    return [...new Set(tags)].slice(0, 12);
  };

  const readWorkMetadata = async (titleId) => {
    if (!/^\d+$/.test(titleId)) {
      throw new Error("title_id_invalid");
    }

    const workUrl = getOfficialUrl(`/webtoon/list?titleId=${titleId}`);
    return withOfficialFrame(workUrl, async (frameDocument) => {
      for (let attempt = 0; attempt < 24; attempt += 1) {
        if (
          frameDocument.querySelector('meta[property="og:description"]') &&
          frameDocument.body?.innerText
        ) {
          break;
        }
        await wait(250);
      }

      const bodyText = String(frameDocument.body?.innerText || "");
      const bodyStart = bodyText.slice(0, 5000);
      const imageValue = frameDocument.querySelector(
        'meta[property="og:image"]'
      )?.content;
      const fallbackPoster = Array.from(
        frameDocument.querySelectorAll("img")
      )
        .flatMap((candidate) => [
          candidate.currentSrc,
          candidate.getAttribute("src"),
          candidate.getAttribute("data-src")
        ])
        .map(getTrustedThumbnail)
        .find(Boolean);
      const description = frameDocument.querySelector(
        'meta[property="og:description"]'
      )?.content;
      const title =
        frameDocument.querySelector('meta[property="og:title"]')?.content || "";
      const episodeCountMatch = bodyStart.match(/총\s*(\d+)\s*화/);
      const weekdayMatch = bodyStart.match(/([월화수목금토일])요웹툰/);

      return {
        title: title.trim(),
        thumbnail: getTrustedThumbnail(imageValue || "") || fallbackPoster || null,
        description: (description || "").trim().slice(0, 500),
        genres: normalizeOfficialGenres(bodyStart),
        episodeCount: episodeCountMatch
          ? Number(episodeCountMatch[1])
          : null,
        weekday: weekdayMatch ? `${weekdayMatch[1]}요일` : null
      };
    });
  };

  const mapWithConcurrency = async (items, concurrency, callback) => {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
          const index = nextIndex;
          nextIndex += 1;
          results[index] = await callback(items[index]);
        }
      })
    );
    return results;
  };

  const collectRecommendations = async (message) => {
    const todayWeekday = getCurrentWeekday();
    const requestedWeekday = VALID_WEEKDAYS.has(message.weekday)
      ? message.weekday
      : todayWeekday;
    const requestedGenreCode =
      typeof message.genreCode === "string" &&
      Object.hasOwn(GENRE_LABELS, message.genreCode)
        ? message.genreCode
        : null;
    const errors = [];
    const feeds = {};
    const tasks = [];

    const addFeedTask = (key, options) => {
      tasks.push(
        readCatalogPage(options)
          .then((items) => {
            feeds[key] = items;
          })
          .catch((error) => {
            errors.push({ source: key, message: error.message });
            console.error("[웹툰 도우미][추천] 공식 목록 조회 실패", {
              source: key,
              message: error.message
            });
          })
      );
    };

    if (message.includeToday === true) {
      addFeedTask("today", {
        weekday: todayWeekday,
        genreCode: null,
        finished: false
      });
    }

    const reuseTodayForWeekday =
      message.includeWeekday === true &&
      requestedWeekday === todayWeekday &&
      message.includeToday === true;
    if (message.includeWeekday === true && !reuseTodayForWeekday) {
      addFeedTask("weekday", {
        weekday: requestedWeekday,
        genreCode: null,
        finished: false
      });
    }

    if (message.includeFinished === true) {
      addFeedTask("finished", {
        weekday: null,
        genreCode: null,
        finished: true
      });
    }

    if (requestedGenreCode && message.includeGenre === true) {
      addFeedTask("genre", {
        weekday: null,
        genreCode: requestedGenreCode,
        finished: false
      });
    }

    await Promise.all(tasks);
    if (reuseTodayForWeekday && feeds.today) {
      feeds.weekday = feeds.today;
    }
    if (Object.keys(feeds).length === 0) {
      throw new Error(
        errors[0]?.message || "official_recommendations_unavailable"
      );
    }

    const readTitleIds = Array.isArray(message.readTitleIds)
      ? [...new Set(message.readTitleIds.filter((id) => /^\d+$/.test(id)))]
          .slice(0, MAX_READ_IDS)
      : [];
    const readTitleIdSet = new Set(readTitleIds);
    const historyTitleIds = Array.isArray(message.historyTitleIds)
      ? [...new Set(message.historyTitleIds.filter((id) => /^\d+$/.test(id)))]
          .slice(0, MAX_HISTORY_METADATA)
      : [];
    const candidateMap = new Map();
    for (const titleId of historyTitleIds) {
      candidateMap.set(titleId, { titleId });
    }
    for (const items of Object.values(feeds)) {
      if (Array.isArray(items)) {
        let metadataCount = 0;
        for (const item of items) {
          if (readTitleIdSet.has(item.titleId)) {
            continue;
          }
          if (metadataCount >= MAX_METADATA_PER_FEED && item.thumbnail) {
            continue;
          }
          candidateMap.set(item.titleId, item);
          metadataCount += 1;
        }
      }
    }

    const metadataById = {};
    const fetchMetadataForWork = async (work) => {
      try {
        const metadata = await readWorkMetadata(work.titleId);
        metadataById[work.titleId] = metadata;
      } catch (firstError) {
        if (firstError.message === "official_page_origin_unavailable") {
          errors.push({
            source: "work_metadata",
            titleId: work.titleId,
            message: firstError.message
          });
          console.info(
            `[웹툰 도우미][추천] 작품 상세 정보 접근 제한으로 목록 정보만 사용 (${work.titleId}: ${firstError.message})`
          );
          return;
        }
        try {
          const metadata = await readWorkMetadata(work.titleId);
          metadataById[work.titleId] = metadata;
        } catch (error) {
          errors.push({
            source: "work_metadata",
            titleId: work.titleId,
            message: error.message || firstError.message
          });
          console.info(
            `[웹툰 도우미][추천] 작품 상세 정보 확인 생략 (${work.titleId}: ${error.message || firstError.message})`
          );
        }
      }
    };
    await mapWithConcurrency(
      [...candidateMap.values()],
      3,
      fetchMetadataForWork
    );

    const enrich = (items, genreLabel = "") =>
      (items || []).map((item) => {
        const metadata = metadataById[item.titleId] || {};
        const genres = Array.isArray(metadata.genres)
          ? metadata.genres
          : [];
        return {
          ...item,
          title: metadata.title || item.title,
          thumbnail: metadata.thumbnail || item.thumbnail,
          description: metadata.description || "",
          genres:
            genres.length > 0
              ? genres
              : genreLabel
                ? [genreLabel]
                : [],
          episodeCount: Number.isSafeInteger(metadata.episodeCount)
            ? metadata.episodeCount
            : null,
          weekday: metadata.weekday || null,
          status:
            item.status === "완결"
              ? "완결"
              : item.status === "휴재"
                ? "휴재"
                : metadata.weekday
                  ? `${metadata.weekday} 연재`
                  : item.status
        };
      });

    const result = {
      todayWeekday,
      weekday: requestedWeekday,
      metadataById,
      errors
    };
    if (feeds.today) {
      result.todayItems = enrich(feeds.today);
    }
    if (feeds.weekday) {
      result.weekdayItems = enrich(feeds.weekday);
    }
    if (feeds.finished) {
      result.finishedItems = enrich(feeds.finished);
    }
    if (feeds.genre) {
      result.genreCode = requestedGenreCode;
      result.genreItems = enrich(
        feeds.genre,
        GENRE_LABELS[requestedGenreCode]
      );
    }

    console.info("[웹툰 도우미][추천] 공식 공개 목록 조회 완료", {
      todayCount: result.todayItems?.length || 0,
      todayThumbnailCount:
        result.todayItems?.filter((item) => item.thumbnail).length || 0,
      weekday: result.weekday,
      weekdayCount: result.weekdayItems?.length || 0,
      finishedCount: result.finishedItems?.length || 0,
      finishedThumbnailCount:
        result.finishedItems?.filter((item) => item.thumbnail).length || 0,
      genreCode: result.genreCode || null,
      genreCount: result.genreItems?.length || 0,
      metadataCount: Object.keys(metadataById).length,
      readCount: readTitleIds.length,
      errorCount: errors.length
    });
    return result;
  };

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "WEBTOON_GET_RECOMMENDATIONS") {
      return false;
    }

    console.info("[웹툰 도우미][추천] 공개 목록 요청 수신", {
      weekday: VALID_WEEKDAYS.has(message.weekday)
        ? message.weekday
        : getCurrentWeekday(),
      genreCode:
        typeof message.genreCode === "string" &&
        Object.hasOwn(GENRE_LABELS, message.genreCode)
          ? message.genreCode
          : null,
      readCount: Array.isArray(message.readTitleIds)
        ? Math.min(message.readTitleIds.length, MAX_READ_IDS)
        : 0
    });
    const requestKey = JSON.stringify({
      weekday: message.weekday,
      genreCode: message.genreCode,
      includeToday: message.includeToday,
      includeWeekday: message.includeWeekday,
      includeFinished: message.includeFinished,
      includeGenre: message.includeGenre,
      readTitleIds: message.readTitleIds,
      historyTitleIds: message.historyTitleIds
    });
    let request = frameRequests.get(requestKey);
    if (!request) {
      request = collectRecommendations(message).finally(() =>
        frameRequests.delete(requestKey)
      );
      frameRequests.set(requestKey, request);
    }

    request
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        console.error(
          `[웹툰 도우미][추천] 추천 정보 조회 실패: ${error.message}`
        );
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  });
})();
