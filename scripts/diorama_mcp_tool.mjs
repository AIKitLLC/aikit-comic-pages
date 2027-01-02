#!/usr/bin/env node
// Agentic DX CLI + JSON-RPC 2.0 Stdio MCP Server for Isometric Dollhouse Diorama (.pipe WASM)
// Zero npm dependencies. Aligned with Core Principles v1.0 (AIKitLLC/lumilink-be#8033):
//   - Treats all inputs as untrusted data (workspace path jail, leak scan, bounds enforcement)
//   - Emits deterministic SKY evidence receipts backed by 0-import docs/wasm/comic_render.wasm
//
// Usage:
//   node scripts/diorama_mcp_tool.mjs validate [--pipe docs/scenes/alchemist_lantern_study.pipe]
//   node scripts/diorama_mcp_tool.mjs pick --px 194 --py 74 [--pipe ...]
//   node scripts/diorama_mcp_tool.mjs render --mood sunset [--width 160 --height 120]
//   node scripts/diorama_mcp_tool.mjs benchmark [--iterations 100]
//   node scripts/diorama_mcp_tool.mjs --stdio

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { readGraph } from "../docs/js/story-graph.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = path.join(REPO_ROOT, "docs/wasm/comic_render.wasm");
const MANIFEST_PATH = path.join(REPO_ROOT, "mcp/diorama_tools.manifest.json");
const DEFAULT_PIPE_PATH = "docs/scenes/alchemist_lantern_study.pipe";
const DEFAULT_HOTSPOTS_PATH = "docs/scenes/alchemist_lantern_study.hotspots.json";

const MOODS = Object.freeze({ scene: -1.0, day: 0.0, sunset: 0.5, night: 1.0 });
const ISO_YAW = Math.PI / 4;
const ISO_PITCH = Math.atan(Math.SQRT1_2);
const LEAK_RE = new RegExp("/" + "Users/|gh" + "p_|github_" + "pat_|sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|Bearer ");

let cachedMod = null;
let cachedWasm = null;
async function loadWasmModule() {
  if (cachedMod) return cachedMod;
  const bytes = fs.readFileSync(WASM_PATH);
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  cachedMod = { bytes: bytes.length, imports: imports.length, mod };
  return cachedMod;
}

async function loadWasm(fresh = false) {
  const m = await loadWasmModule();
  if (!fresh && cachedWasm) return cachedWasm;
  const instance = await WebAssembly.instantiate(m.mod, {});
  const entry = { bytes: m.bytes, imports: m.imports, ex: instance.exports };
  if (!fresh) cachedWasm = entry;
  return entry;
}

function safeIntInRange(v, min, max, fallback, name) {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`${name} must be an integer in ${min}..${max}`);
  }
  return v;
}

function safeNum(v, fallback, name) {
  if (v === undefined) return fallback;
  if (typeof v !== "number") throw new Error(`${name} must be a number`);
  return v;
}

function resolveWorkspacePath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.includes("\0")) {
    throw new Error("Invalid workspace-relative path");
  }
  const full = path.resolve(REPO_ROOT, relPath);
  const rel = path.relative(REPO_ROOT, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Path escapes workspace boundary");
  }
  return full;
}

function loadPipeText(args = {}) {
  if (typeof args.pipeCode === "string") {
    if (Buffer.byteLength(args.pipeCode, "utf8") > 65536) throw new Error("pipeCode exceeds 65536 bytes");
    return args.pipeCode;
  }
  const p = resolveWorkspacePath(args.pipePath || DEFAULT_PIPE_PATH);
  const txt = fs.readFileSync(p, "utf8");
  if (Buffer.byteLength(txt, "utf8") > 65536) throw new Error("pipe file exceeds 65536 bytes");
  return txt;
}

export function projectWorldToIsoPx(center, width, height, camera) {
  const { look, yaw = ISO_YAW, pitch = ISO_PITCH, zoom = 1.0, orthoScale = 3.8 } = camera;
  const dist = 12.0;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const ro = [look[0] - dist * cp * sy, look[1] - dist * cp * cy, look[2] + dist * sp];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const fwd = norm(sub(look, ro));
  const rgt = norm(cross(fwd, [0, 0, 1]));
  const upv = cross(rgt, fwd);
  const asp = width / height;
  const halfH = orthoScale / zoom;
  const halfW = halfH * asp;
  const rel = sub(center, ro);
  const nx = dot(rel, rgt) / halfW;
  const ny = dot(rel, upv) / halfH;
  return {
    px: Math.round(((nx + 1) * 0.5) * width - 0.5),
    py: Math.round(((1 - ny) * 0.5) * height - 0.5),
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(4));
}

