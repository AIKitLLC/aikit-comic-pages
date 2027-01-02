// Rules of a branching story (`story_graph.json`, schema story.graph.v1). Pure functions, no page access.
// A bundle comes from anyone, so everything is checked and bounded here before the reader uses it.

export const STORY_ENTRY = "story_graph.json";
const MAX = { bytes: 1_000_000, segments: 200, choices: 600, variables: 16, endings: 64, slots: 4, ranges: 24, hotspots: 31, value: 1_000_000, undo: 300 };
const HOLDS = {
  "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
};
const CHANGES = { set: (_, v) => v, add: (old, v) => old + v };

function check(ok, message) {
  if (!ok) throw new Error(`story_graph.json: ${message}`);
}
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const words = (v, max = 200) => ({ vi: text(v?.vi, max), en: text(v?.en, max) });

function list(v, max, name) {
  const rows = v === undefined ? [] : v;
  check(Array.isArray(rows) && rows.length <= max && rows.every(isObj), `${name} is not a list of at most ${max} items`);
  return rows;
}
function key(v, name) {
  check(typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v), `${name} is not a valid id`);
  return v;
}
function whole(v, min, max, name) {
  check(Number.isInteger(v) && v >= min && v <= max, `${name} is not a whole number from ${min} to ${max}`);
  return v;
}
function byId(rows, name, field = "id") {
  const map = new Map(rows.map((r) => [r[field], r]));
  check(map.size === rows.length, `${name} repeats an id`);
  return map;
}

function slots(raw, ops, variables, name) {
  return list(raw, MAX.slots, name).map((s) => {
    check(variables.has(s.var), `${name} uses an unknown variable`);
    check(Object.hasOwn(ops, s.op), `${name} uses an unknown rule`);
    return { var: s.var, op: s.op, value: whole(s.value, -MAX.value, MAX.value, name) };
  });
}

function readVariable(v) {
  const min = whole(v.min, -MAX.value, MAX.value, "variable min");
  const max = whole(v.max, min, MAX.value, "variable max");
  return { id: key(v.id, "variable"), label: words(v.label), min, max, initial: whole(v.initial, min, max, "variable initial") };
}

function readHotspot(h) {
  const partId = whole(h.partId, 0, 30, "hotspots.partId");
  check(isObj(h.label), "hotspots.label must be an object");
  const label = words(h.label, 120);
  check(label.vi.length > 0 || label.en.length > 0, "hotspots.label must not be empty");
  const choiceId = h.choiceId === undefined ? null : key(h.choiceId, "hotspots.choiceId");
  let lore = null;
  if (h.lore !== undefined) {
    check(isObj(h.lore), "hotspots.lore must be an object");
    lore = words(h.lore, 400);
  }
  return { partId, label, choiceId, lore };
}

function readSegment(s) {
  const panels = list(s.panels, MAX.ranges, "panels").map((r) => {
    const from = whole(r.from, 1, 10_000, "panels.from");
    return { episodeId: key(r.episodeId, "panels.episodeId"), from, to: whole(r.to, from, 10_000, "panels.to") };
  });
  const hotspots = list(s.hotspots, MAX.hotspots, "hotspots").map(readHotspot);
  byId(hotspots, "hotspots", "partId");
  return { id: key(s.id, "segment"), title: words(s.title), panels, hotspots };
}

/** Checks a parsed `story_graph.json` and returns it in the form the reader uses. Throws when it cannot be read safely. */
export function readGraph(raw) {
  check(isObj(raw) && raw.schema === "story.graph.v1", "schema must be story.graph.v1");
  const variables = byId(list(raw.variables, MAX.variables, "variables").map(readVariable), "variables");
  const segments = byId(list(raw.segments, MAX.segments, "segments").map(readSegment), "segments");
  const choices = list(raw.choices, MAX.choices, "choices").map((c) => {
    check(segments.has(c.from) && segments.has(c.to), "a choice points at a missing segment");
    return {
      id: key(c.id, "choice"), from: c.from, to: c.to, auto: c.auto === true, hide: c.whenLocked === "hide", text: words(c.text),
      condition: slots(c.condition, HOLDS, variables, "condition"), effects: slots(c.effects, CHANGES, variables, "effects"),
    };
  });
  const choiceMap = byId(choices, "choices");
  for (const seg of segments.values()) {
    for (const hs of seg.hotspots) {
      if (hs.choiceId !== null) {
        const target = choiceMap.get(hs.choiceId);
        check(target !== undefined, "hotspots.choiceId points at a missing choice");
        check(target.from === seg.id, "hotspots.choiceId does not belong to this segment");
      }
    }
  }
  const endings = list(raw.endings, MAX.endings, "endings").map((e) => {
    check(segments.has(e.segmentId), "an ending points at a missing segment");
    return { id: key(e.id, "ending"), segmentId: e.segmentId, title: words(e.title) };
  });
  byId(endings, "endings");
  check(segments.has(raw.start), "start points at a missing segment");
  return { title: words(raw.title), start: raw.start, variables, segments, choices, endings: byId(endings, "endings", "segmentId") };
}

