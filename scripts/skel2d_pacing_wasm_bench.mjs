// Wave 6 verification & benchmark for lazy-loaded 0-import `docs/wasm/skel2d_pacing.wasm`.
// Asserts:
//   - 0 WASM imports, byte size < 32 KB (32,768 B), skel2d_pacing_abi_version === 1
//   - Exact IK/FK/sway & reader-pacing outputs + fail-closed NaN/Inf/bounds rejections
//   - 1,000 consecutive evals with 0 B steady linear-memory growth
//   - Records p50/p95 ms + Node RSS (writes benchmarks/wave6_wasm_perf_mem.json with --write)
// Run: node scripts/skel2d_pacing_wasm_bench.mjs [--wasm <path>] [--write]

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_WASM_BYTES = 32 * 1024;
const COMIC_RENDER_WASM = path.join(REPO_ROOT, "docs/wasm/comic_render.wasm");
const DEFAULT_WASM = path.join(REPO_ROOT, "docs/wasm/skel2d_pacing.wasm");
const DEFAULT_OUT = path.join(REPO_ROOT, "benchmarks/wave6_wasm_perf_mem.json");
const BASELINE_COMIC_BYTES = 65378;
const BASELINE_COMIC_SHA256 = "bc11dd67e78a59e35a3325914ea649d96fa7c562af9b7bc7b7a96a85e15f0052";

const args = process.argv.slice(2);
const writeJson = args.includes("--write");
const wasmIdx = args.indexOf("--wasm");
const wasmPath = wasmIdx >= 0 && args[wasmIdx + 1] ? path.resolve(args[wasmIdx + 1]) : DEFAULT_WASM;

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(4));
}

function near(got, want, tol, label) {
  assert.ok(Number.isFinite(got) && Math.abs(got - want) <= tol, `${label}: got=${got} want=${want} tol=${tol}`);
}

const rssStartBytes = process.memoryUsage().rss;

// 0. Guard core comic_render.wasm stays untouched vs origin/main 0c0e082
const comicBytes = fs.readFileSync(COMIC_RENDER_WASM);
const comicSha = crypto.createHash("sha256").update(comicBytes).digest("hex");
assert.equal(comicBytes.length, BASELINE_COMIC_BYTES, `comic_render.wasm size changed: ${comicBytes.length}`);
assert.equal(comicSha, BASELINE_COMIC_SHA256, `comic_render.wasm SHA-256 changed: ${comicSha}`);

// 1. Validate skel2d_pacing.wasm 0 imports, < 32 KB, ABI v1
const wasmBytes = fs.readFileSync(wasmPath);
const wasmSha = crypto.createHash("sha256").update(wasmBytes).digest("hex");
assert.ok(wasmBytes.length < MAX_WASM_BYTES, `skel2d_pacing.wasm ${wasmBytes.length} B must be < ${MAX_WASM_BYTES} B`);
const mod = new WebAssembly.Module(wasmBytes);
const imports = WebAssembly.Module.imports(mod);
const exportsList = WebAssembly.Module.exports(mod);
assert.equal(imports.length, 0, `Expected 0 WASM imports, got ${imports.length}`);

const instance = await WebAssembly.instantiate(mod, {});
const ex = instance.exports;
assert.equal(ex.skel2d_pacing_abi_version(), 1, "ABI version mismatch");
assert.equal(typeof ex.alien_wasm_alloc, "function");
assert.equal(typeof ex.alien_wasm_free, "function");

// 2. Functional & fail-closed ABI checks
const out32 = ex.alien_wasm_alloc(32);
const out16 = ex.alien_wasm_alloc(16);

