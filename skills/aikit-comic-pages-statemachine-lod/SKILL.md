---
name: aikit-comic-pages-statemachine-lod
description: Evaluate compact (<= 1 KiB) Rive-inspired Pure-Alien reactive state machines, schedule 60fps 2-tier Draft/Final Tile-LOD frames, and verify 0-import WASM + WebGL2/Canvas2D interactive Dollhouse performance (Core Principles v1.0 / AIKitLLC/lumilink-be#8033).
---

# AIKit Comic Pages — Reactive State Machine & 60fps Tile-LOD Renderer Skill

## Core Principles v1.0 (`AIKitLLC/lumilink-be#8033`)

- **WHY First:** Pure CPU SDF raymarching at `160×120` takes `642.58 ms` (~38× slower than 60 fps). Pairing a `<= 1,024 B` Pure-Alien Reactive State Machine (`statemachine`) with a 2-tier Draft/Final Tile-LOD scheduler (`tilelod`) and WebGL2/Canvas2D interactive rendering cuts interactive Dollhouse frame latency to `< 16.67 ms` (`p95 <= 16.0 ms`) while retaining `comic_render.wasm` (0 imports, `<= 96 KiB`) as the bit-exact pixel-picking and logic oracle.
- **SKY (Evidence-Only Receipts):** Always run `scripts/statemachine_tilelod_test.mjs` and report exact measured `p50/p95/p99 ms`, peak RSS, `alien-pit` bps, WASM byte size, and `0` linear memory page growth across 1,000 consecutive ticks.
- **3-Layer Security & DoS Filter:** Treat every binary policy, input vector, and dirty-rect list as untrusted data. Enforce hard caps fail-closed (`policy <= 1024 B`, `states <= 64`, `transitions <= 256`, `inputs <= 32`, `steps/tick <= 8`, `viewport <= 4096`, `tileSize in [8, 256]`, `dirtyRects <= 128`, `budgetUs > 0`).

## Cross-ADE Compatibility (Antigravity, Claude Code, Codex, Gemini CLI, Cursor)

Attach the zero-dependency JSON-RPC 2.0 stdio MCP server declared in `mcp/diorama_tools.manifest.json`:

```bash
node scripts/diorama_mcp_tool.mjs --stdio
```

### Exposed Run #4 & Run #5 MCP Tools (8 Total)

1. **`comic.statemachine.eval`**
   - Evaluates a compact `SMv1` binary policy (`<= 1,024 B`) or JSON policy spec in 0-import `comic_render.wasm` (`sm_eval_tick`).
   - Supported actions: `0=none`, `1=set_prop_mood`, `2=trigger_branch_node`, `3=toggle_cutaway`, `4=advance_beat`.
   - Structured error codes: `ERR_INVALID_INPUT`, `ERR_DOS_LIMIT`, `ERR_POLICY_INVALID`.
2. **`comic.tilelod.plan`**
   - Schedules 2-tier Draft (`tier=0`, `< 16.67 ms` WebGL2/Canvas2D fast-path) vs Final (`tier=1`, progressive refinement) tile budgets in 0-import `comic_render.wasm` (`tilelod_plan_frame`).
   - Enforces `width/height <= 4096`, `tileSize in [8..256]`, `dirtyRects <= 128`, `budgetUs > 0`.
3. **`comic.render.receipt`** *(Run #5)*
   - Renders a `.pipe` scene via Pure-Alien `sdfaccel` (`render_pipe_3d_accel_rgba`, full frame or dirty-tile `[x0, y0, x1, y1]` region) and computes deterministic Pure-Alien FNV-1a 32-bit frame receipt (`compute_frame_receipt_u32`), chained receipt (`chain_frame_receipt_u32`), and SHA-256 digest.
4. **`comic.sdfaccel.bench`** *(Run #5)*
   - Runs side-by-side SKY benchmarks of Legacy (`render_pipe_3d_diorama_rgba`) vs Accelerated (`render_pipe_3d_accel_rgba`) CPU SDF at `64×48` and `160×120`, plus dirty `32×32` partial-tile latency and optional 10,000-tick zero linear memory growth soak.

## Zero-Install Pure-WASM Benchmark Playground

Open `docs/playground.html` (0 CDN scripts, 0 npm dependencies, pure HTML/ESM + `docs/wasm/comic_render.wasm`) to run interactive side-by-side Legacy vs `sdfaccel` CPU SDF benchmarks, inspect linear memory pages, execute a live 10,000-tick soak, and verify bit-exact legacy `render_pipe_3d_rgba` SHA-256 parity directly in any browser.

## Pure-Alien Leaf Modules (`--strict-types --caps none`)

- `alien/lib/statemachine/statemachine.aln` (mirrorable 1:1 to `AIKitLLC/alien-libs/statemachine/`)
- `alien/lib/tilelod/tilelod.aln` (mirrorable 1:1 to `AIKitLLC/alien-libs/tilelod/`)
- `alien/lib/sdfaccel/sdfaccel.aln` (mirrorable 1:1 to `AIKitLLC/alien-libs/sdfaccel/`)

## Verification Commands

```bash
# 1. Pure-Alien format, --caps none typecheck, and default + 64K GC tests
alien-fmt --check alien/lib/statemachine/*.aln alien/lib/tilelod/*.aln alien/lib/sdfaccel/*.aln alien/comic_render_wasm.aln
alien --check-only --strict-types --caps none --lib-dir alien/lib/statemachine --lib-dir "$HOME/.alien/lib" --file alien/lib/statemachine/statemachine.aln
alien --check-only --strict-types --caps none --lib-dir alien/lib/tilelod --lib-dir "$HOME/.alien/lib" --file alien/lib/tilelod/tilelod.aln
alien --check-only --strict-types --caps none --lib-dir alien/lib/sdfaccel --lib-dir "$HOME/.alien/lib" --file alien/lib/sdfaccel/sdfaccel.aln

# 2. WASM + 10,000-tick 0-growth + sdfaccel CPU SDF speedup + 60fps Draft + MCP stdio verification
node scripts/sdfaccel_wasm_test.mjs
node scripts/statemachine_tilelod_test.mjs
node scripts/diorama_wasm_test.mjs
node scripts/story_graph_test.mjs
```
