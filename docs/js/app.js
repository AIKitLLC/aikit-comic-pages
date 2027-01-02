import {
  RulbBufferReader,
  RulbRemoteReader,
  RulbWriter,
  kindLabel,
  saveDraft,
  loadDraft,
  KIND,
} from "./rulb-codec.js";
import {
  ensureComicWasm,
  ensureRulWasm,
  runRulAnalytics,
  renderPipe3D,
  renderPipe3DAssembly,
  pickPipePartAtPx,
  smEvalTickWasm,
  tilelodPlanFrameWasm,
  DIORAMA_MOODS,
  ISO_DEFAULT_CAMERA,
  score36QuickWasm,
  drawLetteredPanel,
} from "./wasm-bridge.js";
import {
  createDollhouseRenderer,
  DEFAULT_DIORAMA_SM_SPEC,
  encodeStateMachinePolicy,
  SM_ACTION_NAMES,
} from "./diorama-gl.js";
import { StudioSyncClient, DEFAULT_STUDIO_URL } from "./studio-sync.js";
import { loadGraph } from "./story-graph.js";
import { createStoryReader } from "./story-reader.js";

const DEFAULT_PIPE = `# Tây Du Ký — WASM 3D Scene (Z-up)
floor = box(22, 22, 0.6, z0=-0.6) | mat("marble", color="#16424E")
wukong = join(
  cyl(0.26, 0.78, z0=0.52) | move(0, 0, 0),
  cyl(0.10, 0.52, z0=0.0) | move(-0.20, 0, 0),
  cyl(0.10, 0.52, z0=0.0) | move(0.20, 0, 0),
  sphere(0.25) | move(0, 0, 1.54),
  cyl(0.08, 0.62, z0=0.0) | rot(0, -48, 0) | move(-0.36, 0, 1.32),
  cyl(0.08, 0.62, z0=0.0) | rot(0, 62, 0) | move(0.38, 0, 1.36)
) | mat("fur", color="#E2A23B")
staff_mid = cyl(0.06, 3.0, z0=0.0) | rot(0, 52, 0) | move(0.45, -0.35, 1.25) | mat("crimson", color="#A8201A")
shock1 = torus(1.8, 0.055, segs=48) | rot(70, -20, 0) | move(0.3, -0.2, 1.3) | mat("gold", color="#FFE680", emissive="#FFB703", emission=10.0)
shock2 = torus(2.4, 0.045, segs=48) | rot(-62, 18, 0) | move(0.3, -0.2, 1.3) | mat("jade", color="#4DF5E3", emissive="#1FC9BA", emission=8.0)
fog(0.003)
world(top="#0B2A3C", horizon="#1B6478")
camera((-1.8, -6.2, 1.85), (0.2, 0.0, 1.25), fov=45)`;

const DEFAULT_ASSEMBLY_PIPE = `# Desktop PC Exploded-View Assembly (6 removable parts + 3 flows)
world(top="#0a1628", horizon="#1e3a5f")
camera((-2.6, -5.8, 2.2), (0, 0, 1.0), fov=45)
box(2.2, 1.4, 2.4, z0=0.0) | move(0, 0, 0) | explode(-1.4, 0, 0) | part(0) | color=#334155
box(1.8, 0.14, 1.9, z0=0.2) | move(0, 0.45, 0) | explode(0, 0.9, 0) | part(1) | color=#0f766e
box(1.3, 0.25, 0.45, z0=0.75) | move(0, -0.1, 0) | explode(0, -1.3, 0.2) | part(2) | color=#1d4ed8
cyl(0.32, 0.42, z0=1.35) | move(-0.2, 0.1, 0) | explode(0, -0.8, 0.8) | part(3) | color=#94a3b8
box(0.85, 0.75, 0.55, z0=0.1) | move(0.55, -0.15, 0) | explode(1.2, -0.6, -0.4) | part(4) | color=#1e293b
box(0.48, 0.1, 0.55, z0=1.2) | move(0.48, 0.2, 0) | explode(1.1, 0.4, 0.7) | part(5) | color=#f59e0b
flow(1, 0.55,-0.15,0.4, 0.0,-0.1,0.95)
flow(2, 0.48,0.2,1.45, 0.0,-0.1,0.95)
flow(3, -0.9,-0.6,1.2, 0.9,0.5,1.8)`;

const DEFAULT_DIORAMA_PIPE = `# Isometric Alchemist & Lantern Study Room (Open-Front 2-Wall Dollhouse + 10 Clickable Props)
world(top="#23122e", horizon="#d97706")
camera((-5.6, -5.6, 5.6), (0.0, 0.0, 0.9), fov=45)
box(6.4, 6.4, 0.24, z0=-0.24) | move(0.0, 0.0, 0.0) | part(10) | color=#2b241d
box(0.20, 6.4, 3.0, z0=0.0) | move(-3.1, 0.0, 0.0) | wall(1) | part(10) | color=#3f332c
box(0.20, 6.4, 3.0, z0=0.0) | move(3.1, 0.0, 0.0) | wall(2) | part(10) | color=#3f332c
box(6.4, 0.20, 3.0, z0=0.0) | move(0.0, -3.1, 0.0) | wall(3) | part(10) | color=#362b26
box(6.4, 0.20, 3.0, z0=0.0) | move(0.0, 3.1, 0.0) | wall(4) | part(10) | color=#362b26
box(1.5, 0.9, 0.78, z0=0.0) | move(0.3, 1.6, 0.0) | explode(0.0, 0.5, 0.0) | part(0) | color=#7c4a2d
sphere(0.34) | move(1.65, 1.55, 1.55) | explode(0.4, 0.4, 0.6) | part(1) | color=#fbbf24 | emissive=#f59e0b | emission=9.0
box(0.58, 0.48, 0.24, z0=0.80) | move(0.25, 1.55, 0.0) | explode(0.0, 0.4, 0.8) | part(2) | color=#991b1b
cyl(0.28, 0.72, z0=0.0) | move(1.8, 0.2, 0.0) | explode(0.6, 0.0, 0.3) | part(3) | color=#38bdf8 | emissive=#0ea5e9 | emission=4.5
box(1.4, 0.55, 2.0, z0=0.0) | move(-1.7, 2.45, 0.0) | explode(-0.5, 0.7, 0.0) | part(4) | color=#5b3a24
cyl(0.24, 1.05, z0=0.0) | move(-2.0, -0.9, 0.0) | explode(-0.6, -0.4, 0.2) | part(5) | color=#d97706
sphere(0.46) | move(-1.4, 0.65, 0.46) | explode(-0.5, 0.0, 0.4) | part(6) | color=#1f2937 | emissive=#10b981 | emission=2.2
box(0.24, 1.15, 2.1, z0=0.0) | move(2.85, -0.65, 0.0) | explode(0.8, 0.0, 0.0) | part(7) | color=#92400e
torus(0.42, 0.09) | move(1.25, -1.65, 0.85) | explode(0.4, -0.5, 0.4) | part(8) | color=#fde047 | emissive=#f59e0b | emission=5.0
sphere(0.30) | move(1.25, -1.65, 0.85) | explode(0.4, -0.5, 0.4) | part(8) | color=#3b82f6 | emissive=#60a5fa | emission=3.5
box(1.5, 1.3, 0.14, z0=0.0) | move(0.0, -0.55, 0.0) | explode(0.0, -0.4, -0.2) | part(9) | color=#7e22ce`;

