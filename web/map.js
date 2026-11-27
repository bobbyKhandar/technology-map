import { createCircleIndex, detailLabelsAppearAt, labelsAppearAt, placeBubble, updateCaption } from "./map-layout.js";

const $ = (id) => document.getElementById(id);
const root = "software-engineering";
const branchFamilies = new Map([
  ["programming", "frontend"], ["system-design", "backend"],
  ["data-storage", "data"], ["quality-delivery", "devops"],
  ["frontend", "frontend"], ["backend", "backend"], ["data", "data"], ["devops", "devops"],
]);
const networkColors = { frontend: "#74c3ff", backend: "#b39afa", data: "#65d6b9", devops: "#f3bd79" };
const nodeButtons = new Map();
const visibleChildren = new Map();
const visibleFamilies = new Map();
const collapsedBranches = new Set();
const viewport = $("viewport");
const surface = $("surface");
const canvas = $("connections");
const graphPanel = $("graph");
const fullscreenButton = $("fullscreen-graph");
const compactMinZoom = .35;
const maxZoom = 4;
let view = { x: 0, y: 0, scale: 1 };
let frame = 0;
let nodePositions = new Map();
let displayedTopics = [];
let expandedNetwork = false;
let dependencyOverlay;
let preferredLevels = -1;
let measuredWidth = 0;
let measuredHeight = 0;
let captionScale;
let fallbackFullscreen = false;
let fullscreenPending = false;
const outsideGraph = [];
let graph;
let overview;
let selectedId;
let loadSequence = 0;
let searchTimer;
let searchRequest;
let renderedQuery = "";
let spatialGraph;
let graphView = "2d";
let viewRequest = 0;

function element(tag, className, label) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (label !== undefined) item.textContent = label;
  return item;
}

const topicHref = (id) => id === root ? "/" : "/?focus=" + encodeURIComponent(id);
const urlFocus = () => new URL(location.href).searchParams.get("focus") ?? root;

function topicLink(topic, className, label = topic.name) {
  const link = element("a", className, label);
  link.href = topicHref(topic.id);
  link.dataset.topic = topic.id;
  return link;
}

const topicFamily = (id) => visibleFamilies.get(id) ?? branchFamilies.get(id) ?? branchFamilies.get(graph.breadcrumbs[1]?.id);
const showDependencies = () => dependencyOverlay ?? !expandedNetwork;
const minZoom = () => expandedNetwork ? .04 : compactMinZoom;

function topicIcon(topic) {
  const name = topic.id === root ? "map"
    : topic.id === "programming" ? "code"
    : branchFamilies.get(topic.id) ?? (topic.hasChildren ? "branch" : "topic");
  const family = topicFamily(topic.id);
  const mark = element("span", "topic-icon");
  if (family) mark.dataset.family = family;
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("class", "icon");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(namespace, "use");
  use.setAttribute("href", "#icon-" + name);
  icon.append(use);
  mark.append(icon);
  return mark;
}

function replaceContent(container, items, afterReplace) {
  const active = document.activeElement;
  const key = container.contains(active) ? active.dataset.focusKey : undefined;
  container.replaceChildren(...items);
  afterReplace?.();
  if (!key) return;
  const replacement = [...container.querySelectorAll("[data-focus-key]")]
    .find((item) => item.dataset.focusKey === key);
  replacement?.focus({ preventScroll: true });
}

async function read(path, signal) {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Reload the page to reconnect to the map.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The map could not be loaded.");
  return data;
}

function readGraph(id, levels = 1) {
  return read("/api/graph?" + new URLSearchParams({ focus: id, levels }));
}

function setStatus(message = "", error = false) {
  const status = $("status");
  status.hidden = !message;
  status.textContent = message;
  status.classList.toggle("error", error);
}

