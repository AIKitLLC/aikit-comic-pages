// Draws a branching story: one segment at a time, then the reader's choices.
import { choose, hotspotsOf, loadProgress, newProgress, options, saveProgress, scenesOf, undo } from "./story-graph.js";

const SIGNS = { "==": "=", "!=": "≠", "<": "<", "<=": "≤", ">": ">", ">=": "≥" };

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "function") node.addEventListener(k, v);
    else if (v !== false && v !== undefined) node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter(Boolean));
  return node;
}

/**
 * page: { container(), store, langMode(), sceneCard(chapter, scene), preload(entryName), toast(message) }
 * Returns { draw(), linearGate(show) }.
 */
export function createStoryReader({ graph, manifest, slug, indexSha, page }) {
  const saved = loadProgress(page.store, slug, indexSha, graph);
  let { progress } = saved;
  let updated = saved.updated;

  /** Wording in the language chosen for reading; both when the page shows both. */
  const say = (vi, en) => {
    const mode = page.langMode();
    if (mode === "en") return en || vi;
    return mode === "bi" && en && en !== vi ? `${vi || en} / ${en}` : vi || en;
  };
  const words = (w) => say(w.vi, w.en);

  function go(next) {
    progress = next;
    updated = false;
    if (!saveProgress(page.store, slug, indexSha, progress)) page.toast(say("Trình duyệt không cho lưu vị trí đọc.", "This browser does not allow saving your place."));
    draw();
    const heading = page.container().querySelector(".story-head h3");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "center" });
  }
  const pick = (c) => go(choose(graph, progress, c.id));
  const restart = () => go(newProgress(graph, progress.endings));

  function choiceRow({ choice, open, unmet }, i) {
    const why = unmet.map((s) => `${words(graph.variables.get(s.var).label) || s.var} ${SIGNS[s.op]} ${s.value}`).join(", ");
    const whyId = `story-why-${i}`;
    return el("div", { class: "story-choice" },
      // aria-disabled keeps a locked choice reachable, so its reason can be read out.
      el("button", { type: "button", class: "btn primary", "aria-disabled": !open && "true", "aria-describedby": !open && whyId, click: () => open && pick(choice) }, words(choice.text) || say("Đi tiếp", "Go on")),
      !open && el("span", { class: "small muted", id: whyId }, `${say("Chưa mở. Cần", "Locked. Needs")}: ${why}`));
  }

  function foot({ ending, next, choices }) {
    if (ending) {
      return el("div", { class: "story-ending" }, el("strong", {}, `${say("Kết thúc", "Ending")}: ${words(ending.title) || ending.id}`),
        el("button", { type: "button", class: "btn primary", click: restart }, say("Đọc lại, chọn hướng khác", "Read again another way")));
    }
    if (next) return el("button", { type: "button", class: "btn primary", click: () => pick(next) }, say("Đọc tiếp", "Continue"));
    if (!choices.length) return el("p", { class: "muted" }, say("Truyện dừng ở đây vì không còn hướng đi nào.", "The story stops here because no way forward is left."));
    return el("div", { class: "story-choices", role: "group", "aria-label": say("Chọn hướng đi", "Choose what happens next") }, choices.map(choiceRow));
  }

  /** Only the first picture of each place the reader can go next. */
  function preloadNext({ next, choices }) {
    const targets = new Set([next, ...choices.filter((c) => c.open).map((c) => c.choice)].filter(Boolean).map((c) => c.to));
    for (const id of targets) {
      const first = scenesOf(manifest, graph.segments.get(id))[0];
      if (first) page.preload(first.scene.asset_entry);
    }
  }

  function draw() {
    const segment = graph.segments.get(progress.at.segmentId);
    const now = options(graph, progress);
    const hotspots = hotspotsOf(graph, progress);
    const scenes = scenesOf(manifest, segment);
    const container = page.container();
    container.className = "scene-stream story-play";
    const storyCtx = {
      hotspots,
      say,
      words,
      onChoose: (choice) => pick(choice),
      formatUnmet: (unmet) =>
        unmet.map((s) => `${words(graph.variables.get(s.var).label) || s.var} ${SIGNS[s.op]} ${s.value}`).join(", "),
    };
    const hotspotTray = hotspots.length
      ? el("div", { class: "card diorama-hotspot-tray", role: "group", "aria-label": say("Đạo cụ tương tác trong cảnh", "Interactive scene hotspots") },
          el("strong", { class: "small" }, say("Đạo cụ tương tác (bấm vào khung 3D hoặc chọn nút):", "Interactive props (click in 3D or pick a button):")),
          el("div", { class: "row", style: "flex-wrap:wrap;gap:6px;margin-top:8px;" },
            hotspots.map((hs) => {
              const locked = Boolean(hs.choiceId && !hs.open);
              const label = `${words(hs.label) || `Part #${hs.partId}`}${hs.choiceId ? (hs.open ? " ↗" : " 🔒") : ""}`;
              return el("button", {
                type: "button",
                class: hs.open ? "btn teal" : "btn",
                "aria-disabled": locked ? "true" : undefined,
                title: locked ? `${say("Chưa mở. Cần", "Locked. Needs")}: ${storyCtx.formatUnmet(hs.unmet)}` : (hs.lore ? words(hs.lore) : ""),
                click: () => {
                  if (hs.choiceId && hs.open && hs.choice) pick(hs.choice);
                  else if (locked) page.toast(`${say("Chưa mở. Cần", "Locked. Needs")}: ${storyCtx.formatUnmet(hs.unmet)}`);
                  else if (hs.lore) page.toast(`${words(hs.label)}: ${words(hs.lore)}`);
                },
              }, label);
            })))
      : null;
    container.replaceChildren(
      ...[updated && el("p", { class: "card", role: "status" }, say("Truyện đã được cập nhật nên bạn đọc lại từ đầu.", "This story was updated, so you start from the beginning.")),
        el("header", { class: "story-head" },
          el("h3", { tabindex: "-1" }, words(segment.title) || words(graph.title)),
          el("span", { class: "small muted" }, `${say("Kết thúc đã mở", "Endings found")}: ${progress.endings.length}/${graph.endings.size}`),
          el("button", { type: "button", class: "btn", disabled: !progress.back.length, click: () => go(undo(progress)) }, say("Lùi một lựa chọn", "Undo last choice")),
          el("button", { type: "button", class: "btn", click: restart }, say("Đọc lại từ đầu", "Start again"))),
        ...scenes.map(({ chapter, scene }) => page.sceneCard(chapter, scene, storyCtx)),
        hotspotTray,
        !scenes.length && el("p", { class: "card muted" }, say("Đoạn này chưa có tranh.", "This part has no pictures yet.")),
        el("footer", { class: "card story-foot" }, foot(now))].filter(Boolean));
    preloadNext(now);
  }

  /** Shown before the full list of scenes, because that list gives the endings away. */
  function linearGate(show) {
    page.container().className = "scene-stream";
    page.container().replaceChildren(el("div", { class: "card story-foot" },
      el("p", {}, say("Chế độ này hiện mọi cảnh theo thứ tự, gồm cả những hướng bạn chưa chọn và các kết thúc.", "This shows every scene in order, including paths you have not taken and all endings.")),
      el("button", { type: "button", class: "btn primary", click: show }, say("Vẫn hiện tất cả", "Show everything"))));
  }

  return { draw, linearGate };
}