const DIORAMA_PART_HOTSPOTS = [
  { id: 0, vi: "Bàn Giả Kim", en: "Alchemist Desk", loreVi: "Mặt bàn gỗ lim hằn vết khắc công thức luyện đan và bản đồ Cầu Đèn Lồng.", loreEn: "Ironwood workbench etched with alchemical formulas and a map of the Lantern Bridge." },
  { id: 1, vi: "Đèn Lồng Hổ Phách", en: "Amber Lantern", loreVi: "Ngọn đèn hổ phách giữ lửa suốt ba mùa sương mù — nguồn sáng dẫn đường khi đêm xuống.", loreEn: "An amber lantern whose flame survives three foggy seasons — a guiding light after dusk." },
  { id: 2, vi: "Sổ Cổ Thuật", en: "Ancient Grimoire", loreVi: "Cuốn sổ bìa đỏ ghi chép mật khẩu mở cánh cửa bí mật phía tường Đông.", loreEn: "A crimson ledger recording the passphrase for the secret door on the east wall." },
  { id: 3, vi: "Bình Chưng Cất Pha Lê", en: "Crystal Alembic", loreVi: "Tinh chất sương lam phát sáng nhẹ trong bình thủy tinh chịu nhiệt.", loreEn: "Luminous azure dew condenses softly inside a heat-forged crystal vessel." },
  { id: 4, vi: "Tủ Sách Cổ", en: "Arcane Bookshelf", loreVi: "Hàng trăm cuộn giấy chép lại hành trình của các lữ khách qua cầu cổ.", loreEn: "Hundreds of scrolls chronicling travelers who crossed the ancient bridge." },
  { id: 5, vi: "Kính Thiên Văn Đồng", en: "Brass Telescope", loreVi: "Ống kính bằng đồng hướng ra thung lũng mây để quan sát dấu hiệu bình minh.", loreEn: "A brass spyglass aimed toward the misty valley to watch for the first light of dawn." },
  { id: 6, vi: "Vạc Thảo Dược", en: "Herbal Cauldron", loreVi: "Làn khói ngọc lục bảo tỏa hương quế ấm, xua tan khí lạnh ngoài cổng làng.", loreEn: "Emerald vapor rises with warm cinnamon scent, warding off the chill at the village gate." },
  { id: 7, vi: "Cánh Cửa Bí Mật", en: "Secret Chamber Door", loreVi: "Cánh cửa gỗ khắc dấu ấn ẩn sau tường Đông, dẫn thẳng ra lối tắt dưới chân cầu.", loreEn: "A concealed timber doorway set into the east wall, leading to a shortcut beneath the bridge." },
  { id: 8, vi: "Quả Cầu Tinh Tú", en: "Astral Orrery Globe", loreVi: "Vòng nhật thực mạ vàng xoay quanh lõi tinh tú lam, báo trước thời khắc chuyển mùa.", loreEn: "A gilded ecliptic ring orbits a cobalt star core, foretelling the turn of the season." },
  { id: 9, vi: "Thảm Cổ Ngữ", en: "Rune Floor Rug", loreVi: "Tấm thảm dệt chỉ tím đánh dấu vị trí trung tâm của phòng nghiên cứu.", loreEn: "A violet-woven rug marking the focal circle of the study chamber." },
];

const ASSEMBLY_PART_LABELS = [
  { id: 0, vi: "Vỏ máy", en: "Case" },
  { id: 1, vi: "Bo mạch", en: "Mainboard" },
  { id: 2, vi: "GPU", en: "GPU" },
  { id: 3, vi: "Tản CPU", en: "CPU Cooler" },
  { id: 4, vi: "Nguồn PSU", en: "PSU" },
  { id: 5, vi: "RAM / NVMe", en: "RAM / NVMe" },
];

const state = {
  catalog: null,
  reader: null,
  manifest: null,
  activeChapter: 1,
  langMode: "bi",
  styleMode: "picture_book",
  viewMode: "webtoon",
  readerMood: "scene",
  searchQuery: "",
  blobUrls: new Map(),
  imageCache: new Map(),
  studio: new StudioSyncClient(DEFAULT_STUDIO_URL),
  studioOnline: false,
  orbit: { yaw: 0, pitch: 0.05, zoom: 1.0, dragging: false, moved: false, lastX: 0, lastY: 0 },
  assembly: { projMode: 0, explodeT: 0.0, cutAxis: 0, cutOffset: 0.0, partMask: -1, flowMask: 0, virtualT: 0.25, themeT: -1.0 },
  editorPreset: "default",
  selectedPartId: -1,
  fastLodEnabled: true,
  smState: 0,
  smBeat: 0,
  smPolicyBytes: encodeStateMachinePolicy(DEFAULT_DIORAMA_SM_SPEC),
  dollhouseGl: null,
  editorImageEl: null,
  editorUse3D: true,
  story: null,
  storyMode: "play",
  spoilersOk: false,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, isErr = false) {
  const t = $("toast");
  t.textContent = msg;
  t.style.borderColor = isErr ? "var(--err)" : "var(--accent)";
  t.classList.remove("panel-hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add("panel-hidden"), 3600);
}

function setPill(kind, stateCls, text) {
  $(`dot-${kind}`).className = `dot ${stateCls}`;
  $(`txt-${kind}`).textContent = text;
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

// ---------------- Tabs ----------------
function switchTab(tabName) {
  for (const btn of document.querySelectorAll(".tab-btn")) {
    const active = btn.dataset.tab === tabName;
    btn.setAttribute("aria-selected", String(active));
    const view = $(`view-${btn.dataset.tab}`);
    if (view) view.classList.toggle("panel-hidden", !active);
  }
  if (tabName === "editor") {
    scheduleEditorRender();
    renderEditorPreview();
  }
  if (tabName === "inspect") {
    renderInspector();
  }
}

// ---------------- Asset Loading (verified + cached ObjectURL) ----------------
async function getEntryObjectUrl(name, mime = "image/jpeg") {
  if (!state.reader || !name) return "";
  const cacheKey = `${state.reader.indexShaHex}:${name}`;
  if (state.blobUrls.has(cacheKey)) return state.blobUrls.get(cacheKey);
  const bytes = await state.reader.readEntry(name);
  const url = URL.createObjectURL(new Blob([bytes], { type: name.endsWith(".png") ? "image/png" : mime }));
  state.blobUrls.set(cacheKey, url);
  updateRangeMetrics();
  return url;
}

async function getEntryImage(name) {
  if (!state.reader || !name) return null;
  const cacheKey = `${state.reader.indexShaHex}:${name}`;
  if (state.imageCache.has(cacheKey)) return state.imageCache.get(cacheKey);
  const url = await getEntryObjectUrl(name, "image/jpeg");
  const img = new Image();
  img.decoding = "async";
  await new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`Failed to decode ${name}`));
    img.src = url;
  });
  state.imageCache.set(cacheKey, img);
  return img;
}

function updateRangeMetrics() {
  if (!state.reader) return;
  const r = state.reader;
  if (r.mode === "http-range") {
    $("m-range").textContent = `${r.rangeRequests} reqs · ${formatBytes(r.bytesFetched)}`;
    $("m-range-sub").textContent = `trên ${formatBytes(r.totalBytes)} · Cache hits: ${r.cacheHits}`;
  } else {
    $("m-range").textContent = `${formatBytes(r.totalBytes)} (local)`;
    $("m-range-sub").textContent = `${r.entries.size} entries · SHA-256 verified`;
  }
}

// ---------------- Bundle Open & Render ----------------
let opening = 0;

/** Opens what the user asked for last; a slower, earlier request is dropped. True when this one was opened. */
async function openLatest(load) {
  const mine = ++opening;
  let reader;
  try { reader = await load(); } catch (err) { if (mine === opening) throw err; return false; }
  if (mine !== opening) return false;
  await openBundleReader(reader);
  return mine === opening;
}

async function openBundleReader(reader) {
  const replaced = () => state.reader !== reader;
  state.reader = reader;
  setPill("rulb", "ok", `RULB1: ${reader.entries.size} entries`);
  updateRangeMetrics();

  const manifest = await reader.readJSON("manifest.json");
  if (replaced()) return;
  state.manifest = manifest;
  state.activeChapter = manifest.chapters?.[0]?.number ?? 1;
  const storyFault = await openStory(reader, manifest);
  if (replaced()) return;

  // Populate editor scene selector
  const edSel = $("ed-load-scene");
  edSel.textContent = "";
  for (const ch of manifest.chapters || []) {
    for (const sc of ch.scenes || []) {
      const opt = document.createElement("option");
      opt.value = `${ch.number}:${sc.id}`;
      opt.textContent = `Ch.${ch.number} · Cảnh ${sc.id} — ${sc.title_vi}`;
      edSel.appendChild(opt);
    }
  }

  // Run real rul-sqlite WASM analytics on `.col` tables
  try {
    const stats = await runRulAnalytics(reader);
    if (replaced()) return;
    $("m-avg-bps").textContent = `${stats.overallAvgBps} bps`;
    $("m-grade-s").textContent = `${stats.gradeSFormats}/${stats.totalFormatRows} hạng S (Ch.3: ${manifest.pipeline?.scorer?.ch3_avg_bps ?? "—"})`;
    $("m-scenes").textContent = `${stats.totalScenes} / ${stats.chapterCount} ch`;
    $("m-wasm-ms").textContent = `rul-sqlite WASM: ${stats.elapsedMs} ms`;
    $("m-rl").textContent = `${stats.rlCount} traj · ${stats.rlAvgReward}`;
    $("m-rl-sub").textContent = `avg reward bps · 0 leak`;
    setPill("wasm", "ok", `WASM Ready (${stats.elapsedMs} ms)`);
  } catch (err) {
    console.warn("rul-sqlite analytics error:", err);
    setPill("wasm", "warn", "WASM partial");
  }

  renderChapterHero();
  await renderScenes();
  if (replaced()) return;
  renderInspector();
  if (storyFault) showToast(storyFault, true);
  else showToast(`Đã mở ${manifest.title_vi} (${reader.entries.size} entries đã xác thực SHA-256)`);
}

