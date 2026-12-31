# RULB1 Comic Story Container Specification (`aikit.rulb.story/v1`)

Một file `.rulb` duy nhất tương thích byte-for-byte với `rulite_store::bundle::BundleView` (`AIKitLLC/rul-sqlite`) — vừa đọc streaming qua HTTP Range trên GitHub Pages, vừa truy vấn phân tích trực tiếp bằng `rul_sqlite_wasm`, vừa kiểm chứng SHA-256 chống giả mạo 1-bit.

A single immutable `.rulb` file, wire-compatible with `rulite_store::bundle::BundleView` (`AIKitLLC/rul-sqlite`) — enabling 2-request HTTP Range streaming on GitHub Pages, live `rul_sqlite_wasm` analytics, and fail-closed SHA-256 integrity checks.

## Binary Layout (EOF-first Trailer)

```text
[payload bytes concatenated in canonical UTF-8 sorted entry-name order]
[index_bytes]
  count        : u32 LE
  repeated `count` times:
    name_len   : u32 LE
    name       : UTF-8 bytes (no duplicates)
    kind       : u8  (1=Manifest, 2=ColumnData, 3=Dictionary, 4=VectorData, 255=Other)
    offset     : u64 LE
    len        : u64 LE
    sha256     : 32 bytes (FIPS 180-4 SHA-256 of stored payload slice)
[trailer: 48 bytes at EOF]
  index_sha256 : 32 bytes
  index_len    : u64 LE
  magic        : 8 bytes ("RULB1\0\0\0")
```

## Canonical Entry Layout

| Entry Path | Kind | Purpose |
| :--- | :---: | :--- |
| `manifest.json` | `1` (Manifest) | Story metadata, chapters, bilingual VI/EN scenes, character invariants, pipeline stats |
| `tables/*.col` | `2` (ColumnData) | Raw little-endian `Float64Array` columns loaded zero-parse by `rul_sqlite_wasm` |
| `assets/character_sheet.jpg` | `255` (Other) | Locked character reference sheet across chapters |
| `assets/chXX/cover.jpg` | `255` (Other) | Clean chapter cover artwork |
| `assets/chXX/panel_YY.jpg` | `255` (Other) | Clean raw panel artwork (lettered dynamically in browser for VI/EN/Bilingual/Art modes) |
| `assets/chXX/scene_YY_3d.jpg` | `255` (Other) | Reference 3D blockout render (`bob-alien`) |
| `scenes_3d/chXX/scene_YY.pipe` | `255` (Other) | Z-up `.pipe` 3D scene source (supports optional `explode(dx,dy,dz)`, `part(N)`, and `flow(kind,x0,y0,z0,x1,y1,z1)` directives rendered via `comic_render.wasm`) |
| `scenes_3d/chXX/scene_YY.expl.json` | `1` (Manifest) | Optional `EXPL` assembly metadata (`part_id`, `explode_vec`, `label_vi`, `label_en`, `flow_links`); omitted in older `.rulb` bundles (100% backward-compatible) |
| `workflow/SKILL.md` | `255` (Other) | Distilled playbook so Agents can reproduce/continue the story |

## Zero-Leak Public Contract

Text/JSON/code entries MUST NOT contain local home paths (`/Users/...`) or credential prefixes (`ghp_`, `github_pat_`, `sk-`, `AIza`, `Bearer `). Both the Rust CLI (`rulb-story-pack verify`) and GitHub Actions CI enforce this automatically.

## HTTP Range Streaming Flow

1. `GET <url>` with `Range: bytes=<size-48>-<size-1>` (or `bytes=-48`) → verify `RULB1\0\0\0` magic.
2. `GET <url>` with `Range: bytes=<size-48-index_len>-<size-49>` → verify `index_sha256`.
3. Fetch `manifest.json` and only the visible chapter/scene assets on demand; verify each entry's SHA-256 and cache in IndexedDB keyed by `(indexSha256, entryName)`.
