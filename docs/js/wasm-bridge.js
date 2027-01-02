// Bridge to BOTH WebAssembly engines:
// 1. `docs/wasm/rul_sqlite_wasm.js` + `.wasm` (Real Rul Tier-2 columnar query engine)
// 2. `docs/wasm/comic_render.wasm` (Zero-dep 3D .pipe raymarcher, comic FX & 36-axis quick scorer)
// Plus Canvas2D dynamic bilingual comic letterer (auto-measures caption height -> 0 overlap!).

let rulInitPromise = null;
let rulModule = null;
let comicWasmPromise = null;
let comicExports = null;
let skel2dPacingPromise = null;
let skel2dPacingExports = null;
let cameraRailWasmPromise = null;
let cameraRailExports = null;

export async function ensureRulWasm() {
  if (rulModule) return rulModule;
  if (!rulInitPromise) {
    rulInitPromise = (async () => {
      const mod = await import("../wasm/rul_sqlite_wasm.js");
      await mod.default(new URL("../wasm/rul_sqlite_wasm_bg.wasm", import.meta.url));
      rulModule = mod;
      return mod;
    })();
  }
  return rulInitPromise;
}

export async function ensureComicWasm() {
  if (comicExports) return comicExports;
  if (!comicWasmPromise) {
    comicWasmPromise = (async () => {
      const wasmUrl = new URL("../wasm/comic_render.wasm", import.meta.url);
      let instance;
      if (WebAssembly.instantiateStreaming) {
        try {
          const res = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
          instance = res.instance;
        } catch {
          const bytes = await (await fetch(wasmUrl)).arrayBuffer();
          instance = (await WebAssembly.instantiate(bytes, {})).instance;
        }
      } else {
        const bytes = await (await fetch(wasmUrl)).arrayBuffer();
        instance = (await WebAssembly.instantiate(bytes, {})).instance;
      }
      comicExports = instance.exports;
      return comicExports;
    })();
  }
  return comicWasmPromise;
}

/**
 * Lazy-loads the dedicated 0-import, < 32 KB `skel2d_pacing.wasm` leaf module.
 * Never loaded during initial page boot unless a caller invokes IK/sway/pacing analytics.
 */
export async function ensureSkel2dPacingWasm() {
  if (skel2dPacingExports) return skel2dPacingExports;
  if (!skel2dPacingPromise) {
    skel2dPacingPromise = (async () => {
      const wasmUrl = new URL("../wasm/skel2d_pacing.wasm", import.meta.url);
      let instance;
      if (wasmUrl.protocol === "file:" || typeof fetch !== "function") {
        const fs = await import("node:fs/promises");
        const bytes = await fs.readFile(wasmUrl);
        instance = (await WebAssembly.instantiate(bytes, {})).instance;
      } else if (WebAssembly.instantiateStreaming) {
        try {
          const res = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
          instance = res.instance;
        } catch {
          const bytes = await (await fetch(wasmUrl)).arrayBuffer();
          instance = (await WebAssembly.instantiate(bytes, {})).instance;
        }
      } else {
        const bytes = await (await fetch(wasmUrl)).arrayBuffer();
        instance = (await WebAssembly.instantiate(bytes, {})).instance;
      }
      skel2dPacingExports = instance.exports;
      return skel2dPacingExports;
    })();
  }
  return skel2dPacingPromise;
}

/**
 * Deterministic 2-bone analytical IK solver (plus optional FK/sway via direct exports).
 * Returns `{ ok, status, shoulderRad, elbowRad, endX, endY, elapsedMs }`.
 */
export async function solveSkel2dIk(l1, l2, tx, ty, bendDir = 1) {
  const ex = await ensureSkel2dPacingWasm();
  const allocFn = ex.alien_wasm_alloc;
  const freeFn = ex.alien_wasm_free;
  const outPtr = allocFn(32);
  const t0 = performance.now();
  try {
    const status = ex.skel2d_solve_ik(l1, l2, tx, ty, bendDir, outPtr);
    const elapsedMs = Number((performance.now() - t0).toFixed(4));
    if (status < 0) {
      return { ok: false, status, shoulderRad: 0, elbowRad: 0, endX: 0, endY: 0, elapsedMs };
    }
    const vals = new Float64Array(ex.memory.buffer.slice(outPtr, outPtr + 32));
    return {
      ok: true,
      status,
      shoulderRad: vals[0],
      elbowRad: vals[1],
      endX: vals[2],
      endY: vals[3],
      elapsedMs,
    };
  } finally {
    freeFn(outPtr, 32);
  }
}

/**
 * Deterministic vertical-scroll panel cadence, dwell retention bucket, cliffhanger beat scorer,
 * and optional zero-PII telemetry digest via lazy-loaded `skel2d_pacing.wasm`.
 */