/** Null when the browser blocks storage; reading then works without saving. */
function localStore() {
  try { return globalThis.localStorage; } catch { return null; }
}

/** A bundle with story_graph.json is read by choosing; any other bundle, or a broken graph, is read in order. */
async function openStory(reader, manifest) {
  state.story = null;
  state.storyMode = "play";
  state.spoilersOk = false;
  try {
    const graph = await loadGraph(reader);
    if (graph && state.reader === reader) {
      state.story = createStoryReader({
        graph, manifest, slug: String(manifest.id || reader.sourceLabel), indexSha: reader.indexShaHex,
        page: {
          container: () => $("scene-container"), store: localStore(), langMode: () => state.langMode, sceneCard: buildSceneCard,
          preload: (name) => { getEntryImage(name).catch(() => {}); }, toast: (m) => showToast(m, true),
        },
      });
    }
  } catch (err) {
    return `Phần rẽ nhánh của truyện bị lỗi nên truyện hiện theo thứ tự: ${err.message}`;
  } finally {
    syncStoryControls();
  }
  return "";
}

function syncStoryControls() {
  $("story-mode").classList.toggle("panel-hidden", !state.story);
  $("story-mode").value = state.storyMode;
  const playing = Boolean(state.story) && state.storyMode === "play";
  // These list or search the whole chapter, which would give the story away.
  for (const id of ["chapter-pills", "search-input"]) $(id).classList.toggle("panel-hidden", playing);
}

function renderChapterHero() {
  const m = state.manifest;
  if (!m) return;
  const ch = (m.chapters || []).find((c) => c.number === state.activeChapter) || m.chapters[0];
  if (!ch) return;

  $("chapter-hero").classList.remove("panel-hidden");
  $("hero-title").textContent = m.title_vi;
  $("hero-sub").textContent = `${ch.title_vi} · ${ch.title_en}`;
  $("hero-meta").textContent =
    `Điểm 36 trục: ${ch.avg_score_after_bps} bps · Hạng S: ${ch.grade_s_count}/${ch.format_count} · bob-alien retries: ${ch.bob3d_retries}`;
  $("hero-badge").textContent = `RULB1 · ${state.reader.mode === "http-range" ? "HTTP Range" : "Verified Buffer"}`;

  getEntryObjectUrl(ch.cover_entry, "image/jpeg")
    .then((u) => {
      if (u) $("hero-cover").src = u;
    })
    .catch(() => {});

  const pills = $("chapter-pills");
  pills.textContent = "";
  for (const c of m.chapters || []) {
    const b = document.createElement("button");
    b.className = `btn ${c.number === state.activeChapter ? "primary" : ""}`;
    b.textContent = `Ch.${c.number} (${c.scenes.length} cảnh · ${c.avg_score_after_bps} bps)`;
    b.addEventListener("click", () => {
      state.activeChapter = c.number;
      renderChapterHero();
      renderScenes();
    });
    pills.appendChild(b);
  }
}

async function renderScenes() {
  const container = $("scene-container");
  container.textContent = "";
  if (!state.manifest) return;
  const ch = (state.manifest.chapters || []).find((c) => c.number === state.activeChapter);
  if (!ch) return;
  if (state.story && state.storyMode === "play") return state.story.draw();
  if (state.story && !state.spoilersOk) return state.story.linearGate(() => { state.spoilersOk = true; renderScenes(); });

  container.className = state.viewMode === "spread" ? "scene-spread" : "scene-stream";
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = (ch.scenes || []).filter((sc) => {
    if (!q) return true;
    const blob = [
      sc.title_vi,
      sc.title_en,
      sc.narrator_vi,
      sc.narrator_en,
      sc.sfx_vi,
      sc.sfx_en,
      ...(sc.dialogue || []).flatMap((d) => [d.speaker_vi, d.line_vi, d.line_en]),
    ]
      .join(" ")
      .toLowerCase();
    return blob.includes(q);
  });

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "card muted";
    empty.textContent = "Không tìm thấy cảnh nào khớp từ khoá.";
    container.appendChild(empty);
    return;
  }

  for (const sc of filtered) container.appendChild(buildSceneCard(ch, sc));
}

/** The words drawn on a picture, for screen readers. */
function spokenScene(sc) {
  const en = state.langMode === "en";
  const pick = (vi, other) => (en ? other || vi : vi || other) || "";
  const lines = (sc.dialogue || []).map((d) => `${pick(d.speaker_vi, d.speaker_en)}: ${pick(d.line_vi, d.line_en)}`);
  return [pick(sc.title_vi, sc.title_en), pick(sc.narrator_vi, sc.narrator_en), ...lines].filter(Boolean).join(". ");
}

function formatBiText(vi, en) {
  if (state.langMode === "en") return en || vi || "";
  if (state.langMode === "vi") return vi || en || "";
  return en && vi && en !== vi ? `${vi} / ${en}` : vi || en || "";
}

function moodKeyFromT(themeT) {
  if (themeT < 0) return "scene";
  if (themeT < 0.25) return "day";
  if (themeT < 0.75) return "sunset";
  return "night";
}

function syncDioramaAddress() {
  try {
    const url = new URL(location.href);
    const isoActive = state.viewMode === "diorama" || state.assembly.projMode === 1;
    if (isoActive) url.searchParams.set("diorama", "1");
    else url.searchParams.delete("diorama");
    const mood = state.viewMode === "diorama" ? state.readerMood : moodKeyFromT(state.assembly.themeT);
    if (mood && mood !== "scene") url.searchParams.set("mood", mood);
    else url.searchParams.delete("mood");
    history.replaceState(history.state, "", url);
  } catch {}
}

