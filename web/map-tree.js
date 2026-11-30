import { createMapCamera } from "./map-camera.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const tones = ["yellow", "orange", "teal", "violet", "blue", "rose"];

export function renderTree(board, initialGraph, selectedId, { makeLink, icon, controls, status, readChildren }) {
  let graph = initialGraph;
  const requests = new AbortController();
  const tree = document.createElement("div");
  tree.className = "mind-tree";
  const paths = document.createElementNS(svgNamespace, "svg");
  paths.classList.add("map-links");
  paths.setAttribute("aria-hidden", "true");
  const sides = ["left", "right"].map((side) => {
    const column = document.createElement("div");
    column.className = "chart-side " + side;
    return column;
  });
  const cards = new Map();
  const loaded = new Map();
  const collapsed = new Set();
  const pending = new Set();
  const camera = createMapCamera(board, tree, controls);
  let center;
  let preview;
  let dependencies;

  function message(text = "") {
    status.hidden = !text;
    status.textContent = text;
  }

  async function toggle(topic) {
    const id = topic.id;
    if (pending.has(id)) return;
    message();
    if (loaded.has(id) && !collapsed.has(id)) {
      collapsed.add(id);
    } else {
      pending.add(id);
      const button = cards.get(id).button;
      button.setAttribute("aria-busy", "true");
      try {
        loaded.set(id, await readChildren(id, graph.mode, requests.signal));
        if (requests.signal.aborted) return;
        collapsed.delete(id);
      } catch {
        if (!requests.signal.aborted) message("Couldn’t load branches for " + topic.name + ". Try again.");
        return;
      } finally {
        pending.delete(id);
        cards.get(id)?.button?.removeAttribute("aria-busy");
      }
    }
    drawTree(id);
  }

  function card(topic, root = false) {
    const node = document.createElement("div");
    node.className = root ? "map-node root-card" : "map-node";
    const note = makeLink({ focus: graph.focus.id, mode: graph.mode, note: topic.id }, "node-title", topic.name, "note");
    node.append(note);
    let button;
    if (topic.hasChildren && !root) {
      const expanded = loaded.has(topic.id) && !collapsed.has(topic.id);
      button = document.createElement("button");
      button.type = "button";
      button.className = "explore";
      button.title = (expanded ? "Collapse " : "Explore ") + topic.name;
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-expanded", expanded);
      if (pending.has(topic.id)) button.setAttribute("aria-busy", "true");
      button.append(icon(expanded ? "minus" : "plus"));
      button.addEventListener("click", () => toggle(topic));
      node.append(button);
    }
    cards.set(topic.id, { node, note, button, parentId: topic.parentId });
    return node;
  }

  function branch(topic, tone, side, depth, fromPreview = false) {
    const group = document.createElement("div");
    group.className = "branch-tree";
    group.dataset.tone = tone;
    group.dataset.depth = depth;
    group.classList.toggle("preview-depth", depth >= 3 && fromPreview);
    group.append(card(topic));
    cards.get(topic.id).side = side;
    const fetched = loaded.get(topic.id);
    const children = collapsed.has(topic.id) ? [] : fetched?.children ?? preview.get(topic.id) ?? [];
    if (children.length) {
      for (const edge of fetched?.visibleDependencies ?? []) dependencies.set(edge.sourceId + "/" + edge.targetId, edge);
      const descendants = document.createElement("div");
      descendants.className = "branch-descendants";
      for (const node of children) descendants.append(branch(node, tone, side, depth + 1, !fetched));
      group.append(descendants);
    }
    return group;
  }

  function select(id) {
    selectedId = id;
    for (const [topicId, { note }] of cards) {
      const selected = topicId === selectedId;
      note.classList.toggle("selected-topic", selected);
      if (selected) note.setAttribute("aria-current", "true");
      else note.removeAttribute("aria-current");
    }
  }

  function drawTree(pinId) {
    const pinned = cards.get(pinId);
    const at = pinned && camera.pin(pinned.node);
    const active = document.activeElement;
    const focus = [...cards].find(([, card]) => active === card.button || active === card.note);
    const useButton = focus?.[1].button === active;

    cards.clear();
    preview = new Map();
    dependencies = new Map(graph.visibleDependencies.map((edge) => [edge.sourceId + "/" + edge.targetId, edge]));
    for (const topic of graph.descendants) {
      const children = preview.get(topic.parentId) ?? [];
      children.push(topic);
      preview.set(topic.parentId, children);
    }
    center = card(graph.focus, true);
    const columns = [[], []];
    const leftCount = Math.ceil(graph.children.length / 2);
    graph.children.forEach((topic, index) => {
      const side = graph.children.length > 1 && index < leftCount ? 0 : 1;
      columns[side].push(branch(topic, tones[index % tones.length], side, 1));
    });
    sides.forEach((column, index) => column.replaceChildren(...columns[index]));
    tree.replaceChildren(paths, sides[0], center, sides[1]);
    select(selectedId);
    const pin = at && cards.get(pinId);
    drawLinks(pin && { node: pin.node, at });
    const focused = focus && cards.get(focus[0]);
    if (focused) (useButton ? focused.button : focused.note)?.focus({ preventScroll: true });
  }

  board.classList.add("is-pannable");
  board.replaceChildren(tree);

  function drawLinks(pin) {
    if (!tree.isConnected || !tree.offsetWidth) return;
    const vertical = getComputedStyle(tree).getPropertyValue("--vertical-map").trim() === "1";
    camera.layout(center, vertical, pin);
    const area = tree.getBoundingClientRect();
    const scale = camera.scale;
    const boxes = new Map();
    for (const [id, { node }] of cards) {
      if (!node.offsetWidth || !node.offsetHeight) continue;
      const box = node.getBoundingClientRect();
      boxes.set(id, {
        left: (box.left - area.left) / scale, right: (box.right - area.left) / scale,
        top: (box.top - area.top) / scale, bottom: (box.bottom - area.top) / scale,
        x: ((box.left + box.right) / 2 - area.left) / scale,
        y: ((box.top + box.bottom) / 2 - area.top) / scale,
        color: getComputedStyle(node).getPropertyValue("--edge"),
      });
    }
    paths.setAttribute("viewBox", "0 0 " + area.width / scale + " " + area.height / scale);
    const createPath = (geometry, color, kind) => {
      const path = document.createElementNS(svgNamespace, "path");
      path.setAttribute("d", geometry);
      path.setAttribute("stroke", color);
      path.classList.add(kind);
      return path;
    };

    const curves = [];
    for (const [to, { parentId, side }] of cards) {
      const source = boxes.get(parentId);
      const target = boxes.get(to);
      if (!source || !target) continue;
      if (vertical) {
        const x = Math.min(source.x, target.left - 12);
        const y = (source.bottom + target.y) / 2;
        curves.push(createPath(
          `M ${x} ${source.bottom} C ${x} ${y}, ${x} ${target.y}, ${target.left} ${target.y}`, target.color, "branch-curve",
        ));
      } else {
        const x1 = side === 0 ? source.left : source.right;
        const x2 = side === 0 ? target.right : target.left;
        const middle = (x1 + x2) / 2;
        curves.push(createPath(
          `M ${x1} ${source.y} C ${middle} ${source.y}, ${middle} ${target.y}, ${x2} ${target.y}`, target.color, "branch-curve",
        ));
      }
    }
    if (!vertical) {
      for (const { sourceId, targetId } of dependencies.values()) {
        const a = boxes.get(sourceId);
        const b = boxes.get(targetId);
        if (!a || !b) continue;
        const above = a.y > b.y;
        const y1 = above ? a.top : a.bottom;
        const y2 = above ? b.bottom : b.top;
        const y = (y1 + y2) / 2;
        curves.push(createPath(`M ${a.x} ${y1} C ${a.x} ${y}, ${b.x} ${y}, ${b.x} ${y2}`, "#5b6373", "dependency-curve"));
      }
    }
    paths.replaceChildren(...curves);
  }
  drawTree();
  const observer = new ResizeObserver(() => drawLinks());
  observer.observe(board);
  observer.observe(tree);
  return {
    select,
    update(next) { graph = next; drawTree(); },
    destroy() {
      requests.abort();
      camera.destroy();
      observer.disconnect();
      board.classList.remove("is-pannable", "is-dragging");
      board.style.backgroundPosition = "";
      message();
    },
  };
}