export async function evalReaderPacing({
  panelH,
  gutterPx,
  viewportH,
  textDensityBps,
  isSpread = 0,
  dwellMs = 3000,
  revealBps = 0,
  tensionDeltaBps = 0,
  endGutterBps = 1200,
  hasHook = 0,
  isEpisodeEnd = 0,
  leakCount = 0,
  chapterId = 0,
  panelCount = 1,
  buckets = null,
}) {
  const ex = await ensureSkel2dPacingWasm();
  const t0 = performance.now();
  const cadenceBps = ex.pacing_score_cadence_bps(panelH, gutterPx, viewportH, textDensityBps, isSpread ? 1 : 0);
  const dwellBucket = ex.pacing_dwell_bucket(dwellMs);
  const cliffhangerBps = ex.pacing_cliffhanger_bps(
    revealBps,
    tensionDeltaBps,
    endGutterBps,
    hasHook ? 1 : 0,
    isEpisodeEnd ? 1 : 0,
    leakCount
  );
  let retentionBps = 0;
  let telemetryDigest = 0;
  if (Array.isArray(buckets) && buckets.length === 5) {
    retentionBps = ex.pacing_retention_bps(buckets[0], buckets[1], buckets[2], buckets[3], buckets[4]);
    if (cadenceBps >= 0 && cliffhangerBps >= 0) {
      telemetryDigest = ex.pacing_telemetry_digest(
        chapterId,
        panelCount,
        buckets[0],
        buckets[1],
        buckets[2],
        buckets[3],
        buckets[4],
        cadenceBps,
        cliffhangerBps
      );
    }
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(4));
  const ok = cadenceBps >= 0 && dwellBucket >= 0 && cliffhangerBps >= 0 && retentionBps >= 0 && telemetryDigest >= 0;
  return {
    ok,
    cadenceBps,
    dwellBucket,
    cliffhangerBps,
    retentionBps,
    telemetryDigest,
    elapsedMs,
  };
}

/**
 * Loads `.col` Float64Arrays from a verified RULB1 reader into `rul_sqlite_wasm.Engine`
 * and executes live Tier-2 analytics queries with microsecond/millisecond timing.
 */
export async function runRulAnalytics(reader) {
  const t0 = performance.now();
  const mod = await ensureRulWasm();
  const engine = new mod.Engine();
  try {
    const chIds = await reader.readFloat64("tables/chapters_id.col");
    const chAvg = await reader.readFloat64("tables/chapters_avg_bps.col");
    const chScenes = await reader.readFloat64("tables/chapters_scene_count.col");

    engine.create_table("chapters");
    engine.add_column("chapters", chIds);
    engine.add_column("chapters", chAvg);
    engine.add_column("chapters", chScenes);
    engine.build_pk_index("chapters", 0);

    const chCountSum = engine.count_sum("chapters", 1); // [count, sum_bps]
    const totalScenes = engine.sum("chapters", 2);

    const scCh = await reader.readFloat64("tables/scores_chapter.col");
    const scFmt = await reader.readFloat64("tables/scores_format_id.col");
    const scBefore = await reader.readFloat64("tables/scores_before_bps.col");
    const scAfter = await reader.readFloat64("tables/scores_after_bps.col");

    engine.create_table("scores");
    engine.add_column("scores", scCh);
    engine.add_column("scores", scFmt);
    engine.add_column("scores", scBefore);
    engine.add_column("scores", scAfter);

    const gradeS = engine.filter_count_sum("scores", 3, "ge", 9500, 3);
    const byChapter = engine.group_by("scores", 0, 3);

    let rlCount = 0;
    let rlAvgReward = 0;
    if (reader.entries.has("tables/rl_reward_bps.col")) {
      const rlArm = await reader.readFloat64("tables/rl_arm_id.col");
      const rlRew = await reader.readFloat64("tables/rl_reward_bps.col");
      engine.create_table("rl");
      engine.add_column("rl", rlArm);
      engine.add_column("rl", rlRew);
      const rcs = engine.count_sum("rl", 1);
      rlCount = Math.round(rcs[0]);
      rlAvgReward = rlCount > 0 ? Math.round(rcs[1] / rlCount) : 0;
    }

    const elapsedMs = performance.now() - t0;
    return {
      ok: true,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      chapterCount: Math.round(chCountSum[0]),
      totalScenes: Math.round(totalScenes),
      overallAvgBps: chCountSum[0] > 0 ? Math.round(chCountSum[1] / chCountSum[0]) : 0,
      gradeSFormats: Math.round(gradeS[0]),
      totalFormatRows: scAfter.length,
      perChapterAvg: Array.from(byChapter.keys).map((k, idx) => ({
        chapter: Math.round(k),
        count: Math.round(byChapter.counts[idx]),
        avgBps: Math.round(byChapter.sums[idx] / byChapter.counts[idx]),
      })),
      rlCount,
      rlAvgReward,
    };
  } finally {
    engine.free();
  }
}

/**
 * Renders bob-alien `.pipe` DSL directly via `comic_render.wasm` onto a <canvas>.
 */
export async function renderPipe3D(canvas, pipeCode, yaw = 0, pitch = 0, zoom = 1.0, fxStyle = 0) {
  return renderPipe3DAssembly(canvas, pipeCode, { yaw, pitch, zoom, fxStyle });
}

export const DIORAMA_MOODS = Object.freeze({
  scene: -1.0,
  day: 0.0,
  sunset: 0.5,
  night: 1.0,
});

export const ISO_DEFAULT_CAMERA = Object.freeze({
  yaw: Math.PI / 4,
  pitch: Math.atan(Math.SQRT1_2),
  zoom: 1.0,
});

/**
 * Renders bob-alien `.pipe` DSL with optional Isometric Dollhouse projection (`projMode = 1`),
 * Exploded-View (`explodeT`), CSG cutaway plane (`cutAxis`, `cutOffset`), per-part visibility
 * (`partMask`), animated flow pulses (`flowMask`, `virtualT`), and 3-mood Day/Sunset/Night
 * lighting (`themeT`: 0.0=day, 0.5=sunset, 1.0=night, <0 keeps scene default).
 */
