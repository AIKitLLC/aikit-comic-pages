// Builds docs/stories/lantern-bridge.rulb, a small branching story with two endings, and lists it in catalog.json.
// Pictures are drawn by docs/wasm/comic_render.wasm from the scenes below. Run: node scripts/pack_branching_sample.mjs
import fs from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { RulbWriter } from "../docs/js/rulb-codec.js";
import { readGraph } from "../docs/js/story-graph.js";

const root = new URL("../docs/", import.meta.url);
const W = 640, H = 480;
const enc = new TextEncoder();
const w = (vi, en) => ({ vi, en });

// ---------------- Pictures ----------------
const NIGHT = 'world(top="#0a1628", horizon="#1e3a5f")', FOG = 'world(top="#2b3642", horizon="#73818c")', DAWN = 'world(top="#4a6fa5", horizon="#f3b27a")';
const CAM = "camera((0, -7.2, 2.4), (0, 0, 1.1), fov=45)", NEAR = "camera((0.4, -4.4, 1.9), (0.2, 0, 1.2), fov=45)";
const deck = ["box(9, 2.2, 0.24, z0=-0.24) | color=#6b4a32", "box(9, 0.12, 0.12, z0=0.7) | move(0, 1.05, 0) | color=#8a6242",
  ...[-4, -2, 0, 2, 4].map((x) => `cyl(0.07, 0.8, z0=0) | move(${x}, 1.05, 0) | color=#8a6242`)];
const gate = ["cyl(0.2, 3.2, z0=0) | move(-1.7, 0.6, 0) | color=#8f2d2a", "cyl(0.2, 3.2, z0=0) | move(1.7, 0.6, 0) | color=#8f2d2a", "box(4.6, 0.5, 0.28, z0=3.1) | move(0, 0.6, 0) | color=#3a4250", "box(12, 6, 0.2, z0=-0.2) | color=#33413a"];
const an = (x, y = 0) => [`cyl(0.24, 0.9, z0=0) | move(${x}, ${y}, 0) | color=#2f7f79`, `sphere(0.23) | move(${x}, ${y}, 1.12) | color=#e8c4a0`, `sphere(0.2) | move(${x}, ${y + 0.06}, 1.26) | color=#1d1a1a`];
const elder = (x, y = 0) => [`cyl(0.28, 1.0, z0=0) | move(${x}, ${y}, 0) | color=#6d6478`, `sphere(0.23) | move(${x}, ${y}, 1.22) | color=#dcb694`, `sphere(0.19) | move(${x}, ${y + 0.07}, 1.36) | color=#e9e6df`];
const lamp = (x, z, y = -0.2) => [`sphere(0.17) | move(${x}, ${y}, ${z}) | mat("gold", color="#ffc861", emissive="#ffb703", emission=9.0)`, `cyl(0.03, 0.5, z0=0) | move(${x}, ${y}, ${z + 0.12}) | color=#5b4632`];
const draw = (world, cam, ...parts) => [world, cam, ...parts.flat()].join("\n");

