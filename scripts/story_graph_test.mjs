// Rules of branching stories, checked on the shipped sample. Run: node scripts/story_graph_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { RulbBufferReader } from "../docs/js/rulb-codec.js";
import { choose, hotspotsOf, loadGraph, loadProgress, newProgress, options, readGraph, saveProgress, scenesOf, undo } from "../docs/js/story-graph.js";

const reader = await RulbBufferReader.open(new Uint8Array(fs.readFileSync(new URL("../docs/stories/lantern-bridge.rulb", import.meta.url))));
const raw = await reader.readJSON("story_graph.json");
const manifest = await reader.readJSON("manifest.json");
const graph = await loadGraph(reader);
const go = (p, ...ids) => ids.reduce((q, id) => choose(graph, q, id), p);

// Both endings can be reached, and every picture a segment names is in the bundle.
const start = newProgress(graph);
const dawn = go(start, "c-help", "a-help", "a-dark", "c-follow");
const fog = go(start, "c-rush", "a-rush", "a-dark", "c-alone");
assert.equal(options(graph, dawn).ending.id, "end-dawn");
assert.deepEqual([options(graph, fog).ending.id, fog.endings], ["end-fog", ["end-fog"]]);
for (const s of graph.segments.values()) {
  const scenes = scenesOf(manifest, s);
  assert.ok(scenes.length > 0 && scenes.every((x) => reader.entries.has(x.scene.asset_entry)), s.id);
}
assert.equal(scenesOf({ chapters: [{ number: 3, scenes: [{ id: 1 }, { id: 2 }] }] }, { panels: [{ episodeId: "ch3", from: 2, to: 9 }] }).length, 1);

// A locked choice is shown with its reason and cannot be taken; "hide" leaves it out.
const dark = go(start, "c-rush", "a-rush", "a-dark");
const locked = options(graph, dark).choices.find((c) => c.choice.id === "c-follow");
assert.deepEqual([locked.open, locked.unmet], [false, [{ var: "trust", op: ">=", value: 2 }]]);
assert.throws(() => go(dark, "c-follow"), /not available/);
const hiding = readGraph({ ...raw, choices: raw.choices.map((c) => ({ ...c, whenLocked: "hide" })) });
assert.deepEqual(options(hiding, dark).choices.map((c) => c.choice.id), ["c-alone"]);

// Undo goes back to the last choice, not to an automatic move, and keeps endings found.
assert.deepEqual([undo(dawn).at, undo(dawn).endings], [{ segmentId: "dark", vars: { trust: 2 } }, ["end-dawn"]]);
assert.deepEqual(undo(undo(dawn)).at, start.at);
assert.equal(undo(start), start);
assert.equal(readGraph({ ...raw, choices: [{ ...raw.choices[0], effects: [{ var: "trust", op: "add", value: 50 }] }] }).choices.length, 1);
assert.equal(choose(readGraph({ ...raw, choices: [{ ...raw.choices[0], effects: [{ var: "trust", op: "add", value: 50 }] }] }), start, "c-help").at.vars.trust, 3);

// Progress survives a reload, restarts on another version, and damaged records do no harm.
const memory = new Map();
const store = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v) };
assert.ok(saveProgress(store, "s", "aa", dark));
assert.deepEqual(loadProgress(store, "s", "aa", graph), { progress: dark, updated: false });
assert.deepEqual(loadProgress(store, "s", "bb", graph), { progress: start, updated: true });
const place = (at) => JSON.stringify({ indexSha: "aa", at, back: [], endings: [] });
for (const bad of ["{", "null", "[]", place({ segmentId: "gone", vars: {} }), place({ segmentId: "dark", vars: { trust: 99 } }), place(null)]) {
  memory.set("aikit-story-progress:s", bad);
  assert.deepEqual(loadProgress(store, "s", "aa", graph), { progress: start, updated: false }, bad);
}
assert.equal(saveProgress(null, "s", "aa", start), false);
assert.deepEqual(loadProgress(null, "s", "aa", graph).progress, start);

