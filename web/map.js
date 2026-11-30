import { renderTree } from "./map-tree.js";
import { createNoteEditor } from "./note-editor.js";

const $ = (id) => document.getElementById(id);
const root = "software-engineering";
const workspace = $("workspace");
const board = $("map-board");
const mapPanel = $("map-panel");
const narrow = matchMedia("(max-width: 759px)");
const search = $("search");
const searchForm = $("search-form");
const searchResults = $("search-results");
const fullscreenButton = $("fullscreen");
let branch;
let branchKey;
let mapTree;
const controls = {
  reset: $("center-map"), zoomIn: $("zoom-in"), zoomOut: $("zoom-out"), zoomValue: $("zoom-value"),
};
let routeSequence = 0;
let routeRequest;
let searchTimer;
let searchRequest;
let refreshingGraph = false;
let fallbackFullscreen = false;
let fullscreenPending = false;

function html(tag, className, label) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (label !== undefined) result.textContent = label;
  return result;
}

function symbol(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("class", "icon");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(namespace, "use");
  use.setAttribute("href", "#icon-" + name);
  icon.append(use);
  return icon;
}

function fromUrl() {
  const params = new URL(location.href).searchParams;
  return {
    focus: params.get("focus") || root,
    mode: params.get("mode") === "practical" ? "practical" : "theory",
    note: params.get("note"),
  };
}

function mapUrl({ focus = root, mode = "theory", note }) {
  const params = new URLSearchParams();
  if (focus !== root) params.set("focus", focus);
  if (mode !== "theory") params.set("mode", mode);
  if (note) params.set("note", note);
  return params.size ? "/?" + params : "/";
}

function mapLink(route, className, label, focusTarget) {
  const link = html("a", className, label);
  link.href = mapUrl(route);
  link.dataset.mapLink = focusTarget ?? "map";
  return link;
}

async function request(path, options = {}) {
  const response = await fetch(path, { cache: "no-store", ...options });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Reload the page to reconnect to Technology Map.");
  }
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error ?? "Technology Map is temporarily unavailable.");
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

const notes = createNoteEditor(request);
const readView = ({ focus, mode, note }, signal) => request(
  "/api/view?" + new URLSearchParams({ focus, mode, ...(note ? { note } : {}) }), { signal },
);

function routeToTopic(topic) {
  return {
    focus: topic.parentId ?? topic.id,
    mode: topic.mode,
    note: topic.id,
  };
}

function renderMap(value, selectedId) {
  const sameRoot = branch?.focus.id === value.focus.id && branch.mode === value.mode;
  if (mapTree && sameRoot) {
    if (JSON.stringify(branch) !== JSON.stringify(value)) mapTree.update(value);
    mapTree.select(selectedId);
  } else {
    mapTree?.destroy();
    mapTree = renderTree(board, value, selectedId, {
      makeLink: mapLink, icon: symbol, controls, status: $("map-status"),
      readChildren: (focus, mode, signal) => request(
        "/api/graph?" + new URLSearchParams({ focus, mode }), { signal },
      ),
    });
  }
  branch = value;
  $("map-controls").hidden = false;
  $("map-title").textContent = value.focus.name;
  document.title = value.focus.id === root ? "Technology Map" : value.focus.name + " · Technology Map";
  const breadcrumbs = value.breadcrumbs.length > 1 ? value.breadcrumbs.slice(0, -1).flatMap((topic, index) => {
    const link = mapLink({ focus: topic.id, mode: value.mode }, "", index === 0 ? "Overview" : topic.name);
    const divider = html("span", "", "/");
    divider.setAttribute("aria-hidden", "true");
    return [link, divider];
  }) : [];
  $("breadcrumbs").replaceChildren(...breadcrumbs);

  board.setAttribute("aria-busy", "false");

  for (const link of document.querySelectorAll("[data-mode-link]")) {
    if (link.dataset.modeLink === value.mode) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    const target = [...value.breadcrumbs].reverse().find((topic) => topic.modes.includes(link.dataset.modeLink));
    link.href = mapUrl({ focus: target?.id ?? root, mode: link.dataset.modeLink });
  }
}

function section(title, links) {
  if (!links.length) return null;
  const element = html("section");
  const list = html("ul");
  for (const link of links) {
    const item = html("li");
    item.append(link);
    list.append(item);
  }
  element.append(html("h3", "", title), list);
  return element;
}

