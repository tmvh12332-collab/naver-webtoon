(() => {
  const pageUrl = new URL(location.href);
  const titleId = pageUrl.searchParams.get("titleId");
  const episodeNo = Number(pageUrl.searchParams.get("no"));
  const isEpisodePage =
    pageUrl.origin === "https://comic.naver.com" &&
    pageUrl.pathname === "/webtoon/detail" &&
    /^\d+$/.test(titleId || "") &&
    Number.isInteger(episodeNo) &&
    episodeNo > 0;

  if (!isEpisodePage) {
    return;
  }

  const DEFAULT_SETTINGS = {
    autoNextEpisode: false,
    autoFreeNextEpisode: false,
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

  const showNotice = (message, force = false) => {
    if (!settings.episodeEndNotification && !force) {
      return;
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
    endNoticeTimer = force
      ? 0
      : window.setTimeout(hideNotice, 5000);
    return endNoticeElement;
  };

  const hideNotice = () => {
    clearTimeout(endNoticeTimer);
    endNoticeTimer = 0;
    endNoticeHost?.remove();
    endNoticeHost = null;
    endNoticeRoot = null;
    endNoticeElement = null;
  };

  const getScrollSnapshot = () => {
    const images = Array.from(
      document.querySelectorAll('img[alt="comic content"]')
    );
    const loadedImages = images.filter(
      (image) => image.complete && image.naturalWidth > 0
    );
    const lastImage = images[images.length - 1];
    const lastImageBottom = lastImage
      ? lastImage.getBoundingClientRect().bottom + window.scrollY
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
        nearPageBottom &&
        lastImageReached
    };
  };

  const getContentSignature = (snapshot) => {
    const lastImage = snapshot.images[snapshot.images.length - 1];
    return [
      snapshot.images.length,
      snapshot.pageHeight,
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
      fullText.match(/쿠키\s*(\d+)\s*개/);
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

  const findNextEpisode = () => {
    const links = Array.from(
      document.querySelectorAll(
        'a.link_next[href], a[aria-label*="다음화"][href], a[href*="/webtoon/detail"]'
      )
    );
    const candidates = links
      .map((link) => {
        try {
          const url = new URL(link.href, location.href);
          const linkedTitleId = url.searchParams.get("titleId");
          const linkedEpisodeNo = Number(url.searchParams.get("no"));
          if (
            url.origin !== "https://comic.naver.com" ||
            url.pathname !== "/webtoon/detail" ||
            linkedTitleId !== titleId ||
            linkedEpisodeNo !== episodeNo + 1
          ) {
            return null;
          }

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

  const readNextEpisodeFromOfficialList = async () => {
    const listUrl = new URL("/webtoon/list", location.origin);
    listUrl.searchParams.set("titleId", titleId);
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
      if (
        !frameDocument ||
        frame.contentWindow?.location.origin !== location.origin
      ) {
        throw new Error("official_episode_list_origin_unavailable");
      }

      const targetNo = episodeNo + 1;
      const findRows = () =>
        Array.from(frameDocument.querySelectorAll("li")).filter((row) =>
          String(row.innerText || "")
            .split(/\r?\n/)
            .some((line) =>
              new RegExp(`^\\s*${targetNo}\\s*화(?:\\s|$)`).test(line.trim())
            )
        );
      let previewListExpanded = false;
      let rowCandidates = [];
      for (
        let attempt = 0;
        rowCandidates.length === 0 && attempt < 32;
        attempt += 1
      ) {
        rowCandidates = findRows();
        if (rowCandidates.length > 0) {
          break;
        }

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
          previewListExpanded = true;
        } else if (previewToggle) {
          previewListExpanded = true;
        }

        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      if (!previewListExpanded && rowCandidates.length === 0) {
        console.info("[웹툰 도우미][자동 다음 화] 미리보기 목록 없음", {
          titleId
        });
      }
      if (rowCandidates.length !== 1) {
        return null;
      }

      const row = rowCandidates[0];
      const rowText = String(row.innerText || row.textContent || "");
      const lines = rowText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const titleLine = lines.find((line) =>
        new RegExp(`^${targetNo}\\s*화(?:\\s|$)`).test(line)
      );
      const episodeTitle = titleLine
        ? titleLine.replace(new RegExp(`^${targetNo}\\s*화\\s*`), "").trim() ||
          `${targetNo}화`
        : `${targetNo}화`;
      const labels = Array.from(
        row.querySelectorAll("strong, em, span, i")
      )
        .filter((node) => node.children.length === 0)
        .map((node) => node.textContent.trim())
        .filter(Boolean);
      const statusText = labels.join(" ");
      const priceText = statusText;
      const cookieMatch =
        priceText.match(/(\d+)\s*(?:개의?\s*)?쿠키/) ||
        priceText.match(/쿠키\s*(\d+)\s*개/);
      const parsedCookieCount = cookieMatch ? Number(cookieMatch[1]) : null;
      const paid =
        /유료|미리보기/.test(statusText) ||
        cookieMatch !== null ||
        /쿠키\s*(?:사용|필요|구매)/.test(statusText);
      const ambiguousAccessMarker = /쿠키|대여권|이용권/.test(statusText);
      const delayedFreeLabel = /(?:\d+\s*일\s*후\s*무료|후\s*무료)/.test(
        rowText
      );
      const link = row.querySelector('a[href*="/webtoon/detail"]');
      let verifiedUrl = null;
      if (link?.href) {
        const candidateUrl = new URL(link.href, location.href);
        if (
          candidateUrl.origin === location.origin &&
          candidateUrl.pathname === "/webtoon/detail" &&
          candidateUrl.searchParams.get("titleId") === titleId &&
          candidateUrl.searchParams.get("no") === String(targetNo)
        ) {
          verifiedUrl = candidateUrl.href;
        }
      }

      if (paid || cookieMatch) {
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
    } catch (error) {
      console.warn("[웹툰 도우미][자동 다음 화] 공식 회차 목록 확인 실패", {
        titleId,
        episodeNo: episodeNo + 1,
        message: error.message
      });
      return null;
    } finally {
      frame.remove();
    }
  };

  const isNextEpisodeButtonDisabled = () => {
    const button = document.querySelector("button.link_next");
    return Boolean(
      button &&
        (button.disabled || button.getAttribute("aria-disabled") === "true")
    );
  };

  const hasCompletedThisEpisode = () => {
    return completionHandled;
  };

  const markEpisodeCompleted = () => {
    completionHandled = true;
  };

  const isLoggedOut = () =>
    Boolean(document.querySelector('a[href*="nidlogin.login"]'));

  const isNextEpisodeAlreadyRead = async (nextEpisodeNo) => {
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

  const showPaidEpisodeDialog = async (nextEpisode) => {
    let alreadyRead = null;
    try {
      alreadyRead = await isNextEpisodeAlreadyRead(nextEpisode.episodeNo);
    } catch (error) {
      console.error("[웹툰 도우미][자동 다음 화] 읽은 회차 확인 실패", {
        titleId,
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
    heading.textContent = "다음 회차는 유료(미리보기)입니다";

    const episode = document.createElement("p");
    episode.className = "detail";
    episode.textContent = `${nextEpisode.episodeNo}화 ${nextEpisode.episodeTitle}`;

    const cookieInfo = document.createElement("p");
    cookieInfo.textContent =
      nextEpisode.cookieCount === null
        ? "필요 쿠키 수를 확인할 수 없습니다."
        : `필요 쿠키: ${nextEpisode.cookieCount}개`;

    const warning = document.createElement("p");
    warning.className = "warning";
    warning.textContent =
      "쿠키가 필요한 회차입니다. 이 버튼은 공식 회차 목록만 열며, 확장 프로그램은 쿠키 사용이나 결제를 실행하지 않습니다.";

    const loginInfo = document.createElement("p");
    loginInfo.className = "warning";
    if (isLoggedOut()) {
      loginInfo.textContent = "로그인하지 않은 상태입니다. 네이버 웹툰에서 로그인해 주세요.";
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
    confirmButton.textContent = "쿠키 사용하기";

    const onCancel = () => {
      closeDialog();
      showNotice("유료 회차 이동을 취소했습니다. 현재 회차에 머뭅니다.");
      console.info("[웹툰 도우미][자동 다음 화] 유료 회차 이동 취소", {
        titleId,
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
      listUrl.searchParams.set("titleId", titleId);
      console.info(
        "[웹툰 도우미][자동 다음 화] 사용자 동의 후 공식 회차 목록 안내",
        {
          titleId,
          episodeNo: nextEpisode.episodeNo,
          paymentTriggered: false
        }
      );
      location.assign(listUrl.href);
    });

    actions.append(cancelButton, confirmButton);
    dialog.append(heading, episode, cookieInfo, warning, loginInfo, actions);
    backdrop.append(dialog);
    root.append(style, backdrop);
    document.documentElement.append(host);
    activeDialog = { host, root, onCancel };
    document.addEventListener("keydown", handleDialogKeydown, true);
    confirmButton.focus();
    console.info("[웹툰 도우미][자동 다음 화] 유료 회차 확인 표시", {
      titleId,
      episodeNo: nextEpisode.episodeNo,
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
      titleId,
      episodeNo,
      reason
    });
  };

  const startFreeEpisodeCountdown = (nextEpisode) => {
    const delayMs = settings.nextEpisodeDelaySeconds * 1000;
    let secondsRemaining = settings.nextEpisodeDelaySeconds;
    const notice = showNotice("", true);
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
      if (!settings.autoNextEpisode || !settings.autoFreeNextEpisode) {
        console.info("[웹툰 도우미][자동 다음 화] 설정 변경으로 이동 중단", {
          titleId,
          episodeNo: nextEpisode.episodeNo
        });
        return;
      }

      const destination = new URL(nextEpisode.url);
      if (
        destination.origin !== "https://comic.naver.com" ||
        destination.pathname !== "/webtoon/detail" ||
        destination.searchParams.get("titleId") !== titleId ||
        destination.searchParams.get("no") !==
          String(nextEpisode.episodeNo)
      ) {
        console.error("[웹툰 도우미][자동 다음 화] 다음 회차 주소 검증 실패", {
          titleId,
          episodeNo: nextEpisode.episodeNo
        });
        showNotice("다음 회차 주소를 확인할 수 없어 이동하지 않았습니다.");
        return;
      }

      console.info("[웹툰 도우미][자동 다음 화] 무료 회차로 이동", {
        titleId,
        episodeNo: nextEpisode.episodeNo,
        alreadyRead: nextEpisode.alreadyRead
      });
      location.assign(destination.href);
    }, delayMs);

    console.info("[웹툰 도우미][자동 다음 화] 무료 회차 이동 대기 시작", {
      titleId,
      episodeNo: nextEpisode.episodeNo,
      delaySeconds: settings.nextEpisodeDelaySeconds
    });
  };

  const handleEpisodeEnd = async () => {
    if (hasCompletedThisEpisode()) {
      return;
    }
    markEpisodeCompleted();
    console.info("[웹툰 도우미][자동 다음 화] 회차 마지막 장면 확인", {
      titleId,
      episodeNo,
      imageCount: getScrollSnapshot().images.length
    });

    if (!settings.autoNextEpisode) {
      showNotice("이 회차의 마지막 장면까지 읽었습니다.");
      return;
    }

    if (isNextEpisodeButtonDisabled()) {
      showNotice("다음 회차가 없습니다.");
      console.info("[웹툰 도우미][자동 다음 화] 마지막 회차 확인", {
        titleId,
        episodeNo
      });
      return;
    }

    const nextEpisode = findNextEpisode();
    const officialListEpisode =
      !nextEpisode || nextEpisode.status === "unknown"
        ? await readNextEpisodeFromOfficialList()
        : null;
    const resolvedNextEpisode = officialListEpisode || nextEpisode;
    if (!resolvedNextEpisode) {
      showNotice(
        isLoggedOut()
          ? "로그인하지 않은 상태입니다. 로그인 후 네이버 웹툰에서 다음 회차를 확인해 주세요."
          : "공식 다음 회차 정보를 확인할 수 없어 이동하지 않았습니다. 네이버 웹툰에서 직접 확인해 주세요."
      );
      console.warn("[웹툰 도우미][자동 다음 화] 다음 회차 정보 확인 불가", {
        titleId,
        episodeNo,
        nextButtonPresent: Boolean(
          document.querySelector("button.link_next")
        )
      });
      return;
    }

    console.info("[웹툰 도우미][자동 다음 화] 다음 회차 상태 확인", {
      titleId,
      episodeNo: resolvedNextEpisode.episodeNo,
      status: resolvedNextEpisode.status,
      cookieCountKnown: resolvedNextEpisode.cookieCount !== null
    });

    if (resolvedNextEpisode.status === "paid") {
      await showPaidEpisodeDialog(resolvedNextEpisode);
      return;
    }

    if (resolvedNextEpisode.status !== "free" || !resolvedNextEpisode.url) {
      showNotice(
        isLoggedOut()
          ? "로그인하지 않은 상태입니다. 로그인 후 네이버 웹툰에서 다음 회차를 확인해 주세요."
          : "다음 회차의 무료 여부를 확인할 수 없어 이동하지 않았습니다."
      );
      console.warn("[웹툰 도우미][자동 다음 화] 무료 여부 확인 불가", {
        titleId,
        episodeNo: resolvedNextEpisode.episodeNo
      });
      return;
    }

    try {
      resolvedNextEpisode.alreadyRead = await isNextEpisodeAlreadyRead(
        resolvedNextEpisode.episodeNo
      );
    } catch (error) {
      resolvedNextEpisode.alreadyRead = null;
      console.error("[웹툰 도우미][자동 다음 화] 읽은 회차 확인 실패", {
        titleId,
        episodeNo: resolvedNextEpisode.episodeNo,
        message: error.message
      });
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
    startFreeEpisodeCountdown(resolvedNextEpisode);
  };

  const checkForEpisodeEnd = () => {
    if (hasCompletedThisEpisode()) {
      clearInterval(endMonitorTimer);
      endMonitorTimer = 0;
      return;
    }

    const snapshot = getScrollSnapshot();
    if (!snapshot.nearPageBottom || !snapshot.atEpisodeEnd) {
      endStabilityStartedAt = 0;
      endContentSignature = "";
      if (!snapshot.nearPageBottom && endMonitorTimer) {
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
    void handleEpisodeEnd().catch((error) => {
      console.error("[웹툰 도우미][자동 다음 화] 회차 종료 처리 실패", {
        titleId,
        episodeNo,
        message: error.message
      });
      showNotice("회차 종료 처리를 완료하지 못했습니다. 현재 회차에 머뭅니다.");
    });
  };

  const startEndMonitor = () => {
    if (!endMonitorTimer) {
      const snapshot = getScrollSnapshot();
      endMonitorTimer = window.setInterval(
        checkForEpisodeEnd,
        END_CHECK_INTERVAL_MS
      );
      console.info("[웹툰 도우미][자동 다음 화] 회차 종료 감시 시작", {
        titleId,
        episodeNo,
        imageCount: snapshot.images.length,
        loadedImageCount: snapshot.loadedImages.length,
        nearPageBottom: snapshot.nearPageBottom,
        lastImageReached: snapshot.lastImageReached
      });
    }
    checkForEpisodeEnd();
  };

  const scheduleEndCheck = () => {
    const snapshot = getScrollSnapshot();
    if (snapshot.nearPageBottom) {
      startEndMonitor();
    } else if (endMonitorTimer) {
      clearInterval(endMonitorTimer);
      endMonitorTimer = 0;
      endStabilityStartedAt = 0;
      endContentSignature = "";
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
      console.info("[웹툰 도우미][자동 다음 화] 회차 종료 감지 준비", {
        titleId,
        episodeNo,
        autoNextEpisode: settings.autoNextEpisode,
        autoFreeNextEpisode: settings.autoFreeNextEpisode
      });
      scheduleEndCheck();
    } catch (error) {
      console.error("[웹툰 도우미][자동 다음 화] 설정 초기화 실패", {
        titleId,
        episodeNo,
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
  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener(onStorageChanged);
  }

  void initialize();
})();