export async function toolValidateScene(args = {}) {
  const pipeText = loadPipeText(args);
  const leakFound = LEAK_RE.test(pipeText);
  const lines = pipeText.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  const parts = new Set();
  const walls = new Set();
  for (const ln of lines) {
    const pm = ln.match(/part\(\s*([0-9]+)\s*\)/);
    if (pm) parts.add(Number(pm[1]));
    const wm = ln.match(/wall\(\s*([0-9]+)\s*\)/);
    if (wm) walls.add(Number(wm[1]));
  }
  let graphSummary = null;
  if (args.storyGraph !== undefined) {
    const leakGraph = LEAK_RE.test(JSON.stringify(args.storyGraph));
    if (leakGraph) throw new Error("Secret or local path leak detected in storyGraph");
    const g = readGraph(args.storyGraph);
    let hotspotCount = 0;
    for (const seg of g.segments.values()) hotspotCount += seg.hotspots.length;
    graphSummary = { segments: g.segments.size, choices: g.choices.length, endings: g.endings.size, hotspots: hotspotCount };
  }
  const wasm = await loadWasm();
  return {
    ok: !leakFound && wasm.imports === 0 && wasm.ex.comic_wasm_abi_version() === 2,
    leakFree: !leakFound,
    pipeBytes: Buffer.byteLength(pipeText, "utf8"),
    nonCommentLines: lines.length,
    distinctParts: [...parts].sort((a, b) => a - b),
    dollhouseWalls: [...walls].sort((a, b) => a - b),
    wasmBytes: wasm.bytes,
    wasmImports: wasm.imports,
    wasmAbiVersion: wasm.ex.comic_wasm_abi_version(),
    storyGraph: graphSummary,
  };
}

export async function toolPickPart(args = {}) {
  const pipeText = loadPipeText(args);
  const points = Array.isArray(args.points) ? args.points : [];
  if (points.length === 0 || points.length > 128) throw new Error("points must contain 1..128 entries");
  for (const pt of points) {
    if (!pt || typeof pt !== "object" || typeof pt.px !== "number" || typeof pt.py !== "number" || !Number.isFinite(pt.px) || !Number.isFinite(pt.py)) {
      throw new Error("Each point must have finite numeric px and py");
    }
  }
  const w = safeIntInRange(args.width, 1, 640, 384, "width");
  const h = safeIntInRange(args.height, 1, 480, 288, "height");
  const yaw = safeNum(args.yaw, ISO_YAW, "yaw");
  const pitch = safeNum(args.pitch, ISO_PITCH, "pitch");
  const zoom = safeNum(args.zoom, 1.0, "zoom");
  const projMode = safeIntInRange(args.projMode, 0, 1, 1, "projMode");
  const explodeT = safeNum(args.explodeT, 0.0, "explodeT");
  const cutAxis = safeIntInRange(args.cutAxis, 0, 3, 0, "cutAxis");
  const cutOffset = safeNum(args.cutOffset, 0.0, "cutOffset");
  const partMask = safeIntInRange(args.partMask, -2147483648, 2147483647, -1, "partMask");

  const { ex } = await loadWasm();
  const enc = new TextEncoder();
  const dslBytes = enc.encode(pipeText);
  const pagesBefore = ex.memory.buffer.byteLength / 65536;
  const pDsl = ex.alien_wasm_alloc(dslBytes.length);
  new Uint8Array(ex.memory.buffer, pDsl, dslBytes.length).set(dslBytes);
  const results = [];
  try {
    for (const pt of points) {
      const t0 = performance.now();
      const partId = ex.pick_pipe_part_at_px(
        pDsl, dslBytes.length, w, h, Number(pt.px), Number(pt.py),
        yaw, pitch, zoom, projMode, explodeT, cutAxis, cutOffset, partMask
      );
      const elapsedMs = Number((performance.now() - t0).toFixed(4));
      const row = { px: Number(pt.px), py: Number(pt.py), partId, elapsedMs };
      if (pt.expectedPartId !== undefined) row.match = partId === Number(pt.expectedPartId);
      results.push(row);
    }
  } finally {
    ex.alien_wasm_free(pDsl, dslBytes.length);
  }
  const pagesAfter = ex.memory.buffer.byteLength / 65536;
  return {
    ok: results.every((r) => r.match !== false),
    pagesBefore,
    pagesAfter,
    pageDelta: pagesAfter - pagesBefore,
    results,
  };
}

