const state = {
  stations: [],
  stationIndex: new Map(),
  activeId: null,
  activeDetail: null,
  isPlaying: false,
  isPendingPlayback: false,
  isEditMode: false,
  dragId: null,
  isSavingOrder: false,
  regionFilter: "all",
  regionOptions: [],
};

const LAST_STATION_STORAGE_KEY = "free_fm_last_station_id";
const audio = document.querySelector("#radio-player");
const stationGroups = document.querySelector("#station-groups");
const regionFilters = document.querySelector("#region-filters");
const editModeDone = document.querySelector("#edit-mode-done");
const detailFrequency = document.querySelector("#detail-frequency");
const detailDescription = document.querySelector("#detail-description");
const detailTags = document.querySelector("#detail-tags");
const statusPill = document.querySelector("#status-pill");
const playToggle = document.querySelector("#play-toggle");
const stopButton = document.querySelector("#stop-button");
const nextButton = document.querySelector("#next-button");
const volumeRange = document.querySelector("#volume-range");
const streamLabel = document.querySelector("#stream-label");
const backupCount = document.querySelector("#backup-count");
const playerTitle = document.querySelector("#player-title");
const playerTagline = document.querySelector("#player-tagline");
const playerError = document.querySelector("#player-error");

const LONG_PRESS_MS = 300;
let longPressTimer = 0;
let longPressStationId = "";
let suppressNextStationClick = false;
let errorProbeToken = 0;
let stationSelectionToken = 0;
let stationDetailController = null;

audio.volume = Number(volumeRange.value);

function setStatus(text) {
  statusPill.textContent = text;
}

function updatePlayToggleUI() {
  if (state.isPendingPlayback) {
    playToggle.textContent = "…";
    playToggle.setAttribute("aria-label", "连接中");
    playToggle.classList.add("pending");
    return;
  }

  playToggle.textContent = state.isPlaying ? "❚❚" : "▶";
  playToggle.setAttribute("aria-label", state.isPlaying ? "暂停" : "播放");
  playToggle.classList.remove("pending");
}

function setPlayerError(message) {
  const value = String(message || "").trim();
  playerError.textContent = value;
  playerError.hidden = value === "";
}

function cancelErrorProbe() {
  errorProbeToken += 1;
}

function updateEditModeUI() {
  editModeDone.textContent = state.isSavingOrder ? "保存中" : "完成";
  editModeDone.disabled = state.isSavingOrder;
  editModeDone.hidden = !state.isEditMode && !state.isSavingOrder;
}

