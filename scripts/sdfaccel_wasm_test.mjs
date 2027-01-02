// End-to-end Run #5 verification for Pure-Alien sdfaccel BVH/Adaptive CPU SDF,
// Bit-Exact Frame Receipts, 10,000-Tick Zero-Growth Soak, Playground Hygiene & MCP tools.
// Run: node scripts/sdfaccel_wasm_test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolRenderReceipt, toolSdfAccelBench } from "./diorama_mcp_tool.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = path.join(REPO_ROOT, "docs/wasm/comic_render.wasm");
const PLAYGROUND_PATH = path.join(REPO_ROOT, "docs/playground.html");
const MAX_WASM_BYTES = 96 * 1024;
const BASELINE_PIXEL_SHA256 = "db8af1fde376ee05ddb2be6a6bc734bb09c688aac7da1410ebfe3a219560020b";

// 1. WASM binary budget <= 96 KiB, 0 imports, ABI v2, new exports, bit-exact legacy SHA-256
const wasmBytes = fs.readFileSync(WASM_PATH);
assert.ok(wasmBytes.length <= MAX_WASM_BYTES, `WASM ${wasmBytes.length} B exceeds 96 KiB (${MAX_WASM_BYTES} B)`);
const mod = new WebAssembly.Module(wasmBytes);
assert.equal(WebAssembly.Module.imports(mod).length, 0, "Expected strictly 0 WASM imports");
const inst = await WebAssembly.instantiate(mod, {});
const ex = inst.exports;
assert.equal(ex.comic_wasm_abi_version(), 2);
assert.equal(typeof ex.render_pipe_3d_accel_rgba, "function");
assert.equal(typeof ex.compute_frame_receipt_u32, "function");
assert.equal(typeof ex.chain_frame_receipt_u32, "function");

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
  assert.equal(sha, BASELINE_PIXEL_SHA256, "Legacy render_pipe_3d_rgba SHA-256 parity broke");
  ex.alien_wasm_free(pDsl, dslBytes.length);
  ex.alien_wasm_free(pOut, len);
}

// 2. Dirty-tile partial-frame rendering preserves untouched pixels + deterministic receipt & tamper sensitivity
{
  const pipeText = fs.readFileSync(path.join(REPO_ROOT, "docs/scenes/alchemist_lantern_study.pipe"), "utf8");
  const pb = new TextEncoder().encode(pipeText);
  const w = 160, h = 120, len = w * h * 4;
  const pDsl = ex.alien_wasm_alloc(pb.length);
  const pOut = ex.alien_wasm_alloc(len);
  new Uint8Array(ex.memory.buffer, pDsl, pb.length).set(pb);
  // Fill frame with sentinel pattern 0x5A, then render ONLY dirty tile [64..96) x [48..80)
  new Uint8Array(ex.memory.buffer, pOut, len).fill(0x5a);
  const xy0 = 64 | (48 << 16);
  const xy1 = 96 | (80 << 16);
  const prims = ex.render_pipe_3d_accel_rgba(
    pDsl, pb.length, w, h, Math.PI / 4, Math.atan(Math.SQRT1_2), 1.0, 1,
    0, 0, -1, 0, 0.5, xy0, xy1, pOut
  );
  assert.ok(prims >= 10, `Expected >= 10 prims, got ${prims}`);
  const outBuf = new Uint8Array(ex.memory.buffer, pOut, len);
  // Verify pixel (0, 0) outside dirty tile stayed strictly 0x5A
  assert.equal(outBuf[0], 0x5a, "Outside-dirty-tile pixel (0,0) was modified");
  assert.equal(outBuf[len - 1], 0x5a, "Outside-dirty-tile pixel (w-1,h-1) was modified");
  // Verify alpha inside dirty tile (72, 60) was written to 255
  const insideIdx = (60 * w + 72) * 4;
  assert.equal(outBuf[insideIdx + 3], 255, "Inside-dirty-tile pixel alpha must be 255");

  // Receipt determinism + 1-byte tamper sensitivity + high-bit (>= 0x80000000) u32 safety
  const r1 = ex.compute_frame_receipt_u32(pOut, w, h, prims, 64, 48, 96, 80) >>> 0;
  const r2 = ex.compute_frame_receipt_u32(pOut, w, h, prims, 64, 48, 96, 80) >>> 0;
  assert.equal(r1, r2, "Frame receipt must be deterministic");
  outBuf[insideIdx] ^= 1;
  const rTamper = ex.compute_frame_receipt_u32(pOut, w, h, prims, 64, 48, 96, 80) >>> 0;
  assert.notEqual(r1, rTamper, "Frame receipt must change on 1-bit pixel tamper");
  const c1 = ex.chain_frame_receipt_u32(0xffffffff | 0, r1 | 0, 1) >>> 0;
  const c2 = ex.chain_frame_receipt_u32(0xffffffff | 0, rTamper | 0, 1) >>> 0;
  assert.notEqual(c1, c2, "Chained receipt must detect tamper even with high-bit prevReceipt");

  // DoS oversized render bounds rejected in < 0.5 ms
  const tDos0 = performance.now();
  assert.equal(ex.render_pipe_3d_accel_rgba(pDsl, pb.length, 641, 120, 0, 0, 1, 1, 0, 0, -1, 0, 0.5, 0, 0, pOut), -1);
  assert.equal(ex.render_pipe_3d_accel_rgba(pDsl, pb.length, 160, 481, 0, 0, 1, 1, 0, 0, -1, 0, 0.5, 0, 0, pOut), -1);
  assert.equal(ex.render_pipe_3d_accel_rgba(pDsl, pb.length, 0, 120, 0, 0, 1, 1, 0, 0, -1, 0, 0.5, 0, 0, pOut), -1);
  assert.equal(ex.compute_frame_receipt_u32(pOut, 641, 120, 1, 0, 0, 641, 120), -1);
  assert.equal(ex.compute_frame_receipt_u32(0, 160, 120, 1, 0, 0, 160, 120), -1);
  const dosMs = performance.now() - tDos0;
  assert.ok(dosMs < 0.5, `DoS rejection took ${dosMs.toFixed(4)} ms (limit < 0.5 ms)`);

  ex.alien_wasm_free(pDsl, pb.length);
  ex.alien_wasm_free(pOut, len);
}