export async function renderPipe3DAssembly(canvas, pipeCode, opts = {}) {
  const ex = await ensureComicWasm();
  const w = canvas.width;
  const h = canvas.height;
  const rgbaLen = w * h * 4;
  const dslBytes = new TextEncoder().encode(pipeCode || "");
  const allocFn = ex.alien_wasm_alloc || ex.alloc;
  const freeFn = ex.alien_wasm_free || ex.dealloc;
  const dslPtr = dslBytes.length > 0 ? allocFn(dslBytes.length) : 0;
  const outPtr = allocFn(rgbaLen);
  const {
    yaw = 0,
    pitch = 0,
    zoom = 1.0,
    projMode = 0,
    fxStyle = 0,
    explodeT = 0.0,
    cutAxis = 0,
    cutOffset = 0.0,
    partMask = -1,
    flowMask = 0,
    virtualT = 0.0,
    themeT = -1.0,
  } = opts;

  const t0 = performance.now();
  try {
    if (dslPtr) {
      new Uint8Array(ex.memory.buffer, dslPtr, dslBytes.length).set(dslBytes);
    }
    const useDiorama =
      typeof ex.render_pipe_3d_diorama_rgba === "function" &&
      (projMode !== 0 || explodeT > 0 || cutAxis > 0 || partMask !== -1 || flowMask !== 0 || themeT >= 0);
    const useAssembly =
      !useDiorama &&
      typeof ex.render_pipe_3d_assembly_rgba === "function" &&
      (explodeT > 0 || cutAxis > 0 || partMask !== -1 || flowMask !== 0 || themeT >= 0);
    const primCount = useDiorama
      ? ex.render_pipe_3d_diorama_rgba(
          dslPtr,
          dslBytes.length,
          w,
          h,
          yaw,
          pitch,
          zoom,
          projMode,
          explodeT,
          cutAxis,
          cutOffset,
          partMask,
          flowMask,
          virtualT,
          themeT,
          outPtr
        )
      : useAssembly
      ? ex.render_pipe_3d_assembly_rgba(
          dslPtr,
          dslBytes.length,
          w,
          h,
          yaw,
          pitch,
          zoom,
          explodeT,
          cutAxis,
          cutOffset,
          partMask,
          flowMask,
          virtualT,
          themeT,
          outPtr
        )
      : ex.render_pipe_3d_rgba(dslPtr, dslBytes.length, w, h, yaw, pitch, zoom, outPtr);
    if (fxStyle > 0) {
      ex.apply_comic_fx_rgba(outPtr, w, h, fxStyle);
    }
    const pixels = new Uint8ClampedArray(ex.memory.buffer, outPtr, rgbaLen);
    const imgData = new ImageData(new Uint8ClampedArray(pixels), w, h);
    canvas.getContext("2d").putImageData(imgData, 0, 0);
    return { primCount, elapsedMs: Number((performance.now() - t0).toFixed(2)) };
  } finally {
    if (dslPtr) freeFn(dslPtr, dslBytes.length);
    freeFn(outPtr, rgbaLen);
  }
}

/**
 * Deterministic single-ray WASM object picking at canvas pixel `(px, py)`.
 * Returns `{ partId, elapsedMs }` where `partId` is `0..30` or `-1` on sky/miss.
 */
export async function pickPipePartAtPx(canvas, pipeCode, px, py, opts = {}) {
  const ex = await ensureComicWasm();
  if (typeof ex.pick_pipe_part_at_px !== "function") {
    return { partId: -1, elapsedMs: 0 };
  }
  const w = canvas.width;
  const h = canvas.height;
  const ix = Math.floor(Number(px));
  const iy = Math.floor(Number(py));
  if (!Number.isFinite(ix) || !Number.isFinite(iy) || ix < 0 || ix >= w || iy < 0 || iy >= h) {
    return { partId: -1, elapsedMs: 0 };
  }
  const dslBytes = new TextEncoder().encode(pipeCode || "");
  const allocFn = ex.alien_wasm_alloc || ex.alloc;
  const freeFn = ex.alien_wasm_free || ex.dealloc;
  const dslPtr = dslBytes.length > 0 ? allocFn(dslBytes.length) : 0;
  const {
    yaw = 0,
    pitch = 0,
    zoom = 1.0,
    projMode = 0,
    explodeT = 0.0,
    cutAxis = 0,
    cutOffset = 0.0,
    partMask = -1,
  } = opts;
  const t0 = performance.now();
  try {
    if (dslPtr) {
      new Uint8Array(ex.memory.buffer, dslPtr, dslBytes.length).set(dslBytes);
    }
    const partId = ex.pick_pipe_part_at_px(
      dslPtr,
      dslBytes.length,
      w,
      h,
      ix,
      iy,
      yaw,
      pitch,
      zoom,
      projMode,
      explodeT,
      cutAxis,
      cutOffset,
      partMask
    );
    return { partId, elapsedMs: Number((performance.now() - t0).toFixed(3)) };
  } finally {
    if (dslPtr) freeFn(dslPtr, dslBytes.length);
  }
}

/** Validates a compact binary reactive state machine policy (<= 1,024 B) in 0-import WASM. */
export async function smValidatePolicyWasm(policyBytes) {
  const ex = await ensureComicWasm();
  if (typeof ex.sm_validate_policy !== "function") return -6;
  const bytes = policyBytes instanceof Uint8Array ? policyBytes : new Uint8Array(policyBytes || 0);
  if (bytes.length < 8 || bytes.length > 1024) return -6;
  const allocFn = ex.alien_wasm_alloc || ex.alloc;
  const freeFn = ex.alien_wasm_free || ex.dealloc;
  const ptr = allocFn(bytes.length);
  try {
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    return ex.sm_validate_policy(ptr, bytes.length);
  } finally {
    freeFn(ptr, bytes.length);
  }
}