assert.equal(ex.skel2d_solve_ik(3.0, 4.0, 3.0, 4.0, 1, out32), 0);
{
  const v = new Float64Array(ex.memory.buffer.slice(out32, out32 + 32));
  near(v[1], Math.PI / 2, 1e-5, "IK elbow +pi/2");
  near(v[2], 3.0, 1e-4, "IK endX");
  near(v[3], 4.0, 1e-4, "IK endY");
}
assert.equal(ex.skel2d_solve_ik(3.0, 4.0, 10.0, 0.0, 1, out32), 1, "IK clamped far");
assert.equal(ex.skel2d_solve_ik(5.0, 2.0, 0.5, 0.0, 1, out32), 2, "IK clamped near");
assert.equal(ex.skel2d_solve_ik(NaN, 4.0, 3.0, 2.0, 1, out32), -1, "IK NaN fail-closed");
assert.equal(ex.skel2d_solve_ik(3.0, 4.0, Infinity, 2.0, 1, out32), -1, "IK Inf fail-closed");
assert.equal(ex.skel2d_solve_ik(3.0, 4.0, 3.0, 2.0, 0, out32), -3, "IK bad bend-dir");
assert.equal(ex.skel2d_solve_ik(3.0, 4.0, 3.0, 2.0, 1, 0), -4, "IK null ptr");

assert.equal(ex.skel2d_fk_2bone(1.5, -2.0, 3.0, 4.0, 0.0, Math.PI / 2, out32), 0);
{
  const v = new Float64Array(ex.memory.buffer.slice(out32, out32 + 32));
  near(v[0], 4.5, 1e-5, "FK elbowX");
  near(v[1], -2.0, 1e-5, "FK elbowY");
  near(v[2], 4.5, 1e-5, "FK endX");
  near(v[3], 2.0, 1e-5, "FK endY");
}

assert.equal(ex.skel2d_step_sway(0.1, 0.2, 0.4, 50.0, 10.0, 3.0, 0.02, 1.2, out16), 0);
{
  const v = new Float64Array(ex.memory.buffer.slice(out16, out16 + 16));
  near(v[0], 0.1104, 1e-9, "sway nextAngle");
  near(v[1], 0.52, 1e-9, "sway nextVel");
}
assert.equal(ex.skel2d_step_sway(0.0, 0.0, 0.0, 50.0, 10.0, 0.0, NaN, 1.2, out16), -1, "sway NaN");

assert.equal(ex.pacing_score_cadence_bps(600, 100, 800, 4500, 0), 10000);
assert.equal(ex.pacing_dwell_bucket(3500), 2);
assert.equal(ex.pacing_retention_bps(1, 2, 3, 1, 1), 6062);
assert.equal(ex.pacing_cliffhanger_bps(10000, 10000, 2000, 1, 1, 0), 10000);
assert.equal(ex.pacing_cliffhanger_bps(10000, 10000, 2000, 1, 1, 1), 0, "leak hard 0 floor");
const digest1 = ex.pacing_telemetry_digest(7, 24, 2, 4, 12, 5, 1, 8800, 7600);
const digest2 = ex.pacing_telemetry_digest(7, 24, 2, 4, 12, 5, 1, 8800, 7600);
assert.equal(digest1, 1795324481, "FNV-1a-32 exact native/WASM/JS parity");
assert.equal(digest1, digest2);
assert.ok(digest1 >= 0 && digest1 <= 0x7fffffff);
assert.equal(ex.pacing_eval_packed(600, 100, 800, 4500, 0, 3500, 8000, 5000, 1500, 1, 1, 0) & 7, 2);

// 3. Warmup then 1,000-eval perf & steady linear-memory growth check (must be 0 B!)
const N = 1000;
for (let i = 0; i < 100; i++) {
  ex.skel2d_solve_ik(3.0, 4.0, 3.0 + (i % 5) * 0.1, 2.5, 1, out32);
  ex.skel2d_fk_2bone(0.0, 0.0, 3.0, 4.0, 0.25, 0.75, out32);
  ex.skel2d_step_sway(0.1, 0.2, 0.4, 50.0, 10.0, 3.0, 0.02, 1.2, out16);
  ex.pacing_eval_packed(600, 100, 800, 4500, 0, 3500, 8000, 5000, 1500, 1, 1, 0);
}
const memBefore = ex.memory.buffer.byteLength;

const ikMs = [];
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const st = ex.skel2d_solve_ik(3.0, 4.0, 2.5 + (i % 10) * 0.15, 2.0, i % 2 === 0 ? 1 : -1, out32);
  ikMs.push(performance.now() - t0);
  assert.ok(st >= 0);
}

const fkMs = [];
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const st = ex.skel2d_fk_2bone(0.0, 0.0, 3.0, 4.0, 0.1 + i * 0.001, 0.5, out32);
  fkMs.push(performance.now() - t0);
  assert.equal(st, 0);
}