function resourceLink(resource) {
  try {
    const url = new URL(resource.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const link = html("a", "", resource.label);
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  } catch {
    return null;
  }
}

function renderNoteDetails(value) {
  $("note-title").textContent = value.focus.name;
  const description = $("note-description");
  description.textContent = value.focus.description;
  description.hidden = !value.focus.description;
  const links = $("note-links");
  const topicNotes = (topics) => topics.map((topic) => mapLink(routeToTopic(topic), "", topic.name, "note"));
  links.replaceChildren(...[
    value.focus.hasChildren && value.focus.id !== branch.focus.id
      ? section("Mind map", [mapLink({ focus: value.focus.id, mode: value.mode }, "", "Explore " + value.focus.name)]) : null,
    section("In this branch", topicNotes(value.children)),
    section("Depends on", topicNotes(value.dependencies)),
    section("Used by", topicNotes(value.dependents)),
    section("Resources", value.focus.resources.map(resourceLink).filter(Boolean)),
  ].filter(Boolean));
}

function showNoteDetails(graph, details, note, requestedId) {
  if (note) {
    notes.open(note.topicId, note);
    renderNoteDetails(details ?? graph);
    return;
  }
  notes.clear();
  $("note-title").textContent = graph.descendants.find((topic) => topic.id === requestedId)?.name ?? "Note unavailable";
  $("note-description").hidden = true;
  $("note-links").replaceChildren(html("p", "note-description", "This note could not be loaded."));
}

async function renderRoute({ focusTarget } = {}) {
  const requested = fromUrl();
  const token = ++routeSequence;
  routeRequest?.abort();
  routeRequest = new AbortController();
  board.setAttribute("aria-busy", "true");
  try {
    const { graph, details, note } = await readView(requested, routeRequest.signal);
    if (token !== routeSequence) return;
    branchKey = graph.focus.id + "/" + graph.mode;
    if (graph.mode !== requested.mode) {
      history.replaceState(null, "", mapUrl({ ...requested, mode: graph.mode }));
    }
    workspace.dataset.mode = graph.mode;
    const showNote = Boolean(requested.note || (requested.focus !== root && !graph.focus.hasChildren));
    workspace.dataset.view = showNote ? "note" : "map";
    renderMap(graph, requested.note ?? (showNote ? graph.focus.id : null));
    const mapFocus = graph.focus.hasChildren ? graph.focus.id : graph.focus.parentId ?? root;
    $("back-to-map").href = mapUrl({ focus: mapFocus, mode: graph.mode });
    if (showNote) showNoteDetails(graph, details, note, requested.note);
    else notes.clear();

    if (focusTarget) {
      const target = (focusTarget === "note" || (narrow.matches && showNote)) ? $("note-title") : $("map-title");
      target.focus({ preventScroll: !narrow.matches });
    }
  } catch (error) {
    if (token !== routeSequence) return;
    branch = null;
    mapTree?.destroy();
    mapTree = null;
    $("map-controls").hidden = true;
    notes.clear();
    workspace.dataset.view = "map";
    board.setAttribute("aria-busy", "false");
    board.replaceChildren(html("p", "board-message", error.message),
      mapLink({ mode: requested.mode }, "button", "Back to overview"));
  } finally {
    if (token === routeSequence) routeRequest = null;
  }
}

function navigate(link) {
  const target = link.dataset.mapLink ?? "map";
  const path = link.pathname + link.search;
  if (path !== location.pathname + location.search) history.pushState(null, "", path);
  renderRoute({ focusTarget: target });
}

function hideSearch() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  searchResults.hidden = true;
  search.setAttribute("aria-expanded", "false");
}

function showSearch(items) {
  searchResults.replaceChildren(...items);
  searchResults.hidden = false;
  search.setAttribute("aria-expanded", "true");
}

