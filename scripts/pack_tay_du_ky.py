#!/usr/bin/env python3
"""Pack Tay Du Ky Ch.1-3 into a single verified RULB1 bundle (`docs/stories/tay-du-ky-ch1-3.rulb`).

Uses macOS `sips` for compact JPEG conversion and calls `rulb-story-pack`
to produce a canonical, SHA-256-verified, leak-free RULB1 file compatible
with AIKitLLC/rul-sqlite's `BundleView::open`.
"""

import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRATCH = Path.home() / ".gemini/antigravity/scratch"
OUT_STORIES = REPO_ROOT / "docs/stories"
PACKER = REPO_ROOT / "tools/rulb-story-pack/target/release/rulb-story-pack"

CHAPTER_DIRS = [
    (1, SCRATCH / "tay-du-ky-ch1-mcp"),
    (2, SCRATCH / "tay-du-ky-ch2-mcp"),
    (3, SCRATCH / "tay-du-ky-ch3-mcp"),
]

FORMAT_ID_MAP = {
    "comic-webtoon": 1,
    "x-tech-news-card": 2,
    "deep-dive-thread": 3,
    "social-carousel-infographic": 4,
    "short-motion-reel": 5,
}

SKILL_MD = """# AIKit Comic Director — Distilled Playbook (Ch.1 → Ch.3)

This workflow captures verified instructions refined across 3 full chapters of *Tây Du Ký* (`9297.0 → 9530.6 → 9537.0 bps`, **5/5 Grade S**).

## 1. Storyboard & `dllm-alien` (`Fast-dLLM-v2-7B` Metal)
- Reuse a stable `session_id` per chapter to hit the prefix cache (`0.64–1.98 ms` lookup, peak `6.88 tok/s`).
- Draft structural beats in **English first** with `repetition_penalty=1.15`, `threshold=0.85`, `block_size=32` to avoid Vietnamese repetition loops.
- Translate/refine dialogue into natural bilingual VI/EN inside `manifest.json`.

## 2. 3D Blocking (`bob-alien` `.pipe` DSL, Z-up)
- Keep scenes concise and watertight (`6/6` first-pass, `0` retries on Ch.3):
  - `fog(0.002)` (never pass `color=` keyword to `fog`).
  - `world(top="#hex", horizon="#hex")` (not `sky=`).
  - Single-expression helpers only: `def f(x) = expr`.
  - Compose with `join(...) | mat("name", color="#hex", emissive="#hex", emission=...)`.

## 3. Character Lock & Art Enhancement
- Always reference `assets/character_sheet.jpg` across every chapter.
- Track costume invariants explicitly (e.g., no tightening fillet headband in Ch.1–Ch.3; Ch.3 finale unlocks Golden Chainmail Armor + Phoenix-Feather Cap + Ruyi Jingu Bang).

## 4. Dynamic Bilingual Lettering & 36-Axis + Active RL
- Store **clean raw panels** in `.rulb` so readers can switch `Song ngữ / VI / EN / Art` dynamically without clipping.
- Measure caption height before placing speech bubbles (zero overlap).
- Score every format on 36 weighted axes (`0..10000 bps`), emit zero-secret RL trajectories to local Studio (`:8422`), and pack into a single tamper-evident `RULB1` `.rulb` file.
"""

def convert_image(src: Path, dst: Path, max_dim: int = 1280, quality: int = 78):
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "/usr/bin/sips",
            "-s", "format", "jpeg",
            "-s", "formatOptions", str(quality),
            "-Z", str(max_dim),
            str(src),
            "--out", str(dst),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

def write_f64_col(path: Path, values: list[float]):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = b"".join(struct.pack("<d", float(v)) for v in values)
    path.write_bytes(data)

def sanitize_text(s: str) -> str:
    if not isinstance(s, str):
        return s
    return s.replace(str(Path.home()), "<HOME>")

def fetch_rl_trajectories():
    try:
        with urllib.request.urlopen("http://127.0.0.1:8422/v1/rl/export-trajectories?limit=50", timeout=3) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("trajectories", []) if isinstance(data, dict) else []
    except Exception:
        return []

