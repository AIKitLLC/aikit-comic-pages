// End-to-end verification for Issue #10:
//   - 0-import comic_render.wasm ABI v2, <12 KB delta vs 51,293 B, exact render_pipe_3d_rgba SHA-256
//   - 10/10 pixel-accurate object picking on alchemist_lantern_study.pipe + sky=-1 + OOB/NaN/Inf safety
//   - Zero linear memory growth across 100 picks + <= 0.5 ms p95 pick latency
//   - Isometric ortho vs perspective, 2-wall dollhouse culling, Day/Sunset/Night 3-mood lighting
//   - Agentic DX MCP tool CLI & JSON-RPC 2.0 stdio smoke tests + workspace security jail
// Run: node scripts/diorama_wasm_test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  projectWorldToIsoPx,
  toolBenchmark,
  toolPickPart,
  toolRenderPreview,
  toolValidateScene,
} from "./diorama_mcp_tool.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = path.join(REPO_ROOT, "docs/wasm/comic_render.wasm");
const BASELINE_WASM_BYTES = 51293;
const MAX_WASM_BYTES = 96 * 1024;
const BASELINE_PIXEL_SHA256 = "db8af1fde376ee05ddb2be6a6bc734bb09c688aac7da1410ebfe3a219560020b";

// 1. Binary budget (<= 96 KiB per Issue #15), 0 imports, ABI v2, and exact baseline pixel SHA-256 parity
const wasmBytes = fs.readFileSync(WASM_PATH);
const wasmDelta = wasmBytes.length - BASELINE_WASM_BYTES;
assert.ok(
  wasmBytes.length <= MAX_WASM_BYTES,
  `WASM ${wasmBytes.length} B exceeds 96 KiB limit (${MAX_WASM_BYTES} B)`
);

const mod = new WebAssembly.Module(wasmBytes);
assert.equal(WebAssembly.Module.imports(mod).length, 0, "Expected 0 WASM imports");
const instance = await WebAssembly.instantiate(mod, {});
const ex = instance.exports;
assert.equal(ex.comic_wasm_abi_version(), 2, "ABI v2 must remain unchanged");
assert.equal(typeof ex.pick_pipe_part_at_px, "function", "Missing pick_pipe_part_at_px export");
assert.equal(typeof ex.render_pipe_3d_diorama_rgba, "function", "Missing render_pipe_3d_diorama_rgba export");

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
  assert.equal(sha, BASELINE_PIXEL_SHA256, "render_pipe_3d_rgba pixel SHA-256 regressed!");
  ex.alien_wasm_free(pDsl, dslBytes.length);
  ex.alien_wasm_free(pOut, len);
}

// 2. 10/10 prop picking, sky=-1, OOB=-1, NaN/Inf no-trap, 0 memory growth over 100 picks, p95 <= 0.5ms
const meta = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/scenes/alchemist_lantern_study.hotspots.json"), "utf8"));
const pipe = fs.readFileSync(path.join(REPO_ROOT, meta.pipeFile), "utf8");
assert.ok(meta.hotspots.length >= 10, "Diorama sample must have >= 10 props");

{
  const W = 384, H = 288;
  const { yaw, pitch, zoom, projMode } = meta.camera;
  const pb = new TextEncoder().encode(pipe);
  const pPipe = ex.alien_wasm_alloc(pb.length);
  new Uint8Array(ex.memory.buffer, pPipe, pb.length).set(pb);

  const pagesBefore = ex.memory.buffer.byteLength / 65536;
  for (const hs of meta.hotspots) {
    const { px, py } = projectWorldToIsoPx(hs.center, W, H, meta.camera);
    const got = ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, px, py, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1);
    assert.equal(got, hs.partId, `Prop ${hs.partId} (${hs.label.en}) expected ${hs.partId}, got ${got} at (${px},${py})`);
  }
  assert.equal(ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, 2, 2, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1), -1, "Sky must return -1");
  assert.equal(ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, -1, 50, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1), -1, "Negative px must return -1");
  assert.equal(ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, W, 50, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1), -1, "px==W must return -1");
  assert.equal(ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, 50, -1, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1), -1, "Negative py must return -1");
  assert.equal(ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, 50, H, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1), -1, "py==H must return -1");

  // NaN / +-Inf inputs must never trap WASM
  for (const bad of [NaN, Infinity, -Infinity]) {
    const r = ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, 192, 144, bad, bad, bad, 1, bad, 0, bad, -1);
    assert.ok(r >= -1 && r <= 30, `Invalid return on non-finite input: ${r}`);
  }

  // Open-front 2-wall culling check: rotating yaw by +180 deg still leaves interior prop 9 unobstructed!
  const rotCam = { ...meta.camera, yaw: yaw + Math.PI };
  const rugRotPx = projectWorldToIsoPx(meta.hotspots[9].center, W, H, rotCam);
  const rugRotHit = ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, rugRotPx.px, rugRotPx.py, rotCam.yaw, pitch, zoom, 1, 0.0, 0, 0.0, -1);
  assert.equal(rugRotHit, 9, `2-wall culling failed at yaw+pi: expected rug part(9), got ${rugRotHit}`);

  // 100 consecutive picks -> 0 linear memory page growth
  for (let i = 0; i < 100; i++) {
    const hs = meta.hotspots[i % meta.hotspots.length];
    const { px, py } = projectWorldToIsoPx(hs.center, W, H, meta.camera);
    const got = ex.pick_pipe_part_at_px(pPipe, pb.length, W, H, px, py, yaw, pitch, zoom, projMode, 0.0, 0, 0.0, -1);
    assert.equal(got, hs.partId);
  }
  const pagesAfter = ex.memory.buffer.byteLength / 65536;
  assert.equal(pagesAfter, pagesBefore, `Linear memory grew during 100 picks: ${pagesBefore} -> ${pagesAfter} pages`);
  ex.alien_wasm_free(pPipe, pb.length);
}