function drawNavigation() {
  const branch = graph.breadcrumbs[1]?.id;
  const nav = $("branch-list");
  replaceContent(nav, overview.children.map((topic) => {
    const link = topicLink(topic, "side-link");
    link.dataset.focusKey = topic.id;
    link.prepend(topicIcon(topic));
    if (topic.id === graph.focus.id) link.setAttribute("aria-current", "page");
    else if (topic.id === branch) link.classList.add("is-active");
    return link;
  }));

  if (graph.focus.id === root) $("overview").setAttribute("aria-current", "page");
  else $("overview").removeAttribute("aria-current");

  const crumbs = graph.focus.id === root ? [] : graph.breadcrumbs.flatMap((topic, index) => {
    const current = index === graph.breadcrumbs.length - 1;
    const item = current ? element("span", "", topic.name) : topicLink(topic, "", index === 0 ? "Overview" : topic.name);
    item.dataset.focusKey = topic.id;
    if (current) item.setAttribute("aria-current", "page");
    if (!index) return [item];
    const divider = element("span", "crumb-divider");
    divider.setAttribute("aria-hidden", "true");
    return [divider, item];
  });
  replaceContent($("breadcrumbs"), crumbs);
  const parent = graph.breadcrumbs.at(-2);
  $("branch-navigation").hidden = !parent;
  if (parent) {
    const hide = $("hide-branch");
    hide.href = topicHref(parent.id);
    hide.dataset.topic = parent.id;
    hide.dataset.collapseTopic = graph.focus.id;
    hide.textContent = graph.focus.hasChildren ? "Hide branch" : "Back to parent";
    $("breadcrumbs").scrollLeft = $("breadcrumbs").scrollWidth;
  }
}

function networkLayout(width, height) {
  const clearance = 47;
  const index = createCircleIndex(clearance * 2);
  const center = { x: width / 2, y: height / 2 };
  index.insert(center.x, center.y, clearance);
  const points = new Map([[graph.focus.id, center]]);
  const main = visibleChildren.get(graph.focus.id) ?? [];
  const compass = {
    1: [Math.PI / 2],
    2: [Math.PI * .8, Math.PI * .2],
    3: [-Math.PI * .75, -Math.PI * .25, Math.PI / 2],
    4: [-Math.PI * .75, -Math.PI * .25, Math.PI * .75, Math.PI * .25],
  };
  main.forEach((topic, index) => {
    const angle = compass[main.length]?.[index] ?? -Math.PI / 2 + index * Math.PI * 2 / main.length;
    const minimumRadius = main.length > 4 ? main.length * clearance / Math.PI : 0;
    const rx = Math.max(minimumRadius, Math.min(width * .42, 318));
    const ry = Math.max(minimumRadius, Math.min(height * .37, 246));
    points.set(topic.id, placeBubble(index,
      center.x + Math.cos(angle) * rx,
      center.y + Math.sin(angle) * ry,
      angle, clearance,
    ));
  });
  for (const topic of displayedTopics) {
    const parent = points.get(topic.id);
    const children = visibleChildren.get(topic.id) ?? [];
    const spread = Math.min(2.75, .9 + children.length * .35);
    const distance = Math.min(260, 140 + children.length * 12);
    children.forEach((child, indexInBranch) => {
      const bend = children.length === 1 ? ((topic.depth ?? 1) % 2 ? .23 : -.23) : 0;
      const fraction = children.length === 1 ? .5 : indexInBranch / (children.length - 1);
      const angle = parent.angle + (fraction - .5) * spread + bend;
      const gap = distance + (indexInBranch % 2) * 24;
      points.set(child.id, placeBubble(index,
        parent.x + Math.cos(angle) * gap,
        parent.y + Math.sin(angle) * gap,
        angle, clearance,
      ));
    });
  }
  return points;
}

function makeNode(topic, central = false) {
  const button = element("button", central ? "node central" : "node");
  button.type = "button";
  const family = topicFamily(topic.id);
  if (family) button.dataset.family = family;
  button.dataset.focusKey = topic.id;
  const depth = central ? 0 : topic.depth ?? 1;
  const radius = central ? 12 : depth === 1 ? 8 : topic.hasChildren ? 5.5 : 4;
  button.dataset.depth = depth;
  button.dataset.radius = radius;
  if (depth > 2) button.dataset.detail = "true";
  button.setAttribute("aria-label", topic.name);
  const orb = element("span", "node-orb");
  orb.style.setProperty("--orb-size", radius * 2 + "px");
  orb.setAttribute("aria-hidden", "true");
  button.append(orb, element("span", "node-caption", topic.name));
  button.addEventListener("click", () => selectTopic(topic, true));
  nodeButtons.set(topic.id, button);
  return button;
}