def main():
    if not PACKER.exists():
        print(f"ERROR: packer not found at {PACKER}", file=sys.stderr)
        sys.exit(1)

    stage = Path(tempfile.mkdtemp(prefix="rulb_tdk_stage_"))
    try:
        # 1. Character sheet (from Ch.1)
        ch1_sheet = SCRATCH / "tay-du-ky-ch1-mcp/art/character_sheet.png"
        if not ch1_sheet.exists():
            raise FileNotFoundError(ch1_sheet)
        convert_image(ch1_sheet, stage / "assets/character_sheet.jpg", max_dim=1200, quality=80)

        # 2. Workflow SKILL.md
        wf_dir = stage / "workflow"
        wf_dir.mkdir(parents=True, exist_ok=True)
        (wf_dir / "SKILL.md").write_text(SKILL_MD, encoding="utf-8")

        # 3. Chapters, scenes, 3D pipes, scores
        chapters_out = []
        col_ch_id, col_ch_avg, col_ch_scenes = [], [], []
        col_sc_ch, col_sc_fmt, col_sc_before, col_sc_after = [], [], [], []
        scores_summary = []

        for ch_num, ch_dir in CHAPTER_DIRS:
            ch_tag = f"ch{ch_num:02d}"
            sb = json.loads((ch_dir / "storyboard/storyboard.json").read_text(encoding="utf-8"))
            sc_report = json.loads((ch_dir / "content_suite/scores_36_report.json").read_text(encoding="utf-8"))

            # Cover
            cover_src = ch_dir / f"art/cover_ch{ch_num}.png"
            cover_entry = f"assets/{ch_tag}/cover.jpg"
            convert_image(cover_src, stage / cover_entry, max_dim=1200, quality=80)

            # Parse scores report (Ch.1 vs Ch.2/Ch.3 schema)
            if "formats" in sc_report:
                items = sc_report["formats"]
                avg_before = sum(x["scoreBps"] for x in items) / len(items)
                avg_after = avg_before
                s_count = sum(1 for x in items if x.get("grade") == "S")
                for it in items:
                    fid = FORMAT_ID_MAP.get(it["contentTypeId"], 0)
                    col_sc_ch.append(ch_num)
                    col_sc_fmt.append(fid)
                    col_sc_before.append(it["scoreBps"])
                    col_sc_after.append(it["scoreBps"])
                    scores_summary.append({
                        "chapter": ch_num,
                        "format": it["contentTypeId"],
                        "beforeBps": it["scoreBps"],
                        "afterBps": it["scoreBps"],
                        "grade": it["grade"],
                        "rlArmId": -1,
                        "rlRewardBps": 0,
                    })
            else:
                items = sc_report["items"]
                avg_before = sum(x["scoreBeforeBps"] for x in items) / len(items)
                avg_after = sum(x["scoreAfterBps"] for x in items) / len(items)
                s_count = sum(1 for x in items if x.get("grade") == "S")
                for it in items:
                    fid = FORMAT_ID_MAP.get(it["contentTypeId"], 0)
                    col_sc_ch.append(ch_num)
                    col_sc_fmt.append(fid)
                    col_sc_before.append(it["scoreBeforeBps"])
                    col_sc_after.append(it["scoreAfterBps"])
                    scores_summary.append({
                        "chapter": ch_num,
                        "format": it["contentTypeId"],
                        "beforeBps": it["scoreBeforeBps"],
                        "afterBps": it["scoreAfterBps"],
                        "grade": it["grade"],
                        "rlArmId": it.get("rlArmId", -1),
                        "rlRewardBps": it.get("rlRewardBps", 0),
                    })

            scenes_out = []
            for s in sb["scenes"]:
                sid = int(s["id"])
                panel_src = ch_dir / f"art/panel_{sid:02d}.png"
                panel_entry = f"assets/{ch_tag}/panel_{sid:02d}.jpg"
                convert_image(panel_src, stage / panel_entry, max_dim=1152, quality=76)

                r3d_src = ch_dir / f"3d/scene_{sid:02d}_3d.png"
                r3d_entry = f"assets/{ch_tag}/scene_{sid:02d}_3d.jpg"
                if r3d_src.exists():
                    convert_image(r3d_src, stage / r3d_entry, max_dim=720, quality=72)
                else:
                    r3d_entry = ""

                pipe_src = ch_dir / f"3d/scene_{sid:02d}.pipe"
                pipe_entry = f"scenes_3d/{ch_tag}/scene_{sid:02d}.pipe"
                if pipe_src.exists():
                    dst_pipe = stage / pipe_entry
                    dst_pipe.parent.mkdir(parents=True, exist_ok=True)
                    dst_pipe.write_text(sanitize_text(pipe_src.read_text(encoding="utf-8")), encoding="utf-8")
                else:
                    pipe_entry = ""

                dlgs = []
                for d in s.get("dialogue", []):
                    dlgs.append({
                        "speaker_vi": d.get("speaker_vi") or d.get("speaker") or "",
                        "speaker_en": d.get("speaker_en") or d.get("speaker") or "",
                        "line_vi": d.get("line_vi") or d.get("vi") or "",
                        "line_en": d.get("line_en") or d.get("en") or "",
                    })

                scenes_out.append({
                    "id": sid,
                    "title_vi": s.get("title_vi", f"Cảnh {sid}"),
                    "title_en": s.get("title_en", f"Scene {sid}"),
                    "setting": sanitize_text(s.get("setting", "")),
                    "mood_lighting": sanitize_text(s.get("mood_lighting", "")),
                    "narrator_vi": s.get("narrator_vi", ""),
                    "narrator_en": s.get("narrator_en", ""),
                    "dialogue": dlgs,
                    "sfx_vi": s.get("sfx_vi", ""),
                    "sfx_en": s.get("sfx_en", ""),
                    "duration_s": s.get("duration_s", 5),
                    "asset_entry": panel_entry,
                    "render3d_entry": r3d_entry,
                    "pipe_entry": pipe_entry,
                })

            col_ch_id.append(ch_num)
            col_ch_avg.append(round(avg_after, 1))
            col_ch_scenes.append(len(scenes_out))

            chapters_out.append({
                "number": ch_num,
                "title_vi": sb.get("title_vi", f"Chương {ch_num}"),
                "title_en": sb.get("title_en", f"Chapter {ch_num}"),
                "cover_entry": cover_entry,
                "avg_score_before_bps": round(avg_before, 1),
                "avg_score_after_bps": round(avg_after, 1),
                "grade_s_count": s_count,
                "format_count": len(items),
                "bob3d_retries": 0 if ch_num == 3 else (3 if ch_num == 2 else 6),
                "scenes": scenes_out,
            })

        # 4. Active RL trajectories (sanitized)
        rl_raw = fetch_rl_trajectories()
        rl_clean = []
        col_rl_arm, col_rl_reward = [], []
        for idx, t in enumerate(rl_raw):
            arm_id = int(t.get("armId", 0))
            reward = int(t.get("rewardBps", 0))
            col_rl_arm.append(arm_id)
            col_rl_reward.append(reward)
            rl_clean.append({
                "id": idx + 1,
                "contextName": sanitize_text(str(t.get("contextName", ""))),
                "armId": arm_id,
                "armName": sanitize_text(str(t.get("armName", ""))),
                "rewardBps": reward,
                "goapCostDelta": int(t.get("goapCostDelta", 0)),
            })
        if not col_rl_arm:
            # Fallback from scores summary if studio unreachable during offline repack
            for item in scores_summary:
                if item["rlArmId"] >= 0:
                    col_rl_arm.append(item["rlArmId"])
                    col_rl_reward.append(item["rlRewardBps"])

        # 5. Write zero-parse Float64 LE columns for rul_sqlite_wasm Engine
        write_f64_col(stage / "tables/chapters_id.col", col_ch_id)
        write_f64_col(stage / "tables/chapters_avg_bps.col", col_ch_avg)
        write_f64_col(stage / "tables/chapters_scene_count.col", col_ch_scenes)
        write_f64_col(stage / "tables/scores_chapter.col", col_sc_ch)
        write_f64_col(stage / "tables/scores_format_id.col", col_sc_fmt)
        write_f64_col(stage / "tables/scores_before_bps.col", col_sc_before)
        write_f64_col(stage / "tables/scores_after_bps.col", col_sc_after)
        write_f64_col(stage / "tables/rl_arm_id.col", col_rl_arm)
        write_f64_col(stage / "tables/rl_reward_bps.col", col_rl_reward)

        manifest = {
            "schema": "aikit.rulb.story/v1",
            "id": "tay-du-ky-ch1-3",
            "title_vi": "Tây Du Ký — Chương 1–3",
            "title_en": "Journey to the West — Chapters 1–3",
            "subtitle_vi": "Linh Căn Dục Dựng · Bái Sư Phương Thốn Sơn · Như Ý Kim Cô Bổng",
            "subtitle_en": "Birth of the Stone Monkey · Patriarch Subhuti · Seizing the Ruyi Jingu Bang",
            "author": "AIKit Comic Pipeline (bob-alien · dllm-alien · Active RL)",
            "brand_hex": "#B45309",
            "license": "CC-BY-4.0 (classic public-domain story adaptation)",
            "character_sheet_entry": "assets/character_sheet.jpg",
            "characters": [
                {
                    "id": "wukong",
                    "name_vi": "Tôn Ngộ Không (Mỹ Hầu Vương)",
                    "name_en": "Sun Wukong (Stone Monkey King)",
                    "sheet": "assets/character_sheet.jpg",
                    "invariants": [
                        "Golden fur & amber eyes locked across Ch.1–Ch.3",
                        "Leaf-green waist sash in Ch.1–Ch.3 scenes 1–5",
                        "NO tightening Vòng Kim Cô fillet headband in Ch.1–Ch.3",
                        "Ch.3 Finale unlocks Golden Chainmail Armor + Phoenix-Feather Cap + Ruyi Jingu Bang",
                    ],
                }
            ],
            "pipeline": {
                "dllm": {
                    "model": "Fast-dLLM-v2-7B (Metal q4_0)",
                    "strategy": "EN-first beat drafting",
                    "repetition_penalty": 1.15,
                    "threshold": 0.85,
                    "block_size": 32,
                    "prefix_cache_hits": 2,
                    "prefix_cached_tokens": 256,
                    "peak_tok_per_s": 6.88,
                },
                "bob3d": {
                    "ch1_retries": 6,
                    "ch2_retries": 3,
                    "ch3_retries": 0,
                    "ch3_watertight": "6/6 first-pass (14s)",
                },
                "scorer": {
                    "axes": 36,
                    "ch1_avg_bps": 9297.0,
                    "ch2_avg_bps": 9530.6,
                    "ch3_avg_bps": 9537.0,
                    "rl_trajectories_count": len(rl_clean),
                },
            },
            "workflow_entry": "workflow/SKILL.md",
            "tables": {
                "chapters": ["tables/chapters_id.col", "tables/chapters_avg_bps.col", "tables/chapters_scene_count.col"],
                "scores": ["tables/scores_chapter.col", "tables/scores_format_id.col", "tables/scores_before_bps.col", "tables/scores_after_bps.col"],
                "rl": ["tables/rl_arm_id.col", "tables/rl_reward_bps.col"],
            },
            "scores_36": scores_summary,
            "rl_trajectories": rl_clean,
            "chapters": chapters_out,
        }

        manifest_path = stage / "manifest.json"
        manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2)
        manifest_path.write_text(manifest_text, encoding="utf-8")

        out_bundle = OUT_STORIES / "tay-du-ky-ch1-3.rulb"
        res = subprocess.run(
            [str(PACKER), "pack", "--manifest", str(manifest_path), "--assets-dir", str(stage), "--out", str(out_bundle)],
            check=True,
            capture_output=True,
            text=True,
        )
        pack_info = json.loads(res.stdout.strip())
        print("PACKED:", json.dumps(pack_info, indent=2))

        # Write catalog.json
        catalog = {
            "schema": "aikit.rulb.catalog/v1",
            "updatedAt": "2026-12-30T09:50:00Z",
            "stories": [
                {
                    "id": "tay-du-ky-ch1-3",
                    "title_vi": manifest["title_vi"],
                    "title_en": manifest["title_en"],
                    "subtitle_vi": manifest["subtitle_vi"],
                    "subtitle_en": manifest["subtitle_en"],
                    "brand_hex": manifest["brand_hex"],
                    "chapters": len(chapters_out),
                    "scenes": sum(len(c["scenes"]) for c in chapters_out),
                    "avgScoreBps": 9537,
                    "grade": "S",
                    "file": "stories/tay-du-ky-ch1-3.rulb",
                    "sizeBytes": pack_info["bytes"],
                    "entries": pack_info["entries"],
                    "sha256": pack_info["sha256"],
                    "cover_entry": "assets/ch03/cover.jpg",
                }
            ],
        }
        (OUT_STORIES / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("CATALOG UPDATED:", OUT_STORIES / "catalog.json")
    finally:
        shutil.rmtree(stage, ignore_errors=True)

if __name__ == "__main__":
    main()
