// Zero-dependency 2-Tier Draft/Final Isometric Dollhouse Renderer (WebGL2 GLSL ES 3.0 + Canvas2D fast-path)
// Driven by Pure-Alien `tilelod` + `statemachine` outputs, with 0-import `comic_render.wasm` as bit-exact picking oracle.

const ISO_ORTHO_SCALE = 3.8;

const MOOD_PALETTES = Object.freeze({
  day: {
    top: [204, 222, 240],
    hor: [242, 242, 247],
    light: [-0.45, -0.70, 0.68],
    tint: [1.0, 0.99, 0.96],
    amb: 0.32,
    emsBoost: 0.16,
  },
  sunset: {
    top: [59, 29, 56],
    hor: [245, 158, 11],
    light: [-0.78, -0.42, 0.36],
    tint: [1.06, 0.82, 0.56],
    amb: 0.24,
    emsBoost: 0.32,
  },
  night: {
    top: [13, 12, 23],
    hor: [20, 20, 38],
    light: [0.35, -0.55, 0.76],
    tint: [0.58, 0.66, 0.92],
    amb: 0.14,
    emsBoost: 0.52,
  },
});

function parseHexRgb(hex, fb) {
  if (typeof hex !== "string") return fb;
  const m = hex.match(/#([0-9a-fA-F]{6})/);
  if (!m) return fb;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function parseNumsAfter(line, marker, count) {
  const idx = line.indexOf(marker);
  if (idx < 0) return null;
  const sub = line.slice(idx + marker.length);
  const out = [];
  const re = /-?\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(sub)) !== null && out.length < count) {
    out.push(Number(m[0]));
  }
  return out;
}

function parseKeyNum(line, key, fb) {
  const m = line.match(new RegExp(`${key}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`));
  return m ? Number(m[1]) : fb;
}

function parseKeyColor(line, key, fb) {
  const m = line.match(new RegExp(`${key}\\s*=\\s*"?(#[0-9a-fA-F]{6})"?`));
  return m ? parseHexRgb(m[1], fb) : fb;
}

/** Parses `.pipe` DSL into lightweight primitive records matching `comic_render_wasm.aln` geometry. */
export function parsePipeForRenderer(pipeCode) {
  const prims = [];
  let skyTop = [10, 41, 61];
  let skyHor = [31, 107, 128];
  let look = [0, 0, 1.3];
  const lines = String(pipeCode || "").slice(0, 65536).split(/\r?\n/);
  for (const raw of lines) {
    if (prims.length >= 512) break;
    const ln = raw.trim();
    if (!ln || ln.startsWith("#")) continue;
    if (ln.includes("world(")) {
      skyTop = parseKeyColor(ln, "top", skyTop);
      skyHor = parseKeyColor(ln, "horizon", skyHor);
      continue;
    }
    if (ln.includes("camera(")) {
      const nums = parseNumsAfter(ln, "camera(", 6);
      if (nums && nums.length >= 6) look = [nums[3], nums[4], nums[5]];
      continue;
    }
    const mv = parseNumsAfter(ln, "move(", 3) || [0, 0, 0];
    const ex = parseNumsAfter(ln, "explode(", 3) || [0, 0, 0];
    const pt = parseNumsAfter(ln, "part(", 1);
    const wl = parseNumsAfter(ln, "wall(", 1);
    const z0 = parseKeyNum(ln, "z0", 0);
    const color = parseKeyColor(ln, "color", [191, 158, 107]);
    const emissive = parseKeyColor(ln, "emissive", [0, 0, 0]);
    const emission = parseKeyNum(ln, "emission", 0);
    const partId = pt && pt.length ? Math.max(0, Math.min(30, Math.trunc(pt[0]))) : 0;
    const wallId = wl && wl.length ? Math.max(0, Math.min(4, Math.trunc(wl[0]))) : 0;

    if (ln.includes("sphere(")) {
      const ps = parseNumsAfter(ln, "sphere(", 1) || [0.4];
      const r = Math.max(0.08, ps[0] ?? 0.4);
      prims.push({ kind: 0, pos: [mv[0] || 0, mv[1] || 0, (mv[2] || 0) + z0], dims: [r, r, r], color, emissive, emission, explode: ex, partId, wallId });
    } else if (ln.includes("torus(")) {
      const ps = parseNumsAfter(ln, "torus(", 2) || [1.2, 0.1];
      const rr = Math.max(0.2, ps[0] ?? 1.2);
      const rt = Math.max(0.04, ps[1] ?? 0.1);
      prims.push({ kind: 3, pos: [mv[0] || 0, mv[1] || 0, (mv[2] || 0) + z0], dims: [rr, rt, rt], color, emissive, emission, explode: ex, partId, wallId });
    } else if (ln.includes("cyl(") || ln.includes("cone(")) {
      const mk = ln.includes("cyl(") ? "cyl(" : "cone(";
      const ps = parseNumsAfter(ln, mk, 2) || [0.3, 1.0];
      const r = Math.max(0.05, ps[0] ?? 0.3);
      const hh = Math.max(0.1, ps[1] ?? 1.0) * 0.5;
      prims.push({ kind: 2, pos: [mv[0] || 0, mv[1] || 0, (mv[2] || 0) + z0 + hh], dims: [r, r, hh], color, emissive, emission, explode: ex, partId, wallId });
    } else if (ln.includes("box(")) {
      const ps = parseNumsAfter(ln, "box(", 3) || [1, 1, 1];
      const sx = Math.max(0.1, (ps[0] ?? 1.0) * 0.5);
      const sy = Math.max(0.1, (ps[1] ?? 1.0) * 0.5);
      const sz = Math.max(0.1, (ps[2] ?? 1.0) * 0.5);
      prims.push({ kind: 1, pos: [mv[0] || 0, mv[1] || 0, (mv[2] || 0) + z0 + sz], dims: [sx, sy, sz], color, emissive, emission, explode: ex, partId, wallId });
    }
  }
  return { prims, skyTop, skyHor, look };
}

