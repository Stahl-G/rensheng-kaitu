/* Kaitu site: language switch, motion, tabs, copy buttons, docs TOC, latest release, OS-aware download link. Every page works without this file. */
(() => {
  const en = document.documentElement.lang === "en";

  /* sticky header gets a hairline once the page moves */
  const top = document.querySelector(".site-top");
  if (top) {
    const stuck = () => top.classList.toggle("is-stuck", scrollY > 8);
    addEventListener("scroll", stuck, { passive: true });
    stuck();
  }

  /* motion: decorative lines, dots and marks draw in when seen; text is readable before, during and after */
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const canAnimate = () => !reduceMotion.matches;
  const motion = canAnimate() && "IntersectionObserver" in window;
  const seen = new Map();
  const io = motion && new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      seen.get(e.target)?.();
      seen.delete(e.target);
    }
  }, { rootMargin: "0px 0px -15% 0px" });
  const onSeen = (el, fn) => { if (!io) return; seen.set(el, fn); io.observe(el); };
  if (motion) {
    document.documentElement.classList.add("motion");
    for (const el of document.querySelectorAll("[data-anim]")) onSeen(el, () => el.classList.add("is-in"));
    addEventListener("beforeprint", () => document.querySelectorAll("[data-anim]").forEach((el) => el.classList.add("is-in")));
  }

  /* swap: the AI changes, the list keeps going; clicking any step lets you inspect it directly */
  const swap = document.querySelector("[data-swap]");
  if (swap) {
    const rows = [...swap.querySelectorAll("li[data-ai]")];
    const chip = swap.querySelector(".swap-chip");
    const label = chip?.firstElementChild;
    let seqTimer = 0;
    let manual = false;
    const stopSeq = () => { if (seqTimer) { clearTimeout(seqTimer); seqTimer = 0; } };
    const buttons = rows.map((row) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swap-btn";
      btn.setAttribute("aria-pressed", String(row.classList.contains("now")));
      while (row.firstChild) btn.append(row.firstChild);
      row.append(btn);
      row.classList.add("has-btn");
      return btn;
    });
    const activate = (i, animateChip) => {
      rows.forEach((row, j) => {
        row.classList.toggle("done", j <= i);
        row.classList.toggle("now", j === i);
        row.classList.toggle("lit", animateChip && canAnimate() && j === i);
        buttons[j]?.setAttribute("aria-pressed", String(j === i));
      });
      if (label && rows[i]) {
        label.textContent = rows[i].dataset.ai;
        if (animateChip && canAnimate()) {
          chip.classList.remove("flip");
          void chip.offsetWidth;
          chip.classList.add("flip");
        }
      }
    };
    buttons.forEach((btn, i) => {
      btn.addEventListener("click", () => {
        manual = true;
        stopSeq();
        if (io) { io.unobserve(swap); seen.delete(swap); }
        activate(i, true);
      });
    });
    reduceMotion.addEventListener("change", () => {
      if (reduceMotion.matches) {
        stopSeq();
        if (io) { io.unobserve(swap); seen.delete(swap); }
        document.documentElement.classList.remove("motion");
      }
    });
    if (motion && rows.length) {
      const step = (i) => {
        if (manual || !canAnimate()) return;
        activate(i, true);
        if (i + 1 < rows.length) seqTimer = setTimeout(() => step(i + 1), 950);
      };
      onSeen(swap, () => {
        if (manual || !canAnimate()) return;
        seqTimer = setTimeout(() => step(0), 180);
      });
    }
  } else {
    reduceMotion.addEventListener("change", () => {
      if (reduceMotion.matches) document.documentElement.classList.remove("motion");
    });
  }

  /* language switch: remember the choice, keep the hash */
  for (const a of document.querySelectorAll("[data-lang-switch]")) {
    a.addEventListener("click", () => {
      try { localStorage.setItem("kaitu-lang", a.dataset.langSwitch); } catch {}
      if (location.hash) a.href = a.getAttribute("href").split("#")[0] + location.hash;
    });
  }

  /* tabs: without JS every panel shows in turn; with JS one shows at a time */
  for (const box of document.querySelectorAll("[data-tabs]")) {
    const panels = [...box.querySelectorAll(":scope > .panel")];
    if (panels.length < 2) continue;
    const bar = document.createElement("div");
    bar.className = "tabs-bar";
    const stage = document.createElement("div");
    stage.className = "tabs-stage";
    for (const panel of panels) stage.append(panel);
    const list = document.createElement("div");
    list.className = "tablist";
    list.setAttribute("role", "tablist");
    if (box.dataset.tabsLabel) list.setAttribute("aria-label", box.dataset.tabsLabel);
    const caption = document.createElement("p");
    caption.className = "tab-caption";
    caption.setAttribute("aria-live", "polite");
    const pill = document.createElement("span");
    pill.className = "tab-pill";
    pill.setAttribute("aria-hidden", "true");
    list.append(pill);
    let warmed = false;
    const warmImages = () => {
      if (warmed) return;
      warmed = true;
      for (const p of panels) {
        const img = p.querySelector("img");
        if (!img) continue;
        if (img.loading === "lazy") img.loading = "eager";
        img.decode?.().catch(() => {});
      }
    };
    const tabs = panels.map((panel, i) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.id = `${panel.id}-tab`;
      tab.textContent = panel.querySelector("h3")?.textContent ?? String(i + 1);
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", panel.id);
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      panel.removeAttribute("aria-label");
      tab.addEventListener("pointerenter", warmImages, { once: true });
      tab.addEventListener("focus", warmImages, { once: true });
      list.append(tab);
      return tab;
    });
    let current = -1;
    let switchSeq = 0;
    const place = () => {
      const tab = tabs[current < 0 ? 0 : current];
      if (!tab) return;
      pill.style.width = `${tab.offsetWidth}px`;
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
    };
    const showPanel = (i) => {
      panels.forEach((panel, j) => panel.toggleAttribute("data-on", i === j));
    };
    const select = (i, focus, userInitiated) => {
      const changed = current !== -1 && current !== i;
      current = i;
      const seq = ++switchSeq;
      tabs.forEach((tab, j) => {
        const on = i === j;
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      const img = panels[i]?.querySelector("img");
      if (img && img.loading === "lazy") img.loading = "eager";
      const ready = !changed || !img || (img.complete && img.naturalWidth > 0);
      if (ready) {
        showPanel(i);
      } else {
        const commit = () => { if (seq === switchSeq) showPanel(i); };
        const onDone = () => {
          if (typeof img.decode === "function") img.decode().catch(() => {}).finally(commit);
          else commit();
        };
        if (img.complete) onDone();
        else {
          img.addEventListener("load", onDone, { once: true });
          img.addEventListener("error", commit, { once: true });
        }
      }
      const nextCaption = panels[i]?.querySelector("p")?.textContent ?? "";
      caption.textContent = nextCaption;
      if (changed && canAnimate()) {
        caption.classList.remove("is-swapping");
        void caption.offsetWidth;
        caption.classList.add("is-swapping");
      }
      place();
      if (userInitiated) {
        try { history.replaceState(null, "", `#${panels[i].id}`); } catch {}
      }
      if (focus) tabs[i].focus();
    };
    tabs.forEach((tab, i) => tab.addEventListener("click", () => select(i, false, true)));
    if ("ResizeObserver" in window) new ResizeObserver(place).observe(list);
    list.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      select((next + tabs.length) % tabs.length, true, true);
    });
    bar.append(list, caption);
    box.append(bar, stage);
    box.classList.add("tabs-on");
    const fromHash = panels.findIndex((p) => `#${p.id}` === location.hash);
    select(fromHash < 0 ? 0 : fromHash, false, false);
    requestAnimationFrame(() => {
      place();
      pill.dataset.ready = "true";
    });
    if ("IntersectionObserver" in window) {
      const warmIo = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          warmImages();
          warmIo.disconnect();
        }
      }, { rootMargin: "400px 0px" });
      warmIo.observe(box);
    }
  }

  /* copy buttons: code blocks and inline copy targets (e.g. SHA-256) */
  let liveRegion = null;
  const announce = (msg) => {
    if (!document.body) return;
    if (!liveRegion) {
      liveRegion = document.createElement("span");
      liveRegion.className = "sr-only";
      liveRegion.setAttribute("role", "status");
      liveRegion.setAttribute("aria-live", "polite");
      document.body.append(liveRegion);
    }
    liveRegion.textContent = "";
    requestAnimationFrame(() => { if (liveRegion) liveRegion.textContent = msg; });
  };
  const copyControls = [];
  const bindCopy = (btn, getSource, targetKey = "") => {
    const label = btn.textContent;
    let resetTimer = 0;
    let lastCopiedValue = "";
    const resetVisual = () => {
      if (resetTimer) { clearTimeout(resetTimer); resetTimer = 0; }
      btn.textContent = label;
      delete btn.dataset.copied;
      delete btn.dataset.stale;
    };
    const syncVisibility = () => {
      if (!targetKey) return;
      const text = getSource()?.textContent?.trim() ?? "";
      btn.hidden = !text || text === "—";
    };
    btn.addEventListener("click", async () => {
      const src = getSource();
      const text = src?.textContent?.trim() ?? "";
      if (!text || text === "—") { syncVisibility(); return; }
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        if (src) {
          const r = document.createRange();
          r.selectNodeContents(src);
          const s = getSelection();
          s?.removeAllRanges();
          s?.addRange(r);
        }
      }
      // If release data updated while clipboard write was in flight, never show stale "Copied" feedback.
      const currentText = getSource()?.textContent?.trim() ?? "";
      if (targetKey && currentText !== text) {
        lastCopiedValue = "";
        resetVisual();
        syncVisibility();
        if (!btn.hidden) {
          btn.textContent = en ? "Copy again" : "重新复制";
          btn.dataset.stale = "true";
        }
        announce(en ? "Checksum updated — copy again" : "校验值已更新，请重新复制");
        return;
      }
      if (resetTimer) clearTimeout(resetTimer);
      delete btn.dataset.stale;
      lastCopiedValue = text;
      const feedback = ok ? (en ? "Copied" : "已复制") : (en ? "Selected" : "已选中");
      btn.textContent = feedback;
      btn.dataset.copied = ok ? "true" : "false";
      announce(feedback);
      resetTimer = setTimeout(resetVisual, 1600);
    });
    syncVisibility();
    const ctrl = {
      key: targetKey,
      sync: syncVisibility,
      onTargetChange(nextText) {
        const hadCopied = !!lastCopiedValue && lastCopiedValue !== nextText;
        syncVisibility();
        if (hadCopied) {
          lastCopiedValue = "";
          resetVisual();
          if (!btn.hidden) {
            btn.textContent = en ? "Copy again" : "重新复制";
            btn.dataset.stale = "true";
          }
          announce(en ? "Checksum updated — copy again" : "校验值已更新，请重新复制");
        }
      },
    };
    copyControls.push(ctrl);
    return ctrl;
  };
  for (const block of document.querySelectorAll(".codeblock")) {
    const btn = block.querySelector(".copy");
    const code = block.querySelector("code");
    if (btn && code) bindCopy(btn, () => code);
  }
  for (const btn of document.querySelectorAll("[data-copy-target]")) {
    const key = btn.dataset.copyTarget;
    bindCopy(btn, () => document.querySelector(`[data-rel="${key}"]`), key);
  }

  /* docs TOC: scrollspy; on narrow screens the TOC is a <details> that closes after a pick */
  const toc = document.querySelector("[data-toc]");
  if (toc) {
    const links = [...toc.querySelectorAll('a[href^="#"]')];
    const targets = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
    const narrow = matchMedia("(max-width: 960px)");
    toc.open = !narrow.matches;
    narrow.addEventListener("change", () => { if (!narrow.matches) toc.open = true; });
    links.forEach((a) => a.addEventListener("click", () => { if (narrow.matches) toc.open = false; }));
    let current = null;
    const mark = () => {
      let found = targets[0];
      for (const t of targets) if (t.getBoundingClientRect().top - 120 <= 0) found = t;
      if (found === current) return;
      current = found;
      for (const a of links) {
        if (a.hash.slice(1) === found?.id) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      }
    };
    let raf = 0;
    addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(mark); }, { passive: true });
    mark();
  }

  /* newest non-draft release with a .dmg fills [data-rel] spots, cached 10 minutes; any failure keeps the static text */
  if (document.querySelector("[data-rel]") && "fetch" in window) {
    const KEY = "kaitu-release-v7";
    const fill = (r) => {
      const dmg = r.assets.find((a) => /\.dmg$/i.test(a.name));
      if (!dmg) return;
      const tgz = r.assets.find((a) => /^rensheng-kaitu-.*\.tgz$/i.test(a.name));
      const set = (name, fn) => document.querySelectorAll(`[data-rel="${name}"]`).forEach(fn);
      const version = r.tag.replace(/^v/, "");
      const date = new Date(r.published);
      const nextSha = dmg.digest ? dmg.digest.replace(/^sha256:/, "") : "—";
      set("version", (el) => { el.textContent = version; });
      if (!Number.isNaN(date.getTime()))
        set("date", (el) => { el.textContent = new Intl.DateTimeFormat(en ? "en-US" : "zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(date); el.dateTime = r.published.slice(0, 10); });
      set("size", (el) => { el.textContent = `${Math.round(dmg.size / 1048576)} MB`; });
      set("dmg", (el) => { el.href = dmg.url; });
      set("dmg-name", (el) => { el.textContent = dmg.name; });
      set("sha", (el) => { el.textContent = nextSha; });
      for (const ctrl of copyControls) {
        if (ctrl.key === "sha") ctrl.onTargetChange(nextSha);
      }
      set("page", (el) => { el.href = r.page; });
      set("pre", (el) => { el.hidden = !r.prerelease; });
      set("stable", (el) => { el.hidden = r.prerelease; });
      if (tgz) {
        set("tgz", (el) => { el.href = tgz.url; });
        set("tgz-name", (el) => { el.textContent = tgz.name; });
        set("tgz-sha", (el) => { el.textContent = tgz.digest ? tgz.digest.replace(/^sha256:/, "") : "—"; });
        set("tgz-url", (el) => { el.textContent = tgz.url; });
      }
      document.documentElement.dataset.release = version;
    };
    let cached = null;
    try {
      const c = JSON.parse(sessionStorage.getItem(KEY) || "null");
      if (c && Date.now() - c.t < 600000) cached = c.r;
    } catch {}
    if (cached) fill(cached);
    else {
      const ctrl = "AbortController" in window ? new AbortController() : null;
      const timer = ctrl && setTimeout(() => ctrl.abort(), 8000);
      fetch("https://api.github.com/repos/Stahl-G/rensheng-kaitu/releases?per_page=10", { headers: { Accept: "application/vnd.github+json" }, signal: ctrl?.signal })
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
        .then((list) => {
          const pick = Array.isArray(list) && list.find((x) => !x.draft && x.assets?.some((a) => /\.dmg$/i.test(a.name)));
          if (!pick) return;
          const r = {
            tag: pick.tag_name, published: pick.published_at || pick.created_at, prerelease: !!pick.prerelease, page: pick.html_url,
            assets: pick.assets.map((a) => ({ name: a.name, size: a.size, digest: a.digest || "", url: a.browser_download_url })),
          };
          fill(r);
          try { sessionStorage.setItem(KEY, JSON.stringify({ t: Date.now(), r })); } catch {}
        })
        .catch(() => {})
        .finally(() => timer && clearTimeout(timer));
    }
  }
})();

/* OS-aware CTA: Windows/Linux go to DSH plugin guide; mobile highlights browser demo without reordering buttons; Macs keep Kaitu.app. */
(() => {
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const agent = navigator.userAgent || "";
  const isIOS = /iPhone|iPad|iPod/i.test(agent) || (platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(agent);
  const os = isIOS
    ? "iOS"
    : isAndroid
      ? "Android"
      : /win/i.test(platform) || /Windows/.test(agent)
        ? "Windows"
        : /linux|x11|cros/i.test(platform) || /Linux|X11|CrOS/.test(agent)
          ? "Linux"
          : "";
  if (!os) return;
  const en = location.pathname.startsWith("/en/");
  if (os === "iOS" || os === "Android") {
    document.documentElement.dataset.os = os === "iOS" ? "ios" : "android";
    for (const el of document.querySelectorAll("[data-dl]")) {
      el.classList.remove("btn-primary");
      el.textContent = en ? "Desktop downloads" : "查看电脑版下载";
      const tryBtn = el.parentElement?.querySelector("[data-try]");
      if (tryBtn) tryBtn.classList.add("btn-primary");
    }
    for (const el of document.querySelectorAll("[data-dl-meta]"))
      el.textContent = os === "iOS"
        ? (en ? "iPhone app coming to App Store" : "iPhone 版准备上架 App Store")
        : (en ? "macOS · Windows · Linux" : "支持 macOS / Windows / Linux");
    return;
  }
  for (const el of document.querySelectorAll("[data-dl]")) {
    el.href = `${en ? "/en" : ""}/download/#${os === "Windows" ? "windows" : "plugin"}`;
    el.textContent = os === "Windows" ? (en ? "Install on Windows" : "Windows 插件安装指引") : (en ? "Install on Linux" : "Linux 版安装指引");
  }
  for (const el of document.querySelectorAll("[data-dl-meta]"))
    el.textContent = os === "Windows" ? (en ? "Windows · DeepSeek Harness plugin" : "Windows · DeepSeek Harness 插件") : (en ? "Linux · DeepSeek Harness plugin" : "Linux · DeepSeek Harness 插件");
  if (/\/download\/?$/.test(location.pathname) && !location.hash) {
    const target = document.getElementById(os === "Windows" ? "windows" : "plugin");
    if (target) requestAnimationFrame(() => target.scrollIntoView());
  }
})();