// ---------------- Story ----------------
const AN = w("An", "An"), ELDER = w("Cụ già", "The old man");
const S = (title, nar, line, pipe) => ({ title, nar, line, pipe });
const SCENES = [
  S(w("Cổng làng", "The village gate"), w("Đêm xuống, An đứng một mình trước cổng làng.", "Night falls. An stands alone at the village gate."), [AN, w("Có ai ở đó không?", "Is anyone there?")], draw(NIGHT, CAM, gate, an(0))),
  S(w("Ngọn đèn", "The lantern"), w("Một cụ già cầm đèn lồng bước ra từ bóng tối.", "An old man with a lantern steps out of the dark."), [ELDER, w("Cháu qua cầu cùng ta chứ?", "Will you cross the bridge with me?")], draw(NIGHT, CAM, gate, an(-0.8), elder(0.8), lamp(0.35, 0.9))),
  S(w("Dìu cụ", "Side by side"), w("Hai người bước chậm trên mặt cầu ướt.", "They walk slowly over the wet planks."), [AN, w("Để cháu dìu cụ.", "Let me help you.")], draw(NIGHT, CAM, deck, an(-0.45), elder(0.3), lamp(0.8, 0.95))),
  S(w("Ánh đèn gần", "The light close by"), w("Ánh đèn soi rõ từng tấm ván.", "The lantern shows every plank."), [ELDER, w("Cháu tốt bụng lắm.", "You are kind.")], draw(NIGHT, NEAR, deck, an(-0.45), elder(0.4), lamp(0.9, 1.0))),
  S(w("Chạy trước", "Running ahead"), w("An chạy vụt lên cầu, bỏ ngọn đèn lại phía sau.", "An runs onto the bridge and leaves the light behind."), [AN, w("Cháu đi trước nhé!", "I'll go first!")], draw(NIGHT, CAM, deck, an(1.9), elder(-3.0, 0.4), lamp(-2.6, 0.9, 0.2))),
  S(w("Tiếng ván kêu", "Creaking planks"), w("Ván cầu kêu răng rắc dưới chân.", "The planks creak underfoot."), [AN, w("Cầu yếu quá…", "This bridge is weak…")], draw(NIGHT, NEAR, deck, an(0.2))),
  S(w("Giữa cầu", "Mid-bridge"), w("Gió nổi lên. Ngọn đèn chao đảo.", "The wind rises. The lantern sways."), [ELDER, w("Giữ chặt nhé!", "Hold on!")], draw(FOG, CAM, deck, an(-0.7), elder(0.6), lamp(1.2, 1.25))),
  S(w("Đèn tắt", "The light goes out"), w("Ngọn đèn vụt tắt.", "The lantern goes out."), [AN, w("Tối quá!", "It's so dark!")], draw('world(top="#05080f", horizon="#101a2a")', CAM, deck, an(-0.7), elder(0.6))),
  S(w("Trong bóng tối", "In the dark"), w("Chỉ còn tiếng nước chảy dưới cầu.", "Only the water below can be heard."), [AN, w("Phải chọn thôi.", "I have to choose.")], draw('world(top="#05080f", horizon="#16243a")', NEAR, deck, an(0.1))),
  S(w("Bàn tay ấm", "A warm hand"), w("Cụ già nắm lấy tay An, và ngọn đèn sáng lại.", "The old man takes An's hand, and the lantern lights again."), [ELDER, w("Ta đi cùng cháu.", "We go together.")], draw(DAWN, NEAR, deck, an(-0.35), elder(0.35), lamp(0.0, 1.5))),
  S(w("Bình minh", "Dawn"), w("Bên kia cầu, cụ trao chiếc đèn cho An.", "Across the bridge, he hands An the lantern."), [ELDER, w("Từ nay cháu giữ nó.", "Keep it from now on.")], draw(DAWN, CAM, deck, an(-0.5), elder(0.9), lamp(-1.0, 0.95), "sphere(1.1) | move(3.4, 9, 2.2) | mat(\"sun\", color=\"#ffd9a0\", emissive=\"#ffb35c\", emission=6.0)")),
  S(w("Dò từng bước", "Step by step"), w("An tự dò đường, sương dày dần.", "An feels the way alone as the fog thickens."), [AN, w("Bên này… hay bên kia?", "This way… or that?")], draw(FOG, NEAR, deck, an(-0.2))),
  S(w("Lạc trong sương", "Lost in the fog"), w("Cây cầu biến mất. Chỉ còn tiếng chuông xa.", "The bridge is gone. Only a distant bell remains."), [AN, w("Cụ ơi…?", "Sir…?")], draw(FOG, CAM, an(0))),
];
const at = (from, to) => [{ episodeId: "lantern-bridge", from, to }];
const seg = (id, title, from, to) => ({ id, title, panels: at(from, to) });
const GRAPH = {
  schema: "story.graph.v1", graphId: "lantern-bridge", title: w("Cầu Đèn Lồng", "The Lantern Bridge"), start: "gate",
  variables: [{ id: "trust", label: w("Tin cậy", "Trust"), min: 0, max: 3, initial: 0 }],
  segments: [seg("gate", SCENES[0].title, 1, 2), seg("help", w("Đỡ cụ qua cầu", "Helping across"), 3, 4), seg("rush", SCENES[4].title, 5, 6), seg("middle", SCENES[6].title, 7, 8), seg("dark", SCENES[8].title, 9, 9), seg("dawn", SCENES[10].title, 10, 11), seg("fog", SCENES[12].title, 12, 13)],
  choices: [
    { id: "c-help", from: "gate", to: "help", text: w("Dìu cụ già", "Help the old man"), effects: [{ var: "trust", op: "add", value: 2 }] },
    { id: "c-rush", from: "gate", to: "rush", text: w("Chạy qua trước", "Run ahead") },
    { id: "a-help", from: "help", to: "middle", auto: true }, { id: "a-rush", from: "rush", to: "middle", auto: true }, { id: "a-dark", from: "middle", to: "dark", auto: true },
    { id: "c-follow", from: "dark", to: "dawn", text: w("Nắm tay cụ", "Take his hand"), condition: [{ var: "trust", op: ">=", value: 2 }] },
    { id: "c-alone", from: "dark", to: "fog", text: w("Tự dò đường", "Feel your way alone") },
  ],
  endings: [{ id: "end-dawn", segmentId: "dawn", title: w("Người giữ đèn", "The lantern keeper") }, { id: "end-fog", segmentId: "fog", title: w("Trong sương", "Into the fog") }],
};