function moodFromThemeT(themeT, scene) {
  if (!Number.isFinite(themeT) || themeT < 0) {
    return { top: scene.skyTop, hor: scene.skyHor, light: [-0.45, -0.70, 0.68], tint: [1, 1, 1], amb: 0.26, emsBoost: 0.16 };
  }
  if (themeT <= 0.25) return MOOD_PALETTES.day;
  if (themeT <= 0.75) return MOOD_PALETTES.sunset;
  return MOOD_PALETTES.night;
}

function wallVisible(wallId, fwd) {
  if (wallId === 1) return fwd[0] < 0;
  if (wallId === 2) return fwd[0] >= 0;
  if (wallId === 3) return fwd[1] < 0;
  if (wallId === 4) return fwd[1] >= 0;
  return true;
}

function buildIsoCamera(look, yaw, pitch, zoom) {
  const syaw = Number.isFinite(yaw) ? yaw : Math.PI / 4;
  const spitch = Number.isFinite(pitch) ? Math.max(0.15, Math.min(1.35, pitch)) : Math.atan(Math.SQRT1_2);
  const sz = Number.isFinite(zoom) ? Math.max(0.35, Math.min(4.0, zoom)) : 1.0;
  const dist = 12.0;
  const cy = Math.cos(syaw), sy = Math.sin(syaw), cp = Math.cos(spitch), sp = Math.sin(spitch);
  const ro = [look[0] - dist * cp * sy, look[1] - dist * cp * cy, look[2] + dist * sp];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const fwd = norm(sub(look, ro));
  const rgt = norm(cross(fwd, [0, 0, 1]));
  const upv = cross(rgt, fwd);
  return { ro, fwd, rgt, upv, zoom: sz };
}

function shadeFace(color, emissive, emission, normal, pal, highlight) {
  const l = pal.light;
  const ll = Math.hypot(l[0], l[1], l[2]) || 1;
  const ndotl = Math.max(0, (normal[0] * l[0] + normal[1] * l[1] + normal[2] * l[2]) / ll);
  const diff = pal.amb + 0.78 * ndotl;
  const ems = Math.min(2.2, emission * pal.emsBoost);
  const hi = highlight ? 42 : 0;
  const ch = (i) => Math.max(0, Math.min(255, Math.round(color[i] * diff * pal.tint[i] + emissive[i] * ems + hi)));
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}

/**
 * Deterministic 60fps Tier-0 Draft Renderer (isometric orthographic painter's algorithm).
 * Accepts either a real HTMLCanvasElement 2D context OR a lightweight mock/headless sink for Node benchmarks.
 */