function buildSceneCard(ch, sc, storyCtx = null) {
  const card = document.createElement("article");
  card.className = "scene-card";

  const head = document.createElement("div");
  head.className = "scene-card-head";
  const hTitle = document.createElement("strong");
  hTitle.textContent = `Cảnh ${sc.id} — ${sc.title_vi}`;
  head.appendChild(hTitle);

  const hRight = document.createElement("div");
  hRight.className = "row";
  if (sc.pipe_entry) {
    const btn3d = document.createElement("button");
    btn3d.className = "btn";
    btn3d.style.padding = "3px 9px";
    btn3d.style.fontSize = "11.5px";
    btn3d.textContent = "Mở 3D trong Editor";
    btn3d.addEventListener("click", async () => {
      await loadSceneIntoEditor(ch.number, sc.id);
      switchTab("editor");
    });
    hRight.appendChild(btn3d);
  }
  head.appendChild(hRight);
  card.appendChild(head);

  const segHotspots = storyCtx?.hotspots || [];
  const wantsDiorama = (state.viewMode === "diorama" && sc.pipe_entry) || (segHotspots.length > 0 && sc.pipe_entry);

  if (wantsDiorama) {
    const stage = document.createElement("div");
    stage.className = "wasm-canvas-box diorama-stage";
    const cvs = document.createElement("canvas");
    cvs.width = 384;
    cvs.height = 288;
    cvs.tabIndex = 0;
    cvs.setAttribute("role", "img");
    cvs.setAttribute("aria-label", `${spokenScene(sc)} (Isometric 3D Diorama)`);
    const tip = document.createElement("div");
    tip.className = "diorama-tooltip panel-hidden";
    tip.setAttribute("role", "status");
    tip.setAttribute("aria-live", "polite");
    stage.append(cvs, tip);
    card.appendChild(stage);

    const loreBox = document.createElement("div");
    loreBox.className = "diorama-lore-card panel-hidden";
    loreBox.style.margin = "8px 12px";
    card.appendChild(loreBox);

    const localCam = { yaw: ISO_DEFAULT_CAMERA.yaw, pitch: ISO_DEFAULT_CAMERA.pitch, zoom: 1.0 };
    const themeT = DIORAMA_MOODS[state.readerMood] ?? -1.0;
    let pipeText = "";
    const renderOpts = () => ({
      yaw: localCam.yaw,
      pitch: localCam.pitch,
      zoom: localCam.zoom,
      projMode: 1,
      themeT,
    });

    state.reader.readText(sc.pipe_entry).then(async (txt) => {
      pipeText = txt;
      await renderPipe3DAssembly(cvs, pipeText, renderOpts());
    }).catch(() => {});

    const findHotspot = (pid) => segHotspots.find((h) => h.partId === pid) || null;
    const toCanvasPx = (e) => {
      const rect = cvs.getBoundingClientRect();
      return [
        Math.floor(((e.clientX - rect.left) / Math.max(1, rect.width)) * cvs.width),
        Math.floor(((e.clientY - rect.top) / Math.max(1, rect.height)) * cvs.height),
      ];
    };

    let pickPending = false;
    cvs.addEventListener("pointermove", async (e) => {
      if (!pipeText || pickPending) return;
      pickPending = true;
      try {
        const [px, py] = toCanvasPx(e);
        const { partId } = await pickPipePartAtPx(cvs, pipeText, px, py, renderOpts());
        if (partId < 0) {
          tip.classList.add("panel-hidden");
        } else {
          const hs = findHotspot(partId);
          tip.textContent = hs
            ? `${storyCtx.words(hs.label)}${hs.choiceId ? (hs.open ? " — Click để chọn / Click to branch" : " 🔒") : ""}`
            : `part(${partId})`;
          tip.classList.remove("panel-hidden");
        }
      } finally {
        pickPending = false;
      }
    });
    cvs.addEventListener("pointerleave", () => tip.classList.add("panel-hidden"));
    cvs.addEventListener("click", async (e) => {
      if (!pipeText) return;
      const [px, py] = toCanvasPx(e);
      const { partId } = await pickPipePartAtPx(cvs, pipeText, px, py, renderOpts());
      if (partId < 0) return;
      const hs = findHotspot(partId);
      if (!hs) {
        loreBox.textContent = `Đã chọn vật thể part(${partId})`;
        loreBox.classList.remove("panel-hidden");
        return;
      }
      if (hs.choiceId && hs.open && hs.choice && storyCtx?.onChoose) {
        storyCtx.onChoose(hs.choice);
        return;
      }
      if (hs.choiceId && !hs.open && storyCtx?.formatUnmet) {
        loreBox.textContent = `${storyCtx.words(hs.label)} — ${storyCtx.say("Chưa mở. Cần", "Locked. Needs")}: ${storyCtx.formatUnmet(hs.unmet)}`;
        loreBox.classList.remove("panel-hidden");
        return;
      }
      if (hs.lore) {
        loreBox.textContent = `${storyCtx.words(hs.label)}: ${storyCtx.words(hs.lore)}`;
        loreBox.classList.remove("panel-hidden");
      }
    });
  } else if (state.viewMode === "compare" && sc.render3d_entry) {
    const wrap = document.createElement("div");
    wrap.className = "compare-wrap";
    const img2d = document.createElement("img");
    img2d.alt = sc.title_vi;
    const img3d = document.createElement("img");
    img3d.className = "compare-top";
    img3d.alt = `${sc.title_vi} 3D`;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = "50";
    slider.className = "compare-slider";
    slider.setAttribute("aria-label", "Trượt so sánh 3D và 2D");
    slider.addEventListener("input", () => {
      img3d.style.clipPath = `inset(0 ${100 - Number(slider.value)}% 0 0)`;
    });
    wrap.append(img2d, img3d, slider);
    card.appendChild(wrap);
    getEntryObjectUrl(sc.asset_entry).then((u) => { img2d.src = u; });
    getEntryObjectUrl(sc.render3d_entry).then((u) => { img3d.src = u; });
  } else {
    const wrap = document.createElement("div");
    wrap.className = "scene-canvas-wrap";
    const cvs = document.createElement("canvas");
    cvs.width = 960;
    cvs.height = 720;
    cvs.setAttribute("role", "img");
    cvs.setAttribute("aria-label", spokenScene(sc));
    wrap.appendChild(cvs);
    card.appendChild(wrap);

    getEntryImage(sc.asset_entry)
      .then((img) => drawLetteredPanel(cvs, img, sc, state.langMode, state.styleMode))
      .catch(() => drawLetteredPanel(cvs, null, sc, state.langMode, state.styleMode));
  }

  const meta = document.createElement("div");
  meta.className = "scene-meta";
  const mLeft = document.createElement("span");
  mLeft.textContent = sc.setting || sc.title_en || "";
  const mRight = document.createElement("span");
  mRight.className = "mono";
  mRight.textContent = sc.pipe_entry ? sc.pipe_entry : "";
  meta.append(mLeft, mRight);
  card.appendChild(meta);

  return card;
}

// ---------------- Catalog ----------------
async function loadCatalog() {
  try {
    const res = await fetch("stories/catalog.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cat = await res.json();
    state.catalog = cat;
    const sel = $("story-select");
    sel.textContent = "";
    for (const s of cat.stories || []) {
      const opt = document.createElement("option");
      opt.value = s.file;
      opt.textContent = `${s.title_vi} (${s.chapters} ch · ${s.scenes} cảnh · ${formatBytes(s.sizeBytes)})`;
      sel.appendChild(opt);
    }

    // URL query param override: ?bundle=https://... or ?story=<id>
    const params = new URLSearchParams(location.search);
    const directUrl = params.get("bundle");
    const storyId = params.get("story");
    if (directUrl) {
      await openLatest(() => RulbRemoteReader.open(directUrl));
      return;
    }
    const target =
      (cat.stories || []).find((s) => s.id === storyId) || (cat.stories || [])[0];
    if (target) {
      sel.value = target.file;
      await openLatest(() => RulbRemoteReader.open(target.file));
    }
  } catch (err) {
    setPill("rulb", "err", "Catalog lỗi");
    showToast(`Không tải được catalog: ${err.message}`, true);
  }
}

/** Keeps the chosen story in the address, so a reload or a shared link opens it again. */
function showStoryInAddress(file) {
  const story = state.catalog?.stories?.find((s) => s.file === file);
  if (!story) return;
  const url = new URL(location.href);
  url.searchParams.delete("bundle");
  url.searchParams.set("story", story.id);
  history.replaceState(history.state, "", url);
}

// ---------------- Inspector ----------------
function renderInspector() {
  const tbody = $("inspect-tbody");
  tbody.textContent = "";
  if (!state.reader) return;
  const entries = state.reader.listEntries();
  $("inspect-summary").textContent =
    `Bundle: ${state.reader.sourceLabel} · ${entries.length} entries · ${formatBytes(state.reader.totalBytes)} · index_sha256: ${state.reader.indexShaHex}`;

  for (const e of entries) {
    const tr = document.createElement("tr");
    const tdName = document.createElement("td");
    tdName.className = "mono";
    tdName.textContent = e.name;
    const tdKind = document.createElement("td");
    tdKind.textContent = kindLabel(e.kind);
    const tdOff = document.createElement("td");
    tdOff.className = "mono";
    tdOff.textContent = String(e.offset);
    const tdLen = document.createElement("td");
    tdLen.className = "mono";
    tdLen.textContent = formatBytes(e.len);
    const tdSha = document.createElement("td");
    tdSha.className = "mono";
    tdSha.textContent = e.shaHex.slice(0, 16) + "…";
    tdSha.title = e.shaHex;
    tr.append(tdName, tdKind, tdOff, tdLen, tdSha);
    tbody.appendChild(tr);
  }
}

// ---------------- Editor (WASM 3D + FX + Letterer + Export .rulb) ----------------
let renderTimer = null;
let idleFinalTimer = null;
function scheduleEditorRender(interacting = false) {
  clearTimeout(renderTimer);
  clearTimeout(idleFinalTimer);
  if (interacting && state.fastLodEnabled && state.assembly.projMode === 1) {
    runEditor3DRender(true);
    idleFinalTimer = setTimeout(() => runEditor3DRender(false), 320);
    return;
  }
  renderTimer = setTimeout(() => runEditor3DRender(false), 40);
}

function activeEditorParts() {
  return state.editorPreset === "diorama" ? DIORAMA_PART_HOTSPOTS : ASSEMBLY_PART_LABELS;
}

function showEditorHotspotCard(partId) {
  const card = $("ed-hotspot-card");
  if (!card) return;
  state.selectedPartId = partId;
  if (partId < 0) {
    card.classList.add("panel-hidden");
    return;
  }
  const part = activeEditorParts().find((p) => p.id === partId);
  const titleEl = $("ed-hotspot-title");
  const loreEl = $("ed-hotspot-lore");
  if (part) {
    titleEl.textContent = `[part(${part.id})] ${formatBiText(part.vi, part.en)}`;
    loreEl.textContent = part.loreVi || part.loreEn ? formatBiText(part.loreVi, part.loreEn) : "";
  } else {
    titleEl.textContent = partId === 10 ? "[part(10)] Khung phòng / Room Shell" : `[part(${partId})] Vật thể / Prop #${partId}`;
    loreEl.textContent = "";
  }
  card.classList.remove("panel-hidden");
  renderAssemblyPartsChips();
}

function renderAssemblyPartsChips() {
  const host = $("ed-parts-list");
  if (!host) return;
  const parts = activeEditorParts();
  host.textContent = "";
  for (const part of parts) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.partId = String(part.id);
    btn.style.padding = "3px 8px";
    btn.style.fontSize = "0.75rem";
    btn.title = state.editorPreset === "diorama"
      ? "Click: xem thông tin · Double-click: ẩn/hiện vật thể"
      : "Click: bật/tắt · Double-click: cô lập (isolate)";
    btn.textContent = `#${part.id} ${formatBiText(part.vi, part.en)}`;
    const visible = (state.assembly.partMask & (1 << part.id)) !== 0;
    const selected = state.selectedPartId === part.id;
    btn.className = selected ? "btn teal" : visible ? "btn primary" : "btn";
    btn.setAttribute("aria-pressed", String(state.editorPreset === "diorama" ? selected : visible));
    btn.addEventListener("click", () => {
      if (state.editorPreset === "diorama") {
        showEditorHotspotCard(part.id);
      } else {
        state.assembly.partMask ^= 1 << part.id;
        renderAssemblyPartsChips();
        scheduleEditorRender();
      }
    });
    btn.addEventListener("dblclick", () => {
      if (state.editorPreset === "diorama") {
        state.assembly.partMask ^= 1 << part.id;
      } else {
        state.assembly.partMask = 1 << part.id;
      }
      renderAssemblyPartsChips();
      scheduleEditorRender();
    });
    host.appendChild(btn);
  }
}

