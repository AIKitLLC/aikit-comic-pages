// Node.js ABI + perf + linear-memory growth + RSS benchmark for camera_rail_patch.wasm.
// Writes SSOT JSON to benchmarks/wave5_wasm_perf_mem.json.
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const repoRoot = path.resolve(import.meta.dirname, "..");
const leafWasmPath = path.join(repoRoot, "docs/wasm/camera_rail_patch.wasm");
const comicWasmPath = path.join(repoRoot, "docs/wasm/comic_render.wasm");
const outPath = path.join(repoRoot, "benchmarks/wave5_wasm_perf_mem.json");

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(4));
}

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT_FAIL: " + msg);
}

const leafBytes = fs.readFileSync(leafWasmPath);
const comicBytes = fs.readFileSync(comicWasmPath);
assert(leafBytes.length < 32768, `camera_rail_patch.wasm >= 32768 B (${leafBytes.length})`);
assert(comicBytes.length <= 98304, `comic_render.wasm exceeds 96 KiB (${comicBytes.length} > 98304)`);

const mod = new WebAssembly.Module(leafBytes);
const imports = WebAssembly.Module.imports(mod);
assert(imports.length === 0, `Expected 0 imports, got ${imports.length}`);

const { instance } = await WebAssembly.instantiate(leafBytes, {});
const ex = instance.exports;

assert(ex.camera_rail_patch_abi_version() === 1, "ABI version mismatch");
assert(Math.abs(ex.cr_eval_catmull_rom_f64(2.0, 7.0, 19.0, 5.0, 0.5) - 14.1875) < 1e-6, "catmull-rom mismatch");
assert(ex.cr_eval_progress_bps(250, 100, 500, 0) === 3750, "progress bps mismatch");
assert(ex.cr_eval_channel_x100(2.0, 7.0, 19.0, 5.0, 300, 100, 500, 0, 0) === 1419, "channel x100 mismatch");
assert(ex.cp_validate_pin_bps(5000, 5000, 1000, 1200, 5000) === 0, "valid pin bps");
assert(ex.cp_validate_pin_bps(10001, 5000, 1000, 1200, 5000) === 1, "invalid u bps");
assert(ex.cp_validate_pin_f64(Number.NaN, 0.5, 0.1, 100, 1000) === 6, "NaN pin f64");
assert(ex.cp_overlap_guard(5000, 5000, 1000, 1000, 5500, 5000, 1000, 1200, 200) === 1, "overlap guard hit");
assert(ex.cp_overlap_guard(5000, 5000, 1000, 1000, 5500, 5000, 1000, 1201, 200) === 0, "overlap guard miss");

// Test cp_emit_patch_json_into + zero-leak rejection (fragmented input string)
const enc = new TextEncoder();
const dec = new TextDecoder();
const allocFn = ex.alien_wasm_alloc;
const freeFn = ex.alien_wasm_free;
const noteVi = enc.encode("Chỉnh đèn lồng");
const noteEn = enc.encode("Tune lantern light");
const leakEn = enc.encode("/" + "Us" + "ers/alice/secret");
const outCap = 512;

const pVi = allocFn(noteVi.length);
const pEn = allocFn(noteEn.length);
const pLeak = allocFn(leakEn.length);
const pOut = allocFn(outCap);
new Uint8Array(ex.memory.buffer, pVi, noteVi.length).set(noteVi);
new Uint8Array(ex.memory.buffer, pEn, noteEn.length).set(noteEn);
new Uint8Array(ex.memory.buffer, pLeak, leakEn.length).set(leakEn);

const validLen = ex.cp_emit_patch_json_into(3, 4500, 6000, 800, 1250, 5000, 1525, -1200, 150, 4500, pVi, noteVi.length, pEn, noteEn.length, pOut, outCap);
assert(validLen > 0, `expected valid JSON length, got ${validLen}`);
const validJson = JSON.parse(dec.decode(new Uint8Array(ex.memory.buffer, pOut, validLen)));
assert(validJson.ok === true && validJson.schema === "pipe.patch.v2" && validJson.partId === 3, "valid patch JSON fields");

const leakLen = ex.cp_emit_patch_json_into(3, 4500, 6000, 800, 1250, 5000, 1525, -1200, 150, 4500, pVi, noteVi.length, pLeak, leakEn.length, pOut, outCap);
assert(leakLen > 0, `expected fail-closed JSON length, got ${leakLen}`);
const leakJson = JSON.parse(dec.decode(new Uint8Array(ex.memory.buffer, pOut, leakLen)));
assert(leakJson.ok === false && leakJson.errorCode === 9, "leak patch JSON rejected with code 9");

