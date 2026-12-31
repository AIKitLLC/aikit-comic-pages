# AIKit Comic Pages — Public `RULB1` Reader, WASM Editor & Studio Sync

**Live GitHub Pages:** https://aikitllc.github.io/aikit-comic-pages/

Nền tảng đọc, sáng tạo và chia sẻ truyện tranh **1 file duy nhất (`.rulb` / `RULB1`)** chạy **100% static trên GitHub Pages** — tương thích byte-for-byte với `AIKitLLC/rul-sqlite` (`rulite_store::bundle::BundleView`).

## Tính năng chính
- **Public Reader (HTTP Range + IndexedDB):** Mở file `.rulb` từ GitHub Pages chỉ với **2 request Range** (trailer 48 B + footer index), xác thực SHA-256 từng entry và lưu offline vào IndexedDB. Chuyển đổi mượt mà giữa **Webtoon dọc / Trang đôi 3×2 / Đối chiếu 3D ↔ 2D**, **Song ngữ VI/EN / VI / EN / Tranh gốc**.
- **`rul-sqlite` WASM Analytics:** Nạp trực tiếp các cột nhị phân `Float64Array` (`tables/*.col`) vào `rul_sqlite_wasm.Engine` để tính điểm 36 trục, lọc hạng S, tổng hợp Active RL ngay trong trình duyệt.
- **Truyện rẽ nhánh:** File có `story_graph.json` thì người đọc chọn hướng đi, lùi một lựa chọn, đọc lại để mở kết thúc khác. Vị trí đọc chỉ lưu trong trình duyệt. Truyện mẫu: *Cầu Đèn Lồng*.

- **Public WASM 3D & Comic Editor:** Chỉnh kịch bản song ngữ, viết/sửa mã 3D `.pipe` (`bob-alien` Z-up), xoay 3D trực tiếp bằng `comic_render.wasm` (77 KB zero-dep Rust WASM), áp dụng hiệu ứng **Cel-Shaded + Sobel Ink / Mythic Gold Halftone / Manga Screentone**, xem trước đóng chữ động (0 chồng chéo) và **Export `.rulb` có chữ ký SHA-256**.
- **Đồng bộ 2 chiều với Private AIKit-World-SI-Desktop (`http://127.0.0.1:8422`):** Kéo `.rulb` qua HTTP Range, đẩy bản nháp từ Editor lên Studio để render Metal GPU / Active RL, rồi stage ngược lại cho GitHub Pages PR.

## Công cụ CLI (`rulb-story-pack`)
```bash
cargo build --manifest-path tools/rulb-story-pack/Cargo.toml --release
tools/rulb-story-pack/target/release/rulb-story-pack verify docs/stories/tay-du-ky-ch1-3.rulb
tools/rulb-story-pack/target/release/rulb-story-pack list docs/stories/tay-du-ky-ch1-3.rulb
```

Xem chi tiết định dạng tại [`docs/SPEC_RULB1_STORY.md`](docs/SPEC_RULB1_STORY.md).
