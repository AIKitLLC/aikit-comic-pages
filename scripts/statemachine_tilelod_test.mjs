// End-to-end verification for Issue #15 (Run #4):
//   - 0-import comic_render.wasm <= 96 KiB, ABI v2, bit-exact render_pipe_3d_rgba SHA-256
//   - 1,000 consecutive statemachine + tilelod + pick ticks with 0 linear memory page growth
//   - DoS oversized input rejections in < 0.5 ms
//   - Interactive 2-Tier Dollhouse Draft/Tile-LOD renderer p50 <= 8.0 ms, p95 <= 16.0 ms (< 16.67 ms)
//   - MCP stdio smoke tests for comic.statemachine.eval and comic.tilelod.plan + structured error codes
// Run: node scripts/statemachine_tilelod_test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DIORAMA_SM_SPEC,
  encodeStateMachinePolicy,
  parsePipeForRenderer,
  renderDioramaDraft2D,
} from "../docs/js/diorama-gl.js";
import { toolStateMachineEval, toolTileLodPlan } from "./diorama_mcp_tool.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = path.join(REPO_ROOT, "docs/wasm/comic_render.wasm");
const MAX_WASM_BYTES = 96 * 1024;
const BASELINE_PIXEL_SHA256 = "db8af1fde376ee05ddb2be6a6bc734bb09c688aac7da1410ebfe3a219560020b";

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(4));
}

// 1. WASM binary budget <= 96 KiB, 0 imports, ABI v2, exact baseline SHA-256 parity
const wasmBytes = fs.readFileSync(WASM_PATH);
assert.ok(wasmBytes.length <= MAX_WASM_BYTES, `WASM ${wasmBytes.length} B exceeds 96 KiB (${MAX_WASM_BYTES} B)`);
const mod = new WebAssembly.Module(wasmBytes);
assert.equal(WebAssembly.Module.imports(mod).length, 0, "Expected 0 WASM imports");
const instance = await WebAssembly.instantiate(mod, {});
const ex = instance.exports;
assert.equal(ex.comic_wasm_abi_version(), 2, "ABI v2 mismatch");
assert.equal(typeof ex.sm_validate_policy, "function");
assert.equal(typeof ex.sm_eval_tick, "function");
assert.equal(typeof ex.tilelod_plan_frame, "function");
assert.equal(typeof ex.pick_pipe_part_at_px, "function");

{
  const dsl = 'world(top="#0a1628", horizon="#1e3a5f")\ncamera(0,-6,2, 0,0,1, fov=45)\nsphere(0.8) | move(0,0,1) | color=#ffaa22\nbox(2,2,0.2) | move(0,0,0) | color=#336699';
  const dslBytes = new TextEncoder().encode(dsl);
  const w = 64, h = 48, len = w * h * 4;
  const pDsl = ex.alien_wasm_alloc(dslBytes.length);
  const pOut = ex.alien_wasm_alloc(len);
  new Uint8Array(ex.memory.buffer, pDsl, dslBytes.length).set(dslBytes);
  const prims = ex.render_pipe_3d_rgba(pDsl, dslBytes.length, w, h, 0.2, 0.1, 1.0, pOut);
  assert.equal(prims, 2);
  const sha = crypto.createHash("sha256").update(new Uint8Array(ex.memory.buffer, pOut, len)).digest("hex");
  assert.equal(sha, BASELINE_PIXEL_SHA256, "render_pipe_3d_rgba SHA-256 parity broke");
  ex.alien_wasm_free(pDsl, dslBytes.length);
  ex.alien_wasm_free(pOut, len);
}

// 2. Fresh isolated WASM instance: 1,000 consecutive statemachine + tilelod + pick ticks -> 0 memory growth
const freshInst = await WebAssembly.instantiate(mod, {});
const fex = freshInst.exports;
const policy = encodeStateMachinePolicy(DEFAULT_DIORAMA_SM_SPEC);
assert.ok(policy.length <= 1024, "Default policy must fit <= 1024 B");
const pipeText = fs.readFileSync(path.join(REPO_ROOT, "docs/scenes/alchemist_lantern_study.pipe"), "utf8");
const pipeBytes = new TextEncoder().encode(pipeText);