function png(rgba) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  // Three colours a pixel, after one filter byte a row.
  for (let i = 0; i < W * H; i++) raw.set(rgba.subarray(i * 4, i * 4 + 3), Math.floor(i / W) + 1 + i * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}

const { instance } = await WebAssembly.instantiate(fs.readFileSync(new URL("wasm/comic_render.wasm", root)), {});
const ex = instance.exports;
function render(pipe) {
  const src = enc.encode(pipe), ptr = ex.alien_wasm_alloc(src.length), out = ex.alien_wasm_alloc(W * H * 4);
  new Uint8Array(ex.memory.buffer, ptr, src.length).set(src);
  if (ex.render_pipe_3d_rgba(ptr, src.length, W, H, 0, 0, 1, out) < 2) throw new Error("A scene drew almost nothing");
  const bytes = png(new Uint8Array(ex.memory.buffer, out, W * H * 4));
  ex.alien_wasm_free(ptr, src.length); ex.alien_wasm_free(out, W * H * 4);
  return bytes;
}
const size = (...t) => t.reduce((n, x) => n + enc.encode(x).length, 0);
const score = (s) => ex.score_36_quick_bps(size(s.nar.vi, s.title.vi), size(s.nar.en, s.title.en), 6, 1, 1, 1, 0, 0);

const two = (n) => String(n).padStart(2, "0");
const files = [], scenes = [], scores = [];
SCENES.forEach((s, i) => {
  const asset = `assets/ch01/panel_${two(i + 1)}.png`, pipe = `scenes_3d/ch01/scene_${two(i + 1)}.pipe`, [who, line] = s.line;
  files.push({ name: asset, data: render(s.pipe) }, { name: pipe, data: enc.encode(s.pipe) });
  scores.push(score(s));
  scenes.push({ id: i + 1, title_vi: s.title.vi, title_en: s.title.en, narrator_vi: s.nar.vi, narrator_en: s.nar.en, dialogue: [{ speaker_vi: who.vi, speaker_en: who.en, line_vi: line.vi, line_en: line.en }], sfx_vi: "", sfx_en: "", asset_entry: asset, pipe_entry: pipe });
});
readGraph(GRAPH);
const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length), best = scores.filter((x) => x >= 9500).length;
const title = { title_vi: GRAPH.title.vi, title_en: GRAPH.title.en }, sub = { subtitle_vi: "Truyện rẽ nhánh mẫu, hai kết thúc", subtitle_en: "A sample branching story with two endings" };
const manifest = {
  schema: "aikit.rulb.story/v1", id: "lantern-bridge", ...title, ...sub, brand_hex: "#0F766E", author: "AIKit Comic Pages",
  chapters: [{ number: 1, episode_id: "lantern-bridge", ...title, cover_entry: "assets/ch01/panel_02.png", avg_score_before_bps: avg, avg_score_after_bps: avg, grade_s_count: best, format_count: scores.length, bob3d_retries: 0, scenes }],
};
const col = (name, values) => ({ name: `tables/${name}.col`, data: new Uint8Array(new Float64Array(values).buffer) });
const built = await RulbWriter.build([
  { name: "manifest.json", data: enc.encode(JSON.stringify(manifest, null, 2)) }, { name: "story_graph.json", kind: 1, data: enc.encode(JSON.stringify(GRAPH, null, 2)) }, ...files,
  col("chapters_id", [1]), col("chapters_avg_bps", [avg]), col("chapters_scene_count", [scenes.length]),
  col("scores_chapter", scores.map(() => 1)), col("scores_format_id", scores.map((_, i) => i + 1)), col("scores_before_bps", scores), col("scores_after_bps", scores),
]);
fs.writeFileSync(new URL("stories/lantern-bridge.rulb", root), built.bytes);

const listed = new URL("stories/catalog.json", root), catalog = JSON.parse(fs.readFileSync(listed, "utf8"));
const row = { id: manifest.id, ...title, ...sub, brand_hex: manifest.brand_hex, chapters: 1, scenes: scenes.length, avgScoreBps: avg, grade: avg >= 9500 ? "S" : avg >= 9000 ? "A+" : "A", file: "stories/lantern-bridge.rulb", sizeBytes: built.bytes.length, entries: built.entryCount, sha256: built.sha256Hex, cover_entry: manifest.chapters[0].cover_entry };
catalog.stories = [...catalog.stories.filter((s) => s.id !== row.id), row];
fs.writeFileSync(listed, `${JSON.stringify(catalog, null, 2)}\n`);
console.log(`lantern-bridge.rulb ${built.bytes.length} bytes, ${built.entryCount} entries, ${built.sha256Hex}`);
if (process.argv[2]) files.filter((f) => f.name.endsWith(".png")).forEach((f) => fs.writeFileSync(`${process.argv[2]}/${f.name.split("/").pop()}`, f.data));