function syncAssemblyControls() {
  const a = state.assembly;
  const pct = Math.round(a.explodeT * 100);
  if ($("ed-iso-mode")) $("ed-iso-mode").checked = a.projMode === 1;
  if ($("ed-explode")) $("ed-explode").value = String(pct);
  if ($("ed-explode-val")) $("ed-explode-val").textContent = `${pct}%`;
  if ($("ed-cut-axis")) $("ed-cut-axis").value = String(a.cutAxis);
  if ($("ed-cut-offset")) $("ed-cut-offset").value = String(Math.round(a.cutOffset * 10));
  if ($("ed-cut-val")) $("ed-cut-val").textContent = a.cutOffset.toFixed(1);
  if ($("ed-flow-power")) $("ed-flow-power").checked = (a.flowMask & 1) !== 0;
  if ($("ed-flow-data")) $("ed-flow-data").checked = (a.flowMask & 2) !== 0;
  if ($("ed-flow-cool")) $("ed-flow-cool").checked = (a.flowMask & 4) !== 0;
  if ($("ed-theme-mode")) $("ed-theme-mode").value = moodKeyFromT(a.themeT);
  renderAssemblyPartsChips();
}

async function runEditor3DRender(isInteracting = false) {
  try {
    const canvas = $("ed-canvas-3d");
    const pipe = $("ed-pipe").value;
    const fx = Number($("ed-fx").value || 0);
    const a = state.assembly;
    if (state.fastLodEnabled && a.projMode === 1) {
      if (!state.dollhouseGl) state.dollhouseGl = createDollhouseRenderer(canvas);
      const plan = await tilelodPlanFrameWasm({
        width: canvas.width,
        height: canvas.height,
        tileSize: 32,
        dirtyRects: [{ x: 0, y: 0, w: canvas.width, h: canvas.height }],
        hotPx: Math.floor(canvas.width / 2),
        hotPy: Math.floor(canvas.height / 2),
        isInteracting,
        budgetUs: 16667,
        draftTileUs: 20,
        finalTileUs: 500,
      });
      if (plan.ok && (plan.tier === 0 || isInteracting || fx === 0)) {
        const draft = state.dollhouseGl.renderDraft(pipe, {
          yaw: state.orbit.yaw,
          pitch: state.orbit.pitch,
          zoom: state.orbit.zoom,
          explodeT: a.explodeT,
          cutAxis: a.cutAxis,
          cutOffset: a.cutOffset,
          partMask: a.partMask,
          themeT: a.themeT,
          selectedPartId: state.selectedPartId,
        });
        $("ed-3d-stats").textContent = `${draft.primCount} prims · ${draft.elapsedMs} ms · Tier-${plan.tier} ${draft.backend} (60fps Tile-LOD)`;
        if (state.editorUse3D) renderEditorPreview();
        updateEditorScore();
        return;
      }
    }
    const res = await renderPipe3DAssembly(canvas, pipe, {
      yaw: state.orbit.yaw,
      pitch: state.orbit.pitch,
      zoom: state.orbit.zoom,
      projMode: a.projMode,
      fxStyle: fx,
      explodeT: a.explodeT,
      cutAxis: a.cutAxis,
      cutOffset: a.cutOffset,
      partMask: a.partMask,
      flowMask: a.flowMask,
      virtualT: a.virtualT,
      themeT: a.themeT,
    });
    const modeTag = a.projMode === 1 ? "Tier-1 Iso SDF" : "Persp";
    $("ed-3d-stats").textContent = `${res.primCount} prims · ${res.elapsedMs} ms · ${modeTag} (comic_render.wasm)`;
    if (state.editorUse3D) {
      renderEditorPreview();
    }
    updateEditorScore();
  } catch (err) {
    $("ed-3d-stats").textContent = `WASM lỗi: ${err.message}`;
  }
}

async function applyDioramaStateMachineClick(partId) {
  if (!state.fastLodEnabled || partId < 0) return;
  const tick = await smEvalTickWasm(state.smPolicyBytes, state.smState, [partId, 1, 6500], 8);
  if (!tick.ok) return;
  state.smState = tick.state;
  const actName = SM_ACTION_NAMES[tick.actionKind] || "none";
  if (tick.actionKind === 1) {
    const moodNames = ["day", "sunset", "night"];
    const m = moodNames[tick.actionArg] || "sunset";
    state.assembly.themeT = DIORAMA_MOODS[m];
    syncAssemblyControls();
    scheduleEditorRender(true);
  } else if (tick.actionKind === 3) {
    state.assembly.cutAxis = state.assembly.cutAxis === 0 ? (tick.actionArg % 4 || 1) : 0;
    syncAssemblyControls();
    scheduleEditorRender(true);
  } else if (tick.actionKind === 4) {
    state.smBeat += Math.max(1, tick.actionArg);
  }
  const hud = $("ed-sm-hud");
  if (hud) {
    hud.textContent = `SM State #${state.smState} · steps=${tick.steps} · action=${actName}(${tick.actionArg}) · beat=${state.smBeat} · ${tick.elapsedMs} ms (${state.smPolicyBytes.length} B policy)`;
  }
}

function readEditorScene() {
  return {
    id: 1,
    title_vi: $("ed-title-vi").value,
    title_en: $("ed-title-en").value,
    narrator_vi: $("ed-nar-vi").value,
    narrator_en: $("ed-nar-en").value,
    dialogue: [
      {
        speaker_vi: $("ed-spk-vi").value,
        speaker_en: $("ed-spk-vi").value,
        line_vi: $("ed-dlg-vi").value,
        line_en: $("ed-dlg-en").value,
      },
    ],
    sfx_vi: $("ed-sfx").value,
    sfx_en: $("ed-sfx").value,
    pipe_code: $("ed-pipe").value,
  };
}