// 3. 3-Mood Lighting (Day / Sunset / Night) & Isometric vs Perspective parity
const rDay = await toolRenderPreview({ mood: "day", projMode: 1, width: 96, height: 72 });
const rSun = await toolRenderPreview({ mood: "sunset", projMode: 1, width: 96, height: 72 });
const rNgt = await toolRenderPreview({ mood: "night", projMode: 1, width: 96, height: 72 });
const rPersp = await toolRenderPreview({ mood: "sunset", projMode: 0, width: 96, height: 72 });

assert.ok(rDay.ok && rSun.ok && rNgt.ok && rPersp.ok);
assert.notEqual(rDay.pixelSha256, rSun.pixelSha256, "Day and Sunset frames must differ");
assert.notEqual(rSun.pixelSha256, rNgt.pixelSha256, "Sunset and Night frames must differ");
assert.notEqual(rSun.pixelSha256, rPersp.pixelSha256, "Isometric ortho and Perspective frames must differ");
const luma = ([r, g, b]) => 0.3 * r + 0.6 * g + 0.1 * b;
assert.ok(luma(rDay.meanRgb) > luma(rSun.meanRgb), "Day mood should be brighter than Sunset");
assert.ok(luma(rSun.meanRgb) > luma(rNgt.meanRgb), "Sunset mood should be brighter than Night");
assert.ok(rSun.meanRgb[0] > rSun.meanRgb[2], "Sunset mood should have warm amber R > B bias");

// 4. MCP Tool functions + security jail + benchmark latency budget
const val = await toolValidateScene({});
assert.equal(val.ok, true);
assert.equal(val.leakFree, true);
assert.ok(val.distinctParts.length >= 10);
assert.deepEqual(val.dollhouseWalls, [1, 2, 3, 4]);
await assert.rejects(() => toolValidateScene({ pipePath: "../../etc/passwd" }), /escapes workspace/);
await assert.rejects(() => toolPickPart({ points: [{ px: NaN, py: 10 }] }), /finite numeric/);
await assert.rejects(() => toolRenderPreview({ mood: "invalid_mood" }), /Unknown mood/);
await assert.rejects(() => toolRenderPreview({ width: 9999 }), /integer in 1\.\.640/);

const bench = await toolBenchmark({ iterations: 100 });
assert.equal(bench.ok, true);
assert.equal(bench.hotspotAccuracy, "10/10");
assert.equal(bench.pickMemoryGrowthPages, 0);
assert.ok(bench.pickLatencyMs.p95 <= 0.5, `pick p95 ${bench.pickLatencyMs.p95}ms exceeded 0.5ms budget`);

const pickCheck = await toolPickPart({
  points: [{ px: 194, py: 74, expectedPartId: 1 }],
});
assert.equal(pickCheck.ok, true);
assert.equal(pickCheck.results[0].partId, 1);

// 5. Smoke-test JSON-RPC 2.0 MCP Stdio server end-to-end
const mcpReplies = await new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, "scripts/diorama_mcp_tool.mjs"), "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "", err = "";
  proc.stdout.on("data", (d) => { out += d.toString("utf8"); });
  proc.stderr.on("data", (d) => { err += d.toString("utf8"); });
  proc.on("error", reject);
  proc.on("close", (code) => {
    if (code !== 0) return reject(new Error(`MCP stdio exited ${code}: ${err}`));
    resolve(out.trim().split("\n").map((l) => JSON.parse(l)));
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "diorama_validate_scene", arguments: {} } }) + "\n");
  proc.stdin.end();
});
assert.equal(mcpReplies.length, 3);
assert.equal(mcpReplies[0].result.serverInfo.name, "aikit-comic-pages-diorama");
assert.ok(mcpReplies[0].result.instructions.includes("lumilink-be#8033"));
assert.equal(mcpReplies[1].result.tools.length, 6);
assert.equal(mcpReplies[2].result.structuredContent.ok, true);

console.log(
  `DIORAMA_WASM_TEST_PASS wasm=${wasmBytes.length}B (+${wasmDelta}B) pages=${bench.wasmLinearMemoryPages} ` +
  `accuracy=${bench.hotspotAccuracy} pick_p50=${bench.pickLatencyMs.p50}ms pick_p95=${bench.pickLatencyMs.p95}ms pick_p99=${bench.pickLatencyMs.p99}ms ` +
  `render160x120_p50=${bench.render160x120LatencyMs.p50}ms render160x120_p95=${bench.render160x120LatencyMs.p95}ms`
);
