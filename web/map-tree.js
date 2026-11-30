const svgNamespace = "http://www.w3.org/2000/svg";
const tones = ["yellow", "orange", "teal", "violet", "blue", "rose"];
let disconnectPrevious;

export function renderTree(board, graph, selectedId, { makeLink, icon }) {
  disconnectPrevious?.();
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
  const hierarchy = [];
  const childrenByParent = new Map();
  for (const topic of graph.descendants) {
    const children = childrenByParent.get(topic.parentId) ?? [];
    children.push(topic);
    childrenByParent.set(topic.parentId, children);
  }

  function card(topic, center = false) {
    const wrapper = document.createElement("div");
    wrapper.className = center ? "map-node root-card" : "map-node";
    const route = { focus: graph.focus.id, mode: graph.mode, note: topic.id };
    const note = makeLink(route, "node-title", topic.name, "note");
    if (topic.id === selectedId) {
      note.classList.add("selected-topic");
      note.setAttribute("aria-current", "true");
    }
    wrapper.append(note);
    if (topic.hasChildren && !center) {
      const explore = makeLink({ focus: topic.id, mode: graph.mode }, "explore", "");
      explore.setAttribute("aria-label", "Explore " + topic.name);
      explore.title = "Explore " + topic.name;
      explore.append(icon("map"));
      wrapper.append(explore);
    }
    cards.set(topic.id, wrapper);
    return wrapper;
  }

  function branch(topic, depth, tone, side) {
    const group = document.createElement("div");
    group.className = "branch-tree";
    group.dataset.depth = depth;
    group.dataset.tone = tone;
    group.append(card(topic));
    hierarchy.push({ from: topic.parentId, to: topic.id, side });
    const children = childrenByParent.get(topic.id) ?? [];
    if (children.length) {
      const descendants = document.createElement("div");
      descendants.className = "branch-descendants";
      descendants.append(...children.map((node) => branch(node, depth + 1, tone, side)));
      group.append(descendants);
    }
    return group;
  }

  const center = card(graph.focus, true);
  const leftCount = Math.floor((graph.children.length + 1) / 2);
  graph.children.forEach((topic, index) => {
    const side = graph.children.length > 1 && index < leftCount ? 0 : 1;
    sides[side].append(branch(topic, 1, tones[index % tones.length], side));
  });
  tree.append(paths, sides[0], center, sides[1]);
  board.replaceChildren(tree);

  function drawLinks() {
    if (!tree.isConnected || !tree.offsetWidth) return;
    const area = tree.getBoundingClientRect();
    const vertical = getComputedStyle(tree).getPropertyValue("--vertical-map").trim() === "1";
    const boxes = new Map();
    for (const [id, node] of cards) {
      if (!node.offsetWidth || !node.offsetHeight) continue;
      const box = node.getBoundingClientRect();
      boxes.set(id, {
        left: box.left - area.left, right: box.right - area.left,
        top: box.top - area.top, bottom: box.bottom - area.top,
        x: (box.left + box.right) / 2 - area.left, y: (box.top + box.bottom) / 2 - area.top,
        color: getComputedStyle(node).getPropertyValue("--edge"),
      });
    }
    paths.setAttribute("viewBox", "0 0 " + area.width + " " + area.height);
    const createPath = (geometry, color, kind) => {
      const path = document.createElementNS(svgNamespace, "path");
      path.setAttribute("d", geometry);
      path.setAttribute("stroke", color);
      path.classList.add(kind);
      return path;
    };

    const curves = [];
    for (const { from, to, side } of hierarchy) {
      const source = boxes.get(from);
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
      for (const { sourceId, targetId } of graph.visibleDependencies) {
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
  const observer = new ResizeObserver(drawLinks);
  observer.observe(board);
  observer.observe(tree);
  disconnectPrevious = () => observer.disconnect();
  drawLinks();
}