const inWords = new Int32Array([1, 1, 6500]);
const dirtyWords = new Int32Array(32 * 4);
for (let i = 0; i < 32; i++) {
  dirtyWords[i * 4] = (i % 8) * 128;
  dirtyWords[i * 4 + 1] = Math.floor(i / 8) * 144;
  dirtyWords[i * 4 + 2] = 48;
  dirtyWords[i * 4 + 3] = 48;
}

const pPol = fex.alien_wasm_alloc(policy.length);
const pIn = fex.alien_wasm_alloc(inWords.byteLength);
const pDirty = fex.alien_wasm_alloc(dirtyWords.byteLength);
const pPipe = fex.alien_wasm_alloc(pipeBytes.length);
new Uint8Array(fex.memory.buffer, pPol, policy.length).set(policy);
new Uint8Array(fex.memory.buffer, pIn, inWords.byteLength).set(new Uint8Array(inWords.buffer));
new Uint8Array(fex.memory.buffer, pDirty, dirtyWords.byteLength).set(new Uint8Array(dirtyWords.buffer));
new Uint8Array(fex.memory.buffer, pPipe, pipeBytes.length).set(pipeBytes);

assert.equal(fex.sm_validate_policy(pPol, policy.length), 0, "Default SM policy must validate");

// Warmup once so initial GC arena settles, then enforce strictly 0 growth across 1,000 consecutive ticks!
for (let i = 0; i < 20; i++) {
  fex.sm_eval_tick(pPol, policy.length, 0, pIn, 3, 8);
  fex.tilelod_plan_frame(1280, 720, 32, pDirty, 32, 420, 280, 1, 16667, 20, 500);
  fex.pick_pipe_part_at_px(pPipe, pipeBytes.length, 384, 288, 194, 74, Math.PI / 4, Math.atan(Math.SQRT1_2), 1.0, 1, 0.0, 0, 0.0, -1);
}
const pagesBefore1000 = fex.memory.buffer.byteLength / 65536;
for (let i = 0; i < 1000; i++) {
  const smPk = fex.sm_eval_tick(pPol, policy.length, 0, pIn, 3, 8);
  assert.equal(smPk & 63, 1, "Click Lantern (part 1) from state 0 -> state 1");
  assert.equal((smPk >> 10) & 15, 1, "Action set_prop_mood (1)");
  assert.equal((smPk >> 14) & 255, 1, "Mood sunset (1)");

  const tlPk = fex.tilelod_plan_frame(1280, 720, 32, pDirty, 32, 420, 280, 1, 16667, 20, 500);
  assert.equal(tlPk & 1, 0, "Interacting selects Tier-0 Draft");
  assert.ok(((tlPk >> 11) & 1023) > 0, "Dirty tiles must be > 0");

  const picked = fex.pick_pipe_part_at_px(pPipe, pipeBytes.length, 384, 288, 194, 74, Math.PI / 4, Math.atan(Math.SQRT1_2), 1.0, 1, 0.0, 0, 0.0, -1);
  assert.equal(picked, 1);
}
const pagesAfter1000 = fex.memory.buffer.byteLength / 65536;
assert.equal(pagesAfter1000, pagesBefore1000, `Linear memory grew over 1000 ticks: ${pagesBefore1000} -> ${pagesAfter1000}`);

// Isolated warmed-up WASM latency measurements (1,000 samples, no pick_pipe_part_at_px GC interference)
for (let i = 0; i < 50; i++) {
  fex.sm_eval_tick(pPol, policy.length, 0, pIn, 3, 8);
  fex.tilelod_plan_frame(1280, 720, 32, pDirty, 32, 420, 280, 1, 16667, 20, 500);
}
const smSamples = [];
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now();
  const smPk = fex.sm_eval_tick(pPol, policy.length, 0, pIn, 3, 8);
  smSamples.push(performance.now() - t0);
  assert.equal(smPk & 63, 1);
}
const tlSamples = [];
for (let i = 0; i < 1000; i++) {
  const t1 = performance.now();
  const tlPk = fex.tilelod_plan_frame(1280, 720, 32, pDirty, 32, 420, 280, 1, 16667, 20, 500);
  tlSamples.push(performance.now() - t1);
  assert.equal(tlPk & 1, 0);
}