// Record cold-start memory, then warm up Alien's generational GC arena to steady state
const coldLinearMemBytes = ex.memory.buffer.byteLength;
for (let i = 0; i < 8000; i++) {
  ex.cr_eval_pose_channel_f64(2.0, 7.0, 19.0, 5.0, i % 5000, 0, 5000, i % 5, i % 4);
  ex.cp_validate_pin_bps(4000, 5000, 800, i % 5000, 5000);
  ex.cp_emit_patch_json_into(i % 30, 4500, 6000, 800, 1250, 5000, 1525, -1200, 150, 4500, pVi, noteVi.length, pEn, noteEn.length, pOut, outCap);
}
const memBeforeBytes = ex.memory.buffer.byteLength;
const rssBeforeBytes = process.memoryUsage().rss;

const evals = 1000;
const railSamplesMs = [];
const pinSamplesMs = [];
const emitSamplesMs = [];

for (let i = 0; i < evals; i++) {
  const t0 = performance.now();
  const v = ex.cr_eval_pose_channel_f64(2.0, 7.0, 19.0, 5.0, (i * 5) % 5001, 0, 5000, i % 5, 0);
  const t1 = performance.now();
  if (!Number.isFinite(v)) throw new Error("non-finite rail value");
  railSamplesMs.push(t1 - t0);

  const p0 = performance.now();
  const rc = ex.cp_validate_pin_bps(3000 + (i % 3000), 4000 + (i % 2000), 500, i % 5001, 5000);
  const p1 = performance.now();
  if (rc !== 0) throw new Error("unexpected pin rc: " + rc);
  pinSamplesMs.push(p1 - p0);

  const e0 = performance.now();
  const jl = ex.cp_emit_patch_json_into(i % 30, 4500, 6000, 800, 1250, 5000, 1525, -1200, 150, 4500, pVi, noteVi.length, pEn, noteEn.length, pOut, outCap);
  const e1 = performance.now();
  if (jl <= 0) throw new Error("unexpected emit len: " + jl);
  emitSamplesMs.push(e1 - e0);
}

const memAfterBytes = ex.memory.buffer.byteLength;
const rssAfterBytes = process.memoryUsage().rss;
const linearMemGrowthBytes = memAfterBytes - memBeforeBytes;

freeFn(pVi, noteVi.length);
freeFn(pEn, noteEn.length);
freeFn(pLeak, leakEn.length);
freeFn(pOut, outCap);

assert(linearMemGrowthBytes === 0, `expected 0 B linear memory growth, got ${linearMemGrowthBytes}`);

railSamplesMs.sort((a, b) => a - b);
pinSamplesMs.sort((a, b) => a - b);
emitSamplesMs.sort((a, b) => a - b);

const report = {
  schema: "aikit.wave5.wasm_perf_mem/v1",
  module: "docs/wasm/camera_rail_patch.wasm",
  abiVersion: ex.camera_rail_patch_abi_version(),
  wasmBytes: leafBytes.length,
  wasmBudgetBytes: 32768,
  comicRenderWasmBytes: comicBytes.length,
  comicRenderWasmBudgetBytes: 98304,
  importsCount: imports.length,
  exportsCount: WebAssembly.Module.exports(mod).length,
  evals,
  warmupIters: 8000,
  coldLinearMemoryBytes: coldLinearMemBytes,
  linearMemoryBeforeBytes: memBeforeBytes,
  linearMemoryAfterBytes: memAfterBytes,
  linearMemoryGrowthBytes: linearMemGrowthBytes,
  nodeRssBeforeMiB: Number((rssBeforeBytes / (1024 * 1024)).toFixed(3)),
  nodeRssAfterMiB: Number((rssAfterBytes / (1024 * 1024)).toFixed(3)),
  cameraRailEvalMs: {
    p50: percentile(railSamplesMs, 50),
    p95: percentile(railSamplesMs, 95),
    max: Number(railSamplesMs[railSamplesMs.length - 1].toFixed(4)),
  },
  circlePinValidateMs: {
    p50: percentile(pinSamplesMs, 50),
    p95: percentile(pinSamplesMs, 95),
    max: Number(pinSamplesMs[pinSamplesMs.length - 1].toFixed(4)),
  },
  circlePatchEmitJsonMs: {
    p50: percentile(emitSamplesMs, 50),
    p95: percentile(emitSamplesMs, 95),
    max: Number(emitSamplesMs[emitSamplesMs.length - 1].toFixed(4)),
  },
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
console.log("WASM_WAVE5_BENCH_OK", JSON.stringify(report));