async function runSearch() {
  const query = search.value.trim();
  if (!query) return;
  const controller = new AbortController();
  searchRequest = controller;
  try {
    const mode = branch?.mode ?? fromUrl().mode;
    const { matches } = await request("/api/search?" + new URLSearchParams({ q: query, mode }), { signal: controller.signal });
    if (controller.signal.aborted) return;
    showSearch(matches.length ? matches.map((topic) => {
      const link = mapLink(routeToTopic(topic), "", undefined, "note");
      link.append(html("strong", "", topic.name), html("small", "", topic.path.join(" / ")));
      return link;
    }) : [html("p", "", "No matching topics.")]);
  } catch (error) {
    if (!controller.signal.aborted) showSearch([html("p", "", error.message)]);
  }
}

function scheduleSearch() {
  hideSearch();
  if (search.value.trim()) searchTimer = setTimeout(runSearch, 160);
}

search.addEventListener("input", scheduleSearch);
search.addEventListener("focus", scheduleSearch);
searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!searchResults.hidden) searchResults.querySelector("a")?.click();
});
searchForm.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    hideSearch();
    search.focus();
    hideSearch();
    return;
  }
  const results = [...searchResults.querySelectorAll("a")];
  if (searchResults.hidden || !results.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const current = results.indexOf(document.activeElement);
  if (event.key === "ArrowUp" && current <= 0) search.focus();
  else results[(current + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length].focus();
});

function fullscreenActive() {
  return fallbackFullscreen || document.fullscreenElement === mapPanel;
}

function syncFullscreen() {
  const active = fullscreenActive();
  mapPanel.classList.toggle("is-fullscreen", active);
  mapPanel.classList.toggle("fallback-fullscreen", fallbackFullscreen);
  document.body.classList.toggle("fullscreen-lock", fallbackFullscreen);
  for (const item of [document.querySelector(".site-header"), document.querySelector(".modes"), $("note-panel")]) {
    item.inert = fallbackFullscreen;
  }
  fullscreenButton.title = active ? "Exit fullscreen" : "Fullscreen map";
  fullscreenButton.setAttribute("aria-label", fullscreenButton.title);
}

async function toggleFullscreen() {
  if (fullscreenPending) return;
  fullscreenPending = true;
  try {
    if (fallbackFullscreen) fallbackFullscreen = false;
    else if (document.fullscreenElement === mapPanel) await document.exitFullscreen();
    else {
      try { await mapPanel.requestFullscreen(); }
      catch { fallbackFullscreen = true; }
    }
    syncFullscreen();
    fullscreenButton.focus({ preventScroll: true });
  } finally {
    fullscreenPending = false;
  }
}

fullscreenButton.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", syncFullscreen);
document.addEventListener("click", async (event) => {
  const link = event.target.closest("a");
  if (!searchForm.contains(event.target)) hideSearch();
  if (!link?.matches("[data-map-link], [data-mode-link], #home, #back-to-map")) return;
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  hideSearch();
  if (searchForm.contains(link)) search.value = "";
  if (fullscreenActive() && link.dataset.mapLink === "note") await toggleFullscreen();
  navigate(link);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && fallbackFullscreen) toggleFullscreen();
  if (event.key === "/" && !fullscreenActive() && !event.ctrlKey && !event.metaKey && !event.altKey
    && !event.target.closest("input, textarea, [contenteditable]")) {
    event.preventDefault();
    search.focus();
  }
});

function refreshVisibleNote() {
  if (document.visibilityState === "visible" && !fullscreenActive()) notes.refresh();
}

async function refreshVisibleMap() {
  if (!branch || routeRequest || refreshingGraph || document.visibilityState !== "visible" || fullscreenActive()) return;
  const sequence = routeSequence;
  const route = fromUrl();
  if (branchKey !== route.focus + "/" + route.mode) return;
  refreshingGraph = true;
  try {
    const { graph, details, note } = await readView(route);
    if (sequence !== routeSequence) return;
    if (JSON.stringify(graph) !== JSON.stringify(branch)) {
      renderMap(graph, route.note ?? note?.topicId);
    }
    if (workspace.dataset.view === "note") showNoteDetails(graph, details, note, route.note);
  } catch {
    // Keep the current map and editor visible when a background read fails.
  } finally {
    refreshingGraph = false;
  }
}

window.addEventListener("popstate", () => renderRoute({ focusTarget: fromUrl().note ? "note" : "map" }));
window.addEventListener("focus", refreshVisibleMap);
document.addEventListener("visibilitychange", refreshVisibleMap);
setInterval(refreshVisibleNote, 15000);
renderRoute();