function setPendingPlayback(active, statusText = "连接中") {
  state.isPendingPlayback = active;
  if (active) {
    state.isPlaying = false;
    setStatus(statusText);
  }
  updatePlayToggleUI();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatPlayerTitle(name, frequency) {
  const title = String(name || "").trim();
  const freq = String(frequency || "").trim();
  if (!title || !freq) {
    return title || "FM Radio";
  }

  const normalizedFreq = freq.replace(/\s+/g, "");
  const pattern = new RegExp(`\\s*${normalizedFreq.replace(".", "\\.")}$`, "i");
  const nextTitle = title.replace(pattern, "").trim();
  return nextTitle || title;
}

function readLastStationId() {
  try {
    return window.localStorage.getItem(LAST_STATION_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function saveLastStationId(stationId) {
  try {
    if (stationId) {
      window.localStorage.setItem(LAST_STATION_STORAGE_KEY, stationId);
    }
  } catch {
    // Ignore storage failures in private mode or restricted contexts.
  }
}

function getStationRegion(station) {
  return String(station.city || station.group || "其他").trim() || "其他";
}

function buildRegionOptions(stations) {
  const regions = [];
  const seen = new Set();
  for (const station of stations) {
    const region = getStationRegion(station);
    if (!seen.has(region)) {
      seen.add(region);
      regions.push(region);
    }
  }
  return regions;
}

function renderRegionFilters() {
  const buttons = ['<button class="region-chip" type="button" data-region-filter="all">全部</button>'];
  for (const region of state.regionOptions) {
    buttons.push(
      `<button class="region-chip" type="button" data-region-filter="${escapeHtml(region)}">${escapeHtml(region)}</button>`,
    );
  }
  regionFilters.innerHTML = buttons.join("");

  const activeFilter = state.regionFilter || "all";
  regionFilters.querySelectorAll("[data-region-filter]").forEach((button) => {
    const isActive = button.dataset.regionFilter === activeFilter;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-selected", isActive ? "true" : "false");
  });
}

async function saveStationOrder() {
  const response = await fetch("/api/stations/reorder", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      ids: state.stations.map((station) => station.id),
    }),
  });

  if (!response.ok) {
    throw new Error(`保存排序失败：${response.status}`);
  }
}

async function moveStationBefore(dragId, targetId) {
  if (!dragId || !targetId || dragId === targetId) {
    return;
  }

  const nextStations = [...state.stations];
  const fromIndex = nextStations.findIndex((station) => station.id === dragId);
  const toIndex = nextStations.findIndex((station) => station.id === targetId);
  if (fromIndex < 0 || toIndex < 0) {
    return;
  }

  const [dragged] = nextStations.splice(fromIndex, 1);
  nextStations.splice(toIndex, 0, dragged);
  const previousStations = state.stations;
  state.stations = nextStations;
  renderList();

  try {
    state.isSavingOrder = true;
    updateEditModeUI();
    await saveStationOrder();
    setPlayerError("");
  } catch (error) {
    state.stations = previousStations;
    renderList();
    setPlayerError(String(error.message || "保存顺序失败"));
  } finally {
    state.isSavingOrder = false;
    updateEditModeUI();
  }
}

async function moveStationToTop(stationId) {
  if (!stationId) {
    return;
  }

  const currentIndex = state.stations.findIndex((station) => station.id === stationId);
  if (currentIndex <= 0) {
    return;
  }

  const nextStations = [...state.stations];
  const [station] = nextStations.splice(currentIndex, 1);
  nextStations.unshift(station);
  const previousStations = state.stations;
  state.stations = nextStations;
  renderList();

  try {
    state.isSavingOrder = true;
    updateEditModeUI();
    await saveStationOrder();
    setPlayerError("");
  } catch (error) {
    state.stations = previousStations;
    renderList();
    setPlayerError(String(error.message || "保存顺序失败"));
  } finally {
    state.isSavingOrder = false;
    updateEditModeUI();
  }
}

function filterStations() {
  const selectedRegion = state.regionFilter;
  if (!selectedRegion || selectedRegion === "all") {
    return state.stations;
  }

  return state.stations.filter((station) => getStationRegion(station) === selectedRegion);
}

function renderList() {
  const filtered = filterStations();
  stationGroups.classList.toggle("edit-mode", state.isEditMode);
  updateEditModeUI();

  if (!filtered.length) {
    stationGroups.innerHTML = '<div class="empty-state">这个地区暂时没有电台，换个地区试试。</div>';
    return;
  }

  stationGroups.innerHTML = filtered
    .map(
      (station) => `
        <div
          class="station-item ${station.id === state.activeId ? "active" : ""}"
          data-station-id="${escapeHtml(station.id)}"
          draggable="${state.isEditMode ? "true" : "false"}"
        >
          <span class="drag-handle" aria-hidden="true">${state.isEditMode ? "⋮⋮" : ""}</span>
          <button
            class="station-select"
            type="button"
            data-station-id="${escapeHtml(station.id)}"
              title="${escapeHtml(station.name)}"
            >
            <span class="station-name-row">
              <span class="station-city-prefix">${escapeHtml(getStationRegion(station))}</span>
              <span class="station-divider">/</span>
              <span class="station-name">${escapeHtml(station.name)}</span>
            </span>
          </button>
          ${
            state.isEditMode
              ? `<button class="station-pin-button" type="button" data-pin-id="${escapeHtml(station.id)}">置顶</button>`
              : ""
          }
        </div>
      `,
    )
    .join("");
}

function renderDetail(detail) {
  detailFrequency.textContent = detail.frequency || "--";
  detailDescription.textContent = detail.description || "暂未补充电台介绍。";
  streamLabel.textContent = detail.streams?.[0]?.label || "主源";
  backupCount.textContent = String(detail.backupStreams?.length || 0);
  playerTitle.textContent = formatPlayerTitle(detail.name, detail.frequency);
  playerTagline.textContent = detail.tagline || "暂未补充电台简介。";

  detailTags.innerHTML = (detail.tags || [])
    .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
    .join("");

  if (!detailTags.innerHTML) {
    detailTags.innerHTML = '<span class="tag">暂无标签</span>';
  }
}

function describePlaybackError(error) {
  if (!error) {
    return "播放失败，请稍后重试。";
  }

  if (error.name === "NotAllowedError") {
    return "浏览器阻止了播放，请先点击页面或播放按钮。";
  }

  if (error.name === "NotSupportedError") {
    return "当前浏览器不支持这个音频源。";
  }

  const message = String(error.message || "").trim();
  return message ? `播放失败：${message}` : "播放失败，请检查音频源是否可用。";
}

function describeMediaError() {
  if (!audio.error) {
    return "流媒体异常，请稍后再试。";
  }

  const codeMap = {
    1: "播放被中断。",
    2: "网络异常，音频加载失败。",
    3: "音频解码失败。",
    4: "播放源不可用或格式不受支持。",
  };

  return codeMap[audio.error.code] || "流媒体异常，请稍后再试。";
}

function formatHTTPStatus(response) {
  const statusText = String(response.statusText || "").trim();
  return statusText ? `HTTP ${response.status} ${statusText}` : `HTTP ${response.status}`;
}

async function requestStreamStatus(url, signal) {
  const headResponse = await fetch(url, {
    method: "HEAD",
    cache: "no-store",
    signal,
  });

  if (headResponse.status !== 405 && headResponse.status !== 501) {
    return headResponse;
  }

  const rangeResponse = await fetch(url, {
    method: "GET",
    cache: "no-store",
    headers: {
      Range: "bytes=0-0",
    },
    signal,
  });
  await rangeResponse.body?.cancel?.();
  return rangeResponse;
}

async function probeStreamIssue(url) {
  if (!url) {
    return "播放源地址为空。";
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 4000);
  try {
    const response = await requestStreamStatus(url, controller.signal);
    if (!response.ok) {
      return `源返回 ${formatHTTPStatus(response)}`;
    }
    return "";
  } catch (error) {
    if (error?.name === "AbortError") {
      return "探测播放源超时。";
    }
    return "无法探测播放源状态，可能是跨域限制或网络异常。";
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function enrichPlayerError(baseMessage, streamURL, stationId) {
  const token = ++errorProbeToken;
  setPlayerError(baseMessage);

  const detail = await probeStreamIssue(streamURL);
  if (!detail) {
    return;
  }

  if (token !== errorProbeToken || stationId !== state.activeId) {
    return;
  }

  setPlayerError(`${baseMessage} ${detail}`);
}

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
    },
    ...options,
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return response.json();
}

function resetAudioForStationSwitch() {
  cancelErrorProbe();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.dataset.stationId = "";
  state.isPlaying = false;
  updatePlayToggleUI();
}

async function loadStations() {
  setStatus("加载列表");
  const stations = await fetchJSON("/api/stations");
  const lastStationId = readLastStationId();
  state.stations = stations;
  state.regionOptions = buildRegionOptions(stations);
  if (state.regionFilter !== "all" && !state.regionOptions.includes(state.regionFilter)) {
    state.regionFilter = "all";
  }
  state.stationIndex = new Map(stations.map((station) => [station.id, station]));
  state.activeId = stations.some((station) => station.id === lastStationId) ? lastStationId : stations[0]?.id || null;
  renderRegionFilters();
  renderList();
}

async function loadStationDetail(stationID) {
  setStatus("加载详情");
  cancelErrorProbe();
  setPlayerError("");
  const detail = await fetchJSON(`/api/stations/${encodeURIComponent(stationID)}`, {
    signal: stationDetailController?.signal,
  });
  if (stationDetailController?.signal.aborted) {
    return null;
  }
  state.activeDetail = detail;
  state.activeId = detail.id;
  saveLastStationId(detail.id);
  renderList();
  renderDetail(detail);

  const nextStream = detail.streams?.[0]?.url || "";
  if (audio.dataset.stationId !== detail.id || audio.src !== nextStream) {
    audio.src = nextStream;
    audio.dataset.stationId = detail.id;
  }

  setStatus(state.isPendingPlayback ? "连接中" : state.isPlaying ? "直播中" : "待播放");
  return detail;
}

async function playActive(expectedToken = stationSelectionToken) {
  if (!state.activeDetail) {
    return;
  }

  const activeStationId = state.activeDetail.id;
  try {
    cancelErrorProbe();
    await audio.play();
    if (expectedToken !== stationSelectionToken || activeStationId !== state.activeId) {
      return;
    }
    state.isPendingPlayback = false;
    state.isPlaying = true;
    updatePlayToggleUI();
    setStatus("直播中");
    setPlayerError("");
  } catch (error) {
    if (expectedToken !== stationSelectionToken || activeStationId !== state.activeId) {
      return;
    }
    state.isPendingPlayback = false;
    state.isPlaying = false;
    updatePlayToggleUI();
    setStatus("播放失败");
    const baseMessage = describePlaybackError(error);
    if (error?.name === "NotAllowedError") {
      setPlayerError(baseMessage);
      return;
    }
    void enrichPlayerError(baseMessage, state.activeDetail?.streams?.[0]?.url || audio.currentSrc, state.activeId);
  }
}

function pauseActive(reset = false) {
  audio.pause();
  if (reset) {
    audio.currentTime = 0;
  }
  state.isPendingPlayback = false;
  state.isPlaying = false;
  updatePlayToggleUI();
  setStatus("待播放");
}

async function selectStation(stationID, autoplay = true) {
  if (!stationID) {
    return;
  }

  const requestToken = ++stationSelectionToken;
  stationDetailController?.abort();
  stationDetailController = new AbortController();
  resetAudioForStationSwitch();
  setPendingPlayback(autoplay, autoplay ? "切换中" : "待播放");

  try {
    const detail = await loadStationDetail(stationID);
    if (!detail || requestToken !== stationSelectionToken) {
      return;
    }

    if (autoplay) {
      await playActive(requestToken);
    }
  } catch (error) {
    if (error?.name === "AbortError" || requestToken !== stationSelectionToken) {
      return;
    }
    state.isPendingPlayback = false;
    state.isPlaying = false;
    updatePlayToggleUI();
    setStatus("加载失败");
    setPlayerError(`加载电台失败：${String(error.message || "请稍后重试。")}`);
  }
}

async function cycleStation(step) {
  if (!state.stations.length || !state.activeId) {
    return;
  }

  const currentIndex = state.stations.findIndex((station) => station.id === state.activeId);
  const baseIndex = currentIndex >= 0 ? currentIndex : 0;
  const nextIndex = (baseIndex + step + state.stations.length) % state.stations.length;
  await selectStation(state.stations[nextIndex].id, true);
}

function shouldIgnoreGlobalHotkey(event) {
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
    return true;
  }

  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (target.closest('textarea, select, [contenteditable="true"]')) {
    return true;
  }

  if (target instanceof HTMLInputElement) {
    return true;
  }

  return false;
}