// 3. Side-by-side Legacy vs Accelerated benchmark (64x48, 160x120, dirty 32x32, 10,000-tick zero-growth soak)
const bench = await toolSdfAccelBench({ runsSmall: 9, runsLarge: 5, includeSoak10k: true });
assert.equal(bench.ok, true);
assert.equal(bench.wasmImports, 0);
assert.ok(bench.bench64x48.speedupX >= 1.8, `Expected 64x48 speedup >= 1.8x, got ${bench.bench64x48.speedupX}x`);
assert.ok(bench.bench160x120.speedupX >= 2.5, `Expected 160x120 speedup >= 2.5x, got ${bench.bench160x120.speedupX}x`);
assert.ok(bench.bench160x120.maePerChannel < 0.5, `Expected 160x120 MAE < 0.5/255, got ${bench.bench160x120.maePerChannel}`);
assert.ok(bench.bench160x120.matchWithin2Pct >= 98.0, `Expected >=98% pixel match, got ${bench.bench160x120.matchWithin2Pct}%`);
assert.equal(bench.soak10k.ticks, 10000);
assert.equal(bench.soak10k.pageDelta, 0, `10,000-tick soak grew linear memory: ${bench.soak10k.pagesBefore} -> ${bench.soak10k.pagesAfter}`);

// 4. Direct toolRenderReceipt + error handling
const rcpRes = await toolRenderReceipt({ width: 160, height: 120, mood: "sunset" });
assert.equal(rcpRes.ok, true);
assert.equal(rcpRes.receiptHex, bench.bench160x120.receiptHex, "toolRenderReceipt must match benchmark receipt bit-identically");
await assert.rejects(() => toolRenderReceipt({ width: 900 }), /width must be an integer/);
await assert.rejects(() => toolSdfAccelBench({ includeSoak10k: "yes" }), /ERR_INVALID_INPUT/);

// 5. Zero-Install Playground Hygiene (0 CDN, 0 dangerous DOM sinks)
const pgHtml = fs.readFileSync(PLAYGROUND_PATH, "utf8");
assert.ok(!/https?:\/\/[^\s"'<>]+/i.test(pgHtml), "docs/playground.html must contain zero external CDN URLs");
assert.ok(!/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new Function)\b/.test(pgHtml), "docs/playground.html must contain zero dangerous DOM sinks");

// 6. Stdio JSON-RPC 2.0 MCP smoke test for comic.render.receipt & comic.sdfaccel.bench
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
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "comic.render.receipt", arguments: { width: 64, height: 48, mood: "sunset" } } }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "comic.sdfaccel.bench", arguments: { runsSmall: 5, runsLarge: 3, includeSoak10k: false } } }) + "\n");
  proc.stdin.end();
});
assert.equal(mcpReplies.length, 3);
assert.equal(mcpReplies[0].result.tools.length, 8);
assert.equal(mcpReplies[1].result.structuredContent.ok, true);
assert.equal(mcpReplies[1].result.structuredContent.receiptHex, bench.bench64x48.receiptHex);
assert.equal(mcpReplies[2].result.structuredContent.ok, true);

console.log(
  `SDFACCEL_WASM_TEST_PASS wasm=${bench.wasmBytes}B (${(bench.wasmBytes / 1024).toFixed(2)}KiB<=96KiB) 0_imports ` +
  `64x48=${bench.bench64x48.legacyMs.p50}ms->${bench.bench64x48.accelMs.p50}ms (${bench.bench64x48.speedupX}x, MAE=${bench.bench64x48.maePerChannel}) ` +
  `160x120=${bench.bench160x120.legacyMs.p50}ms->${bench.bench160x120.accelMs.p50}ms (${bench.bench160x120.speedupX}x, MAE=${bench.bench160x120.maePerChannel}, match=${bench.bench160x120.matchWithin2Pct}%) ` +
  `dirty32=${bench.dirty32x32TileMs.p50}ms (${bench.dirtySpeedupVsLegacy160X}x) ` +
  `soak10k=${bench.soak10k.pagesBefore}->${bench.soak10k.pagesAfter} (${bench.soak10k.elapsedMs}ms, chain=${bench.soak10k.chainReceiptHex}) ` +
  `rcp160=${bench.bench160x120.receiptHex}`
);