// A graph from a stranger is refused with a clear reason instead of breaking the page.
const refused = {
  "schema": { schema: "story.graph.v2" }, "missing segment": { start: "nowhere" }, "not a list": { segments: "x" }, "repeats an id": { choices: [raw.choices[0], raw.choices[0]] },
  "unknown variable": { choices: [{ ...raw.choices[0], effects: [{ var: "__proto__", op: "set", value: 1 }] }] }, "unknown rule": { choices: [{ ...raw.choices[0], condition: [{ var: "trust", op: "constructor", value: 1 }] }] },
  "at most 600": { choices: Array.from({ length: 601 }, () => raw.choices[0]) }, "valid id": { segments: [{ id: "<img>", panels: [] }] },
};
for (const [why, change] of Object.entries(refused)) assert.throws(() => readGraph({ ...raw, ...change }), new RegExp(why), why);

// Bundles without the entry stay as they were.
assert.equal(await loadGraph({ entries: new Map() }), null);

// Backward compatibility: existing bundle segments without `hotspots` default to empty array.
assert.deepEqual(hotspotsOf(graph, start), []);

// Optional `hotspots[]` on segments: valid hotspots resolve open/locked choice state & lore.
const withHotspots = readGraph({
  ...raw,
  segments: raw.segments.map((s) =>
    s.id === "gate"
      ? {
          ...s,
          hotspots: [
            { partId: 1, label: { vi: "Đèn lồng", en: "Lantern" }, choiceId: "c-help", lore: { vi: "Ánh sáng ấm áp", en: "Warm light" } },
            { partId: 7, label: { vi: "Cổng làng", en: "Village gate" }, choiceId: "c-rush" },
            { partId: 9, label: { vi: "Thảm đá", en: "Stone path" }, lore: { vi: "Lối mòn cũ", en: "Old footpath" } },
          ],
        }
      : s.id === "dark"
      ? {
          ...s,
          hotspots: [
            { partId: 0, label: { vi: "Bàn tay cụ già", en: "Elder's hand" }, choiceId: "c-follow" },
          ],
        }
      : s
  ),
});
const gateHotspots = hotspotsOf(withHotspots, newProgress(withHotspots));
assert.equal(gateHotspots.length, 3);
assert.equal(gateHotspots[0].partId, 1);
assert.equal(gateHotspots[0].open, true);
assert.equal(gateHotspots[0].choice.id, "c-help");
assert.equal(gateHotspots[2].choiceId, null);
assert.equal(gateHotspots[2].open, false);

// Locked choice attached to hotspot reports open=false and unmet conditions.
const darkHotspots = hotspotsOf(withHotspots, dark);
assert.equal(darkHotspots.length, 1);
assert.equal(darkHotspots[0].open, false);
assert.deepEqual(darkHotspots[0].unmet, [{ var: "trust", op: ">=", value: 2 }]);

// Invalid hotspots[] are rejected fail-closed.
const badHotspots = {
  "partId < 0": [{ partId: -1, label: { vi: "A", en: "A" } }],
  "partId > 30": [{ partId: 31, label: { vi: "A", en: "A" } }],
  "partId float": [{ partId: 1.5, label: { vi: "A", en: "A" } }],
  "duplicate partId": [
    { partId: 2, label: { vi: "A", en: "A" } },
    { partId: 2, label: { vi: "B", en: "B" } },
  ],
  "empty label": [{ partId: 0, label: { vi: "", en: "" } }],
  "non-object label": [{ partId: 0, label: "Lantern" }],
  "missing choiceId": [{ partId: 0, label: { vi: "A", en: "A" }, choiceId: "no-such-choice" }],
  "choiceId from other segment": [{ partId: 0, label: { vi: "A", en: "A" }, choiceId: "c-follow" }],
  "invalid lore": [{ partId: 0, label: { vi: "A", en: "A" }, lore: "not-an-object" }],
  "too many hotspots": Array.from({ length: 32 }, (_, i) => ({ partId: i % 31, label: { vi: "X", en: "X" } })),
};
for (const [why, hs] of Object.entries(badHotspots)) {
  assert.throws(
    () => readGraph({ ...raw, segments: raw.segments.map((s) => (s.id === "gate" ? { ...s, hotspots: hs } : s)) }),
    /story_graph\.json:/,
    why
  );
}

console.log("STORY_GRAPH_TEST_PASS", graph.segments.size, "segments", graph.choices.length, "choices", graph.endings.size, "endings", "+ hotspots validated");