export async function toolRenderPreview(args = {}) {
  const pipeText = loadPipeText(args);
  const w = safeIntInRange(args.width, 1, 640, 160, "width");
  const h = safeIntInRange(args.height, 1, 480, 120, "height");
  const yaw = safeNum(args.yaw, ISO_YAW, "yaw");
  const pitch = safeNum(args.pitch, ISO_PITCH, "pitch");
  const zoom = safeNum(args.zoom, 1.0, "zoom");
  const projMode = safeIntInRange(args.projMode, 0, 1, 1, "projMode");
  const mood = String(args.mood ?? "sunset");
  if (!Object.hasOwn(MOODS, mood)) throw new Error(`Unknown mood: ${mood}`);
  const themeT = MOODS[mood];
  const fxStyle = safeIntInRange(args.fxStyle, 0, 3, 0, "fxStyle");

  const { ex } = await loadWasm();
  const dslBytes = new TextEncoder().encode(pipeText);
  const len = w * h * 4;
  const pagesBefore = ex.memory.buffer.byteLength / 65536;
  const pDsl = ex.alien_wasm_alloc(dslBytes.length);
  const pOut = ex.alien_wasm_alloc(len);
  new Uint8Array(ex.memory.buffer, pDsl, dslBytes.length).set(dslBytes);
  try {
    const t0 = performance.now();
    const primCount = ex.render_pipe_3d_diorama_rgba(
      pDsl, dslBytes.length, w, h, yaw, pitch, zoom, projMode,
      0.0, 0, 0.0, -1, 0, 0.0, themeT, pOut
    );
    if (fxStyle > 0) ex.apply_comic_fx_rgba(pOut, w, h, fxStyle);
    const elapsedMs = Number((performance.now() - t0).toFixed(3));
    const rgba = new Uint8Array(ex.memory.buffer, pOut, len);
    const pixelSha256 = crypto.createHash("sha256").update(rgba).digest("hex");
    let sumR = 0, sumG = 0, sumB = 0;
    for (let i = 0; i < len; i += 4) { sumR += rgba[i]; sumG += rgba[i + 1]; sumB += rgba[i + 2]; }
    const pxCount = w * h;
    return {
      ok: primCount >= 1,
      width: w,
      height: h,
      mood,
      projMode,
      primCount,
      elapsedMs,
      pixelSha256,
      meanRgb: [
        Number((sumR / pxCount).toFixed(2)),
        Number((sumG / pxCount).toFixed(2)),
        Number((sumB / pxCount).toFixed(2)),
      ],
      pagesBefore,
      pagesAfter: ex.memory.buffer.byteLength / 65536,
    };
  } finally {
    ex.alien_wasm_free(pDsl, dslBytes.length);
    ex.alien_wasm_free(pOut, len);
  }
}

