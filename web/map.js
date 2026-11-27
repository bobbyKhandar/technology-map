const $ = (id) => document.getElementById(id);
const root = "software-engineering";
const branchFamilies = new Map([
  ["programming", "frontend"], ["system-design", "backend"],
  ["data-storage", "data"], ["quality-delivery", "devops"],
  ["frontend", "frontend"], ["backend", "backend"], ["data", "data"], ["devops", "devops"],
]);
const branchGuideColors = { frontend: "#788cc4", backend: "#9b83c1", data: "#64a590", devops: "#b49063" };
const nodeButtons = new Map();
const visibleChildren = new Map();
const visibleFamilies = new Map();
const collapsedBranches = new Set();
const viewport = $("viewport");
const surface = $("surface");
const canvas = $("connections");
const minZoom = .35;
const maxZoom = 4;
let view = { x: 0, y: 0, scale: 1 };
let frame = 0;
let nodePositions = new Map();
let displayedTopics = [];
let treeLayout = false;
let dependencyOverlay;
let preferredLevels;
let graph;
let overview;
let selectedId;
let loadSequence = 0;
let searchTimer;
let searchRequest;
let renderedQuery = "";

function element(tag, className, label) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (label !== undefined) item.textContent = label;
  return item;
}

const topicHref = (id) => id === root ? "/" : "/?focus=" + encodeURIComponent(id);
const urlFocus = () => new URL(location.href).searchParams.get("focus") ?? root;
const levelsFor = (id) => preferredLevels ?? (id === root ? 1 : 2);

function topicLink(topic, className, label = topic.name) {
  const link = element("a", className, label);
  link.href = topicHref(topic.id);
  link.dataset.topic = topic.id;
  return link;
}

const topicFamily = (id) => visibleFamilies.get(id) ?? branchFamilies.get(id) ?? branchFamilies.get(graph.breadcrumbs[1]?.id);
const showDependencies = () => dependencyOverlay ?? !treeLayout;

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

function compactLayout(buttons) {
  const small = [
    [], [[50, 67]], [[25, 70], [75, 70]], [[25, 25], [75, 25], [50, 77]],
    [[24, 25], [76, 25], [24, 76], [76, 76]],
  ];
  const count = buttons.length - 1;
  const points = [[50, count === 1 || count === 2 ? 39 : 51], ...small[count]];
  buttons.forEach((button, index) => {
    const [x, y] = points[index];
    button.style.setProperty("--x", x + "%");
    button.style.setProperty("--y", y + "%");
  });
}

function layoutTree(buttons, width) {
  const gutter = width < 520 ? 16 : 32;
  const depths = buttons.map((button) => Number(button.dataset.depth));
  const deepest = depths.reduce((maximum, depth) => Math.max(maximum, depth), 1);
  const indent = Math.max(10, Math.min(width < 520 ? 22 : 32, (width - 2 * gutter - 164) / deepest));
  surface.style.setProperty("--view-width", width + "px");
  surface.style.setProperty("--tree-gutter", gutter + "px");
  buttons.forEach((button, index) => button.style.setProperty("--x", (gutter + depths[index] * indent) + "px"));
  const heights = buttons.map((button) => button.offsetHeight);
  let top = 24;
  buttons.forEach((button, index) => {
    if (depths[index] === 1) top += 12;
    button.style.setProperty("--y", (top + heights[index] / 2) + "px");
    top += heights[index] + 9;
  });
  return top + 20;
}

function makeNode(topic, central = false) {
  const button = element("button", central ? "node central" : "node");
  button.type = "button";
  const family = topicFamily(topic.id);
  if (family) button.dataset.family = family;
  button.dataset.focusKey = topic.id;
  button.dataset.depth = central ? 0 : topic.depth ?? 1;
  button.append(topicIcon(topic), element("span", "", topic.name));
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
  const useTree = graph.children.length > 4 || graph.descendants.length > 0;
  if (nodeButtons.size && useTree !== treeLayout) resetView();
  treeLayout = useTree;
  viewport.classList.toggle("is-tree", treeLayout);
  $("dependency-toggle").setAttribute("aria-pressed", String(showDependencies()));
  for (const topic of [...graph.children, ...graph.descendants]) {
    if (!openParents.has(topic.parentId)) continue;
    if (!collapsedBranches.has(topic.id)) openParents.add(topic.id);
    const siblings = visibleChildren.get(topic.parentId) ?? [];
    siblings.push(topic);
    visibleChildren.set(topic.parentId, siblings);
    if (treeLayout) {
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
  const center = makeNode(graph.focus, true);
  const children = displayedTopics.map((topic) => makeNode(topic));
  replaceContent($("nodes"), [center, ...children], measureGraph);
}

function measureGraph() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const buttons = [...nodeButtons.values()];
  if (buttons.length && height) {
    const contentHeight = treeLayout ? layoutTree(buttons, width) : height;
    if (!treeLayout) compactLayout(buttons);
    surface.style.height = Math.max(height, contentHeight) + "px";
  }
  nodePositions = new Map(Array.from(nodeButtons, ([id, item]) => [id, {
    x: item.offsetLeft + (treeLayout ? item.offsetWidth / 2 : 0), left: item.offsetLeft,
    y: item.offsetTop, width: item.offsetWidth, height: item.offsetHeight,
  }]));
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  queueFrame();
}

function drawBranchGuides(ctx) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [id, children] of visibleChildren) {
    const parent = nodePositions.get(id);
    const firstChild = nodePositions.get(children[0].id);
    const lastChild = nodePositions.get(children.at(-1).id);
    const gap = firstChild.left - parent.left;
    const spine = parent.left + gap * .38;
    const corner = Math.min(5, gap * .27);
    ctx.strokeStyle = branchGuideColors[topicFamily(id)] ?? "#aaa9c2";
    ctx.lineWidth = selectedId === id ? 2 : 1.35;
    ctx.beginPath();
    ctx.moveTo(spine, parent.y + parent.height / 2 + 2);
    ctx.lineTo(spine, lastChild.y - corner);
    for (const child of children) {
      const position = nodePositions.get(child.id);
      ctx.moveTo(spine, position.y - corner);
      ctx.quadraticCurveTo(spine, position.y, spine + corner, position.y);
      ctx.lineTo(position.left - 2, position.y);
    }
    ctx.stroke();
  }
}