export async function loadGraph(reader) {
  const entry = reader.entries.get(STORY_ENTRY);
  if (!entry) return null;
  check(entry.len <= MAX.bytes, "the file is too large");
  return readGraph(await reader.readJSON(STORY_ENTRY));
}

/** Scenes of a segment. A chapter is matched by its `episode_id`, or by "ch<number>". */
export function scenesOf(manifest, segment) {
  const chapters = manifest.chapters || [];
  return segment.panels.flatMap((r) => {
    const chapter = chapters.find((c) => c.episode_id === r.episodeId) || chapters.find((c) => `ch${c.number}` === r.episodeId);
    return (chapter?.scenes || []).filter((s) => s.id >= r.from && s.id <= r.to).map((scene) => ({ chapter, scene }));
  });
}

const startAt = (graph) => ({ segmentId: graph.start, vars: Object.fromEntries([...graph.variables.values()].map((v) => [v.id, v.initial])) });
const holds = (c, vars) => c.condition.every((s) => HOLDS[s.op](vars[s.var], s.value));

/** Reading position. `back` holds the position before each choice the reader made; `endings` the ones reached so far. */
export const newProgress = (graph, endings = []) => ({ at: startAt(graph), back: [], endings });

/** What the reader can do now: an ending, one automatic move, or choices. */
export function options(graph, { at }) {
  const ending = graph.endings.get(at.segmentId) || null;
  if (ending) return { ending, next: null, choices: [] };
  const out = graph.choices.filter((c) => c.from === at.segmentId);
  const next = out.find((c) => c.auto && holds(c, at.vars)) || null;
  const choices = next ? [] : out.filter((c) => !c.auto)
    .map((choice) => ({ choice, open: holds(choice, at.vars), unmet: choice.condition.filter((s) => !HOLDS[s.op](at.vars[s.var], s.value)) }))
    .filter((c) => c.open || !c.choice.hide);
  return { ending: null, next, choices };
}

/** Resolves optional 3D diorama hotspots for the current segment against live variable state. */
export function hotspotsOf(graph, progress) {
  const segment = graph.segments.get(progress.at.segmentId);
  if (!segment || !segment.hotspots.length) return [];
  const { choices } = options(graph, progress);
  const choiceById = new Map(choices.map((entry) => [entry.choice.id, entry]));
  return segment.hotspots.map((hs) => {
    const entry = hs.choiceId ? choiceById.get(hs.choiceId) || null : null;
    return {
      partId: hs.partId,
      label: hs.label,
      lore: hs.lore,
      choiceId: hs.choiceId,
      choice: entry ? entry.choice : null,
      open: entry ? entry.open : false,
      unmet: entry ? entry.unmet : [],
    };
  });
}

export function choose(graph, progress, choiceId) {
  const { next, choices } = options(graph, progress);
  const c = next?.id === choiceId ? next : choices.find((x) => x.open && x.choice.id === choiceId)?.choice;
  if (!c) throw new Error("That choice is not available here");
  const vars = { ...progress.at.vars };
  for (const e of c.effects) {
    const v = graph.variables.get(e.var);
    vars[e.var] = Math.max(v.min, Math.min(v.max, CHANGES[e.op](vars[e.var], e.value)));
  }
  const reached = graph.endings.get(c.to);
  return {
    at: { segmentId: c.to, vars },
    back: c.auto ? progress.back : [...progress.back, progress.at].slice(-MAX.undo),
    endings: reached && !progress.endings.includes(reached.id) ? [...progress.endings, reached.id] : progress.endings,
  };
}

export const undo = (progress) => (progress.back.length ? { ...progress, at: progress.back.at(-1), back: progress.back.slice(0, -1) } : progress);

// ---------------------------------------------------------------------------
// Saved progress: kept in this browser only, one record per story
// ---------------------------------------------------------------------------

const storeKey = (slug) => `aikit-story-progress:${slug}`;

function validPlace(graph, p) {
  if (!isObj(p) || !graph.segments.has(p.segmentId) || !isObj(p.vars)) return false;
  return [...graph.variables.values()].every((v) => Number.isInteger(p.vars[v.id]) && p.vars[v.id] >= v.min && p.vars[v.id] <= v.max);
}

/** Returns saved progress, or a fresh start. `updated` is true when saved progress belongs to another version of the bundle. */
export function loadProgress(store, slug, indexSha, graph) {
  const fresh = { progress: newProgress(graph), updated: false };
  let saved;
  try { saved = JSON.parse(store.getItem(storeKey(slug))); } catch { return fresh; }
  if (!isObj(saved)) return fresh;
  if (saved.indexSha !== indexSha) return { ...fresh, updated: true };
  if (!validPlace(graph, saved.at) || !Array.isArray(saved.back) || !Array.isArray(saved.endings)) return fresh;
  const known = [...graph.endings.values()].map((e) => e.id);
  const back = saved.back.slice(-MAX.undo).filter((p) => validPlace(graph, p));
  return { progress: { at: saved.at, back, endings: known.filter((id) => saved.endings.includes(id)) }, updated: false };
}

/** False when the browser refuses to store anything; reading still works. */
export function saveProgress(store, slug, indexSha, progress) {
  try { store.setItem(storeKey(slug), JSON.stringify({ indexSha, ...progress })); return true; } catch { return false; }
}