function updateSelection() {
  for (const [id, button] of nodeButtons) {
    const selected = id === selectedId;
    button.setAttribute("aria-pressed", String(selected));
    button.classList.toggle("is-selected", selected);
  }
}

function drawGraph() {
  const openParents = new Set([graph.focus.id]);
  visibleChildren.clear();
  visibleFamilies.clear();
  const expanded = graph.children.length > 4 || graph.descendants.length > 0;
  if (nodeButtons.size && expanded !== expandedNetwork) resetView();
  expandedNetwork = expanded;
  viewport.classList.toggle("is-expanded", expandedNetwork);
  $("fit-graph").hidden = graphView === "2d" && !expandedNetwork;
  $("dependency-toggle").setAttribute("aria-pressed", String(showDependencies()));
  for (const topic of [...graph.children, ...graph.descendants]) {
    if (!openParents.has(topic.parentId)) continue;
    if (!collapsedBranches.has(topic.id)) openParents.add(topic.id);
    const siblings = visibleChildren.get(topic.parentId) ?? [];
    siblings.push(topic);
    visibleChildren.set(topic.parentId, siblings);
    if (expandedNetwork) {
      const family = visibleFamilies.get(topic.parentId) ?? branchFamilies.get(topic.parentId)
        ?? branchFamilies.get(graph.breadcrumbs[1]?.id) ?? branchFamilies.get(topic.id);
      if (family) visibleFamilies.set(topic.id, family);
    }
  }
  displayedTopics = [];
  const pending = [...(visibleChildren.get(graph.focus.id) ?? [])].reverse();
  while (pending.length) {
    const topic = pending.pop();
    displayedTopics.push(topic);
    const children = visibleChildren.get(topic.id) ?? [];
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  nodeButtons.clear();
  captionScale = undefined;
  const center = makeNode(graph.focus, true);
  const children = displayedTopics.map((topic) => makeNode(topic));
  replaceContent($("nodes"), [center, ...children], measureGraph);
}

function measureGraph() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (width && height && measuredWidth && measuredHeight) {
    view.x += (width - measuredWidth) * (1 - view.scale) / 2;
    view.y += (height - measuredHeight) * (1 - view.scale) / 2;
  }
  measuredWidth = width;
  measuredHeight = height;
  if (nodeButtons.size && width && height) {
    const points = networkLayout(width, height);
    nodePositions = new Map();
    for (const [id, button] of nodeButtons) {
      const { x, y } = points.get(id);
      button.style.setProperty("--x", x + "px");
      button.style.setProperty("--y", y + "px");
      nodePositions.set(id, { x, y, radius: Number(button.dataset.radius) });
    }
    if (graphView === "3d") {
      const nodes = [graph.focus, ...displayedTopics].map((topic) => ({
        ...nodePositions.get(topic.id),
        id: topic.id,
        parentId: topic.parentId,
        button: nodeButtons.get(topic.id),
        color: topic.id === graph.focus.id ? "#b6a4ff" : networkColors[topicFamily(topic.id)] ?? "#a7b3d5",
      }));
      const branches = nodes.slice(1).map((node) => ({
        sourceId: node.parentId, targetId: node.id, color: node.color,
      }));
      const dependencies = graph.visibleDependencies.map((edge) => ({ ...edge, color: "#f4c185" }));
      spatialGraph.setGraph(nodes, { branches, dependencies }, width, height, graph.focus.id);
    }
  }
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  queueFrame();
}

