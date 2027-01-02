---
name: aikit-comic-pages-diorama
description: Author, validate, pixel-pick, render, and benchmark Interactive Isometric Dollhouse Diorama (.pipe) scenes and branching story_graph.json hotspots[] via 0-import comic_render.wasm and MCP stdio tooling (Core Principles v1.0 / AIKitLLC/lumilink-be#8033).
---

# AIKit Comic Pages — Isometric Dollhouse Diorama & Branching Hotspots Skill

## Core Principles v1.0 Alignment (`AIKitLLC/lumilink-be#8033`)

- **WHY First:** Interactive 3D diorama scenes exist so readers and agents can click exact spatial props (`part(0..30)`) to trigger lore cards and `story.graph.v1` choices with zero Three.js/glTF bloat (`< 4 KB` `.pipe` + `~61 KB` 0-import WASM).
- **SKY (Evidence-Only Receipts):** Never claim a prop is clickable or 60fps without running `diorama_benchmark` / `diorama_pick_part` and citing exact `part_id`, `p95 ms`, `pixelSha256`, and `0` linear memory page growth.
- **3-Layer Security Filter:** Treat every `.pipe` string and `story_graph.json` payload as untrusted data. Enforce fail-closed `hotspots[]` validation (`partId` in `0..30`, unique per segment, `choiceId` owned by same segment), `textContent`-only DOM rendering (zero `innerHTML`), and zero local path or credential leaks.

## 1. Authoring an Isometric Dollhouse `.pipe` Scene

Use Z-up primitives (`box`, `sphere`, `cyl`, `torus`) with `part(0..30)` for clickable props and `wall(1..4)` for automatic open-front 2-wall cutaway culling when `proj_mode = 1`:

- `wall(1)`: `-X` wall (culled automatically when camera looks toward `+X`)
- `wall(2)`: `+X` wall (visible back-right wall at default `yaw = 45°`)
- `wall(3)`: `-Y` wall (culled automatically when camera looks toward `+Y`)
- `wall(4)`: `+Y` wall (visible back-left wall at default `yaw = 45°`)

Reference canonical 10-prop scene: `docs/scenes/alchemist_lantern_study.pipe` and `docs/scenes/alchemist_lantern_study.hotspots.json`.

## 2. Wiring `hotspots[]` into `story_graph.json` (`story.graph.v1`)

Add an optional `hotspots` array to any segment in `story_graph.json`:

```json
{
  "id": "study",
  "title": { "vi": "Phòng Giả Kim", "en": "Alchemist Study" },
  "panels": [{ "episodeId": "alchemist", "from": 1, "to": 1 }],
  "hotspots": [
    {
      "partId": 1,
      "label": { "vi": "Đèn Lồng Hổ Phách", "en": "Amber Lantern" },
      "choiceId": "c-light-lantern",
      "lore": { "vi": "Nguồn sáng dẫn đường qua sương.", "en": "Guiding flame through the fog." }
    }
  ]
}
```

Older `.rulb` bundles without `hotspots` remain 100% backward-compatible.

## 3. Agentic DX Verification Commands (CLI & MCP Stdio)

### CLI Quick Checks
```bash
# 1. Validate .pipe scene + leak hygiene + 0-import WASM ABI v2
node scripts/diorama_mcp_tool.mjs validate --pipe docs/scenes/alchemist_lantern_study.pipe

# 2. Pixel-accurate single-ray object picking at (px, py)
node scripts/diorama_mcp_tool.mjs pick --pipe docs/scenes/alchemist_lantern_study.pipe --px 194 --py 74

# 3. Render deterministic Day / Sunset / Night previews (returns pixelSha256 & meanRgb)
node scripts/diorama_mcp_tool.mjs render --mood day --width 160 --height 120
node scripts/diorama_mcp_tool.mjs render --mood sunset --width 160 --height 120
node scripts/diorama_mcp_tool.mjs render --mood night --width 160 --height 120

# 4. Run full 10/10 accuracy + p50/p95/p99 latency + 0-memory-growth benchmark
node scripts/diorama_mcp_tool.mjs benchmark --iterations 100
```

### MCP v2 Stdio Server (`mcp/diorama_tools.manifest.json`)
Attach directly to any MCP-compatible ADE (`alien-harness`, Antigravity, Claude Code, Codex):
```bash
node scripts/diorama_mcp_tool.mjs --stdio
```
Exposed tools: `diorama_validate_scene`, `diorama_pick_part`, `diorama_render_preview`, `diorama_benchmark`.

## 4. Acceptance Gate Checklist

1. `alien-fmt --check alien/iso_diorama.aln alien/comic_render_wasm.aln alien/pit_iso_diorama_test.aln`
2. `alien --check-only --strict-types --caps none --lib-dir alien --lib-dir "$HOME/.alien/lib" --file alien/iso_diorama.aln`
3. `alien-pit run --target alien/iso_diorama.aln ... --min-score 9000` (`>= 9000 bps`, `0` unviable)
4. `node scripts/story_graph_test.mjs` and `node scripts/diorama_wasm_test.mjs`
5. Confirm `render_pipe_3d_rgba` baseline SHA-256 parity and zero local path/secret leaks.