/** Evaluates one reactive state machine tick in 0-import WASM with zero linear-memory growth. */
export async function smEvalTickWasm(policyBytes, curState, inputs = [], maxSteps = 8) {
  const ex = await ensureComicWasm();
  if (typeof ex.sm_eval_tick !== "function") {
    return { ok: false, status: -6, state: curState, steps: 0, actionKind: 0, actionArg: 0, elapsedMs: 0 };
  }
  const bytes = policyBytes instanceof Uint8Array ? policyBytes : new Uint8Array(policyBytes || 0);
  const inArr = Int32Array.from(inputs.map((v) => Math.trunc(Number(v) || 0)));
  const allocFn = ex.alien_wasm_alloc || ex.alloc;
  const freeFn = ex.alien_wasm_free || ex.dealloc;
  const pPtr = bytes.length > 0 ? allocFn(bytes.length) : 0;
  const iPtr = inArr.byteLength > 0 ? allocFn(inArr.byteLength) : 0;
  const t0 = performance.now();
  try {
    if (pPtr) new Uint8Array(ex.memory.buffer, pPtr, bytes.length).set(bytes);
    if (iPtr) new Uint8Array(ex.memory.buffer, iPtr, inArr.byteLength).set(new Uint8Array(inArr.buffer));
    const packed = ex.sm_eval_tick(pPtr, bytes.length, curState, iPtr, inArr.length, maxSteps);
    const elapsedMs = Number((performance.now() - t0).toFixed(4));
    if (packed < 0) return { ok: false, status: packed, state: curState, steps: 0, actionKind: 0, actionArg: 0, elapsedMs };
    return {
      ok: true,
      status: 0,
      state: packed & 63,
      steps: (packed >> 6) & 15,
      actionKind: (packed >> 10) & 15,
      actionArg: (packed >> 14) & 255,
      elapsedMs,
    };
  } finally {
    if (pPtr) freeFn(pPtr, bytes.length);
    if (iPtr) freeFn(iPtr, inArr.byteLength);
  }
}

/** Schedules 2-tier Draft/Final Tile-LOD frame parameters in 0-import WASM. */
export async function tilelodPlanFrameWasm({
  width,
  height,
  tileSize = 32,
  dirtyRects = [],
  hotPx = -1,
  hotPy = -1,
  isInteracting = false,
  budgetUs = 16667,
  draftTileUs = 20,
  finalTileUs = 500,
}) {
  const ex = await ensureComicWasm();
  if (typeof ex.tilelod_plan_frame !== "function") {
    return { ok: false, status: -1, tier: 0, tilesBudgeted: 0, dirtyTiles: 0, topPriority: 0, elapsedMs: 0 };
  }
  const dcount = Array.isArray(dirtyRects) ? dirtyRects.length : 0;
  const rectWords = new Int32Array(dcount * 4);
  for (let i = 0; i < dcount; i++) {
    const r = dirtyRects[i] || {};
    rectWords[i * 4] = Math.trunc(r.x || 0);
    rectWords[i * 4 + 1] = Math.trunc(r.y || 0);
    rectWords[i * 4 + 2] = Math.trunc(r.w || 0);
    rectWords[i * 4 + 3] = Math.trunc(r.h || 0);
  }
  const allocFn = ex.alien_wasm_alloc || ex.alloc;
  const freeFn = ex.alien_wasm_free || ex.dealloc;
  const dPtr = rectWords.byteLength > 0 ? allocFn(rectWords.byteLength) : 0;
  const t0 = performance.now();
  try {
    if (dPtr) new Uint8Array(ex.memory.buffer, dPtr, rectWords.byteLength).set(new Uint8Array(rectWords.buffer));
    const packed = ex.tilelod_plan_frame(
      width,
      height,
      tileSize,
      dPtr,
      dcount,
      hotPx,
      hotPy,
      isInteracting ? 1 : 0,
      budgetUs,
      draftTileUs,
      finalTileUs
    );
    const elapsedMs = Number((performance.now() - t0).toFixed(4));
    if (packed < 0) return { ok: false, status: packed, tier: 0, tilesBudgeted: 0, dirtyTiles: 0, topPriority: 0, elapsedMs };
    return {
      ok: true,
      status: 0,
      tier: packed & 1,
      tilesBudgeted: (packed >> 1) & 1023,
      dirtyTiles: (packed >> 11) & 1023,
      topPriority: ((packed >> 21) & 1023) << 1,
      elapsedMs,
    };
  } finally {
    if (dPtr) freeFn(dPtr, rectWords.byteLength);
  }
}

export async function score36QuickWasm(scene) {
  const ex = await ensureComicWasm();
  const enc = new TextEncoder();
  const viBytes = enc.encode(scene.narrator_vi || "").length + enc.encode(scene.title_vi || "").length;
  const enBytes = enc.encode(scene.narrator_en || "").length + enc.encode(scene.title_en || "").length;
  const leakRe = new RegExp("/" + "Users/|gh" + "p_|github_" + "pat_|AI" + "za[0-9A-Za-z_-]{10,}|Bearer ", "g");
  const leakMatches = (JSON.stringify(scene).match(leakRe) || []).length;
  const hasDlg = Array.isArray(scene.dialogue) && scene.dialogue.length > 0 ? 1 : 0;
  const hasSfx = (scene.sfx_vi || scene.sfx_en || "").trim().length > 0 ? 1 : 0;
  return ex.score_36_quick_bps(
    viBytes,
    enBytes,
    6,
    scene.pipe_code || scene.pipe_entry ? 1 : 0,
    1,
    hasDlg,
    hasSfx,
    leakMatches
  );
}