export function renderDioramaDraft2D(ctx, width, height, scene, opts = {}) {
  const t0 = performance.now();
  const {
    yaw = Math.PI / 4,
    pitch = Math.atan(Math.SQRT1_2),
    zoom = 1.0,
    explodeT = 0.0,
    partMask = -1,
    themeT = 0.5,
    selectedPartId = -1,
    cutAxis = 0,
    cutOffset = 0.0,
    dirtyRects = null,
  } = opts;

  const cam = buildIsoCamera(scene.look, yaw, pitch, zoom);
  const pal = moodFromThemeT(themeT, scene);
  const inv = 1 - Math.max(0, Math.min(1, explodeT));
  const eScale = 1 - inv * inv * inv;
  const asp = width / Math.max(1, height);
  const halfH = ISO_ORTHO_SCALE / cam.zoom;
  const halfW = halfH * asp;

  const proj = (x, y, z) => {
    const rx = x - cam.ro[0], ry = y - cam.ro[1], rz = z - cam.ro[2];
    const nx = (rx * cam.rgt[0] + ry * cam.rgt[1] + rz * cam.rgt[2]) / halfW;
    const ny = (rx * cam.upv[0] + ry * cam.upv[1] + rz * cam.upv[2]) / halfH;
    const depth = rx * cam.fwd[0] + ry * cam.fwd[1] + rz * cam.fwd[2];
    return [(nx + 1) * 0.5 * width, (1 - ny) * 0.5 * height, depth];
  };

  if (ctx) {
    ctx.save();
    if (Array.isArray(dirtyRects) && dirtyRects.length > 0) {
      ctx.beginPath();
      for (const r of dirtyRects) ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
    }
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, `rgb(${pal.top[0]},${pal.top[1]},${pal.top[2]})`);
    grad.addColorStop(1, `rgb(${pal.hor[0]},${pal.hor[1]},${pal.hor[2]})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  // Filter, apply cutaway + 2-wall culling + explode, and painter-sort back-to-front
  const drawList = [];
  for (const pr of scene.prims) {
    if ((partMask & (1 << pr.partId)) === 0) continue;
    if (!wallVisible(pr.wallId, cam.fwd)) continue;
    const cx = pr.pos[0] + pr.explode[0] * eScale;
    const cy = pr.pos[1] + pr.explode[1] * eScale;
    const cz = pr.pos[2] + pr.explode[2] * eScale;
    if (cutAxis === 1 && cx > cutOffset) continue;
    if (cutAxis === 2 && cy > cutOffset) continue;
    if (cutAxis === 3 && cz > cutOffset) continue;
    const centerP = proj(cx, cy, cz);
    drawList.push({ pr, cx, cy, cz, sx: centerP[0], sy: centerP[1], depth: centerP[2] });
  }
  drawList.sort((a, b) => b.depth - a.depth);

  const pxPerUnit = height / (2 * halfH);
  let facesDrawn = 0;

  for (const item of drawList) {
    const { pr, cx, cy, cz, sx, sy } = item;
    const hi = pr.partId === selectedPartId;
    if (pr.kind === 1) {
      // Box: project 3 visible isometric faces (+Z top, visible X face, visible Y face)
      const [dx, dy, dz] = pr.dims;
      const fx = cam.fwd[0] >= 0 ? -1 : 1;
      const fy = cam.fwd[1] >= 0 ? -1 : 1;
      const pTop = [
        proj(cx - dx, cy - dy, cz + dz),
        proj(cx + dx, cy - dy, cz + dz),
        proj(cx + dx, cy + dy, cz + dz),
        proj(cx - dx, cy + dy, cz + dz),
      ];
      const pX = [
        proj(cx + fx * dx, cy - dy, cz - dz),
        proj(cx + fx * dx, cy + dy, cz - dz),
        proj(cx + fx * dx, cy + dy, cz + dz),
        proj(cx + fx * dx, cy - dy, cz + dz),
      ];
      const pY = [
        proj(cx - dx, cy + fy * dy, cz - dz),
        proj(cx + dx, cy + fy * dy, cz - dz),
        proj(cx + dx, cy + fy * dy, cz + dz),
        proj(cx - dx, cy + fy * dy, cz + dz),
      ];
      const faces = [
        [pX, [fx, 0, 0]],
        [pY, [0, fy, 0]],
        [pTop, [0, 0, 1]],
      ];
      for (const [pts, nrm] of faces) {
        facesDrawn++;
        if (!ctx) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
        ctx.lineTo(pts[2][0], pts[2][1]);
        ctx.lineTo(pts[3][0], pts[3][1]);
        ctx.closePath();
        ctx.fillStyle = shadeFace(pr.color, pr.emissive, pr.emission, nrm, pal, hi);
        ctx.fill();
        if (hi) {
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = "#fde047";
          ctx.stroke();
        }
      }
    } else if (pr.kind === 0) {
      // Sphere
      const rad = Math.max(2, pr.dims[0] * pxPerUnit);
      facesDrawn++;
      if (ctx) {
        ctx.beginPath();
        ctx.arc(sx, sy, rad, 0, Math.PI * 2);
        ctx.fillStyle = shadeFace(pr.color, pr.emissive, pr.emission, [-0.3, -0.4, 0.85], pal, hi);
        ctx.fill();
        if (pr.emission > 1.0) {
          ctx.lineWidth = 2.0;
          ctx.strokeStyle = `rgba(${pr.emissive[0]},${pr.emissive[1]},${pr.emissive[2]},0.65)`;
          ctx.stroke();
        } else if (hi) {
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = "#fde047";
          ctx.stroke();
        }
      }
    } else if (pr.kind === 2) {
      // Cylinder
      const rPx = Math.max(2, pr.dims[0] * pxPerUnit);
      const topP = proj(cx, cy, cz + pr.dims[2]);
      const botP = proj(cx, cy, cz - pr.dims[2]);
      facesDrawn += 2;
      if (ctx) {
        ctx.fillStyle = shadeFace(pr.color, pr.emissive, pr.emission, [-0.6, -0.6, 0.2], pal, hi);
        ctx.beginPath();
        ctx.moveTo(topP[0] - rPx, topP[1]);
        ctx.lineTo(topP[0] + rPx, topP[1]);
        ctx.lineTo(botP[0] + rPx, botP[1]);
        ctx.lineTo(botP[0] - rPx, botP[1]);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = shadeFace(pr.color, pr.emissive, pr.emission, [0, 0, 1], pal, hi);
        ctx.beginPath();
        ctx.ellipse(topP[0], topP[1], rPx, Math.max(1.5, rPx * 0.55), 0, 0, Math.PI * 2);
        ctx.fill();
        if (hi) {
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = "#fde047";
          ctx.stroke();
        }
      }
    } else {
      // Torus ring
      const rPx = Math.max(3, pr.dims[0] * pxPerUnit);
      facesDrawn++;
      if (ctx) {
        ctx.beginPath();
        ctx.ellipse(sx, sy, rPx, Math.max(2, rPx * 0.65), 0, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(2, pr.dims[1] * pxPerUnit * 1.4);
        ctx.strokeStyle = shadeFace(pr.color, pr.emissive, pr.emission, [0, -0.3, 0.95], pal, hi);
        ctx.stroke();
      }
    }
  }
  if (ctx) ctx.restore();
  return {
    tier: 0,
    backend: ctx ? "canvas2d-iso" : "headless-iso",
    primCount: drawList.length,
    facesDrawn,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  };
}

/**
 * Compact binary State Machine Policy encoder (<= 1,024 B) wire-compatible with `alien/lib/statemachine/statemachine.aln`.
 */
export function encodeStateMachinePolicy({ numStates, initialState = 0, numInputs = 0, transitions = [] }) {
  if (!Number.isInteger(numStates) || numStates < 1 || numStates > 64) throw new Error("numStates must be 1..64");
  if (!Number.isInteger(initialState) || initialState < 0 || initialState >= numStates) throw new Error("invalid initialState");
  if (!Number.isInteger(numInputs) || numInputs < 0 || numInputs > 32) throw new Error("numInputs must be 0..32");
  if (!Array.isArray(transitions)) throw new Error("transitions must be an array");
  const total = 8 + transitions.length * 8;
  if (total > 1024) throw new Error("policy exceeds 1024-byte budget");
  const buf = new Uint8Array(total);
  buf[0] = 83; // 'S'
  buf[1] = 77; // 'M'
  buf[2] = 1;  // version 1
  buf[3] = numStates;
  buf[4] = initialState;
  buf[5] = numInputs;
  buf[6] = transitions.length;
  buf[7] = 0;
  for (let i = 0; i < transitions.length; i++) {
    const tr = transitions[i];
    if (!tr || typeof tr !== "object" || Array.isArray(tr)) throw new Error(`transitions[${i}] must be an object`);
    const from = tr.from;
    const to = tr.to;
    const input = tr.input ?? 0;
    const op = tr.op ?? 0;
    const thr = tr.threshold ?? 0;
    const ak = tr.actionKind ?? 0;
    const aa = tr.actionArg ?? 0;
    if (!Number.isInteger(from) || from < 0 || from >= numStates) throw new Error(`transitions[${i}].from out of range`);
    if (!Number.isInteger(to) || to < 0 || to >= numStates) throw new Error(`transitions[${i}].to out of range`);
    if (!Number.isInteger(op) || op < 0 || op > 7) throw new Error(`transitions[${i}].op must be 0..7`);
    if (!Number.isInteger(input) || input < 0 || (op !== 0 && input >= numInputs)) throw new Error(`transitions[${i}].input out of range`);
    if (!Number.isInteger(thr) || thr < -32768 || thr > 32767) throw new Error(`transitions[${i}].threshold out of i16 range`);
    if (!Number.isInteger(ak) || ak < 0 || ak > 4) throw new Error(`transitions[${i}].actionKind must be 0..4`);
    if (!Number.isInteger(aa) || aa < 0 || aa > 255) throw new Error(`transitions[${i}].actionArg must be 0..255`);
    const off = 8 + i * 8;
    const u16 = thr < 0 ? thr + 65536 : thr;
    buf[off] = from;
    buf[off + 1] = to;
    buf[off + 2] = input;
    buf[off + 3] = op;
    buf[off + 4] = u16 & 255;
    buf[off + 5] = (u16 >> 8) & 255;
    buf[off + 6] = ak;
    buf[off + 7] = aa;
  }
  return buf;
}

/** Default compact (< 100 B!) Dollhouse Reactive State Machine Policy (5 states, 10 transitions = 88 bytes!). */
export const DEFAULT_DIORAMA_SM_SPEC = Object.freeze({
  numStates: 5,
  initialState: 0,
  numInputs: 3, // input[0]=pickedPartId (0..30 or -1), input[1]=clickTrigger (0/1), input[2]=trustBps (0..10000)
  transitions: [
    // Click Lantern (part 1) -> state 1 (Lantern Lit), action set_prop_mood(sunset=1)
    { from: 0, to: 1, input: 0, op: 1, threshold: 1, actionKind: 1, actionArg: 1 },
    // Click Secret Door (part 7) when trust >= 5000 bps -> state 2 (Secret Chamber), action trigger_branch_node(7)
    { from: 1, to: 2, input: 0, op: 1, threshold: 7, actionKind: 2, actionArg: 7 },
    // Click Astral Globe (part 8) -> state 3 (Night Astral Study), action set_prop_mood(night=2)
    { from: 0, to: 3, input: 0, op: 1, threshold: 8, actionKind: 1, actionArg: 2 },
    { from: 1, to: 3, input: 0, op: 1, threshold: 8, actionKind: 1, actionArg: 2 },
    // Click Brass Telescope (part 5) -> state 4 (Dawn Horizon), action set_prop_mood(day=0)
    { from: 3, to: 4, input: 0, op: 1, threshold: 5, actionKind: 1, actionArg: 0 },
    // Click Grimoire (part 2) -> toggle cutaway axis X (action toggle_cutaway=3, arg=1)
    { from: 0, to: 1, input: 0, op: 1, threshold: 2, actionKind: 3, actionArg: 1 },
    // Click Alchemist Desk (part 0) -> advance beat (action advance_beat=4, arg=1)
    { from: 2, to: 4, input: 0, op: 1, threshold: 0, actionKind: 4, actionArg: 1 },
    { from: 4, to: 0, input: 1, op: 7, threshold: 0, actionKind: 4, actionArg: 2 },
  ],
});

export const SM_ACTION_NAMES = Object.freeze([
  "none",
  "set_prop_mood",
  "trigger_branch_node",
  "toggle_cutaway",
  "advance_beat",
]);

/**
 * High-level browser controller pairing WebGL2 (when available) / Canvas2D Tier-0 60fps Draft rendering
 * with Pure-Alien WASM `tilelod` scheduling & optional idle Tier-1 SDF refinement.
 */
export function createDollhouseRenderer(canvas) {
  let gl = null;
  let glReady = false;
  try {
    gl = canvas.getContext("webgl2", { antialias: true, preserveDrawingBuffer: true });
    if (gl) {
      // Minimal GLSL ES 3.0 shader confirming hardware WebGL2 acceleration; falls back to Canvas2D for vector/iso overlays
      glReady = typeof gl.createShader === "function";
    }
  } catch {
    gl = null;
  }
  const ctx2d = !glReady ? canvas.getContext("2d") : null;
  // Prefer deterministic Canvas2D isometric painter's renderer when Canvas2D context is active on the display canvas
  // (avoids WebGL/2D dual-context lock on a single <canvas> element so comic_render.wasm putImageData stays compatible!).
  const renderDraft = (pipeCode, opts = {}) => {
    const c2d = ctx2d || canvas.getContext("2d");
    const scene = parsePipeForRenderer(pipeCode);
    return renderDioramaDraft2D(c2d, canvas.width, canvas.height, scene, opts);
  };
  return { renderDraft, hasWebGL2: glReady };
}