stationGroups.addEventListener("click", async (event) => {
  if (suppressNextStationClick) {
    suppressNextStationClick = false;
    return;
  }

  const pinButton = event.target.closest("[data-pin-id]");
  if (pinButton && state.isEditMode) {
    await moveStationToTop(pinButton.dataset.pinId);
    return;
  }

  const target = event.target.closest("[data-station-id]");
  if (!target || state.isEditMode) {
    return;
  }

  const stationID = target.dataset.stationId;
  await selectStation(stationID, true);
});

stationGroups.addEventListener("dragstart", (event) => {
  const target = event.target.closest("[data-station-id]");
  if (!target || !state.isEditMode) {
    return;
  }

  state.dragId = target.dataset.stationId;
  target.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", state.dragId);
});

stationGroups.addEventListener("dragover", (event) => {
  const target = event.target.closest("[data-station-id]");
  if (!target || !state.isEditMode) {
    return;
  }

  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
});

stationGroups.addEventListener("drop", async (event) => {
  const target = event.target.closest("[data-station-id]");
  if (!target || !state.isEditMode) {
    return;
  }

  event.preventDefault();
  await moveStationBefore(state.dragId, target.dataset.stationId);
});

stationGroups.addEventListener("dragend", () => {
  state.dragId = null;
  stationGroups.querySelectorAll(".dragging").forEach((item) => item.classList.remove("dragging"));
});