export async function toolBenchmark(args = {}) {
  const hsPath = resolveWorkspacePath(args.hotspotsPath || DEFAULT_HOTSPOTS_PATH);
  const meta = JSON.parse(fs.readFileSync(hsPath, "utf8"));
  const pipeText = loadPipeText({ pipePath: meta.pipeFile });
  const iterations = safeIntInRange(args.iterations, 10, 500, 100, "iterations");
  // Fresh isolated instance for deterministic linear-memory growth & latency measurement
  const wasm = await loadWasm(true);
  const { ex } = wasm;
  const W = 384, H = 288;
  const { yaw, pitch, zoom, projMode } = meta.camera;
  const dslBytes = new TextEncoder().encode(pipeText);
  const pDsl = ex.alien_wasm_alloc(dslBytes.length);
  new Uint8Array(ex.memory.buffer, pDsl, dslBytes.length).set(dslBytes);

  const projected = meta.hotspots.map((hs) => ({
    partId: hs.partId,
    ...projectWorldToIsoPx(hs.center, W, H, meta.camera),
  }));

  const pickSamples = [];
  let exactHits = 0;
  let pagesBeforePicks = 0;
  try {
    // Warmup + accuracy pass
    for (const pt of projected) {
      const got = ex.pick_pipe_part_at_px(pDsl, dslBytes.length, W, H, pt.px, pt.py, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1);
      if (got === pt.partId) exactHits++;
    }
    pagesBeforePicks = ex.memory.buffer.byteLength / 65536;
    // 100+ consecutive picks: latency & 0-memory-growth pass
    for (let i = 0; i < iterations; i++) {
      const pt = projected[i % projected.length];
      const t0 = performance.now();
      ex.pick_pipe_part_at_px(pDsl, dslBytes.length, W, H, pt.px, pt.py, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1);
      pickSamples.push(performance.now() - t0);
    }
  } finally {
    ex.alien_wasm_free(pDsl, dslBytes.length);
  }
  const pagesAfterPick = ex.memory.buffer.byteLength / 65536;
  pickSamples.sort((a, b) => a - b);

  // Frame render benchmark at 64x48 (fast preview) and 160x120 (editor thumbnail)
  const benchRender = (rw, rh, runs) => {
    const rlen = rw * rh * 4;
    const pD = ex.alien_wasm_alloc(dslBytes.length);
    const pO = ex.alien_wasm_alloc(rlen);
    new Uint8Array(ex.memory.buffer, pD, dslBytes.length).set(dslBytes);
    const samples = [];
    try {
      ex.render_pipe_3d_diorama_rgba(pD, dslBytes.length, rw, rh, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1, 0, 0.0, 0.5, pO);
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        ex.render_pipe_3d_diorama_rgba(pD, dslBytes.length, rw, rh, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1, 0, 0.0, 0.5, pO);
        samples.push(performance.now() - t0);
      }
    } finally {
      ex.alien_wasm_free(pD, dslBytes.length);
      ex.alien_wasm_free(pO, rlen);
    }
    samples.sort((a, b) => a - b);
    return { p50: percentile(samples, 50), p95: percentile(samples, 95), p99: percentile(samples, 99) };
  };
  const render64x48LatencyMs = benchRender(64, 48, 10);
  const render160x120LatencyMs = benchRender(160, 120, 5);
  const pagesFinal = ex.memory.buffer.byteLength / 65536;

  return {
    ok: exactHits === projected.length && pagesAfterPick === pagesBeforePicks,
    wasmBytes: wasm.bytes,
    wasmImports: wasm.imports,
    pickLinearMemoryPages: pagesAfterPick,
    pickLinearMemoryKiB: pagesAfterPick * 64,
    wasmLinearMemoryPages: pagesFinal,
    wasmLinearMemoryKiB: pagesFinal * 64,
    pickMemoryGrowthPages: pagesAfterPick - pagesBeforePicks,
    hotspotAccuracy: `${exactHits}/${projected.length}`,
    pickIterations: iterations,
    pickLatencyMs: {
      p50: percentile(pickSamples, 50),
      p95: percentile(pickSamples, 95),
      p99: percentile(pickSamples, 99),
    },
    render64x48LatencyMs,
    render160x120LatencyMs,
  };
}

async function dispatchTool(name, args) {
  switch (name) {
    case "diorama_validate_scene": return toolValidateScene(args);
    case "diorama_pick_part": return toolPickPart(args);
    case "diorama_render_preview": return toolRenderPreview(args);
    case "diorama_benchmark": return toolBenchmark(args);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

function runStdioMcp() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const id = req.id ?? null;
    try {
      if (req.method === "initialize") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            serverInfo: { name: manifest.name, version: manifest.version },
            instructions: manifest.instructions,
            capabilities: { tools: {} },
          },
        });
      } else if (req.method === "notifications/initialized") {
        return;
      } else if (req.method === "tools/list") {
        send({ jsonrpc: "2.0", id, result: { tools: manifest.tools } });
      } else if (req.method === "tools/call") {
        const out = await dispatchTool(req.params?.name, req.params?.arguments || {});
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out },
        });
      } else {
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } });
      }
    } catch (err) {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: err.message || String(err) } });
    }
  });
}

function parseCliFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith("--")) {
      const k = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) out[k] = true;
      else { out[k] = next; i++; }
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || "benchmark";
  if (cmd === "--stdio" || cmd === "mcp-stdio") {
    runStdioMcp();
  } else {
    const flags = parseCliFlags(process.argv.slice(3));
    let res;
    if (cmd === "validate") {
      res = await toolValidateScene({ pipePath: flags.pipe });
    } else if (cmd === "pick") {
      res = await toolPickPart({
        pipePath: flags.pipe,
        width: flags.width ? Number(flags.width) : 384,
        height: flags.height ? Number(flags.height) : 288,
        points: [{ px: Number(flags.px ?? 194), py: Number(flags.py ?? 74) }],
      });
    } else if (cmd === "render") {
      res = await toolRenderPreview({
        pipePath: flags.pipe,
        width: flags.width ? Number(flags.width) : 160,
        height: flags.height ? Number(flags.height) : 120,
        mood: flags.mood || "sunset",
        fxStyle: flags.fx ? Number(flags.fx) : 0,
      });
    } else if (cmd === "benchmark") {
      res = await toolBenchmark({
        hotspotsPath: flags.hotspots,
        iterations: flags.iterations ? Number(flags.iterations) : 100,
      });
    } else {
      console.error("Usage: node scripts/diorama_mcp_tool.mjs <validate|pick|render|benchmark|--stdio>");
      process.exit(2);
    }
    console.log(JSON.stringify(res, null, 2));
    if (res.ok === false) process.exit(1);
  }
}
