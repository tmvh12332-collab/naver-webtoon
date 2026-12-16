(() => {
  const DEFAULT_SETTINGS = {
    autoNextEpisode: true,
    autoFreeNextEpisode: true,
    nextEpisodeDelaySeconds: 3,
    episodeEndNotification: true
  };
  const validDelays = new Set(
    Array.from({ length: 11 }, (_, seconds) => seconds)
  );
  const END_CHECK_INTERVAL_MS = 500;
  const END_STABILITY_MS = 1000;
  const END_SCROLL_THRESHOLD_PX = 96;
  const LAST_IMAGE_THRESHOLD_PX = 64;

  let settings = { ...DEFAULT_SETTINGS };
  let currentEpisode = null;
  let lastHref = "";
  let routeVersion = 0;
  let completionHandled = false;
  let endMonitorTimer = 0;
  let endStabilityStartedAt = 0;
  let endContentSignature = "";
  let countdownTimer = 0;
  let countdownInterval = 0;
  let endNoticeHost = null;
  let endNoticeRoot = null;
  let endNoticeElement = null;
  let endNoticeTimer = 0;
  let activeDialog = null;
  let nextShortcutInProgress = false;

  const parseEpisodeUrl = (href) => {
    try {
      const pageUrl = new URL(href);
      const titleId = pageUrl.searchParams.get("titleId");
      const episodeNo = Number(pageUrl.searchParams.get("no"));
      if (
        pageUrl.origin === "https://comic.naver.com" &&
        pageUrl.pathname === "/webtoon/detail" &&
        /^\d+$/.test(titleId || "") &&
        Number.isInteger(episodeNo) &&
        episodeNo > 0
      ) {
        return { titleId, episodeNo };
      }
      return null;
    } catch {
      return null;
    }
  };

  const readSettings = async () => {
    if (!chrome.storage?.local) {
      throw new Error("storage_permission_unavailable");
    }

    const stored = await chrome.storage.local.get("settings");
    const saved = stored.settings === undefined ? {} : stored.settings;
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      throw new Error("settings_format_invalid");
    }

    const next = { ...DEFAULT_SETTINGS };
    for (const key of [
      "autoNextEpisode",
      "autoFreeNextEpisode",
      "episodeEndNotification"
    ]) {
      if (saved[key] !== undefined && typeof saved[key] !== "boolean") {
        throw new Error(`${key}_invalid`);
      }
      if (saved[key] !== undefined) {
        next[key] = saved[key];
      }
    }

    const delay =
      saved.nextEpisodeDelaySeconds === undefined
        ? DEFAULT_SETTINGS.nextEpisodeDelaySeconds
        : Number(saved.nextEpisodeDelaySeconds);
    if (!validDelays.has(delay)) {
      throw new Error("next_episode_delay_invalid");
    }
    next.nextEpisodeDelaySeconds = delay;
    return next;
  };

  const hideNotice = () => {
    clearTimeout(endNoticeTimer);
    endNoticeTimer = 0;
    endNoticeHost?.remove();
    endNoticeHost = null;
    endNoticeRoot = null;
    endNoticeElement = null;
  };

  const showNotice = (message, { force = false, persist = false } = {}) => {
    if (!settings.episodeEndNotification && !force) {
      return null;
    }

    if (!endNoticeHost) {
      endNoticeHost = document.createElement("div");
      endNoticeHost.id = "webtoon-helper-next-notice";
      endNoticeRoot = endNoticeHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host { all: initial; position: fixed; z-index: 2147483647; right: 20px; bottom: 20px; pointer-events: auto; }
        .notice { max-width: min(420px, calc(100vw - 40px)); padding: 12px 16px; border-radius: 12px; color: #fff; background: #202522; box-shadow: 0 6px 24px rgba(0,0,0,.24); font: 600 13px/1.5 Arial,sans-serif; }
        .cancel { display: block; min-height: 30px; margin: 8px 0 0 auto; padding: 4px 10px; border: 1px solid rgba(255,255,255,.55); border-radius: 7px; color: #fff; background: transparent; font: inherit; cursor: pointer; }
        .cancel:focus-visible { outline: 2px solid #03c75a; outline-offset: 2px; }
      `;
      const notice = document.createElement("div");
      notice.className = "notice";
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      endNoticeRoot.append(style, notice);
      endNoticeElement = notice;
      document.documentElement.append(endNoticeHost);
    }

    endNoticeElement.textContent = message;
    clearTimeout(endNoticeTimer);
    endNoticeTimer = persist
      ? 0
      : window.setTimeout(hideNotice, 4500);
    return endNoticeElement;
  };

  const getScrollSnapshot = () => {
    const images = Array.from(
      document.querySelectorAll('img[alt="comic content"]')
    );
    const loadedImages = images.filter(
      (image) => image.complete && image.naturalWidth > 0
    );
    const lastImage = images[images.length - 1];
    const lastImageRect = lastImage ? lastImage.getBoundingClientRect() : null;
    const lastImageBottom =
      lastImageRect && lastImageRect.height > 0
        ? lastImageRect.bottom + window.scrollY
        : Number.POSITIVE_INFINITY;
    const pageHeight = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight || 0
    );
    const viewportBottom = window.scrollY + window.innerHeight;
    const nearPageBottom =
      viewportBottom >= pageHeight - END_SCROLL_THRESHOLD_PX;
    const lastImageReached =
      lastImageBottom <= viewportBottom + LAST_IMAGE_THRESHOLD_PX;

    return {
      images,
      loadedImages,
      lastImageBottom,
      pageHeight,
      viewportBottom,
      nearPageBottom,
      lastImageReached,
      atEpisodeEnd:
        images.length > 0 &&
        loadedImages.length === images.length &&
        (lastImageReached || nearPageBottom)
    };
  };

  const getContentSignature = (snapshot) => {
    const lastImage = snapshot.images[snapshot.images.length - 1];
    return [
      snapshot.images.length,
      snapshot.pageHeight,
      Math.round(snapshot.lastImageBottom),
      lastImage?.currentSrc || lastImage?.src || ""
    ].join("|");
  };

  const getLinkStatus = (link, context) => {
    const labels = Array.from(
      context.querySelectorAll(
        "strong, em, span, [class*='status'], [class*='price']"
      )
    )
      .filter((node) => node.children.length === 0)
      .map((node) => node.textContent.trim())
      .filter(Boolean);
    const statusText = labels.join(" ");
    const fullText = `${statusText} ${link.textContent.trim()}`;
    const cookieMatch =
      fullText.match(/(\d+)\s*(?:개의?\s*)?쿠키/) ||
      fullText.match(/쿠키\s*(\d+)\s*개?/);
    const parsedCookieCount = cookieMatch ? Number(cookieMatch[1]) : null;
    const cookieCount = Number.isSafeInteger(parsedCookieCount)
      ? parsedCookieCount
      : null;

    if (
      /유료|미리보기/.test(statusText) ||
      cookieCount !== null ||
      /쿠키\s*(?:사용|필요|구매)/.test(statusText)
    ) {
      return { status: "paid", cookieCount };
    }
    if (/쿠키|대여권|이용권/.test(statusText)) {
      return { status: "unknown", cookieCount: null };
    }

    const explicitFreeLabel = labels.some((label) =>
      /^(무료|무료 회차|무료 공개|무료 감상)$/.test(label)
    );
    const delayedFreeLabel = /(?:\d+\s*일\s*후\s*무료|후\s*무료)/.test(
      statusText
    );
    if (explicitFreeLabel && !delayedFreeLabel) {
      return { status: "free", cookieCount: null };
    }

    return { status: "unknown", cookieCount: null };
  };

  const findAdjacentEpisode = (episode, offset) => {
    const links = Array.from(
      document.querySelectorAll(
        'a.link_next[href], a[aria-label*="다음화"][href], a[href*="/webtoon/detail"]'
      )
    );
    const seenUrls = new Set();
    const candidates = links
      .map((link) => {
        try {
          const url = new URL(link.href, location.href);
          const linkedTitleId = url.searchParams.get("titleId");
          const linkedEpisodeNo = Number(url.searchParams.get("no"));
          if (
            url.origin !== "https://comic.naver.com" ||
            url.pathname !== "/webtoon/detail" ||
            linkedTitleId !== episode.titleId ||
            linkedEpisodeNo !== episode.episodeNo + offset ||
            seenUrls.has(url.href)
          ) {
            return null;
          }
          seenUrls.add(url.href);

          const context = link.closest("li") || link.parentElement || link;
          const titleText = link.textContent.trim().replace(/\s+/g, " ");
          const numberedTitle = titleText.match(
            new RegExp(`^${linkedEpisodeNo}\\s*화\\s*(.+)$`)
          );
          const episodeTitle = numberedTitle
            ? numberedTitle[1].trim()
            : titleText || `${linkedEpisodeNo}화`;

          return {
            url: url.href,
            episodeNo: linkedEpisodeNo,
            episodeTitle,
            context,
            ...getLinkStatus(link, context)
          };
        } catch (error) {
          console.warn("[웹툰 도우미][자동 다음 화] 다음 화 링크 해석 실패", {
            message: error.message
          });
          return null;
        }
      })
      .filter(Boolean);

    if (candidates.length !== 1) {
      return null;
    }
    return candidates[0];
  };

  const extractEpisodeNoFromRow = (row, titleId) => {
    const link = row.querySelector('a[href*="/webtoon/detail"]');
    if (link?.href) {
      try {
        const candidateUrl = new URL(link.href, location.origin);
        if (
          candidateUrl.origin === location.origin &&
          candidateUrl.pathname === "/webtoon/detail" &&
          candidateUrl.searchParams.get("titleId") === titleId
        ) {
          const parsedNo = Number(candidateUrl.searchParams.get("no"));
          if (Number.isInteger(parsedNo) && parsedNo > 0) {
            return { episodeNo: parsedNo, linkUrl: candidateUrl.href };
          }
        }
      } catch {
        // Ignore invalid link URLs and fall back to row text parsing.
      }
    }

    const lines = String(row.innerText || row.textContent || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const match = line.match(/^(\d+)\s*화(?:\s|[.:-]|$)/);
      if (match) {
        const parsedNo = Number(match[1]);
        if (Number.isInteger(parsedNo) && parsedNo > 0) {
          return { episodeNo: parsedNo, linkUrl: null };
        }
      }
    }

    return null;
  };

  const getFrameEpisodeRows = (frameDocument, titleId) =>
    Array.from(frameDocument.querySelectorAll("li"))
      .filter((row) => !row.querySelector("li"))
      .map((row) => {
        const parsed = extractEpisodeNoFromRow(row, titleId);
        return parsed ? { row, ...parsed } : null;
      })
      .filter(Boolean);

  const waitForFrameCondition = async (check, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const result = check();
      if (result) {
        return result;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 200));
    }
    return check();
  };

  const inspectOfficialListRow = (row, titleId, targetNo) => {
    const rowText = String(row.innerText || row.textContent || "");
    const lines = rowText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const titleLine = lines.find((line) =>
      new RegExp(`^${targetNo}\\s*화(?:\\s|[.:-]|$)`).test(line)
    );
    const episodeTitle = titleLine
      ? titleLine.replace(new RegExp(`^${targetNo}\\s*화[.:\\s-]*`), "").trim() ||
        `${targetNo}화`
      : lines[0] || `${targetNo}화`;
    const labels = Array.from(row.querySelectorAll("strong, em, span, i"))
      .filter((node) => node.children.length === 0)
      .map((node) => node.textContent.trim())
      .filter(Boolean);
    const statusText = labels.join(" ");
    const cookieMatch =
      statusText.match(/(\d+)\s*(?:개의?\s*)?쿠키/) ||
      statusText.match(/쿠키\s*(\d+)\s*개?/) ||
      rowText.match(/(\d+)\s*(?:개의?\s*)?쿠키/) ||
      rowText.match(/쿠키\s*(\d+)\s*개?/);
    const parsedCookieCount = cookieMatch ? Number(cookieMatch[1]) : null;
    const delayedFreeLabel = /(?:\d+\s*일\s*후\s*무료|후\s*무료)/.test(
      rowText
    );
    const paid =
      /유료|미리보기/.test(statusText) ||
      cookieMatch !== null ||
      delayedFreeLabel ||
      /쿠키\s*(?:사용|필요|구매)/.test(statusText);
    const ambiguousAccessMarker = /쿠키|대여권|이용권/.test(statusText);

    const link = row.querySelector('a[href*="/webtoon/detail"]');
    let verifiedUrl = null;
    if (link?.href) {
      try {
        const candidateUrl = new URL(link.href, location.href);
        if (
          candidateUrl.origin === location.origin &&
          candidateUrl.pathname === "/webtoon/detail" &&
          candidateUrl.searchParams.get("titleId") === titleId &&
          candidateUrl.searchParams.get("no") === String(targetNo)
        ) {
          verifiedUrl = candidateUrl.href;
        }
      } catch {
        verifiedUrl = null;
      }
    }

    if (paid) {
      const result = {
        status: "paid",
        url: verifiedUrl,
        episodeNo: targetNo,
        episodeTitle,
        cookieCount: Number.isSafeInteger(parsedCookieCount)
          ? parsedCookieCount
          : null
      };
      console.info("[웹툰 도우미][자동 다음 화] 공식 페이지에서 유료 상태 확인", {
        titleId,
        episodeNo: targetNo,
        cookieCountKnown: result.cookieCount !== null
      });
      return result;
    }

    if (verifiedUrl && !ambiguousAccessMarker && !delayedFreeLabel) {
      const result = {
        status: "free",
        url: verifiedUrl,
        episodeNo: targetNo,
        episodeTitle,
        cookieCount: null
      };
      console.info("[웹툰 도우미][자동 다음 화] 공식 페이지에서 무료 링크 확인", {
        titleId,
        episodeNo: targetNo
      });
      return result;
    }

    return {
      status: "unknown",
      url: null,
      episodeNo: targetNo,
      episodeTitle,
      cookieCount: null
    };
  };

  const navigateOfficialListTowardEpisode = async (
    frameDocument,
    titleId,
    targetNo,
    rows,
    state
  ) => {
    const visibleNos = rows.map((entry) => entry.episodeNo);
    const minNo = Math.min(...visibleNos);
    const maxNo = Math.max(...visibleNos);
    const previousSignature = visibleNos.join(",");

    if (targetNo > maxNo && !state.previewExpanded) {
      const previewToggle = Array.from(
        frameDocument.querySelectorAll("button")
      ).find((button) => /미리보기가 있습니다/.test(button.textContent));
      if (
        previewToggle &&
        previewToggle.getAttribute("aria-expanded") !== "true"
      ) {
        // Expand only the official list disclosure; do not activate an episode row.
        console.info("[웹툰 도우미][자동 다음 화] 공식 미리보기 목록 펼치기", {
          titleId
        });
        previewToggle.click();
        state.previewExpanded = true;
        await waitForFrameCondition(() => {
          const updated = getFrameEpisodeRows(frameDocument, titleId);
          return (
            updated.some((entry) => entry.episodeNo === targetNo) ||
            updated.map((entry) => entry.episodeNo).join(",") !==
              previousSignature
          );
        }, 2500);
        return true;
      }
      state.previewExpanded = true;
    }

    const pageSize = Math.max(1, rows.length);
    const sortAscButton = Array.from(
      frameDocument.querySelectorAll('[role="tab"], button')
    ).find((button) => button.textContent.trim() === "1화부터");
    const isAscending =
      sortAscButton?.getAttribute("aria-selected") === "true" ||
      state.ascendingSelected;

    if (!isAscending && targetNo < minNo && targetNo <= pageSize && sortAscButton) {
      sortAscButton.click();
      state.ascendingSelected = true;
      state.currentPage = 1;
      await waitForFrameCondition(() => {
        const updated = getFrameEpisodeRows(frameDocument, titleId);
        return (
          updated.length > 0 &&
          updated.map((entry) => entry.episodeNo).join(",") !== previousSignature
        );
      }, 3000);
      return true;
    }

    const buttons = Array.from(frameDocument.querySelectorAll("button"));
    let targetButton = null;
    if (
      (!isAscending && targetNo < minNo) ||
      (isAscending && targetNo > maxNo)
    ) {
      const delta = isAscending
        ? Math.max(1, Math.ceil((targetNo - maxNo) / pageSize))
        : Math.max(1, Math.ceil((minNo - targetNo) / pageSize));
      const desiredPage = state.currentPage + delta;
      targetButton =
        buttons.find(
          (button) =>
            !button.disabled && button.textContent.trim() === String(desiredPage)
        ) ||
        buttons.find(
          (button) =>
            !button.disabled &&
            /다음\s*페이지/.test(
              button.getAttribute("aria-label") || button.textContent || ""
            )
        );
      if (targetButton) {
        const numericLabel = Number(targetButton.textContent.trim());
        state.currentPage = Number.isInteger(numericLabel)
          ? numericLabel
          : state.currentPage + 1;
      }
    } else if (
      ((!isAscending && targetNo > maxNo) ||
        (isAscending && targetNo < minNo)) &&
      state.currentPage > 1
    ) {
      const desiredPage = Math.max(1, state.currentPage - 1);
      targetButton =
        buttons.find(
          (button) =>
            !button.disabled && button.textContent.trim() === String(desiredPage)
        ) ||
        buttons.find(
          (button) =>
            !button.disabled &&
            /이전\s*페이지/.test(
              button.getAttribute("aria-label") || button.textContent || ""
            )
        );
      if (targetButton) {
        const numericLabel = Number(targetButton.textContent.trim());
        state.currentPage = Number.isInteger(numericLabel)
          ? numericLabel
          : desiredPage;
      }
    }

    if (!targetButton) {
      return false;
    }

    targetButton.click();
    await waitForFrameCondition(() => {
      const updated = getFrameEpisodeRows(frameDocument, titleId);
      return (
        updated.length > 0 &&
        updated.map((entry) => entry.episodeNo).join(",") !== previousSignature
      );
    }, 3000);
    return true;
  };

  const readAdjacentEpisodeFromOfficialList = async (episode, offset) => {
    const targetNo = episode.episodeNo + offset;
    if (!Number.isInteger(targetNo) || targetNo < 1) {
      return null;
    }

    const listUrl = new URL("/webtoon/list", location.origin);
    listUrl.searchParams.set("titleId", episode.titleId);
    const frame = document.createElement("iframe");
    frame.title = "네이버 웹툰 공식 회차 정보";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;";

    try {
      const loaded = new Promise((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error("official_episode_list_timeout")),
          8000
        );
        frame.addEventListener(
          "load",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true }
        );
        frame.addEventListener(
          "error",
          () => {
            clearTimeout(timeout);
            reject(new Error("official_episode_list_load_failed"));
          },
          { once: true }
        );
      });
      frame.src = listUrl.href;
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
        throw new Error("official_episode_list_origin_unavailable");
      }

      const initialRows = await waitForFrameCondition(() => {
        const rows = getFrameEpisodeRows(frameDocument, episode.titleId);
        return rows.length > 0 ? rows : null;
      }, 6000);
      if (!initialRows) {
        return null;
      }

      const navState = {
        currentPage: 1,
        previewExpanded: false,
        ascendingSelected: false
      };

      for (let hop = 0; hop < 10; hop += 1) {
        const rows = getFrameEpisodeRows(frameDocument, episode.titleId);
        const matches = rows.filter((entry) => entry.episodeNo === targetNo);
        if (matches.length === 1) {
          return inspectOfficialListRow(
            matches[0].row,
            episode.titleId,
            targetNo
          );
        }
        if (matches.length > 1) {
          return null;
        }

        const moved = await navigateOfficialListTowardEpisode(
          frameDocument,
          episode.titleId,
          targetNo,
          rows,
          navState
        );
        if (!moved) {
          break;
        }
      }

      return null;
    } catch (error) {
      console.info(
        `[웹툰 도우미][자동 다음 화] 공식 회차 목록 확인 불가 (${episode.titleId} ${targetNo}화: ${error.message})`
      );
      return null;
    } finally {
      frame.remove();
    }
  };

  const findNextEpisodeButton = () =>
    document.querySelector("button.link_next") ||
    Array.from(document.querySelectorAll("button")).find((button) => {
      const label = (
        button.getAttribute("aria-label") ||
        button.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      return label === "다음화" || label === "다음 화";
    }) ||
    null;

  const isNextEpisodeButtonDisabled = () => {
    const button = findNextEpisodeButton();
    return Boolean(
      button &&
        (button.disabled || button.getAttribute("aria-disabled") === "true")
    );
  };

  const findPreviousEpisodeButton = () =>
    Array.from(document.querySelectorAll("button")).find((button) => {
      const label = (
        button.getAttribute("aria-label") ||
        button.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      return label === "이전화" || label === "이전 화";
    }) || null;

  // 1화이거나, 공식 이전화 버튼이 비활성화돼 있으면 이전 회차가 없는 것으로 본다.
  const isPreviousEpisodeUnavailable = (episode) => {
    if (episode.episodeNo <= 1) {
      return true;
    }
    const button = findPreviousEpisodeButton();
    return Boolean(
      button &&
        (button.disabled || button.getAttribute("aria-disabled") === "true")
    );
  };

  const isLoggedOut = () =>
    Boolean(document.querySelector('a[href*="nidlogin.login"]'));

  const isNextEpisodeAlreadyRead = async (titleId, nextEpisodeNo) => {
    if (!chrome.storage?.local) {
      return null;
    }
    const stored = await chrome.storage.local.get("history");
    if (stored.history === undefined) {
      return false;
    }
    if (!Array.isArray(stored.history)) {
      throw new Error("reading_history_format_invalid");
    }
    return stored.history.some(
      (entry) =>
        entry &&
        entry.titleId === titleId &&
        Number(entry.no) === nextEpisodeNo
    );
  };

  const closeDialog = () => {
    if (!activeDialog) {
      return;
    }
    activeDialog.host.remove();
    activeDialog = null;
    document.removeEventListener("keydown", handleDialogKeydown, true);
  };

  const handleDialogKeydown = (event) => {
    if (event.key === "Escape" && activeDialog) {
      event.preventDefault();
      event.stopPropagation();
      activeDialog.onCancel();
      return;
    }

    if (event.key === "Tab" && activeDialog) {
      const buttons = Array.from(
        activeDialog.root.querySelectorAll("button")
      );
      const firstButton = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      const focusedButton = activeDialog.root.activeElement;
      if (
        event.shiftKey &&
        (focusedButton === firstButton || !focusedButton)
      ) {
        event.preventDefault();
        lastButton.focus();
      } else if (!event.shiftKey && focusedButton === lastButton) {
        event.preventDefault();
        firstButton.focus();
      }
    }
  };

  const showNextEpisodeConfirmation = async (
    episode,
    nextEpisode,
    directionLabel = "다음"
  ) => {
    closeDialog();
    const paidStatusVerified = nextEpisode.status === "paid";
    let alreadyRead = null;
    try {
      alreadyRead = await isNextEpisodeAlreadyRead(
        episode.titleId,
        nextEpisode.episodeNo
      );
    } catch (error) {
      console.error("[웹툰 도우미][자동 다음 화] 읽은 회차 확인 실패", {
        titleId: episode.titleId,
        episodeNo: nextEpisode.episodeNo,
        message: error.message
      });
    }

    const host = document.createElement("div");
    host.id = "webtoon-helper-paid-episode-dialog";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; position: fixed; z-index: 2147483647; inset: 0; }
      .backdrop { position: fixed; inset: 0; display: grid; place-items: center; padding: 20px; background: rgba(15,18,16,.68); font-family: Arial,sans-serif; }
      .dialog { box-sizing: border-box; width: min(440px, 100%); padding: 22px; border: 1px solid #dfe5e2; border-radius: 16px; color: #202522; background: #fff; box-shadow: 0 16px 48px rgba(0,0,0,.28); }
      h2 { margin: 0 0 12px; font-size: 19px; line-height: 1.4; }
      p { margin: 8px 0; font-size: 14px; line-height: 1.6; }
      .detail { padding: 12px; border-radius: 10px; background: #f3f8f5; font-weight: 700; }
      .warning { color: #5d675f; font-size: 12px; }
      .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
      button { min-height: 40px; padding: 0 14px; border: 1px solid #d6ddd9; border-radius: 9px; color: #26302a; background: #fff; font: 600 13px Arial,sans-serif; cursor: pointer; }
      button:focus-visible { outline: 3px solid rgba(3,199,90,.32); outline-offset: 2px; }
      .confirm { border-color: #03c75a; color: #fff; background: #03c75a; }
      @media (max-width: 420px) { .dialog { padding: 18px; } .actions { flex-direction: column-reverse; } button { width: 100%; } }
    `;
    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    const dialog = document.createElement("section");
    dialog.className = "dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "webtoon-helper-paid-title");

    const heading = document.createElement("h2");
    heading.id = "webtoon-helper-paid-title";
    heading.textContent = paidStatusVerified
      ? "쿠키를 사용하시겠습니까?"
      : `${directionLabel} 회차의 무료 여부를 확인할 수 없습니다.`;

    const episodeLine = document.createElement("p");
    episodeLine.className = "detail";
    episodeLine.textContent = `${nextEpisode.episodeNo}화 ${nextEpisode.episodeTitle}`;

    const cookieInfo = document.createElement("p");
    cookieInfo.textContent =
      nextEpisode.cookieCount === null
        ? "필요 쿠키 수를 확인할 수 없습니다."
        : `필요 쿠키: ${nextEpisode.cookieCount}개`;

    const warning = document.createElement("p");
    warning.className = "warning";
    warning.textContent = paidStatusVerified
      ? `${directionLabel} 회차가 유료(미리보기)로 확인됐습니다. 아래 버튼은 공식 회차 목록만 열며, 확장 프로그램은 쿠키 사용이나 결제를 실행하지 않습니다.`
      : "무료가 아니고 쿠키가 필요한 회차일 수 있습니다. 쿠키를 사용하시겠습니까? 아래 버튼은 공식 회차 목록만 열며, 실제 쿠키 사용 여부는 네이버 웹툰에서 직접 선택해 주세요.";

    const loginInfo = document.createElement("p");
    loginInfo.className = "warning";
    if (isLoggedOut()) {
      loginInfo.textContent =
        "로그인하지 않은 상태입니다. 네이버 웹툰에서 로그인해 주세요.";
    } else if (alreadyRead === true) {
      loginInfo.textContent = "이 회차는 읽은 기록이 있습니다.";
    } else if (alreadyRead === null) {
      loginInfo.textContent = "읽은 기록을 확인할 수 없습니다.";
    } else {
      loginInfo.textContent = "쿠키 잔액은 확인하거나 추측하지 않습니다.";
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = "취소";
    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = "confirm";
    confirmButton.textContent = "네이버 회차 목록 열기";

    const onCancel = () => {
      closeDialog();
      showNotice(`${directionLabel} 회차 확인을 취소했습니다. 현재 회차에 머뭅니다.`);
      console.info("[웹툰 도우미][자동 다음 화] 다음 회차 확인 취소", {
        titleId: episode.titleId,
        episodeNo: nextEpisode.episodeNo
      });
    };

    cancelButton.addEventListener("click", onCancel);
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) {
        onCancel();
      }
    });
    confirmButton.addEventListener("click", () => {
      closeDialog();
      const listUrl = new URL("/webtoon/list", location.origin);
      listUrl.searchParams.set("titleId", episode.titleId);
      console.info(
        "[웹툰 도우미][자동 다음 화] 사용자 동의 후 공식 회차 목록 안내",
        {
          titleId: episode.titleId,
          episodeNo: nextEpisode.episodeNo,
          status: nextEpisode.status,
          paymentTriggered: false
        }
      );
      location.assign(listUrl.href);
    });

    actions.append(cancelButton, confirmButton);
    dialog.append(
      heading,
      episodeLine,
      cookieInfo,
      warning,
      loginInfo,
      actions
    );
    backdrop.append(dialog);
    root.append(style, backdrop);
    document.documentElement.append(host);
    activeDialog = { host, root, onCancel };
    document.addEventListener("keydown", handleDialogKeydown, true);
    confirmButton.focus();
    console.info("[웹툰 도우미][자동 다음 화] 다음 회차 확인 표시", {
      titleId: episode.titleId,
      episodeNo: nextEpisode.episodeNo,
      status: nextEpisode.status,
      cookieCountKnown: nextEpisode.cookieCount !== null,
      alreadyRead
    });
  };

  const cancelFreeEpisodeCountdown = (reason) => {
    if (!countdownTimer && !countdownInterval) {
      return;
    }
    clearTimeout(countdownTimer);
    clearInterval(countdownInterval);
    countdownTimer = 0;
    countdownInterval = 0;
    hideNotice();
    console.info("[웹툰 도우미][자동 다음 화] 무료 회차 이동 취소", {
      titleId: currentEpisode?.titleId || null,
      episodeNo: currentEpisode?.episodeNo || null,
      reason
    });
  };

  const navigateToVerifiedNextEpisode = (episode, nextEpisode) => {
    const destination = new URL(nextEpisode.url);
    if (
      destination.origin !== "https://comic.naver.com" ||
      destination.pathname !== "/webtoon/detail" ||
      destination.searchParams.get("titleId") !== episode.titleId ||
      destination.searchParams.get("no") !== String(nextEpisode.episodeNo)
    ) {
      return null;
    }
    location.assign(destination.href);
    return destination.href;
  };

  const startFreeEpisodeCountdown = (episode, nextEpisode, version) => {
    const delayMs = settings.nextEpisodeDelaySeconds * 1000;
    let secondsRemaining = settings.nextEpisodeDelaySeconds;
    const notice = showNotice("", { force: true, persist: true });
    if (!notice) {
      return;
    }
    notice.setAttribute("role", "alert");
    const message = document.createElement("span");
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "cancel";
    cancelButton.textContent = "이동 취소";
    cancelButton.addEventListener("click", () =>
      cancelFreeEpisodeCountdown("user_cancelled")
    );
    notice.textContent = "";
    notice.append(message, cancelButton);

    const renderCountdown = () => {
      const readNote =
        nextEpisode.alreadyRead === true
          ? " · 이미 읽은 회차"
          : nextEpisode.alreadyRead === null
            ? " · 읽은 기록 확인 불가"
            : "";
      message.textContent =
        `무료 ${nextEpisode.episodeNo}화로 ${secondsRemaining}초 후 이동합니다.${readNote}`;
    };
    renderCountdown();
    if (delayMs > 0) {
      countdownInterval = window.setInterval(() => {
        secondsRemaining = Math.max(0, secondsRemaining - 1);
        renderCountdown();
      }, 1000);
    }

    countdownTimer = window.setTimeout(() => {
      countdownTimer = 0;
      clearInterval(countdownInterval);
      countdownInterval = 0;
      hideNotice();
      if (version !== routeVersion) {
        return;
      }
      if (!settings.autoNextEpisode || !settings.autoFreeNextEpisode) {
        console.info("[웹툰 도우미][자동 다음 화] 설정 변경으로 이동 중단", {
          titleId: episode.titleId,
          episodeNo: nextEpisode.episodeNo
        });
        return;
      }

      const navigatedHref = navigateToVerifiedNextEpisode(episode, nextEpisode);
      if (!navigatedHref) {
        console.error("[웹툰 도우미][자동 다음 화] 다음 회차 주소 검증 실패", {
          titleId: episode.titleId,
          episodeNo: nextEpisode.episodeNo
        });
        showNotice("다음 회차 주소를 확인할 수 없어 이동하지 않았습니다.");
        return;
      }

      console.info("[웹툰 도우미][자동 다음 화] 무료 회차로 이동", {
        titleId: episode.titleId,
        episodeNo: nextEpisode.episodeNo,
        alreadyRead: nextEpisode.alreadyRead
      });
    }, delayMs);

    console.info("[웹툰 도우미][자동 다음 화] 무료 회차 이동 대기 시작", {
      titleId: episode.titleId,
      episodeNo: nextEpisode.episodeNo,
      delaySeconds: settings.nextEpisodeDelaySeconds
    });
  };

  const resolveNextEpisode = async (episode) => {
    const nextEpisode = findAdjacentEpisode(episode, 1);
    const officialListEpisode =
      !nextEpisode || nextEpisode.status === "unknown"
        ? await readAdjacentEpisodeFromOfficialList(episode, 1)
        : null;
    return officialListEpisode || nextEpisode;
  };

  const handleEpisodeEnd = async (episode, version) => {
    if (completionHandled || version !== routeVersion) {
      return;
    }
    completionHandled = true;
    console.info("[웹툰 도우미][자동 다음 화] 회차 마지막 장면 확인", {
      titleId: episode.titleId,
      episodeNo: episode.episodeNo,
      imageCount: getScrollSnapshot().images.length
    });

    if (!settings.autoNextEpisode) {
      showNotice("이 회차의 마지막 장면까지 읽었습니다.");
      return;
    }

    if (isNextEpisodeButtonDisabled()) {
      showNotice("다음 회차가 없습니다.");
      console.info("[웹툰 도우미][자동 다음 화] 마지막 회차 확인", {
        titleId: episode.titleId,
        episodeNo: episode.episodeNo
      });
      return;
    }

    const resolvedNextEpisode = await resolveNextEpisode(episode);
    if (version !== routeVersion) {
      return;
    }
    if (!resolvedNextEpisode) {
      showNotice(
        isLoggedOut()
          ? "로그인하지 않은 상태입니다. 로그인 후 네이버 웹툰에서 다음 회차를 확인해 주세요."
          : "공식 다음 회차 정보를 확인할 수 없어 이동하지 않았습니다. 네이버 웹툰에서 직접 확인해 주세요."
      );
      console.info(
        `[웹툰 도우미][자동 다음 화] 다음 회차 정보 확인 불가 (${episode.titleId} ${episode.episodeNo}화, nextButtonPresent=${Boolean(findNextEpisodeButton())})`
      );
      return;
    }

    console.info("[웹툰 도우미][자동 다음 화] 다음 회차 상태 확인", {
      titleId: episode.titleId,
      episodeNo: resolvedNextEpisode.episodeNo,
      status: resolvedNextEpisode.status,
      cookieCountKnown: resolvedNextEpisode.cookieCount !== null
    });

    if (resolvedNextEpisode.status === "paid") {
      await showNextEpisodeConfirmation(episode, resolvedNextEpisode);
      return;
    }

    if (resolvedNextEpisode.status !== "free" || !resolvedNextEpisode.url) {
      showNotice(
        isLoggedOut()
          ? "로그인하지 않은 상태입니다. 로그인 후 네이버 웹툰에서 다음 회차를 확인해 주세요."
          : "다음 회차의 무료 여부를 확인할 수 없어 이동하지 않았습니다."
      );
      console.info(
        `[웹툰 도우미][자동 다음 화] 무료 여부 확인 불가 (${episode.titleId} ${resolvedNextEpisode.episodeNo}화)`
      );
      return;
    }

    try {
      resolvedNextEpisode.alreadyRead = await isNextEpisodeAlreadyRead(
        episode.titleId,
        resolvedNextEpisode.episodeNo
      );
    } catch (error) {
      resolvedNextEpisode.alreadyRead = null;
      console.error("[웹툰 도우미][자동 다음 화] 읽은 회차 확인 실패", {
        titleId: episode.titleId,
        episodeNo: resolvedNextEpisode.episodeNo,
        message: error.message
      });
    }
    if (version !== routeVersion) {
      return;
    }

    if (!settings.autoFreeNextEpisode) {
      const readNote =
        resolvedNextEpisode.alreadyRead === true
          ? " 이미 읽은 회차입니다."
          : resolvedNextEpisode.alreadyRead === null
            ? " 읽은 기록을 확인할 수 없습니다."
            : "";
      showNotice(
        `무료 ${resolvedNextEpisode.episodeNo}화가 확인됐지만 자동 이동 설정이 꺼져 있습니다.${readNote}`
      );
      return;
    }

    startFreeEpisodeCountdown(episode, resolvedNextEpisode, version);
  };

  const isEditableTarget = (target) =>
    Boolean(
      target?.isContentEditable ||
        target?.closest?.(
          "input, textarea, select, [contenteditable], [role='textbox']"
        )
    );

  const isNextEpisodeKey = (event) =>
    event.key.toLowerCase() === "n" ||
    (!/^[a-z]$/i.test(event.key) && event.code === "KeyN");

  const isPreviousEpisodeKey = (event) =>
    event.key.toLowerCase() === "p" ||
    (!/^[a-z]$/i.test(event.key) && event.code === "KeyP");

  // 1: 다음 화(N), -1: 이전 화(P), 0: 해당 없음
  const getEpisodeShortcutOffset = (event) => {
    if (isNextEpisodeKey(event)) {
      return 1;
    }
    if (isPreviousEpisodeKey(event)) {
      return -1;
    }
    return 0;
  };

  const handleEpisodeShortcut = async (event) => {
    syncCurrentEpisode();
    const offset = getEpisodeShortcutOffset(event);
    if (
      !currentEpisode ||
      offset === 0 ||
      event.repeat ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      activeDialog ||
      nextShortcutInProgress ||
      isEditableTarget(event.target)
    ) {
      return;
    }

    event.preventDefault();
    const episode = currentEpisode;
    const version = routeVersion;
    const directionLabel = offset > 0 ? "다음" : "이전";
    nextShortcutInProgress = true;
    cancelFreeEpisodeCountdown("episode_shortcut");
    console.info(
      `[웹툰 도우미][회차 이동 단축키] ${directionLabel} 회차 확인 시작`,
      {
        titleId: episode.titleId,
        episodeNo: episode.episodeNo
      }
    );

    try {
      const hasNoTarget =
        offset > 0
          ? isNextEpisodeButtonDisabled()
          : isPreviousEpisodeUnavailable(episode);
      if (hasNoTarget) {
        showNotice(`${directionLabel} 회차가 없습니다.`, { force: true });
        console.info(
          `[웹툰 도우미][회차 이동 단축키] ${directionLabel} 회차 없음`,
          {
            titleId: episode.titleId,
            episodeNo: episode.episodeNo
          }
        );
        return;
      }

      const inlineTarget = findAdjacentEpisode(episode, offset);
      if (!inlineTarget || inlineTarget.status === "unknown") {
        showNotice(`${directionLabel} 화를 확인하고 있습니다...`, {
          force: true,
          persist: true
        });
      }
      const resolvedEpisode =
        inlineTarget && inlineTarget.status !== "unknown"
          ? inlineTarget
          : (await readAdjacentEpisodeFromOfficialList(episode, offset)) ||
            inlineTarget;
      if (version !== routeVersion) {
        return;
      }
      if (!resolvedEpisode) {
        showNotice(
          isLoggedOut()
            ? `로그인하지 않은 상태입니다. 로그인 후 네이버 웹툰에서 ${directionLabel} 회차를 확인해 주세요.`
            : `공식 ${directionLabel} 회차 정보를 확인할 수 없어 이동하지 않았습니다.`,
          { force: true }
        );
        console.info(
          `[웹툰 도우미][회차 이동 단축키] ${directionLabel} 회차 정보 확인 불가 (${episode.titleId} ${episode.episodeNo}화)`
        );
        return;
      }

      console.info(
        `[웹툰 도우미][회차 이동 단축키] ${directionLabel} 회차 상태 확인`,
        {
          titleId: episode.titleId,
          episodeNo: resolvedEpisode.episodeNo,
          status: resolvedEpisode.status
        }
      );

      if (
        resolvedEpisode.status === "paid" ||
        resolvedEpisode.status === "unknown"
      ) {
        hideNotice();
        await showNextEpisodeConfirmation(
          episode,
          resolvedEpisode,
          directionLabel
        );
        return;
      }

      if (resolvedEpisode.status !== "free" || !resolvedEpisode.url) {
        showNotice(
          `${directionLabel} 회차의 무료 여부를 확인할 수 없어 이동하지 않았습니다.`,
          { force: true }
        );
        console.info(
          `[웹툰 도우미][회차 이동 단축키] 무료 여부 확인 불가 (${episode.titleId} ${resolvedEpisode.episodeNo}화)`
        );
        return;
      }

      const navigatedHref = navigateToVerifiedNextEpisode(
        episode,
        resolvedEpisode
      );
      if (!navigatedHref) {
        throw new Error("episode_url_validation_failed");
      }

      hideNotice();
      console.info("[웹툰 도우미][회차 이동 단축키] 무료 회차 이동 시작", {
        titleId: episode.titleId,
        episodeNo: resolvedEpisode.episodeNo,
        direction: directionLabel
      });
    } catch (error) {
      console.error("[웹툰 도우미][회차 이동 단축키] 동작 실패", {
        titleId: episode.titleId,
        episodeNo: episode.episodeNo,
        direction: directionLabel,
        message: error.message
      });
      showNotice(
        `${directionLabel} 회차로 이동하지 못했습니다. 회차 정보를 확인해 주세요.`,
        { force: true }
      );
    } finally {
      nextShortcutInProgress = false;
    }
  };

  const checkForEpisodeEnd = () => {
    syncCurrentEpisode();
    if (!currentEpisode || completionHandled) {
      clearInterval(endMonitorTimer);
      endMonitorTimer = 0;
      return;
    }

    const snapshot = getScrollSnapshot();
    if (!snapshot.atEpisodeEnd) {
      endStabilityStartedAt = 0;
      endContentSignature = "";
      if (
        !snapshot.lastImageReached &&
        !snapshot.nearPageBottom &&
        endMonitorTimer
      ) {
        clearInterval(endMonitorTimer);
        endMonitorTimer = 0;
      }
      return;
    }

    const signature = getContentSignature(snapshot);
    if (signature !== endContentSignature) {
      endContentSignature = signature;
      endStabilityStartedAt = Date.now();
      return;
    }
    if (Date.now() - endStabilityStartedAt < END_STABILITY_MS) {
      return;
    }

    clearInterval(endMonitorTimer);
    endMonitorTimer = 0;
    const episode = currentEpisode;
    const version = routeVersion;
    void handleEpisodeEnd(episode, version).catch((error) => {
      console.error("[웹툰 도우미][자동 다음 화] 회차 종료 처리 실패", {
        titleId: episode.titleId,
        episodeNo: episode.episodeNo,
        message: error.message
      });
      showNotice("회차 종료 처리를 완료하지 못했습니다. 현재 회차에 머뭅니다.");
    });
  };

  const startEndMonitor = () => {
    if (!currentEpisode) {
      return;
    }
    if (!endMonitorTimer) {
      const snapshot = getScrollSnapshot();
      endMonitorTimer = window.setInterval(
        checkForEpisodeEnd,
        END_CHECK_INTERVAL_MS
      );
      console.info("[웹툰 도우미][자동 다음 화] 회차 종료 감시 시작", {
        titleId: currentEpisode.titleId,
        episodeNo: currentEpisode.episodeNo,
        imageCount: snapshot.images.length,
        loadedImageCount: snapshot.loadedImages.length,
        nearPageBottom: snapshot.nearPageBottom,
        lastImageReached: snapshot.lastImageReached
      });
    }
    checkForEpisodeEnd();
  };

  const scheduleEndCheck = () => {
    syncCurrentEpisode();
    if (!currentEpisode || completionHandled) {
      return;
    }
    const snapshot = getScrollSnapshot();
    if (snapshot.lastImageReached || snapshot.nearPageBottom) {
      startEndMonitor();
    } else if (endMonitorTimer) {
      clearInterval(endMonitorTimer);
      endMonitorTimer = 0;
      endStabilityStartedAt = 0;
      endContentSignature = "";
    }
  };

  const resetEpisodeState = () => {
    clearInterval(endMonitorTimer);
    endMonitorTimer = 0;
    endStabilityStartedAt = 0;
    endContentSignature = "";
    completionHandled = false;
    nextShortcutInProgress = false;
    cancelFreeEpisodeCountdown("route_changed");
    closeDialog();
    hideNotice();
  };

  const syncCurrentEpisode = () => {
    if (location.href === lastHref) {
      return;
    }
    lastHref = location.href;
    routeVersion += 1;
    resetEpisodeState();
    currentEpisode = parseEpisodeUrl(location.href);
    if (currentEpisode) {
      console.info("[웹툰 도우미][자동 다음 화] 회차 종료 감지 준비", {
        titleId: currentEpisode.titleId,
        episodeNo: currentEpisode.episodeNo,
        autoNextEpisode: settings.autoNextEpisode,
        autoFreeNextEpisode: settings.autoFreeNextEpisode
      });
    }
  };

  const onStorageChanged = (changes, areaName) => {
    if (areaName !== "local" || !changes.settings) {
      return;
    }
    void readSettings()
      .then((updated) => {
        settings = updated;
        if (!settings.autoNextEpisode || !settings.autoFreeNextEpisode) {
          cancelFreeEpisodeCountdown("settings_disabled");
        }
        scheduleEndCheck();
        console.info("[웹툰 도우미][자동 다음 화] 설정 동기화 완료", {
          autoNextEpisode: settings.autoNextEpisode,
          autoFreeNextEpisode: settings.autoFreeNextEpisode,
          delaySeconds: settings.nextEpisodeDelaySeconds,
          endNotification: settings.episodeEndNotification
        });
      })
      .catch((error) => {
        cancelFreeEpisodeCountdown("settings_invalid");
        clearInterval(endMonitorTimer);
        endMonitorTimer = 0;
        endStabilityStartedAt = 0;
        endContentSignature = "";
        console.error("[웹툰 도우미][자동 다음 화] 설정 동기화 실패", {
          message: error.message
        });
      });
  };

  const initialize = async () => {
    try {
      settings = await readSettings();
      syncCurrentEpisode();
      scheduleEndCheck();
    } catch (error) {
      console.error("[웹툰 도우미][자동 다음 화] 설정 초기화 실패", {
        titleId: currentEpisode?.titleId || null,
        episodeNo: currentEpisode?.episodeNo || null,
        message: error.message
      });
    }
  };

  window.addEventListener("scroll", scheduleEndCheck, { passive: true });
  window.addEventListener("resize", scheduleEndCheck, { passive: true });
  window.addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLImageElement) {
        scheduleEndCheck();
      }
    },
    true
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      scheduleEndCheck();
    }
  });
  window.addEventListener("popstate", scheduleEndCheck);
  window.addEventListener("hashchange", scheduleEndCheck);
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener("currententrychange", scheduleEndCheck);
  }
  const routeObserver = new MutationObserver(() => {
    if (location.href !== lastHref) {
      scheduleEndCheck();
    }
  });
  routeObserver.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
  document.addEventListener("keydown", handleEpisodeShortcut, true);
  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener(onStorageChanged);
  }

  void initialize();
})();