function renderEditorPreview() {
  const scene = readEditorScene();
  const bg = state.editorUse3D ? $("ed-canvas-3d") : state.editorImageEl;
  drawLetteredPanel($("ed-canvas-preview"), bg, scene, $("ed-preview-lang").value, $("ed-preview-style").value);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function exportActiveChapterHtml(exportStyleMode) {
  if (!state.manifest) return showToast("Chưa mở bộ truyện nào.", true);
  const ch = (state.manifest.chapters || []).find((c) => c.number === state.activeChapter);
  if (!ch) return;
  const label = exportStyleMode === "comic_dialogue" ? "Truyện tranh (Chỉ đối thoại)" : "Sách tranh (Người kể chuyện)";
  showToast(`Đang xuất ${label} Chương ${ch.number}…`);
  const off = document.createElement("canvas");
  off.width = 960;
  off.height = 720;
  const figs = [];
  for (const sc of ch.scenes || []) {
    let img = null;
    try { img = await getEntryImage(sc.asset_entry); } catch {}
    drawLetteredPanel(off, img, sc, state.langMode, exportStyleMode);
    const dataUrl = off.toDataURL("image/jpeg", 0.88);
    figs.push(`<figure class="panel"><img src="${dataUrl}" alt="${escapeHtml(sc.title_vi || `Cảnh ${sc.id}`)}"></figure>`);
  }
  const title = `${ch.title_vi || state.manifest.title_vi} — ${label}`;
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0f1115;color:#f3efe6;font-family:-apple-system,system-ui,sans-serif;padding:24px 14px}main{max-width:960px;margin:0 auto}h1{font-size:1.35rem;color:#f6ce6e;margin-bottom:4px}.sub{font-size:.86rem;color:#b8c2d1;margin-bottom:18px}.panel{margin-bottom:14px;border-radius:10px;overflow:hidden;border:2px solid #2b2f38;background:#000}.panel img{width:100%;height:auto;display:block}</style></head><body><main><h1>${escapeHtml(ch.title_vi || state.manifest.title_vi)}</h1><div class="sub">${escapeHtml(label)} · ${escapeHtml(state.langMode.toUpperCase())} · ${(ch.scenes || []).length} cảnh</div>${figs.join("\n")}</main></body></html>`;
  const slug = `${state.manifest.id || "story"}-ch${ch.number}-${exportStyleMode === "comic_dialogue" ? "comic-dialogue" : "picture-book"}.html`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = slug;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`Đã tải xuống ${slug}`);
}

async function updateEditorScore() {
  try {
    const score = await score36QuickWasm(readEditorScene());
    const grade = score >= 9500 ? "S" : score >= 9000 ? "A+" : score >= 8200 ? "A" : "B";
    $("ed-score-pill").textContent = `WASM 36-Axis: ${score} bps (${grade})`;
  } catch {}
}

async function loadSceneIntoEditor(chNum, scId) {
  if (!state.manifest) return;
  const ch = state.manifest.chapters.find((c) => c.number === chNum);
  const sc = ch?.scenes.find((s) => s.id === scId);
  if (!sc) return;
  $("ed-story-vi").value = state.manifest.title_vi;
  $("ed-story-en").value = state.manifest.title_en;
  $("ed-title-vi").value = sc.title_vi;
  $("ed-title-en").value = sc.title_en;
  $("ed-nar-vi").value = sc.narrator_vi || "";
  $("ed-nar-en").value = sc.narrator_en || "";
  $("ed-sfx").value = sc.sfx_vi || "";
  if (sc.dialogue?.[0]) {
    $("ed-spk-vi").value = sc.dialogue[0].speaker_vi || "";
    $("ed-dlg-vi").value = sc.dialogue[0].line_vi || "";
    $("ed-dlg-en").value = sc.dialogue[0].line_en || "";
  }
  if (sc.pipe_entry) {
    try {
      $("ed-pipe").value = await state.reader.readText(sc.pipe_entry);
    } catch {}
  }
  try {
    state.editorImageEl = await getEntryImage(sc.asset_entry);
    state.editorUse3D = false;
  } catch {
    state.editorUse3D = true;
  }
  await runEditor3DRender();
  renderEditorPreview();
}

async function buildEditorBundleBytes() {
  const sc = readEditorScene();
  const slug =
    $("ed-story-en").value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "aikit-draft";

  // Capture JPEG bytes from preview canvas
  const previewBlob = await new Promise((resolve) =>
    $("ed-canvas-preview").toBlob(resolve, "image/jpeg", 0.85)
  );
  const panelBytes = new Uint8Array(await previewBlob.arrayBuffer());
  const quickScore = await score36QuickWasm(sc);

  const enc = new TextEncoder();
  const manifest = {
    schema: "aikit.rulb.story/v1",
    id: slug,
    title_vi: $("ed-story-vi").value,
    title_en: $("ed-story-en").value,
    subtitle_vi: sc.title_vi,
    subtitle_en: sc.title_en,
    brand_hex: "#B45309",
    author: "AIKit Public WASM Editor",
    chapters: [
      {
        number: 1,
        title_vi: $("ed-story-vi").value,
        title_en: $("ed-story-en").value,
        cover_entry: "assets/ch01/panel_01.jpg",
        avg_score_before_bps: quickScore,
        avg_score_after_bps: quickScore,
        grade_s_count: quickScore >= 9500 ? 1 : 0,
        format_count: 1,
        bob3d_retries: 0,
        scenes: [
          {
            id: 1,
            title_vi: sc.title_vi,
            title_en: sc.title_en,
            narrator_vi: sc.narrator_vi,
            narrator_en: sc.narrator_en,
            dialogue: sc.dialogue,
            sfx_vi: sc.sfx_vi,
            sfx_en: sc.sfx_en,
            asset_entry: "assets/ch01/panel_01.jpg",
            pipe_entry: "scenes_3d/ch01/scene_01.pipe",
          },
        ],
      },
    ],
  };

  const makeF64 = (arr) => new Uint8Array(new Float64Array(arr).buffer);
  const built = await RulbWriter.build([
    { name: "manifest.json", kind: KIND.Manifest, data: enc.encode(JSON.stringify(manifest, null, 2)) },
    { name: "assets/ch01/panel_01.jpg", kind: KIND.Other, data: panelBytes },
    { name: "scenes_3d/ch01/scene_01.pipe", kind: KIND.Other, data: enc.encode(sc.pipe_code) },
    { name: "tables/chapters_id.col", kind: KIND.ColumnData, data: makeF64([1]) },
    { name: "tables/chapters_avg_bps.col", kind: KIND.ColumnData, data: makeF64([quickScore]) },
    { name: "tables/chapters_scene_count.col", kind: KIND.ColumnData, data: makeF64([1]) },
    { name: "tables/scores_chapter.col", kind: KIND.ColumnData, data: makeF64([1]) },
    { name: "tables/scores_format_id.col", kind: KIND.ColumnData, data: makeF64([1]) },
    { name: "tables/scores_before_bps.col", kind: KIND.ColumnData, data: makeF64([quickScore]) },
    { name: "tables/scores_after_bps.col", kind: KIND.ColumnData, data: makeF64([quickScore]) },
  ]);
  return { slug, ...built };
}

// ---------------- Studio Sync ----------------
function logSync(msg) {
  const el = $("sync-status-log");
  const stamp = new Date().toLocaleTimeString();
  el.textContent = `[${stamp}] ${msg}\n` + el.textContent;
}

async function probeStudio() {
  state.studio.setBaseUrl($("studio-url-input").value);
  const res = await state.studio.probe();
  state.studioOnline = res.online;
  if (res.online) {
    setPill("studio", "ok", "Studio :8422 Online");
    logSync(`ONLINE: ${JSON.stringify(res.data)}`);
    await refreshStudioStories();
  } else {
    setPill("studio", "warn", "Studio Offline (Public Mode)");
    logSync(`OFFLINE: ${res.error} — Bạn vẫn dùng bình thường chế độ Public WASM + IndexedDB.`);
  }
}

async function refreshStudioStories() {
  if (!state.studioOnline) return;
  const tbody = $("studio-stories-tbody");
  tbody.textContent = "";
  try {
    const data = await state.studio.listStories();
    const list = data.stories || [];
    if (list.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "muted";
      td.textContent = "Chưa có file .rulb nào trong sync-stories/.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const st of list) {
      const tr = document.createElement("tr");
      const tdSlug = document.createElement("td");
      tdSlug.className = "mono";
      tdSlug.textContent = st.slug;
      const tdSz = document.createElement("td");
      tdSz.textContent = formatBytes(st.sizeBytes || 0);
      const tdSha = document.createElement("td");
      tdSha.className = "mono";
      tdSha.textContent = (st.sha256 || "").slice(0, 14) + "…";
      const tdAct = document.createElement("td");
      tdAct.className = "row";

      const btnPull = document.createElement("button");
      btnPull.className = "btn primary";
      btnPull.style.padding = "4px 9px";
      btnPull.textContent = "Kéo về Reader";
      btnPull.addEventListener("click", async () => {
        try {
          await openLatest(() => RulbRemoteReader.open(state.studio.bundleUrl(st.slug)));
          switchTab("reader");
          logSync(`Pulled ${st.slug} via HTTP Range from Studio`);
        } catch (err) {
          showToast(`Lỗi kéo ${st.slug}: ${err.message}`, true);
        }
      });

      const btnPub = document.createElement("button");
      btnPub.className = "btn";
      btnPub.style.padding = "4px 9px";
      btnPub.textContent = "Stage Public";
      btnPub.addEventListener("click", async () => {
        try {
          const r = await state.studio.publishPrep(st.slug);
          logSync(`STAGED FOR PUBLIC PAGES: ${JSON.stringify(r)}`);
          showToast(`Đã chuẩn bị ${st.slug}.rulb cho GitHub Pages!`);
        } catch (err) {
          showToast(`Lỗi stage: ${err.message}`, true);
        }
      });

      tdAct.append(btnPull, btnPub);
      tr.append(tdSlug, tdSz, tdSha, tdAct);
      tbody.appendChild(tr);
    }
  } catch (err) {
    logSync(`List stories error: ${err.message}`);
  }
}

