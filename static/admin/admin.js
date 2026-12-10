(() => {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const API = {
    ping:  "/vudinhtrongthang/api/ping",
    flags: "/vudinhtrongthang/api/flags",
    cacheClear: "/vudinhtrongthang/xoacache",
    cacheStatus: "/vudinhtrongthang/trangthaicache",

    // SSE streams
    sseChat: "/vudinhtrongthang/chatlog/stream",
    sseWeb:  "/vudinhtrongthang/weblog/stream",
    sseFull: "/vudinhtrongthang/fulllog/stream",
    history: "/vudinhtrongthang/api/log/history",
    clearLog: "/vudinhtrongthang/api/log/clear", // POST ?kind=chat|web|full
  };

  const el = {
    pillServer: $("#pillServer"),
    serverTime: $("#serverTime"),
    cacheInfo: $("#cacheInfo"),
    cacheStatus: $("#cacheStatus"),

    btnPing: $("#btnPing"),
    btnCacheClear: $("#btnCacheClear"),
    btnCacheRefresh: $("#btnCacheRefresh"),

    // tabs
    tabs: $$(".tab"),
    panes: {
      dashboard: $("#tab-dashboard"),
      flags: $("#tab-flags"),
      logs: $("#tab-logs"),
    },

    // flags
    flagsBox: $("#flagsBox"),
    flagsMsg: $("#flagsMsg"),
    btnFlagsReload: $("#btnFlagsReload"),
    btnFlagsSave: $("#btnFlagsSave"),

    // logs
    pillSSE: $("#pillSSE"),
    logBox: $("#logBox"),
    logKind: $("#logKind"),
    btnConnect: $("#btnConnect"),
    btnPause: $("#btnPause"),
    btnClearLog: $("#btnClearLog"),
    btnCopy: $("#btnCopy"),
    btnClearView: $("#btnClearView"),
    chkWrap: $("#chkWrap"),
    chkAuto: $("#chkAuto"),
  };

  let FLAGS = null;
  let ES = null;
  let paused = false;

  function setServer(ok) {
    el.pillServer.textContent = ok ? "● Server" : "● Server";
    el.pillServer.style.borderColor = ok ? "rgba(34,197,94,.45)" : "rgba(255,77,77,.45)";
    el.pillServer.style.background = ok ? "rgba(34,197,94,.12)" : "rgba(255,77,77,.12)";
  }

  async function ping() {
    try {
      const r = await fetch(API.ping, { cache: "no-store" });
      const j = await r.json();
      if (!j.ok) throw new Error("not ok");
      el.serverTime.textContent = j.server_time || "—";
      setServer(true);
    } catch (e) {
      setServer(false);
      el.serverTime.textContent = "—";
    }
  }

  async function refreshCacheStatus() {
    try {
      const r = await fetch(API.cacheStatus, { cache: "no-store" });
      const j = await r.json();
      el.cacheInfo.textContent = String(j.cache_info ?? "—");
      el.cacheStatus.textContent = JSON.stringify(j.warm ?? j, null, 2);
    } catch (e) {
      el.cacheStatus.textContent = "Cache status error";
    }
  }
  async function loadHistory(kind) {
    try {
      const r = await fetch(`${API.history}?kind=${encodeURIComponent(kind)}&limit=5000`, {
        cache: "no-store"
      });
      const j = await r.json();
      el.logBox.textContent = (j.lines || []).join("\n");
      if (el.chkAuto.checked) {
        el.logBox.scrollTop = el.logBox.scrollHeight;
      }
    } catch (e) {
      el.logBox.textContent += "\n[HISTORY] load failed\n";
    }
  }
  async function clearCache() {
    // endpoint trả về HTML -> cứ fetch để trigger
    el.cacheStatus.textContent = "Clearing cache...";
    try {
      await fetch(API.cacheClear, { method: "POST", cache: "no-store" });
      await refreshCacheStatus();
    } catch (e) {
      el.cacheStatus.textContent = "Clear cache failed";
    }
  }

  function switchTab(tabName) {
    el.tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === tabName));
    Object.entries(el.panes).forEach(([k, pane]) => {
      pane.classList.toggle("active", k === tabName);
    });
  }

  function escapeHtml(s) {
    return (s || "").replace(/[&<>]/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;" }[c]));
  }

  // FLAGS
  function renderFlags(flagsObj, defaultsObj) {
    el.flagsBox.innerHTML = "";
    const keys = Object.keys(defaultsObj || flagsObj || {}).sort();
    keys.forEach((k) => {
      const cur = flagsObj?.[k]?.value ?? defaultsObj?.[k]?.value ?? false;
      const desc = defaultsObj?.[k]?.desc ?? flagsObj?.[k]?.desc ?? "";
      const row = document.createElement("div");
      row.className = "flag";
      row.innerHTML = `
        <div>
          <div class="name">${escapeHtml(k)}</div>
          <div class="desc">${escapeHtml(desc)}</div>
        </div>
        <div class="switch">
          <div class="kv">
            <div class="k">value</div>
            <div class="v mono" data-kv="${escapeHtml(k)}">${cur ? "true" : "false"}</div>
          </div>
          <div class="toggle ${cur ? "on" : ""}" role="switch" aria-checked="${cur ? "true" : "false"}" data-flag="${escapeHtml(k)}"></div>
        </div>
      `;
      el.flagsBox.appendChild(row);
    });

    el.flagsBox.querySelectorAll(".toggle").forEach((tg) => {
      tg.addEventListener("click", () => {
        const name = tg.dataset.flag;
        const next = !tg.classList.contains("on");
        tg.classList.toggle("on", next);
        tg.setAttribute("aria-checked", next ? "true" : "false");
        const v = el.flagsBox.querySelector(`[data-kv="${CSS.escape(name)}"]`);
        if (v) v.textContent = next ? "true" : "false";
        if (FLAGS?.flags?.[name]) FLAGS.flags[name].value = next;
      });
    });
  }

  async function loadFlags() {
    el.flagsMsg.textContent = "Loading...";
    try {
      const r = await fetch(API.flags, { cache: "no-store" });
      const j = await r.json();
      FLAGS = j;
      renderFlags(j.flags, j.defaults);
      el.flagsMsg.textContent = "Loaded.";
    } catch (e) {
      el.flagsMsg.textContent = "Load flags failed.";
    }
  }

  async function saveFlags() {
    if (!FLAGS?.flags) return;
    el.flagsMsg.textContent = "Saving...";
    try {
      const r = await fetch(API.flags, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flags: FLAGS.flags }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error("save failed");
      FLAGS.flags = j.flags;
      renderFlags(j.flags, FLAGS.defaults);
      el.flagsMsg.textContent = "Saved.";
    } catch (e) {
      el.flagsMsg.textContent = "Save failed.";
    }
  }

  // LOGS (SSE)
  function kindToUrl(kind) {
    if (kind === "web") return API.sseWeb;
    if (kind === "full") return API.sseFull;
    return API.sseChat;
  }

  function setSSEState(state) {
    // state: connected|disconnected
    const ok = state === "connected";
    el.pillSSE.textContent = ok ? "● connected" : "● disconnected";
    el.pillSSE.style.borderColor = ok ? "rgba(34,197,94,.45)" : "rgba(255,77,77,.45)";
    el.pillSSE.style.background = ok ? "rgba(34,197,94,.12)" : "rgba(255,77,77,.12)";
  }

  function appendLog(line) {
    if (paused) return;
    el.logBox.textContent += line + "\n";
    if (el.chkAuto.checked) {
      el.logBox.scrollTop = el.logBox.scrollHeight;
    }
  }

  function disconnectSSE() {
    try { ES?.close(); } catch {}
    ES = null;
    setSSEState("disconnected");
  }

  async function connectSSE() {
    disconnectSSE();
    const kind = el.logKind.value;
    const url = kindToUrl(kind);

    setSSEState("disconnected");
    await loadHistory(kind);
    appendLog(`[SSE] connecting -> ${url}`);

    ES = new EventSource(url);
    ES.onopen = () => setSSEState("connected");
    ES.onmessage = (e) => appendLog(e.data);
    ES.onerror = () => {
      setSSEState("disconnected");
      appendLog("[SSE] disconnected");
    };
  }

  async function clearLog(kind) {
    try {
      await fetch(`${API.clearLog}?kind=${encodeURIComponent(kind)}`, { method: "POST" });
    } catch {}
  }

  function initEvents() {
    // tabs
    el.tabs.forEach((t) => {
      t.addEventListener("click", () => switchTab(t.dataset.tab));
    });

    el.btnPing.addEventListener("click", ping);

    el.btnCacheClear.addEventListener("click", clearCache);
    el.btnCacheRefresh.addEventListener("click", refreshCacheStatus);

    el.btnFlagsReload.addEventListener("click", loadFlags);
    el.btnFlagsSave.addEventListener("click", saveFlags);

    el.btnConnect.addEventListener("click", connectSSE);

    el.btnPause.addEventListener("click", () => {
      paused = !paused;
      el.btnPause.textContent = paused ? "Resume" : "Pause";
      appendLog(paused ? "[LOG] paused" : "[LOG] resumed");
    });

    el.btnClearLog.addEventListener("click", async () => {
      const kind = el.logKind.value;
      await clearLog(kind);
      appendLog(`[ADMIN] cleared ${kind.toUpperCase()} RAM`);
    });

    el.btnClearView.addEventListener("click", () => {
      el.logBox.textContent = "";
    });

    el.btnCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(el.logBox.textContent || "");
        appendLog("[UI] copied to clipboard");
      } catch {
        appendLog("[UI] copy failed");
      }
    });

    el.chkWrap.addEventListener("change", () => {
      el.logBox.classList.toggle("nowrap", !el.chkWrap.checked);
    });

    // change kind -> auto reconnect
    el.logKind.addEventListener("change", () => {
      connectSSE();
    });

    // initial wrap state
    el.logBox.classList.toggle("nowrap", !el.chkWrap.checked);

    // clean up
    window.addEventListener("beforeunload", () => disconnectSSE(), { capture: true });
    window.addEventListener("pagehide", () => disconnectSSE(), { capture: true });
  }

  async function init() {
    initEvents();
    await ping();
    await refreshCacheStatus();
    await loadFlags();
    connectSSE();
    // refresh cache status periodically
    setInterval(refreshCacheStatus, 5000);
    setInterval(ping, 8000);
  }

  init();
})();