// ---------------------------------------------------------------------------
// Dynamic Bilingual Comic Letterer (auto-measures caption height -> ZERO overlap!)
// ---------------------------------------------------------------------------

function wrapText(ctx, text, maxWidth) {
  if (!text) return [];
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Where the words of a scene go. Packs without `cap_pos` keep the original layout. */
function textPlacement(scene, isDialogueOnly) {
  const pos = (scene.cap_pos && (isDialogueOnly ? scene.dlg_pos : scene.bubble_pos)) || "top-left";
  const single = (scene.dialogue || []).length === 1;
  const capLow = !isDialogueOnly && scene.cap_pos === "bottom";
  const bubbleLow = single && pos.startsWith("bottom");
  const bubbleRight = single && pos.endsWith("right");
  return { capLow, bubbleLow, bubbleRight, sfxHigh: capLow, sfxLeft: bubbleRight && (capLow || bubbleLow) };
}

/** The pointed end of a speech bubble. */
function drawBubbleTail(ctx, bx, bottom, width, alignRight) {
  const tx = alignRight ? bx + width - 48 : bx + 38;
  ctx.beginPath();
  ctx.moveTo(tx, bottom - 1);
  ctx.lineTo(tx + (alignRight ? 18 : -10), bottom + 16);
  ctx.lineTo(tx + (alignRight ? -2 : 16), bottom - 1);
  ctx.closePath();
  ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tx + (alignRight ? -1 : 1), bottom - 1.5);
  ctx.lineTo(tx + (alignRight ? -1 : 15), bottom - 1.5);
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.98)";
  ctx.stroke();
}

function drawSfxBadge(ctx, w, h, pad, scene, langMode, place) {
  // SFX badge, bottom-right unless the words are there
  const sfx = langMode === "en" ? scene.sfx_en || scene.sfx_vi : scene.sfx_vi || scene.sfx_en;
  if (sfx) {
    ctx.save();
    ctx.font = `900 italic ${Math.round(w * 0.028)}px system-ui, sans-serif`;
    const sw = ctx.measureText(sfx).width + pad * 1.4;
    const sh = Math.round(w * 0.045);
    const sx = place.sfxLeft ? pad : w - sw - pad;
    const sy = place.sfxHigh ? pad : h - sh - pad;
    ctx.translate(sx + sw / 2, sy + sh / 2);
    ctx.rotate(-0.06);
    roundRect(ctx, -sw / 2, -sh / 2, sw, sh, 8);
    ctx.fillStyle = "#b45309";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#fde68a";
    ctx.stroke();
    ctx.fillStyle = "#fff8eb";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(sfx, 0, 1);
    ctx.restore();
  }
}