function drawConnections() {
  if (!graph || !canvas.width || !canvas.height) return;
  const ctx = canvas.getContext("2d");
  const center = nodePositions.get(graph.focus.id);
  if (!ctx || !center) return;
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const ratio = Math.min(devicePixelRatio || 1, 2);
  ctx.scale(ratio, ratio);
  ctx.translate(view.x, view.y);
  ctx.scale(view.scale, view.scale);

  function anchor(from, to) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const scale = Math.min((from.width / 2 + 5) / Math.abs(dx), (from.height / 2 + 5) / Math.abs(dy));
    return [from.x + dx * scale, from.y + dy * scale];
  }

  function connect(from, to, dependency, selected = false) {
    const [x1, y1] = anchor(from, to);
    const [x2, y2] = anchor(to, from);
    ctx.strokeStyle = dependency ? "#957042" : selected ? "#6e5ac2" : "#9290ad";
    ctx.lineWidth = dependency || selected ? 1.7 : 1.4;
    ctx.setLineDash(dependency ? [5, 5] : []);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    if (dependency) {
      const distance = Math.hypot(x2 - x1, y2 - y1);
      const curve = Math.min(36, distance * .18);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const midX = (x1 + x2) / 2 - Math.sin(angle) * curve;
      const midY = (y1 + y2) / 2 + Math.cos(angle) * curve;
      ctx.quadraticCurveTo(midX, midY, x2, y2);
      ctx.stroke();
      const tangent = Math.atan2(y2 - midY, x2 - midX);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x2 - 7 * Math.cos(tangent - .52), y2 - 7 * Math.sin(tangent - .52));
      ctx.lineTo(x2, y2);
      ctx.lineTo(x2 - 7 * Math.cos(tangent + .52), y2 - 7 * Math.sin(tangent + .52));
    } else {
      const midY = (y1 + y2) / 2;
      ctx.bezierCurveTo(x1, midY, x2, midY, x2, y2);
    }
    ctx.stroke();
    if (!dependency) {
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(x2, y2, 2.4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }

  if (treeLayout) {
    ctx.setLineDash([]);
    drawBranchGuides(ctx);
  } else {
    for (const topic of displayedTopics) {
      const parent = nodePositions.get(topic.parentId);
      const child = nodePositions.get(topic.id);
      if (parent && child) connect(parent, child, false, selectedId === topic.id);
    }
  }
  if (!showDependencies()) return;
  for (const edge of graph.visibleDependencies) {
    const from = nodePositions.get(edge.sourceId);
    const to = nodePositions.get(edge.targetId);
    if (from && to) connect(from, to, true);
  }
}

function queueFrame() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const { x, y, scale } = view;
    surface.style.transform = "translate3d(" + x + "px, " + y + "px, 0) scale(" + scale + ")";
    const grid = Math.max(9, 18 * scale);
    viewport.style.backgroundSize = grid + "px " + grid + "px";
    viewport.style.backgroundPosition = (x % grid) + "px " + (y % grid) + "px";
    const label = Math.round(scale * 100) + "%";
    if ($("zoom-value").textContent !== label) $("zoom-value").textContent = label;
    $("zoom-out").disabled = scale <= minZoom;
    $("zoom-in").disabled = scale >= maxZoom;
    drawConnections();
  });
}

function resetView() {
  view = { x: 0, y: 0, scale: 1 };
  queueFrame();
}

function placeView(before, after, requestedScale) {
  const scale = Math.max(minZoom, Math.min(maxZoom, requestedScale));
  const ratio = scale / view.scale;
  view = {
    x: after.x - (before.x - view.x) * ratio,
    y: after.y - (before.y - view.y) * ratio,
    scale,
  };
  queueFrame();
}

function zoomBy(factor, point = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }) {
  placeView(point, point, view.scale * factor);
}

function enableMapControls() {
  const pointers = new Map();
  let startingPoint;
  let bounds;
  let suppressClick = false;
  let tappedNode;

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
    const scale = before.distance > 0 && after.distance > 0
      ? view.scale * after.distance / before.distance : view.scale;
    placeView(before, after, scale);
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
    if (!event.ctrlKey && !event.metaKey) return;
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
      view.x += direction[0];
      view.y += direction[1];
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
    if (!dx && !dy) return;
    view.x += dx;
    view.y += dy;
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
  if (fromGraph && matchMedia("(max-width: 710px)").matches) {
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
      readGraph(id, levelsFor(id)),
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
      resetView();
      $("branch-levels").value = levelsFor(id);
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
$("dependency-toggle").addEventListener("click", (event) => {
  dependencyOverlay = !showDependencies();
  event.currentTarget.setAttribute("aria-pressed", String(dependencyOverlay));
  queueFrame();
});
$("branch-levels").addEventListener("change", (event) => {
  const input = event.currentTarget;
  const levels = input.valueAsNumber;
  const focusId = graph?.focus.id ?? urlFocus();
  if (!Number.isSafeInteger(levels) || levels < 1) {
    input.value = levelsFor(focusId);
    return;
  }
  preferredLevels = levels;
  load(focusId, { quiet: true });
});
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