function clearLongPressTimer() {
  if (!longPressTimer) {
    return;
  }
  window.clearTimeout(longPressTimer);
  longPressTimer = 0;
  longPressStationId = "";
}

function startLongPressMode(target) {
  if (state.isEditMode || state.isSavingOrder) {
    return;
  }

  const stationId = target?.dataset.stationId;
  if (!stationId) {
    return;
  }

  clearLongPressTimer();
  longPressStationId = stationId;
  longPressTimer = window.setTimeout(() => {
    if (longPressStationId !== stationId || state.isEditMode || state.isSavingOrder) {
      return;
    }
    state.isEditMode = true;
    suppressNextStationClick = true;
    setPlayerError("");
    renderList();
  }, LONG_PRESS_MS);
}

stationGroups.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) {
    return;
  }
  startLongPressMode(event.target.closest("[data-station-id]"));
});

stationGroups.addEventListener("pointerup", clearLongPressTimer);
stationGroups.addEventListener("pointerleave", clearLongPressTimer);
stationGroups.addEventListener("pointercancel", clearLongPressTimer);

regionFilters.addEventListener("click", (event) => {
  const target = event.target.closest("[data-region-filter]");
  if (!target) {
    return;
  }
  state.regionFilter = target.dataset.regionFilter || "all";
  renderRegionFilters();
  renderList();
});