function drawConnections() {
  if (!graph || !canvas.width || !canvas.height) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const ratio = Math.min(devicePixelRatio || 1, 2);
  ctx.scale(ratio, ratio);
  ctx.translate(view.x, view.y);
  ctx.scale(view.scale, view.scale);
  ctx.lineCap = "round";

  function connect(sourceId, targetId, dependency = false) {
    const from = nodePositions.get(sourceId);
    const to = nodePositions.get(targetId);
    if (!from || !to) return;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const endX = to.x - dx * (to.radius + 2);
    const endY = to.y - dy * (to.radius + 2);
    const active = selectedId !== graph.focus.id && (sourceId === selectedId || targetId === selectedId);
    ctx.strokeStyle = dependency ? "#f4c185" : networkColors[topicFamily(targetId)] ?? "#a7b3d5";
    ctx.globalAlpha = dependency || active ? .9 : expandedNetwork ? .43 : .67;
    ctx.lineWidth = Math.max((active ? 1.2 : .85) / view.scale, active ? 1.6 : 1.05);
    ctx.setLineDash(dependency ? [4, 5] : []);
    ctx.beginPath();
    ctx.moveTo(from.x + dx * (from.radius + 2), from.y + dy * (from.radius + 2));
    ctx.lineTo(endX, endY);
    ctx.stroke();
    if (dependency) {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(endX - 7 * Math.cos(angle - .5), endY - 7 * Math.sin(angle - .5));
      ctx.lineTo(endX, endY);
      ctx.lineTo(endX - 7 * Math.cos(angle + .5), endY - 7 * Math.sin(angle + .5));
      ctx.stroke();
    }
  }

  for (const topic of displayedTopics) connect(topic.parentId, topic.id);
  if (showDependencies()) {
    for (const edge of graph.visibleDependencies) connect(edge.sourceId, edge.targetId, true);
  }
}

function fitNetwork() {
  if (graphView === "3d") {
    spatialGraph.fit();
    queueFrame();
    return;
  }
  if (!nodePositions.size) return;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodePositions.values()) {
    left = Math.min(left, node.x - node.radius);
    top = Math.min(top, node.y - node.radius);
    right = Math.max(right, node.x + node.radius);
    bottom = Math.max(bottom, node.y + node.radius);
  }
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const scale = Math.max(minZoom(), Math.min(1, (width - 48) / (right - left), (height - 58) / (bottom - top)));
  view = { x: width / 2 - (left + right) * scale / 2, y: height / 2 - (top + bottom) * scale / 2, scale };
  queueFrame();
}

function queueFrame() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const spatial = graphView === "3d";
    const { x, y } = view;
    const scale = spatial ? spatialGraph.scale : view.scale;
    surface.style.transform = spatial ? "none" : "translate3d(" + x + "px, " + y + "px, 0) scale(" + scale + ")";
    viewport.classList.toggle("is-distant", scale <= labelsAppearAt);
    viewport.classList.toggle("show-detail-labels", scale >= detailLabelsAppearAt);
    if (!spatial && scale !== captionScale) {
      captionScale = scale;
      surface.style.setProperty("--caption-scale", 1 / scale);
      for (const [id, button] of nodeButtons) {
        const point = nodePositions.get(id);
        if (point) updateCaption(button, scale, scale, point.radius);
      }
    }
    const grid = Math.max(12, 28 * scale);
    viewport.style.backgroundSize = spatial ? "" : grid + "px " + grid + "px";
    viewport.style.backgroundPosition = spatial ? "" : (x % grid) + "px " + (y % grid) + "px";
    const label = Math.round(scale * 100) + "%";
    if ($("zoom-value").textContent !== label) $("zoom-value").textContent = label;
    $("zoom-out").disabled = spatial ? spatialGraph.atMinimumZoom : scale <= minZoom();
    $("zoom-in").disabled = scale >= maxZoom;
    if (spatial) spatialGraph.render(selectedId, showDependencies());
    else drawConnections();
  });
}

function resetView() {
  if (graphView === "3d") spatialGraph.reset();
  else view = { x: 0, y: 0, scale: 1 };
  queueFrame();
}

function placeView(before, after, requestedScale) {
  const scale = Math.max(minZoom(), Math.min(maxZoom, requestedScale));
  const ratio = scale / view.scale;
  view = {
    x: after.x - (before.x - view.x) * ratio,
    y: after.y - (before.y - view.y) * ratio,
    scale,
  };
  queueFrame();
}

function zoomBy(factor, point = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }) {
  if (graphView === "3d") {
    spatialGraph.zoom(factor);
    queueFrame();
  } else placeView(point, point, view.scale * factor);
}

function setViewStatus(message = "") {
  $("view-status").textContent = message;
  $("view-status").hidden = !message;
}

function graphIsFullscreen() {
  return fallbackFullscreen || document.fullscreenElement === graphPanel;
}

