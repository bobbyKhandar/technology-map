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
let routeSequence = 0;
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
const readBranch = (focus, mode) => request("/api/graph?" + new URLSearchParams({ focus, mode }));

function routeToTopic(topic) {
  return {
    focus: topic.parentId ?? topic.id,
    mode: topic.mode,
    note: topic.id,
  };
}

function renderMap(value, selectedId) {
  $("map-title").textContent = value.focus.name;
  document.title = value.focus.id === root ? "Technology Map" : value.focus.name + " · Technology Map";
  const breadcrumbs = value.breadcrumbs.length > 1 ? value.breadcrumbs.slice(0, -1).flatMap((topic, index) => {
    const link = mapLink({ focus: topic.id, mode: value.mode }, "", index === 0 ? "Overview" : topic.name);
    const divider = html("span", "", "/");
    divider.setAttribute("aria-hidden", "true");
    return [link, divider];
  }) : [];
  $("breadcrumbs").replaceChildren(...breadcrumbs);

  const tree = html("div", "mind-tree");
  const center = html("div", "root-card");
  const rootNote = mapLink({ focus: value.focus.id, mode: value.mode, note: value.focus.id },
    "node-title", value.focus.name, "note");
  rootNote.prepend(symbol("note"));
  center.append(rootNote);
  const children = html("ul", "children");
  for (const topic of value.children) {
    const item = html("li", "child");
    const card = html("div");
    const note = mapLink({ focus: value.focus.id, mode: value.mode, note: topic.id }, "node-title", topic.name, "note");
    if (topic.id === selectedId) {
      note.classList.add("selected-topic");
      note.setAttribute("aria-current", "true");
    }
    card.append(note);
    if (topic.hasChildren) {
      const explore = mapLink({ focus: topic.id, mode: value.mode }, "explore", "Explore");
      explore.setAttribute("aria-label", "Explore " + topic.name);
      card.append(explore);
    }
    item.append(card);
    children.append(item);
  }
  tree.append(center, children);
  board.replaceChildren(tree);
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

async function renderRoute({ focusTarget } = {}) {
  const requested = fromUrl();
  const token = ++routeSequence;
  const key = requested.focus + "/" + requested.mode;
  const isNewBranch = branchKey !== key;
  if (isNewBranch) board.setAttribute("aria-busy", "true");
  try {
    const value = isNewBranch ? await readBranch(requested.focus, requested.mode) : branch;
    if (token !== routeSequence) return;
    branch = value;
    branchKey = value.focus.id + "/" + value.mode;
    if (value.mode !== requested.mode) {
      history.replaceState(null, "", mapUrl({ ...requested, mode: value.mode }));
    }
    workspace.dataset.mode = value.mode;
    // A legacy link to a leaf opens its note on mobile as well.
    const showNote = Boolean(requested.note || (requested.focus !== root && !value.focus.hasChildren));
    workspace.dataset.view = showNote ? "note" : "map";
    renderMap(value, requested.note);
    $("back-to-map").href = mapUrl({ focus: value.focus.hasChildren ? value.focus.id : value.focus.parentId ?? root, mode: value.mode });

    const noteId = requested.note ?? value.focus.id;
    $("note-description").hidden = true;
    $("note-links").replaceChildren();
    $("note-title").textContent = value.children.find((topic) => topic.id === noteId)?.name ?? value.focus.name;
    if (showNote || !narrow.matches) {
      notes.open(noteId);
      try {
        const details = noteId === value.focus.id ? value : await readBranch(noteId, value.mode);
        if (token !== routeSequence) return;
        renderNoteDetails(details);
      } catch (error) {
        if (token !== routeSequence) return;
        $("note-links").append(html("p", "note-description", error.message));
      }
    } else notes.clear();
    if (focusTarget && token === routeSequence) {
      const target = (focusTarget === "note" || (narrow.matches && showNote)) ? $("note-title") : $("map-title");
      target.focus({ preventScroll: !narrow.matches });
    }
  } catch (error) {
    if (token !== routeSequence) return;
    notes.clear();
    workspace.dataset.view = "map";
    board.setAttribute("aria-busy", "false");
    board.replaceChildren(html("p", "board-message", error.message),
      mapLink({ mode: requested.mode }, "button", "Back to overview"));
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
  refreshVisibleNote();
  if (!branch || refreshingGraph || document.visibilityState !== "visible" || fullscreenActive()) return;
  const sequence = routeSequence;
  const { focus, mode, note } = fromUrl();
  if (branchKey !== focus + "/" + mode) return;
  refreshingGraph = true;
  try {
    const [next, details] = await Promise.all([
      readBranch(focus, mode),
      note && note !== focus ? readBranch(note, mode) : null,
    ]);
    if (sequence !== routeSequence) return;
    if (JSON.stringify(next) !== JSON.stringify(branch)) {
      const activeLink = board.contains(document.activeElement) ? document.activeElement.href : null;
      branch = next;
      renderMap(next, note);
      if (activeLink) [...board.querySelectorAll("a")].find((item) => item.href === activeLink)?.focus({ preventScroll: true });
    }
    if (workspace.dataset.view === "note" || !narrow.matches) renderNoteDetails(details ?? next);
  } catch {
    // Keep the current map and editor visible when a background read fails.
  } finally {
    refreshingGraph = false;
  }
}

window.addEventListener("popstate", () => renderRoute({ focusTarget: fromUrl().note ? "note" : "map" }));
window.addEventListener("focus", refreshVisibleMap);
document.addEventListener("visibilitychange", refreshVisibleMap);
narrow.addEventListener("change", () => renderRoute());
setInterval(refreshVisibleNote, 15000);
renderRoute();