editModeDone.addEventListener("click", () => {
  if (state.isSavingOrder) {
    return;
  }
  state.isEditMode = false;
  clearLongPressTimer();
  renderList();
});

playToggle.addEventListener("click", async () => {
  if (state.isPlaying) {
    pauseActive();
    return;
  }

  await playActive();
});

stopButton.addEventListener("click", () => {
  pauseActive(true);
});

nextButton.addEventListener("click", async () => {
  await cycleStation(1);
});

window.addEventListener("keydown", async (event) => {
  if (shouldIgnoreGlobalHotkey(event)) {
    return;
  }

  if (event.code === "Space") {
    event.preventDefault();
    if (state.isPlaying) {
      pauseActive();
      return;
    }
    if (!state.activeDetail && state.activeId) {
      await selectStation(state.activeId, false);
    }
    await playActive();
    return;
  }

  if (event.code === "ArrowLeft") {
    event.preventDefault();
    await cycleStation(-1);
    return;
  }

  if (event.code === "ArrowRight") {
    event.preventDefault();
    await cycleStation(1);
  }
});

volumeRange.addEventListener("input", (event) => {
  audio.volume = Number(event.target.value);
});

audio.addEventListener("waiting", () => {
  if (state.isPlaying) {
    setStatus("缓冲中");
  }
});

audio.addEventListener("playing", () => {
  state.isPendingPlayback = false;
  state.isPlaying = true;
  updatePlayToggleUI();
  setStatus("直播中");
});

audio.addEventListener("pause", () => {
  if (!audio.ended && !audio.seeking) {
    state.isPendingPlayback = false;
    state.isPlaying = false;
    updatePlayToggleUI();
    setStatus("待播放");
  }
});

audio.addEventListener("error", () => {
  if (!audio.currentSrc && !audio.src) {
    return;
  }

  if (audio.dataset.stationId && state.activeId && audio.dataset.stationId !== state.activeId) {
    return;
  }

  state.isPendingPlayback = false;
  state.isPlaying = false;
  updatePlayToggleUI();
  setStatus("流媒体异常");
  void enrichPlayerError(describeMediaError(), state.activeDetail?.streams?.[0]?.url || audio.currentSrc, state.activeId);
});

async function bootstrap() {
  try {
    await loadStations();
    if (state.activeId) {
      await selectStation(state.activeId, false);
    } else {
      setStatus("没有电台");
    }
  } catch (error) {
    console.error(error);
    setStatus("加载失败");
    stationGroups.innerHTML = '<div class="empty-state">电台数据加载失败，请稍后重试。</div>';
    playerTitle.textContent = "加载失败";
    playerTagline.textContent = "暂时无法展示电台详情。";
    detailDescription.textContent = "请确认 Go 服务已经启动，且 `/api/stations` 能正常访问。";
  }
}

updatePlayToggleUI();
bootstrap();