function updateFullscreen() {
  const active = graphIsFullscreen();
  graphPanel.classList.toggle("is-fullscreen", active);
  graphPanel.classList.toggle("is-fullscreen-fallback", fallbackFullscreen);
  document.body.classList.toggle("graph-fullscreen-lock", fallbackFullscreen);
  const label = active ? "Exit fullscreen" : "Fullscreen graph";
  fullscreenButton.setAttribute("aria-label", label);
  fullscreenButton.title = label;
  if (fallbackFullscreen) {
    for (let item = graphPanel; item !== document.body; item = item.parentElement) {
      for (const sibling of item.parentElement.children) {
        if (sibling === item || sibling.inert) continue;
        sibling.inert = true;
        outsideGraph.push(sibling);
      }
    }
  } else {
    for (const sibling of outsideGraph.splice(0)) sibling.inert = false;
  }
  fullscreenButton.focus({ preventScroll: true });
}

async function toggleFullscreen() {
  if (fullscreenPending) return;
  if (fallbackFullscreen) {
    fallbackFullscreen = false;
    updateFullscreen();
    return;
  }
  fullscreenPending = true;
  try {
    if (document.fullscreenElement === graphPanel) {
      await document.exitFullscreen();
      return;
    }
    try {
      await graphPanel.requestFullscreen();
    } catch {
      fallbackFullscreen = true;
      updateFullscreen();
    }
  } finally {
    fullscreenPending = false;
  }
}

fullscreenButton.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", updateFullscreen);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !fallbackFullscreen) return;
  event.preventDefault();
  toggleFullscreen();
});

function applyGraphView(mode) {
  graphView = mode;
  const spatial = mode === "3d";
  $("view-2d").setAttribute("aria-pressed", String(!spatial));
  $("view-3d").setAttribute("aria-pressed", String(spatial));
  viewport.classList.toggle("is-3d", spatial);
  $("view-hint").classList.toggle("is-3d", spatial);
  $("orbit-hint").hidden = !spatial;
  $("fit-graph").hidden = !spatial && !expandedNetwork;
  $("graph-gestures").textContent = spatial
    ? "Drag to rotate, Shift-drag or use two fingers to pan, and scroll or pinch to zoom. Use arrow keys to rotate, plus and minus to zoom, and Home to reset."
    : "Drag to pan and pinch to zoom. With the map focused, use arrow keys to pan, plus and minus to zoom, and Home to reset.";
  canvas.hidden = spatial;
  if (spatialGraph) spatialGraph.canvas.hidden = !spatial;
  captionScale = undefined;
  surface.style.removeProperty("--caption-scale");
  measureGraph();
}

async function chooseGraphView(mode) {
  const request = ++viewRequest;
  setViewStatus();
  if (mode === "2d") {
    applyGraphView(mode);
    return;
  }
  if (graphView === "3d") return;
  if (!spatialGraph) {
    setViewStatus("Loading 3D view…");
    try {
      const { createSpatialGraph } = await import("./map-3d.js");
      if (request !== viewRequest) return;
      spatialGraph = createSpatialGraph(viewport, () => {
        const wasSpatial = graphView === "3d";
        spatialGraph.dispose();
        spatialGraph = undefined;
        if (wasSpatial) {
          applyGraphView("2d");
          setViewStatus("3D lost its graphics connection. You can retry or stay in 2D.");
        }
      });
    } catch {
      if (request === viewRequest) setViewStatus("3D is unavailable on this browser. You can continue in 2D.");
      return;
    }
  }
  setViewStatus();
  applyGraphView(mode);
}

