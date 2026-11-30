import DOMPurify from "dompurify";
import { marked } from "marked";

export function markdown(container, body) {
  const fragment = DOMPurify.sanitize(marked.parse(body, { gfm: true }), {
    ALLOWED_TAGS: [
      "a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
      "li", "ol", "p", "pre", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul",
    ],
    ALLOWED_ATTR: ["href", "start", "title"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  for (const link of fragment.querySelectorAll("a[href]")) {
    try {
      const target = new URL(link.getAttribute("href"), location.href);
      if (!["https:", "http:"].includes(target.protocol) || target.username || target.password) {
        link.removeAttribute("href");
      } else if (target.origin !== location.origin) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
    } catch {
      link.removeAttribute("href");
    }
  }
  container.replaceChildren(fragment);
}

export function createNoteEditor(request) {
  const $ = (id) => document.getElementById(id);
  const button = $("edit-note");
  const editor = $("note-editor");
  const input = $("note-body");
  const preview = $("note-preview");
  const status = $("note-status");
  const retry = $("retry-note");
  const conflict = $("note-conflict");
  const remote = $("remote-note");
  const notes = new Map();
  let active = null;
  let lastPreview = null;
  let lastRemote = null;

  function isDirty(note) {
    return note.saved && note.draft !== note.saved.body;
  }

  function retainDraft(note) {
    if (!note.draftKey) return;
    try {
      if (isDirty(note)) {
        sessionStorage.setItem(note.draftKey, JSON.stringify({ body: note.draft, revision: note.baseRevision }));
      } else sessionStorage.removeItem(note.draftKey);
    } catch {
      // The in-memory draft still works if storage is restricted or full.
    }
  }

  function restoreDraft(note, incoming) {
    if (!incoming.draftScope) return;
    note.draftKey = "technology-map-note/" + incoming.draftScope + "/" + note.id;
    let previous;
    try { previous = JSON.parse(sessionStorage.getItem(note.draftKey)); }
    catch { return; }
    if (typeof previous?.body !== "string" || !Number.isInteger(previous.revision) || previous.body === incoming.body) return;
    note.draft = previous.body;
    note.baseRevision = previous.revision;
    if (previous.revision !== incoming.revision) note.conflict = incoming;
    else schedule(note);
  }

  function paint() {
    const note = active;
    const editing = Boolean(note?.saved && note.editing);
    button.hidden = !note?.saved;
    button.querySelector("span").textContent = editing ? "Done" : "Edit";
    button.setAttribute("aria-label", editing ? "Finish editing note" : "Edit note");
    editor.hidden = !editing;
    preview.hidden = editing || !note?.saved;
    retry.hidden = !note?.error || Boolean(note.conflict);
    conflict.hidden = !note?.conflict;
    if (note && input.value !== note.draft) input.value = note.draft;

    if (note?.conflict && note.conflict.body !== lastRemote) {
      lastRemote = note.conflict.body;
      markdown(remote, lastRemote || "_The saved note is empty._");
    }
    if (!preview.hidden && note.draft !== lastPreview) {
      lastPreview = note.draft;
      markdown(preview, lastPreview);
    }
    const message = !note ? ""
      : note.conflict ? "A newer version was saved elsewhere. Your draft is still here."
      : note.error ? note.saved ? "Couldn’t save your draft." : "Couldn’t load this note."
      : !note.saved ? "Loading note…"
      : note.saving ? "Saving…"
      : isDirty(note) ? "Changes pending…"
      : note.saved.revision > 0 ? "Saved" : "";
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("problem", Boolean(note?.error || note?.conflict));
  }

  function update(note) {
    if (note === active) paint();
  }

  function accept(note, incoming) {
    if (incoming.revision >= (note.saved?.revision ?? 0)) {
      note.saved = incoming;
      note.draft = incoming.body;
      note.baseRevision = incoming.revision;
      note.conflict = null;
      note.error = false;
    }
  }

  function ingest(note, incoming) {
    if ((note.saved && incoming.revision <= note.saved.revision) || note.saving) return;
    const firstRead = !note.saved;
    if (isDirty(note) && note.draft !== incoming.body) {
      note.conflict = incoming;
      clearTimeout(note.timer);
    } else accept(note, incoming);
    if (firstRead) restoreDraft(note, incoming);
    retainDraft(note);
  }

  async function refresh(note = active) {
    if (!note || note.reading || note.saving) return;
    note.reading = true;
    try {
      ingest(note, await request("/api/note?" + new URLSearchParams({ topic: note.id })));
    } catch {
      if (!note.saved) note.error = true;
    } finally {
      note.reading = false;
      update(note);
    }
  }

  function open(id, snapshot) {
    let note = notes.get(id);
    if (!note) {
      note = { id, draft: "", saved: null };
      notes.set(id, note);
    }
    active = note;
    ingest(note, snapshot);
    paint();
  }

  function schedule(note) {
    clearTimeout(note.timer);
    if (isDirty(note) && !note.conflict && !note.error) {
      note.timer = setTimeout(() => save(note), 750);
    }
  }

  async function save(note) {
    clearTimeout(note.timer);
    if (!isDirty(note) || note.saving || note.conflict) return;
    const body = note.draft;
    note.saving = true;
    note.error = false;
    update(note);
    try {
      note.saved = await request("/api/note", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicId: note.id, body, expectedRevision: note.baseRevision }),
      });
      note.baseRevision = note.saved.revision;
    } catch (error) {
      if (error.status === 409 && error.data?.note) {
        const saved = error.data.note;
        // Treat an already-applied request as successful when its original response was lost.
        if (saved.body === body || saved.body === note.draft) {
          note.saved = saved;
          note.baseRevision = saved.revision;
        } else note.conflict = saved;
      } else note.error = true;
    } finally {
      note.saving = false;
      if (note.draft !== body && !note.conflict) schedule(note);
      retainDraft(note);
      update(note);
    }
  }

  input.addEventListener("input", () => {
    if (!active?.saved) return;
    active.draft = input.value;
    active.error = false;
    retainDraft(active);
    schedule(active);
    paint();
  });

  button.addEventListener("click", () => {
    if (!active?.saved) return;
    active.editing = !active.editing;
    if (!active.editing) save(active);
    paint();
    if (active.editing) input.focus();
  });

  retry.addEventListener("click", () => {
    if (!active) return;
    active.error = false;
    if (isDirty(active)) save(active);
    else refresh(active);
    paint();
  });

  $("use-saved").addEventListener("click", () => {
    if (!active?.conflict) return;
    accept(active, active.conflict);
    retainDraft(active);
    paint();
  });

  $("keep-draft").addEventListener("click", () => {
    if (!active?.conflict) return;
    active.saved = active.conflict;
    active.baseRevision = active.saved.revision;
    active.conflict = null;
    save(active);
    paint();
  });

  window.addEventListener("beforeunload", (event) => {
    if (![...notes.values()].some(isDirty)) return;
    event.preventDefault();
    event.returnValue = true;
  });

  return {
    open, refresh,
    clear() { active = null; paint(); },
  };
}