export function drawLetteredPanel(canvas, imageEl, scene, langMode = "bi", styleMode = "picture_book") {
  const w = canvas.width || 960;
  const h = canvas.height || 720;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#111419";
  ctx.fillRect(0, 0, w, h);

  if (imageEl) {
    // Object-fit contain so zero panel clipping occurs
    const iw = imageEl.naturalWidth || imageEl.width || w;
    const ih = imageEl.naturalHeight || imageEl.height || h;
    const scale = Math.min(w / iw, h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(imageEl, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  if (langMode === "art") return;

  const isDialogueOnly = styleMode === "comic_dialogue";
  // Scenes laid out by hand were checked with smaller words; larger ones would reach the faces.
  const k = scene.cap_pos ? 0.82 : 1;
  const px = (share) => Math.round(w * share * k);
  const pad = px(0.022);
  let nextTop = pad * 1.1;
  let bottomEdge = h - pad;
  const place = textPlacement(scene, isDialogueOnly);

  const showVi = langMode === "bi" || langMode === "vi";
  const showEn = langMode === "bi" || langMode === "en";
  const lineHTitle = px(0.021);
  const lineHVi = px(0.026);
  const lineHEn = px(0.02);

  // Dynamic caption banner (Picture Book / Narrator mode ONLY; skipped in Comic Dialogue-Only mode)
  if (!isDialogueOnly) {
    const titleText =
      langMode === "en"
        ? scene.title_en || scene.title_vi || ""
        : scene.title_vi || scene.title_en || "";
    const capVi = showVi ? scene.narrator_vi || "" : "";
    const capEn = showEn ? scene.narrator_en || "" : "";

    const innerW = w - pad * 4;
    ctx.font = `700 ${px(0.014)}px system-ui, sans-serif`;
    const titleLines = titleText ? 1 : 0;
    ctx.font = `600 ${px(0.019)}px system-ui, sans-serif`;
    const viLines = wrapText(ctx, capVi, innerW);
    ctx.font = `italic 500 ${px(0.0145)}px system-ui, sans-serif`;
    const enLines = wrapText(ctx, capEn, innerW);

    const capH =
      pad * 0.75 +
      titleLines * lineHTitle +
      viLines.length * lineHVi +
      enLines.length * lineHEn +
      pad * 0.6;

    if (titleLines || viLines.length || enLines.length) {
      ctx.save();
      const capY = place.capLow ? h - pad - capH : pad;
      roundRect(ctx, pad, capY, w - pad * 2, capH, 10);
      ctx.fillStyle = "rgba(250, 244, 228, 0.94)";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#1f1b16";
      ctx.stroke();

      let cy = capY + pad * 0.85;
      if (titleLines) {
        ctx.font = `800 ${px(0.0135)}px system-ui, sans-serif`;
        ctx.fillStyle = "#b45309";
        ctx.fillText(`CẢNH ${scene.id ?? ""} · ${titleText}`.toUpperCase(), pad * 2, cy);
        cy += lineHTitle;
      }
      if (viLines.length) {
        ctx.font = `600 ${px(0.019)}px system-ui, sans-serif`;
        ctx.fillStyle = "#181410";
        for (const ln of viLines) {
          ctx.fillText(ln, pad * 2, cy);
          cy += lineHVi;
        }
      }
      if (enLines.length) {
        ctx.font = `italic 500 ${px(0.0145)}px system-ui, sans-serif`;
        ctx.fillStyle = "#4b4238";
        for (const ln of enLines) {
          ctx.fillText(ln, pad * 2, cy);
          cy += lineHEn;
        }
      }
      ctx.restore();
      if (place.capLow) bottomEdge = capY - Math.round(h * 0.018);
      else nextTop = pad + capH + Math.round(h * 0.018);
    }
  }

  // Dynamic speech balloons (renders ALL dialogue entries in Comic Dialogue-Only mode with comic tails!)
  const allDlgs = Array.isArray(scene.dialogue) ? scene.dialogue.filter((d) => d && (d.line_vi || d.line_en)) : [];
  const dlgsToDraw = isDialogueOnly ? allDlgs : allDlgs.slice(0, 1);
  let curY = nextTop;

  for (let di = 0; di < dlgsToDraw.length; di++) {
    const dlg = dlgsToDraw[di];
    const spk =
      langMode === "en"
        ? dlg.speaker_en || dlg.speaker_vi || ""
        : dlg.speaker_vi || dlg.speaker_en || "";
    const dVi = showVi ? dlg.line_vi || "" : "";
    const dEn = showEn ? dlg.line_en || "" : "";
    const maxBW = Math.round(w * (isDialogueOnly ? 0.50 : 0.48) * k);
    ctx.font = `700 ${px(0.018)}px system-ui, sans-serif`;
    const dvLines = wrapText(ctx, dVi, maxBW - pad * 1.4);
    ctx.font = `italic 500 ${px(0.013)}px system-ui, sans-serif`;
    const deLines = wrapText(ctx, dEn, maxBW - pad * 1.4);

    const bh = pad * 1.15 + (spk ? lineHTitle : 0) + dvLines.length * (w * 0.024 * k) + deLines.length * (w * 0.018 * k);
    const alignRight = place.bubbleRight || (isDialogueOnly && di % 2 === 1);
    const bx = alignRight ? w - maxBW - pad * 1.2 : pad * 1.2;
    const by = place.bubbleLow ? bottomEdge - bh - (isDialogueOnly ? 16 : 0) : Math.min(curY, h - bh - pad);

    ctx.save();
    roundRect(ctx, bx, by, maxBW, bh, isDialogueOnly ? 20 : 14);
    ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
    ctx.fill();
    ctx.lineWidth = isDialogueOnly ? 3 : 2.6;
    ctx.strokeStyle = "#181410";
    ctx.stroke();

    if (isDialogueOnly) drawBubbleTail(ctx, bx, by + bh, maxBW, alignRight);

    let ty = by + pad * 0.85;
    if (spk) {
      ctx.font = `800 ${px(0.0125)}px system-ui, sans-serif`;
      ctx.fillStyle = "#0f766e";
      ctx.fillText(spk.toUpperCase(), bx + pad * 0.7, ty);
      ty += lineHTitle * 0.92;
    }
    ctx.font = `700 ${px(0.0175)}px system-ui, sans-serif`;
    ctx.fillStyle = "#14110f";
    for (const ln of dvLines) {
      ctx.fillText(ln, bx + pad * 0.7, ty);
      ty += w * 0.024 * k;
    }
    ctx.font = `italic 500 ${px(0.013)}px system-ui, sans-serif`;
    ctx.fillStyle = "#4d463e";
    for (const ln of deLines) {
      ctx.fillText(ln, bx + pad * 0.7, ty);
      ty += w * 0.018 * k;
    }
    ctx.restore();
    curY = by + bh + Math.round(h * 0.028);
  }

  drawSfxBadge(ctx, w, h, pad, scene, langMode, place);
}

// ---------------------------------------------------------------------------
// Lazy-loaded 0-import camera_rail_patch.wasm leaf loaders (Wave 5: #1 / #2 / #14)
// Keeps docs/wasm/comic_render.wasm untouched (< 64 KB) for readers who never edit.
// ---------------------------------------------------------------------------

export async function ensureCameraRailWasm() {
  if (cameraRailExports) return cameraRailExports;
  if (!cameraRailWasmPromise) {
    cameraRailWasmPromise = (async () => {
      const wasmUrl = new URL("../wasm/camera_rail_patch.wasm", import.meta.url);
      let instance;
      if (WebAssembly.instantiateStreaming) {
        try {
          const res = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
          instance = res.instance;
        } catch {
          const bytes = await (await fetch(wasmUrl)).arrayBuffer();
          instance = (await WebAssembly.instantiate(bytes, {})).instance;
        }
      } else {
        const bytes = await (await fetch(wasmUrl)).arrayBuffer();
        instance = (await WebAssembly.instantiate(bytes, {})).instance;
      }
      cameraRailExports = instance.exports;
      return cameraRailExports;
    })();
  }
  return cameraRailWasmPromise;
}

/**
 * Evaluates a 4-keyframe Catmull-Rom 3D camera rail at integer `tMs` within `[t0Ms, t1Ms]`.
 * Each keyframe is `{ yaw, pitch, zoom, fov }`.
 */
export async function evalCameraRail(keyframes, tMs, opts = {}) {
  if (!Array.isArray(keyframes) || keyframes.length < 4) {
    throw new Error("evalCameraRail requires 4 keyframes [p0, p1, p2, p3]");
  }
  const ex = await ensureCameraRailWasm();
  const [k0, k1, k2, k3] = keyframes;
  const t0Ms = Math.floor(opts.t0Ms ?? 0);
  const t1Ms = Math.floor(opts.t1Ms ?? 5000);
  const easeMode = Math.floor(opts.easeMode ?? 1);
  const itMs = Math.floor(tMs);
  return {
    progressBps: ex.cr_eval_progress_bps(itMs, t0Ms, t1Ms, easeMode),
    yaw: ex.cr_eval_pose_channel_f64(k0.yaw, k1.yaw, k2.yaw, k3.yaw, itMs, t0Ms, t1Ms, easeMode, 0),
    pitch: ex.cr_eval_pose_channel_f64(k0.pitch, k1.pitch, k2.pitch, k3.pitch, itMs, t0Ms, t1Ms, easeMode, 1),
    zoom: ex.cr_eval_pose_channel_f64(k0.zoom, k1.zoom, k2.zoom, k3.zoom, itMs, t0Ms, t1Ms, easeMode, 2),
    fov: ex.cr_eval_pose_channel_f64(k0.fov, k1.fov, k2.fov, k3.fov, itMs, t0Ms, t1Ms, easeMode, 3),
  };
}

/**
 * Validates a Pause-and-Circle-to-Edit pin `(u, v, r)` + `frameMs` via `camera_rail_patch.wasm`,
 * checks temporal/spatial overlap against `existingPins`, and optionally emits deterministic
 * zero-leak `pipe.patch.v2` JSON.
 */
export async function validateCirclePatch(pin, existingPins = [], opts = {}) {
  const ex = await ensureCameraRailWasm();
  const maxMs = Math.floor(pin.maxMs ?? opts.maxMs ?? 5000);
  const frameMs = Math.floor(pin.frameMs ?? 0);
  const useBps =
    typeof pin.uBps === "number" && typeof pin.vBps === "number" && typeof pin.rBps === "number";
  const uBps = useBps ? Math.floor(pin.uBps) : Math.round(Number(pin.u) * 10000);
  const vBps = useBps ? Math.floor(pin.vBps) : Math.round(Number(pin.v) * 10000);
  const rBps = useBps ? Math.floor(pin.rBps) : Math.round(Number(pin.r) * 10000);
  const code = useBps
    ? ex.cp_validate_pin_bps(uBps, vBps, rBps, frameMs, maxMs)
    : ex.cp_validate_pin_f64(Number(pin.u), Number(pin.v), Number(pin.r), frameMs, maxMs);

  let overlap = false;
  if (code === 0 && Array.isArray(existingPins)) {
    const minGapMs = Math.floor(opts.minGapMs ?? 200);
    for (const other of existingPins) {
      const ou = typeof other.uBps === "number" ? Math.floor(other.uBps) : Math.round(Number(other.u) * 10000);
      const ov = typeof other.vBps === "number" ? Math.floor(other.vBps) : Math.round(Number(other.v) * 10000);
      const or = typeof other.rBps === "number" ? Math.floor(other.rBps) : Math.round(Number(other.r) * 10000);
      const ot = Math.floor(other.frameMs ?? 0);
      if (ex.cp_overlap_guard(uBps, vBps, rBps, frameMs, ou, ov, or, ot, minGapMs) === 1) {
        overlap = true;
        break;
      }
    }
  }

  let patchJson = null;
  if (opts.emitJson && code === 0 && !overlap) {
    const enc = new TextEncoder();
    const viBytes = enc.encode(opts.noteVi || "");
    const enBytes = enc.encode(opts.noteEn || "");
    const outCap = Math.max(512, viBytes.length * 2 + enBytes.length * 2 + 256);
    const allocFn = ex.alien_wasm_alloc || ex.alloc;
    const freeFn = ex.alien_wasm_free || ex.dealloc;
    const pVi = viBytes.length > 0 ? allocFn(viBytes.length) : 0;
    const pEn = enBytes.length > 0 ? allocFn(enBytes.length) : 0;
    const pOut = allocFn(outCap);
    try {
      if (pVi) new Uint8Array(ex.memory.buffer, pVi, viBytes.length).set(viBytes);
      if (pEn) new Uint8Array(ex.memory.buffer, pEn, enBytes.length).set(enBytes);
      const len = ex.cp_emit_patch_json_into(
        Math.floor(opts.partId ?? -1),
        uBps,
        vBps,
        rBps,
        frameMs,
        maxMs,
        Math.round((opts.yaw ?? 0) * 100),
        Math.round((opts.pitch ?? 0) * 100),
        Math.round((opts.zoom ?? 1) * 100),
        Math.round((opts.fov ?? 45) * 100),
        pVi,
        viBytes.length,
        pEn,
        enBytes.length,
        pOut,
        outCap
      );
      if (len >= 0) {
        patchJson = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, pOut, len));
      }
    } finally {
      if (pVi) freeFn(pVi, viBytes.length);
      if (pEn) freeFn(pEn, enBytes.length);
      freeFn(pOut, outCap);
    }
  }

  return { ok: code === 0 && !overlap, code, overlap, uBps, vBps, rBps, frameMs, patchJson };
}

/**
 * Accelerated Pure-Alien BVH/AABB + Enhanced Sphere Tracing CPU SDF renderer (`render_pipe_3d_accel_rgba`)
 * with optional dirty-tile partial-frame clipping (`dirtyRect = { x0, y0, x1, y1 }`) and
 * deterministic Pure-Alien FNV-1a 32-bit frame receipt (`compute_frame_receipt_u32`).
 */
export async function renderPipe3dAccelWasm(dsl, opts = {}) {
  const ex = await ensureComicWasm();
  const w = Math.max(1, Math.min(640, Math.floor(opts.width ?? 160)));
  const h = Math.max(1, Math.min(480, Math.floor(opts.height ?? 120)));
  const yaw = Number.isFinite(opts.yaw) ? opts.yaw : Math.PI / 4;
  const pitch = Number.isFinite(opts.pitch) ? opts.pitch : Math.atan(Math.SQRT1_2);
  const zoom = Number.isFinite(opts.zoom) ? opts.zoom : 1.0;
  const projMode = opts.projMode === 0 ? 0 : 1;
  const cutAxis = Math.max(0, Math.min(3, Math.floor(opts.cutAxis ?? 0)));
  const flowMask = Math.max(0, Math.min(7, Math.floor(opts.flowMask ?? 0)));
  const modeFlags = (projMode & 3) | ((cutAxis & 3) << 2) | ((flowMask & 7) << 4);
  const explodeT = Number.isFinite(opts.explodeT) ? opts.explodeT : 0.0;
  const cutOffset = Number.isFinite(opts.cutOffset) ? opts.cutOffset : 0.0;
  const partMask = Number.isInteger(opts.partMask) ? opts.partMask : -1;
  const virtualT = Number.isFinite(opts.virtualT) ? opts.virtualT : 0.0;
  const themeT = Number.isFinite(opts.themeT) ? opts.themeT : 0.5;
  const dr = opts.dirtyRect || null;
  const rx0 = dr ? Math.max(0, Math.min(w, Math.floor(dr.x0))) : 0;
  const ry0 = dr ? Math.max(0, Math.min(h, Math.floor(dr.y0))) : 0;
  const rx1 = dr ? Math.max(rx0, Math.min(w, Math.floor(dr.x1))) : 0;
  const ry1 = dr ? Math.max(ry0, Math.min(h, Math.floor(dr.y1))) : 0;
  const dirtyXy0 = (rx0 & 0xffff) | ((ry0 & 0xffff) << 16);
  const dirtyXy1 = (rx1 & 0xffff) | ((ry1 & 0xffff) << 16);

  const dslBytes = new TextEncoder().encode(String(dsl || ""));
  const byteLen = w * h * 4;
  const pagesBefore = ex.memory.buffer.byteLength / 65536;
  const pDsl = ex.alien_wasm_alloc(Math.max(1, dslBytes.length));
  const pOut = ex.alien_wasm_alloc(byteLen);
  try {
    if (dslBytes.length > 0) new Uint8Array(ex.memory.buffer, pDsl, dslBytes.length).set(dslBytes);
    if (opts.baseRgba && opts.baseRgba.length === byteLen) {
      new Uint8Array(ex.memory.buffer, pOut, byteLen).set(opts.baseRgba);
    }
    const t0 = performance.now();
    const primCount = ex.render_pipe_3d_accel_rgba(
      pDsl, dslBytes.length, w, h, yaw, pitch, zoom, modeFlags,
      explodeT, cutOffset, partMask, virtualT, themeT, dirtyXy0, dirtyXy1, pOut
    );
    const elapsedMs = Number((performance.now() - t0).toFixed(4));
    const useFull = rx1 <= rx0 || ry1 <= ry0;
    const bx0 = useFull ? 0 : rx0;
    const by0 = useFull ? 0 : ry0;
    const bx1 = useFull ? w : rx1;
    const by1 = useFull ? h : ry1;
    const receiptU32 = primCount >= 0
      ? (ex.compute_frame_receipt_u32(pOut, w, h, primCount, bx0, by0, bx1, by1) >>> 0)
      : 0;
    const rgba = new Uint8ClampedArray(ex.memory.buffer.slice(pOut, pOut + byteLen));
    const pagesAfter = ex.memory.buffer.byteLength / 65536;
    return {
      ok: primCount >= 0,
      primCount,
      width: w,
      height: h,
      elapsedMs,
      receiptU32,
      receiptHex: `0x${receiptU32.toString(16).padStart(8, "0")}`,
      pagesBefore,
      pagesAfter,
      pageDelta: pagesAfter - pagesBefore,
      rgba,
    };
  } finally {
    ex.alien_wasm_free(pDsl, Math.max(1, dslBytes.length));
    ex.alien_wasm_free(pOut, byteLen);
  }
}

export async function chainFrameReceiptWasm(prevReceiptU32, frameReceiptU32, tickSeq) {
  const ex = await ensureComicWasm();
  const next = ex.chain_frame_receipt_u32(prevReceiptU32 | 0, frameReceiptU32 | 0, Math.floor(tickSeq) | 0) >>> 0;
  return { receiptU32: next, receiptHex: `0x${next.toString(16).padStart(8, "0")}` };
}