// DoS oversized inputs rejected deterministically in < 0.5 ms
const tDos0 = performance.now();
assert.equal(fex.sm_validate_policy(pPol, 2048), -6, "Oversized policy >1024B rejected");
assert.equal(fex.sm_eval_tick(pPol, policy.length, 0, pIn, 64, 8), -3, "Inputs >32 rejected");
assert.equal(fex.tilelod_plan_frame(8192, 720, 32, pDirty, 32, 0, 0, 1, 16667, 20, 500), -1, "Width >4096 rejected");
assert.equal(fex.tilelod_plan_frame(1280, 720, 4, pDirty, 32, 0, 0, 1, 16667, 20, 500), -2, "TileSize <8 rejected");
assert.equal(fex.tilelod_plan_frame(1280, 720, 32, pDirty, 200, 0, 0, 1, 16667, 20, 500), -3, "DirtyRects >128 rejected");
assert.equal(fex.tilelod_plan_frame(1280, 720, 32, pDirty, 32, 0, 0, 1, 0, 20, 500), -4, "Budget <=0 rejected");
const dosMs = performance.now() - tDos0;
assert.ok(dosMs < 0.5, `DoS rejections took ${dosMs.toFixed(4)} ms (limit < 0.5 ms)`);

fex.alien_wasm_free(pPol, policy.length);
fex.alien_wasm_free(pIn, inWords.byteLength);
fex.alien_wasm_free(pDirty, dirtyWords.byteLength);
fex.alien_wasm_free(pPipe, pipeBytes.length);

smSamples.sort((a, b) => a - b);
tlSamples.sort((a, b) => a - b);

// 3. Interactive 60fps 2-Tier Dollhouse Draft Renderer benchmark (p50 <= 8.0ms, p95 <= 16.0ms)
const parsedScene = parsePipeForRenderer(pipeText);
assert.ok(parsedScene.prims.length >= 14, "Parsed diorama primitives");
// Realistic Canvas2D command sink exercising every projection, path, gradient, and shading call
let drawOps = 0;
const mockCtx = {
  fillStyle: "",
  strokeStyle: "",
  lineWidth: 1,
  save() { drawOps++; },
  restore() { drawOps++; },
  beginPath() { drawOps++; },
  closePath() { drawOps++; },
  moveTo() { drawOps++; },
  lineTo() { drawOps++; },
  rect() { drawOps++; },
  clip() { drawOps++; },
  arc() { drawOps++; },
  ellipse() { drawOps++; },
  fill() { drawOps++; },
  stroke() { drawOps++; },
  fillRect() { drawOps++; },
  createLinearGradient() {
    drawOps++;
    return { addColorStop() { drawOps++; } };
  },
};
// Warmup V8 JIT before timing 120 interactive frames
for (let i = 0; i < 20; i++) {
  renderDioramaDraft2D(mockCtx, 384, 288, parsedScene, {
    yaw: Math.PI / 4 + i * 0.02,
    pitch: Math.atan(Math.SQRT1_2),
    zoom: 1.0,
    themeT: (i % 3) * 0.5,
    selectedPartId: i % 10,
  });
}
const draftSamples = [];
for (let i = 0; i < 120; i++) {
  const t0 = performance.now();
  const r = renderDioramaDraft2D(mockCtx, 384, 288, parsedScene, {
    yaw: Math.PI / 4 + i * 0.02,
    pitch: Math.atan(Math.SQRT1_2),
    zoom: 1.0,
    themeT: (i % 3) * 0.5,
    selectedPartId: i % 10,
  });
  draftSamples.push(performance.now() - t0);
  assert.equal(r.tier, 0);
  assert.ok(r.facesDrawn >= 20);
}
draftSamples.sort((a, b) => a - b);
const draftP50 = percentile(draftSamples, 50);
const draftP95 = percentile(draftSamples, 95);
const draftP99 = percentile(draftSamples, 99);
assert.ok(draftP50 <= 8.0, `Draft p50 ${draftP50} ms exceeded 8.0 ms`);
assert.ok(draftP95 <= 16.0, `Draft p95 ${draftP95} ms exceeded 16.0 ms (<16.67ms 60fps)`);