function enableMapControls() {
  const pointers = new Map();
  let startingPoint;
  let bounds;
  let suppressClick = false;
  let tappedNode;
  let panSpatial;

  function localPoint(event) {
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  function position() {
    const [first, second] = pointers.values();
    if (!second) return first;
    return {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
      distance: Math.hypot(first.x - second.x, first.y - second.y),
    };
  }

  function startPanning() {
    suppressClick = true;
    viewport.classList.add("is-panning");
    for (const pointerId of pointers.keys()) viewport.setPointerCapture(pointerId);
  }

  function endPointer(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) return;
    viewport.classList.remove("is-panning");
    if (event.type === "pointerup" && !suppressClick && tappedNode?.isConnected) {
      // Handle taps directly, since touch implementations can omit the synthesized click.
      suppressClick = true;
      tappedNode.click();
    }
  }

  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointers.size >= 2) return;
    if (!pointers.size) {
      bounds = viewport.getBoundingClientRect();
      startingPoint = localPoint(event);
      suppressClick = false;
      panSpatial = event.shiftKey;
      tappedNode = event.pointerType === "touch" ? event.target.closest(".node") : null;
    }
    pointers.set(event.pointerId, localPoint(event));
    if (pointers.size === 2) startPanning();
  });

  window.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    let before = position();
    pointers.set(event.pointerId, localPoint(event));
    const after = position();
    if (!suppressClick) {
      if (Math.hypot(after.x - startingPoint.x, after.y - startingPoint.y) < 5) return;
      startPanning();
      before = startingPoint;
    }
    const pinching = before.distance > 0 && after.distance > 0;
    const factor = pinching ? after.distance / before.distance : 1;
    if (graphView === "3d") {
      const dx = after.x - before.x;
      const dy = after.y - before.y;
      if (pinching) spatialGraph.zoom(factor);
      if (pinching || panSpatial) spatialGraph.pan(dx, dy);
      else spatialGraph.rotate(dx, dy);
      queueFrame();
    } else placeView(before, after, view.scale * factor);
  });
  window.addEventListener("pointerup", endPointer);
  window.addEventListener("pointercancel", endPointer);
  viewport.addEventListener("lostpointercapture", (event) => {
    if (event.target === viewport) endPointer(event);
  });
  window.addEventListener("blur", () => {
    pointers.clear();
    viewport.classList.remove("is-panning");
  });
  viewport.addEventListener("click", (event) => {
    if (!suppressClick || event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  viewport.addEventListener("wheel", (event) => {
    if (graphView === "2d" && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    bounds = viewport.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    zoomBy(Math.exp(-event.deltaY * unit * .004), localPoint(event));
  }, { passive: false });

  const directions = { ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48] };
  viewport.addEventListener("keydown", (event) => {
    if (event.target !== viewport || event.ctrlKey || event.metaKey || event.altKey) return;
    const direction = directions[event.key];
    if (direction) {
      if (graphView === "3d") {
        if (event.shiftKey) spatialGraph.pan(...direction);
        else spatialGraph.rotate(...direction);
      } else {
        view.x += direction[0];
        view.y += direction[1];
      }
      queueFrame();
    } else if (event.key === "+" || event.key === "=") zoomBy(1.25);
    else if (event.key === "-") zoomBy(.8);
    else if (event.key === "Home") resetView();
    else return;
    event.preventDefault();
  });

  viewport.addEventListener("focusin", (event) => {
    const node = event.target;
    if (!node.matches(".node:focus-visible")) return;
    const rect = node.getBoundingClientRect();
    const stage = viewport.getBoundingClientRect();
    const dx = rect.left < stage.left + 8 ? stage.left + 8 - rect.left
      : rect.right > stage.right - 8 ? stage.right - 8 - rect.right : 0;
    const dy = rect.top < stage.top + 8 ? stage.top + 8 - rect.top
      : rect.bottom > stage.bottom - 8 ? stage.bottom - 8 - rect.bottom : 0;
    if (!dx && !dy) {
      if (graphView === "3d") queueFrame();
      return;
    }
    if (graphView === "3d") spatialGraph.center(node.dataset.focusKey);
    else {
      view.x += dx;
      view.y += dy;
    }
    queueFrame();
  });

  $("zoom-out").addEventListener("click", () => zoomBy(.8));
  $("zoom-in").addEventListener("click", () => zoomBy(1.25));
  $("zoom-reset").addEventListener("click", resetView);
}

function detailList(title, links) {
  if (!links.length) return null;
  const group = element("section", "detail-group");
  const list = element("ul", "detail-list");
  for (const link of links) {
    const item = element("li");
    link.dataset.focusKey = title + "/" + link.getAttribute("href");
    item.append(link);
    list.append(item);
  }
  group.append(element("h3", "", title), list);
  return group;
}

function renderDetails(topic, full, loading = false) {
  const panel = $("details");
  const focused = topic.id === graph.focus.id;
  const title = element("div", "inspector-heading");
  title.append(topicIcon(topic), element("h2", "", topic.name));
  const description = topic.description && element("p", "", topic.description);
  const open = !focused && topicLink(topic, "button button-primary", topic.hasChildren ? "Explore branch" : "Open topic");
  if (open) open.dataset.focusKey = "open/" + topic.id;
  const hide = !focused && displayedTopics.some((child) => child.parentId === topic.id)
    && element("button", "button button-outline", "Hide subbranch");
  if (hide) {
    hide.type = "button";
    hide.addEventListener("click", () => {
      collapsedBranches.add(topic.id);
      drawGraph();
      updateSelection();
      renderDetails(topic, full);
      panel.querySelector(".button-primary")?.focus({ preventScroll: true });
    });
  }
  const resources = detailList("Resources", topic.resources.map((resource) => {
    const link = element("a", "resource", resource.label);
    link.href = resource.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }));
  const branch = focused && detailList(topic.id === root ? "Explore branches" : "Explore topics", (full?.children ?? []).map((child) => {
    const link = topicLink(child);
    link.prepend(topicIcon(child));
    return link;
  }));
  if (topic.id === root) branch?.classList.add("overview-branches");
  const dependencies = detailList("Depends on", (full?.dependencies ?? []).map((item) => topicLink(item)));
  const dependents = detailList("Used by", (full?.dependents ?? []).map((item) => topicLink(item)));
  const pending = loading && element("p", "", "Loading connections…");
  if (pending) pending.setAttribute("role", "status");
  replaceContent(panel, [title, description, open, hide, pending, dependencies, dependents, branch, resources].filter(Boolean));
}

let selectionSequence = 0;

async function selectTopic(topic, fromGraph = false, quiet = false) {
  const sequence = ++selectionSequence;
  selectedId = topic.id;
  updateSelection();
  queueFrame();
  const focused = graph.focus.id === topic.id;
  const showPreview = !focused && topic.hasChildren;
  if (focused || showPreview || !quiet) renderDetails(topic, focused ? graph : null, !focused && !showPreview);
  if (fromGraph && !graphIsFullscreen() && matchMedia("(max-width: 710px)").matches) {
    $("inspector").scrollIntoView({ block: "nearest" });
  }
  if (focused || showPreview) return;
  try {
    const details = await readGraph(topic.id);
    if (sequence === selectionSequence) renderDetails(details.focus, details);
  } catch (error) {
    if (sequence !== selectionSequence) return;
    renderDetails(topic, null);
    $("details").append(element("p", "", error.message));
  }
}

async function load(id = urlFocus(), { push = false, moveFocus = false, quiet = false, collapseTopic } = {}) {
  const sequence = ++loadSequence;
  if (!quiet) setStatus(graph ? "Loading topic…" : "Loading the map…");
  try {
    const [next, currentOverview] = await Promise.all([
      readGraph(id, preferredLevels),
      id === root ? null : (!overview || quiet) ? readGraph(root) : overview,
    ]);
    if (sequence !== loadSequence) return;
    const previousId = graph?.focus.id;
    const previousSelection = selectedId;
    const nextOverview = currentOverview ?? next;
    const redraw = !quiet || JSON.stringify(next) !== JSON.stringify(graph)
      || JSON.stringify(nextOverview) !== JSON.stringify(overview);
    graph = next;
    overview = nextOverview;
    if (push && urlFocus() !== id) history.pushState(null, "", topicHref(id));
    if (previousId !== id) {
      collapsedBranches.clear();
      if (graphView === "3d") view = { x: 0, y: 0, scale: 1 };
      resetView();
      syncDepthControl();
    }
    if (collapseTopic) collapsedBranches.add(collapseTopic);
    document.title = (id === root ? "" : next.focus.name + " · ") + "Technology Map";
    $("heading").textContent = id === root ? "Overview" : next.focus.name;
    $("view-hint").hidden = !next.children.length;
    if (redraw) {
      drawNavigation();
      drawGraph();
    }
    const preferred = collapseTopic ?? (previousId === id ? previousSelection : undefined);
    const topic = displayedTopics.find((child) => child.id === preferred) ?? next.focus;
    selectTopic(topic, false, quiet);
    setStatus();
    if (moveFocus) $("heading").focus({ preventScroll: true });
  } catch (error) {
    if (sequence === loadSequence) setStatus(error.message, true);
  }
}

function closeSearch() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  $("search-results").hidden = true;
}

async function searchTopics(query) {
  searchRequest?.abort();
  const request = new AbortController();
  searchRequest = request;
  const results = $("search-results");
  const loading = element("p", "", "Searching…");
  loading.setAttribute("role", "status");
  results.replaceChildren(loading);
  renderedQuery = "";
  results.hidden = false;
  try {
    const { matches } = await read("/api/search?q=" + encodeURIComponent(query), request.signal);
    if (request.signal.aborted) return;
    renderedQuery = query;
    if (!matches.length) {
      const empty = element("p", "", "No topics match your search.");
      empty.setAttribute("role", "status");
      results.replaceChildren(empty);
      return;
    }
    results.replaceChildren(...matches.map((topic) => {
      const link = topicLink(topic, "search-result", "");
      link.append(element("strong", "", topic.name), element("small", "", topic.path.join(" / ")));
      return link;
    }));
  } catch (error) {
    if (!request.signal.aborted) results.replaceChildren(element("p", "", error.message));
  }
}

function scheduleSearch() {
  const query = $("search").value.trim();
  closeSearch();
  if (query) searchTimer = setTimeout(() => searchTopics(query), 140);
}

$("search").addEventListener("input", scheduleSearch);
$("search").addEventListener("focus", () => {
  if ($("search").value.trim()) scheduleSearch();
});
$("search-box").addEventListener("keydown", (event) => {
  const links = [...$("search-results").querySelectorAll("a")];
  const index = links.indexOf(document.activeElement);
  if (event.key === "Escape") {
    closeSearch();
    if (index >= 0) {
      $("search").focus();
      closeSearch();
    }
  } else if (event.key === "Enter" && index < 0 && !$("search-results").hidden && renderedQuery === $("search").value.trim() && links.length) {
    event.preventDefault();
    links[0].click();
  } else if (["ArrowDown", "ArrowUp"].includes(event.key) && !$("search-results").hidden && links.length) {
    event.preventDefault();
    if (event.key === "ArrowDown") links[(index + 1) % links.length].focus();
    else if (index <= 0) $("search").focus();
    else links[index - 1].focus();
  }
});

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-topic]");
  if (link && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    closeSearch();
    $("search").value = "";
    load(link.dataset.topic, { push: true, moveFocus: true, collapseTopic: link.dataset.collapseTopic });
    if (matchMedia("(max-width: 710px)").matches) $("heading").scrollIntoView({ block: "nearest" });
  } else if (!$("search-box").contains(event.target)) {
    closeSearch();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.target.closest("input, textarea, [contenteditable], .help-panel:popover-open")) {
    event.preventDefault();
    $("search").focus();
  }
});