// ---------------- Wire Events ----------------
function bindEvents() {
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  }

  $("story-select").addEventListener("change", async (e) => {
    const file = e.target.value;
    if (!file) return;
    try {
      if (await openLatest(() => RulbRemoteReader.open(file))) showStoryInAddress(file);
    } catch (err) {
      showToast(`Lỗi mở story: ${err.message}`, true);
    }
  });

  $("search-input").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderScenes();
  });
  $("lang-mode").addEventListener("change", (e) => {
    state.langMode = e.target.value;
    renderScenes();
  });
  $("story-style").addEventListener("change", (e) => {
    state.styleMode = e.target.value;
    renderScenes();
  });
  $("btn-export-comic-html").addEventListener("click", () => exportActiveChapterHtml("comic_dialogue"));
  $("btn-export-picbook-html").addEventListener("click", () => exportActiveChapterHtml("picture_book"));
  $("view-mode").addEventListener("change", (e) => {
    state.viewMode = e.target.value;
    syncDioramaAddress();
    renderScenes();
  });
  $("reader-diorama-mood")?.addEventListener("change", (e) => {
    state.readerMood = e.target.value;
    syncDioramaAddress();
    renderScenes();
  });

  $("story-mode").addEventListener("change", (e) => {
    state.storyMode = e.target.value;
    syncStoryControls();
    renderScenes();
  });

  $("btn-open-local").addEventListener("click", () => $("file-rulb-input").click());
  $("file-rulb-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await openLatest(async () => RulbBufferReader.open(new Uint8Array(await file.arrayBuffer()), file.name));
    } catch (err) {
      showToast(`File .rulb không hợp lệ: ${err.message}`, true);
    }
  });

  const dz = $("dropzone");
  dz.addEventListener("click", () => $("file-rulb-input").click());
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", async (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      await openLatest(async () => RulbBufferReader.open(new Uint8Array(await file.arrayBuffer()), file.name));
    } catch (err) {
      showToast(`Lỗi đọc .rulb: ${err.message}`, true);
    }
  });

  // Editor wiring
  $("ed-pipe").value = DEFAULT_PIPE;
  renderAssemblyPartsChips();
  $("btn-ed-render").addEventListener("click", runEditor3DRender);
  $("ed-fx").addEventListener("change", runEditor3DRender);
  $("ed-pipe").addEventListener("input", scheduleEditorRender);
  $("ed-explode")?.addEventListener("input", (e) => {
    const pct = Number(e.target.value || 0);
    state.assembly.explodeT = pct / 100;
    if ($("ed-explode-val")) $("ed-explode-val").textContent = `${pct}%`;
    scheduleEditorRender();
  });
  $("ed-cut-axis")?.addEventListener("change", (e) => {
    state.assembly.cutAxis = Number(e.target.value || 0);
    scheduleEditorRender();
  });
  $("ed-cut-offset")?.addEventListener("input", (e) => {
    const v = Number(e.target.value || 0) / 10;
    state.assembly.cutOffset = v;
    if ($("ed-cut-val")) $("ed-cut-val").textContent = v.toFixed(1);
    scheduleEditorRender();
  });
  const syncFlowMask = () => {
    state.assembly.flowMask =
      ($("ed-flow-power")?.checked ? 1 : 0) |
      ($("ed-flow-data")?.checked ? 2 : 0) |
      ($("ed-flow-cool")?.checked ? 4 : 0);
    scheduleEditorRender();
  };
  $("ed-flow-power")?.addEventListener("change", syncFlowMask);
  $("ed-flow-data")?.addEventListener("change", syncFlowMask);
  $("ed-flow-cool")?.addEventListener("change", syncFlowMask);
  $("ed-iso-mode")?.addEventListener("change", (e) => {
    state.assembly.projMode = e.target.checked ? 1 : 0;
    if (state.assembly.projMode === 1) {
      state.orbit.yaw = ISO_DEFAULT_CAMERA.yaw;
      state.orbit.pitch = ISO_DEFAULT_CAMERA.pitch;
      state.orbit.zoom = ISO_DEFAULT_CAMERA.zoom;
    }
    syncDioramaAddress();
    scheduleEditorRender(true);
  });
  $("ed-fast-lod")?.addEventListener("change", (e) => {
    state.fastLodEnabled = e.target.checked;
    scheduleEditorRender(false);
  });
  $("ed-theme-mode")?.addEventListener("change", (e) => {
    const m = e.target.value;
    state.assembly.themeT = DIORAMA_MOODS[m] ?? -1.0;
    syncDioramaAddress();
    scheduleEditorRender();
  });
  $("btn-ed-load-diorama")?.addEventListener("click", () => {
    if ($("ed-pipe")) $("ed-pipe").value = DEFAULT_DIORAMA_PIPE;
    state.editorPreset = "diorama";
    state.orbit.yaw = ISO_DEFAULT_CAMERA.yaw;
    state.orbit.pitch = ISO_DEFAULT_CAMERA.pitch;
    state.orbit.zoom = ISO_DEFAULT_CAMERA.zoom;
    state.assembly = { projMode: 1, explodeT: 0.0, cutAxis: 0, cutOffset: 0.0, partMask: -1, flowMask: 0, virtualT: 0.25, themeT: DIORAMA_MOODS.sunset };
    showEditorHotspotCard(-1);
    syncAssemblyControls();
    syncDioramaAddress();
    runEditor3DRender();
    showToast("Đã nạp Phòng Giả Kim Isometric (10 đồ vật bấm chọn · Sunset Mood)");
  });
  $("btn-ed-load-assembly")?.addEventListener("click", () => {
    if ($("ed-pipe")) $("ed-pipe").value = DEFAULT_ASSEMBLY_PIPE;
    state.editorPreset = "assembly";
    state.assembly = { projMode: 0, explodeT: 0.65, cutAxis: 0, cutOffset: 0.0, partMask: -1, flowMask: 7, virtualT: 0.3, themeT: -1.0 };
    showEditorHotspotCard(-1);
    syncAssemblyControls();
    syncDioramaAddress();
    runEditor3DRender();
    showToast("Đã nạp mẫu PC Exploded (6 bộ phận + 3 luồng Power/Data/Cooling)");
  });
  $("btn-ed-reset-assembly")?.addEventListener("click", () => {
    state.assembly = { projMode: 0, explodeT: 0.0, cutAxis: 0, cutOffset: 0.0, partMask: -1, flowMask: 0, virtualT: 0.25, themeT: -1.0 };
    showEditorHotspotCard(-1);
    syncAssemblyControls();
    syncDioramaAddress();
    runEditor3DRender();
  });
  $("ed-preview-lang").addEventListener("change", renderEditorPreview);
  $("ed-preview-style").addEventListener("change", renderEditorPreview);
  $("btn-ed-use-3d").addEventListener("click", () => {
    state.editorUse3D = true;
    renderEditorPreview();
  });

  for (const id of ["ed-title-vi", "ed-title-en", "ed-nar-vi", "ed-nar-en", "ed-spk-vi", "ed-dlg-vi", "ed-dlg-en", "ed-sfx"]) {
    $(id).addEventListener("input", () => {
      renderEditorPreview();
      updateEditorScore();
    });
  }

  $("btn-ed-load").addEventListener("click", async () => {
    const val = $("ed-load-scene").value;
    if (!val) return;
    const [ch, sc] = val.split(":").map(Number);
    await loadSceneIntoEditor(ch, sc);
    showToast(`Đã nạp Ch.${ch} Cảnh ${sc} vào Editor`);
  });

  $("ed-img-upload").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      state.editorImageEl = img;
      state.editorUse3D = false;
      renderEditorPreview();
    };
    img.src = url;
  });

  // Orbit drag, wheel zoom, hover tooltip, click pick & keyboard accessibility on 3D WASM canvas
  const c3d = $("ed-canvas-3d");
  const tip3d = $("ed-3d-tooltip");
  let hoverPickBusy = false;
  const edCanvasPx = (e) => {
    const rect = c3d.getBoundingClientRect();
    return [
      Math.floor(((e.clientX - rect.left) / Math.max(1, rect.width)) * c3d.width),
      Math.floor(((e.clientY - rect.top) / Math.max(1, rect.height)) * c3d.height),
    ];
  };
  const edPickOpts = () => ({
    yaw: state.orbit.yaw,
    pitch: state.orbit.pitch,
    zoom: state.orbit.zoom,
    projMode: state.assembly.projMode,
    explodeT: state.assembly.explodeT,
    cutAxis: state.assembly.cutAxis,
    cutOffset: state.assembly.cutOffset,
    partMask: state.assembly.partMask,
  });
  c3d.addEventListener("pointerdown", (e) => {
    state.orbit.dragging = true;
    state.orbit.moved = false;
    state.orbit.lastX = e.clientX;
    state.orbit.lastY = e.clientY;
    c3d.setPointerCapture(e.pointerId);
  });
  c3d.addEventListener("pointermove", async (e) => {
    if (state.orbit.dragging) {
      const dx = e.clientX - state.orbit.lastX;
      const dy = e.clientY - state.orbit.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 3) state.orbit.moved = true;
      state.orbit.lastX = e.clientX;
      state.orbit.lastY = e.clientY;
      state.orbit.yaw -= dx * 0.014;
      state.orbit.pitch = Math.max(-0.5, Math.min(1.25, state.orbit.pitch + dy * 0.012));
      scheduleEditorRender(true);
      return;
    }
    if (hoverPickBusy || !tip3d) return;
    hoverPickBusy = true;
    try {
      const [px, py] = edCanvasPx(e);
      const { partId, elapsedMs } = await pickPipePartAtPx(c3d, $("ed-pipe").value, px, py, edPickOpts());
      if (partId < 0) {
        tip3d.classList.add("panel-hidden");
      } else {
        const part = activeEditorParts().find((p) => p.id === partId);
        tip3d.textContent = part
          ? `part(${partId}) · ${formatBiText(part.vi, part.en)} (${elapsedMs} ms)`
          : partId === 10
          ? `part(10) · Khung phòng / Room Shell (${elapsedMs} ms)`
          : `part(${partId}) (${elapsedMs} ms)`;
        tip3d.classList.remove("panel-hidden");
      }
    } catch {
      tip3d.classList.add("panel-hidden");
    } finally {
      hoverPickBusy = false;
    }
  });
  c3d.addEventListener("pointerleave", () => tip3d?.classList.add("panel-hidden"));
  c3d.addEventListener("pointerup", async (e) => {
    const wasDrag = state.orbit.moved;
    state.orbit.dragging = false;
    state.orbit.moved = false;
    if (wasDrag) return;
    try {
      const [px, py] = edCanvasPx(e);
      const { partId } = await pickPipePartAtPx(c3d, $("ed-pipe").value, px, py, edPickOpts());
      showEditorHotspotCard(partId);
      await applyDioramaStateMachineClick(partId);
    } catch {}
  });
  c3d.addEventListener("pointercancel", () => { state.orbit.dragging = false; state.orbit.moved = false; });
  c3d.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { state.orbit.yaw -= 0.12; scheduleEditorRender(); e.preventDefault(); }
    else if (e.key === "ArrowRight") { state.orbit.yaw += 0.12; scheduleEditorRender(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { state.orbit.pitch = Math.min(1.25, state.orbit.pitch + 0.08); scheduleEditorRender(); e.preventDefault(); }
    else if (e.key === "ArrowDown") { state.orbit.pitch = Math.max(-0.5, state.orbit.pitch - 0.08); scheduleEditorRender(); e.preventDefault(); }
    else if (e.key === "Enter" || e.key === " ") {
      const parts = activeEditorParts();
      const idx = parts.findIndex((p) => p.id === state.selectedPartId);
      const next = parts[(idx + 1) % parts.length];
      if (next) showEditorHotspotCard(next.id);
      e.preventDefault();
    }
  });
  c3d.addEventListener("wheel", (e) => {
    e.preventDefault();
    state.orbit.zoom = Math.max(0.5, Math.min(2.4, state.orbit.zoom * (e.deltaY < 0 ? 1.08 : 0.92)));
    scheduleEditorRender();
  }, { passive: false });

  $("btn-ed-save-draft").addEventListener("click", async () => {
    await saveDraft("latest-editor-draft", readEditorScene());
    showToast("Đã lưu bản nháp vào IndexedDB (offline-safe)");
  });

  $("btn-ed-export-rulb").addEventListener("click", async () => {
    try {
      const { slug, bytes, sha256Hex, entryCount } = await buildEditorBundleBytes();
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slug}.rulb`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Đã xuất ${slug}.rulb (${entryCount} entries · ${formatBytes(bytes.length)} · ${sha256Hex.slice(0, 10)}…)`);
    } catch (err) {
      showToast(`Lỗi export .rulb: ${err.message}`, true);
    }
  });

  // Sync wiring
  $("btn-studio-probe").addEventListener("click", probeStudio);
  $("btn-studio-refresh").addEventListener("click", refreshStudioStories);
  $("btn-push-editor").addEventListener("click", async () => {
    if (!state.studioOnline) {
      showToast("Studio chưa online — kiểm tra lại http://127.0.0.1:8422", true);
      return;
    }
    try {
      const { slug, bytes } = await buildEditorBundleBytes();
      const res = await state.studio.importRulb(slug, bytes);
      logSync(`PUSHED TO STUDIO: ${JSON.stringify(res)}`);
      showToast(`Đã đẩy ${slug}.rulb lên Private Studio!`);
      await refreshStudioStories();
    } catch (err) {
      showToast(`Lỗi đẩy lên Studio: ${err.message}`, true);
    }
  });

  $("btn-open-pr-guide").addEventListener("click", () => $("dlg-pr-guide").showModal());
  $("btn-close-pr-guide").addEventListener("click", () => $("dlg-pr-guide").close());

  $("btn-verify-all").addEventListener("click", async () => {
    if (!state.reader) return;
    try {
      const res = await state.reader.verifyAll();
      showToast(`PASS: ${res.ok}/${res.total} entries khớp SHA-256 100%!`);
    } catch (err) {
      showToast(`TAMPER DETECTED: ${err.message}`, true);
    }
  });
}