// 4. Direct MCP tool functions + structured error codes
const smRes = await toolStateMachineEval({ curState: 0, inputs: [1, 1, 6500], maxSteps: 8 });
assert.equal(smRes.ok, true);
assert.equal(smRes.state, 1);
assert.equal(smRes.actionName, "set_prop_mood");
assert.equal(smRes.policyBytes, 72);
await assert.rejects(() => toolStateMachineEval({ curState: 0, policyHex: "aa".repeat(1025) }), /ERR_DOS_LIMIT/);
await assert.rejects(() => toolStateMachineEval({ curState: 0, inputs: Array(33).fill(0) }), /ERR_DOS_LIMIT/);
await assert.rejects(() => toolStateMachineEval({ curState: 0, policy: { numStates: 4, initialState: 0, numInputs: 1, transitions: [{ from: 9, to: 0, op: 0 }] } }), /ERR_POLICY_INVALID/);
await assert.rejects(() => toolStateMachineEval({ curState: 0, policy: { numStates: 4, initialState: 0, numInputs: 1, transitions: [{ from: 0, to: 1, op: 9 }] } }), /ERR_POLICY_INVALID/);
await assert.rejects(() => toolTileLodPlan({ width: 1280, height: 720, isInteracting: "yes" }), /ERR_INVALID_INPUT/);

const tlRes = await toolTileLodPlan({
  width: 1280,
  height: 720,
  tileSize: 32,
  dirtyRects: [{ x: 64, y: 64, w: 64, h: 64 }],
  hotPx: 70,
  hotPy: 70,
  isInteracting: false,
  budgetUs: 16667,
});
assert.equal(tlRes.ok, true);
assert.equal(tlRes.tier, 1);
assert.equal(tlRes.dirtyTiles, 4);
await assert.rejects(() => toolTileLodPlan({ width: 5000, height: 720 }), /ERR_DOS_LIMIT/);

// 5. Stdio JSON-RPC 2.0 MCP smoke test for comic.statemachine.eval & comic.tilelod.plan
const mcpReplies = await new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, "scripts/diorama_mcp_tool.mjs"), "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "", err = "";
  proc.stdout.on("data", (d) => { out += d.toString("utf8"); });
  proc.stderr.on("data", (d) => { err += d.toString("utf8"); });
  proc.on("error", reject);
  proc.on("close", (code) => {
    if (code !== 0) return reject(new Error(`MCP exited ${code}: ${err}`));
    resolve(out.trim().split("\n").map((l) => JSON.parse(l)));
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "comic.statemachine.eval", arguments: { curState: 0, inputs: [8, 1, 0], maxSteps: 8 } } }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "comic.tilelod.plan", arguments: { width: 1280, height: 720, tileSize: 32, dirtyRects: [{ x: 0, y: 0, w: 64, h: 64 }], isInteracting: true } } }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "comic.tilelod.plan", arguments: { width: 9000, height: 720 } } }) + "\n");
  proc.stdin.end();
});
assert.equal(mcpReplies.length, 4);
assert.equal(mcpReplies[0].result.tools.length, 8);
assert.equal(mcpReplies[1].result.structuredContent.state, 3);
assert.equal(mcpReplies[1].result.structuredContent.actionName, "set_prop_mood");
assert.equal(mcpReplies[2].result.structuredContent.tier, 0);
assert.equal(mcpReplies[3].error.data.errorCode, "ERR_DOS_LIMIT");

console.log(
  `STATEMACHINE_TILELOD_TEST_PASS wasm=${wasmBytes.length}B (<=96KiB) 0_imports pages_1000ticks=${pagesBefore1000}->${pagesAfter1000} ` +
  `wasm_sm_p50=${percentile(smSamples, 50)}ms wasm_sm_p95=${percentile(smSamples, 95)}ms wasm_sm_p99=${percentile(smSamples, 99)}ms ` +
  `wasm_tl_p50=${percentile(tlSamples, 50)}ms wasm_tl_p95=${percentile(tlSamples, 95)}ms wasm_tl_p99=${percentile(tlSamples, 99)}ms ` +
  `draft_p50=${draftP50}ms draft_p95=${draftP95}ms draft_p99=${draftP99}ms dos_reject=${dosMs.toFixed(4)}ms drawOps=${drawOps}`
);