const swayMs = [];
let ang = 0.05;
let vel = 0.0;
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const st = ex.skel2d_step_sway(ang, vel, 0.25, 50.0, 10.0, 2.0, 0.016, 1.2, out16);
  swayMs.push(performance.now() - t0);
  assert.ok(st >= 0);
  const v = new Float64Array(ex.memory.buffer.slice(out16, out16 + 16));
  ang = v[0];
  vel = v[1];
}

const pacingMs = [];
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const pk = ex.pacing_eval_packed(600, 100, 800, 4500, i % 2, 1000 + (i % 10) * 1000, 8000, 5000, 1500, 1, 1, 0);
  pacingMs.push(performance.now() - t0);
  assert.ok(pk >= 0);
}

const memAfter = ex.memory.buffer.byteLength;
const linearMemGrowthBytes = memAfter - memBefore;
assert.equal(linearMemGrowthBytes, 0, `Linear memory grew by ${linearMemGrowthBytes} B over ${N * 4} evals`);

ex.alien_wasm_free(out32, 32);
ex.alien_wasm_free(out16, 16);

ikMs.sort((a, b) => a - b);
fkMs.sort((a, b) => a - b);
swayMs.sort((a, b) => a - b);
pacingMs.sort((a, b) => a - b);

const rssEndBytes = process.memoryUsage().rss;

const report = {
  schema: "aikit.comic.wave6.wasm_bench/v1",
  wasmModule: "docs/wasm/skel2d_pacing.wasm",
  wasmBytes: wasmBytes.length,
  wasmLimitBytes: MAX_WASM_BYTES,
  wasmSha256: wasmSha,
  imports: imports.length,
  exports: exportsList.length,
  abiVersion: ex.skel2d_pacing_abi_version(),
  coreComicRenderWasmBytes: comicBytes.length,
  coreComicRenderWasmSha256: comicSha,
  coreComicRenderUnchanged: comicBytes.length === BASELINE_COMIC_BYTES && comicSha === BASELINE_COMIC_SHA256,
  iterations: N,
  linearMemBeforeBytes: memBefore,
  linearMemAfterBytes: memAfter,
  linearMemGrowthBytes,
  timingsMs: {
    skel2dSolveIk: { p50: percentile(ikMs, 50), p95: percentile(ikMs, 95) },
    skel2dFk2Bone: { p50: percentile(fkMs, 50), p95: percentile(fkMs, 95) },
    skel2dStepSway: { p50: percentile(swayMs, 50), p95: percentile(swayMs, 95) },
    pacingEvalPacked: { p50: percentile(pacingMs, 50), p95: percentile(pacingMs, 95) },
  },
  nodeRssStartBytes: rssStartBytes,
  nodeRssEndBytes: rssEndBytes,
  nodeRssStartMiB: Number((rssStartBytes / (1024 * 1024)).toFixed(3)),
  nodeRssEndMiB: Number((rssEndBytes / (1024 * 1024)).toFixed(3)),
  sampleDigestU31: digest1,
};

if (writeJson) {
  fs.mkdirSync(path.dirname(DEFAULT_OUT), { recursive: true });
  fs.writeFileSync(DEFAULT_OUT, JSON.stringify(report, null, 2) + "\n", "utf8");
}

console.log(
  `SKEL2D_PACING_WASM_BENCH_PASS bytes=${report.wasmBytes}B (<32KB) imports=0 exports=${report.exports} abi=v${report.abiVersion} ` +
    `mem_growth=${report.linearMemGrowthBytes}B ` +
    `ik_p50=${report.timingsMs.skel2dSolveIk.p50}ms/p95=${report.timingsMs.skel2dSolveIk.p95}ms ` +
    `fk_p50=${report.timingsMs.skel2dFk2Bone.p50}ms/p95=${report.timingsMs.skel2dFk2Bone.p95}ms ` +
    `sway_p50=${report.timingsMs.skel2dStepSway.p50}ms/p95=${report.timingsMs.skel2dStepSway.p95}ms ` +
    `pacing_p50=${report.timingsMs.pacingEvalPacked.p50}ms/p95=${report.timingsMs.pacingEvalPacked.p95}ms ` +
    `rss=${report.nodeRssStartMiB}->${report.nodeRssEndMiB}MiB`
);