// ---------------- Boot ----------------
async function boot() {
  bindEvents();

  // Deterministic URL query state sync (?diorama=1&mood=day|sunset|night)
  const bootParams = new URLSearchParams(location.search);
  const moodParam = bootParams.get("mood");
  if (moodParam && Object.hasOwn(DIORAMA_MOODS, moodParam)) {
    state.readerMood = moodParam;
    state.assembly.themeT = DIORAMA_MOODS[moodParam];
    if ($("reader-diorama-mood")) $("reader-diorama-mood").value = moodParam;
  }
  if (bootParams.get("diorama") === "1") {
    state.viewMode = "diorama";
    if ($("view-mode")) $("view-mode").value = "diorama";
    state.assembly.projMode = 1;
    state.orbit.yaw = ISO_DEFAULT_CAMERA.yaw;
    state.orbit.pitch = ISO_DEFAULT_CAMERA.pitch;
  }
  syncAssemblyControls();

  // Restore saved draft if present
  const draft = await loadDraft("latest-editor-draft");
  if (draft) {
    $("ed-title-vi").value = draft.title_vi || $("ed-title-vi").value;
    $("ed-title-en").value = draft.title_en || $("ed-title-en").value;
    $("ed-nar-vi").value = draft.narrator_vi || $("ed-nar-vi").value;
    $("ed-nar-en").value = draft.narrator_en || $("ed-nar-en").value;
    if (draft.pipe_code) $("ed-pipe").value = draft.pipe_code;
  }

  // Parallel warm-up: catalog + WASM engines + Studio probe
  Promise.allSettled([ensureRulWasm(), ensureComicWasm()]).then((res) => {
    const okCount = res.filter((r) => r.status === "fulfilled").length;
    setPill("wasm", okCount === 2 ? "ok" : "warn", `WASM ${okCount}/2 Ready`);
  });
  await Promise.allSettled([loadCatalog(), probeStudio()]);
}

boot();