window.addEventListener("popstate", () => load(urlFocus(), { moveFocus: true }));
window.addEventListener("focus", () => {
  if (graph && document.visibilityState === "visible") load(urlFocus(), { quiet: true });
});
$("refresh").addEventListener("click", () => load(urlFocus(), { quiet: true }));
$("fit-graph").addEventListener("click", fitNetwork);
$("view-2d").addEventListener("click", () => chooseGraphView("2d"));
$("view-3d").addEventListener("click", () => chooseGraphView("3d"));
$("dependency-toggle").addEventListener("click", (event) => {
  dependencyOverlay = !showDependencies();
  event.currentTarget.setAttribute("aria-pressed", String(dependencyOverlay));
  queueFrame();
});
function syncDepthControl() {
  $("branch-levels").value = preferredLevels;
  $("all-levels").setAttribute("aria-pressed", String(preferredLevels === -1));
}

function setPreferredLevels(levels) {
  if (Number.isSafeInteger(levels) && (levels === -1 || levels >= 1) && levels !== preferredLevels) {
    preferredLevels = levels;
    load(graph?.focus.id ?? urlFocus(), { quiet: true });
  }
  syncDepthControl();
}

$("all-levels").addEventListener("click", () => setPreferredLevels(-1));
$("branch-levels").addEventListener("change", (event) => setPreferredLevels(event.currentTarget.valueAsNumber));
enableMapControls();
new ResizeObserver(measureGraph).observe(viewport);
document.fonts.ready.then(measureGraph);

$("help-panel").addEventListener("beforetoggle", (event) => {
  if (event.newState === "open") $("copy-example").textContent = "Copy example";
});
$("copy-example").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("example").textContent);
    $("copy-example").textContent = "Copied";
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("example"));
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    $("copy-example").textContent = "Example selected";
  }
});

load();
