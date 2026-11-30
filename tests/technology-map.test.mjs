import test from "node:test";
import assert from "node:assert/strict";
import { localD1 } from "../scripts/sqlite.mjs";
import { localPostgres } from "../scripts/postgres.mjs";
import { prepareCatalog, verifyCatalog } from "../worker/catalog.js";
import { MindStore } from "../worker/mind-store.js";

const postgres = await localPostgres();
test.after(() => postgres.db.close());
let nextFixture = 0;

const entry = new URL("../worker/index.js", import.meta.url);
const ready = async () => {
  const { createWorker } = await import(entry);
  const DB = localD1();
  const ownerId = "fixture-" + ++nextFixture;
  const worker = createWorker({ html: "<main></main>", style: "", script: "" });
  const host = "https://map.example.test";
  function request(path, { user = "owner", body, method = body ? "POST" : "GET", origin } = {}) {
    const headers = new Headers(user ? { "oai-authenticated-user-id": ownerId + "/" + user } : {});
    if (body) headers.set("Content-Type", "application/json");
    if (origin) headers.set("Origin", origin);
    return worker.fetch(new Request(host + path, {
      headers,
      method,
      body: body ? JSON.stringify(body) : undefined,
    }), { DB, MAP_RPC: postgres.rpc });
  }
  async function rpc(method, params = {}, user = "owner") {
    const response = await request("/mcp", { user, body: { jsonrpc: "2.0", id: 42, method, params } });
    return { status: response.status, ...(await response.json()) };
  }
  async function call(name, args, user) {
    const response = await rpc("tools/call", { name, arguments: args }, user);
    return response.result;
  }
  return { request, rpc, call, DB, ownerId: ownerId + "/owner" };
};

async function fixture() {
  try {
    return await ready();
  } catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND") assert.fail("The Technology Map Worker is missing.");
    throw error;
  }
}

test("the overview starts with four explorable concept branches", async () => {
  const { request } = await fixture();
  const response = await request("/api/graph");
  assert.equal(response.status, 200);
  const graph = await response.json();
  assert.equal(graph.focus.name, "Software Engineering");
  assert.deepEqual(graph.children.map((topic) => topic.name), [
    "Programming", "System Design", "Data & Storage", "Quality & Delivery",
  ]);
  assert.ok(graph.children.every((topic) => topic.hasChildren));
  const programming = await (await request("/api/graph?focus=programming")).json();
  assert.ok(programming.children.some((topic) => topic.name === "Control Flow"));
  assert.ok(programming.children.some((topic) => topic.id === "data-structures"));
  const practical = await (await request("/api/graph?focus=programming&mode=practical")).json();
  assert.deepEqual(practical.children.map(({ name }) => name), ["Web", "Backend"]);
});

test("the main branches include technologies and their prerequisites", async () => {
  const { request } = await fixture();
  const examples = [
    ["nextjs", "Programming", "Web", "React"],
    ["fastapi", "Programming", "Backend", "Python"],
    ["redis", "Data & Storage", "Data"],
    ["helm", "Quality & Delivery", "DevOps", "Kubernetes"],
  ];
  for (const [id, concept, branch, dependency] of examples) {
    const response = await request("/api/graph?focus=" + id);
    assert.equal(response.status, 200, id + " can be opened");
    const graph = await response.json();
    assert.deepEqual(graph.breadcrumbs.slice(1, 3).map((node) => node.name), [concept, branch]);
    assert.ok(graph.focus.resources.length, id + " has a documentation link");
    if (dependency) assert.ok(graph.dependencies.some((node) => node.name === dependency));
  }
});

test("the concept update moves saved branches and preserves custom topics and links", async () => {
  const { request, DB, ownerId } = await fixture();
  const saved = [
    ["software-engineering", null, "Software Engineering", ""],
    ["custom-system-design", "software-engineering", "System Design", "My system design notes."],
    ["custom-programming", "software-engineering", "Programming", "My programming notes."],
    ["frontend", "custom-system-design", "Frontend", "My frontend notes."],
    ["frontend-frameworks", "frontend", "Frameworks", ""],
    ["react", "frontend-frameworks", "React", ""],
    ["custom-next", "frontend-frameworks", "Next.js", "My notes about routing."],
  ];
  await DB.batch([
    ...saved.map(([id, parent, name, description]) => DB.prepare(
      "INSERT INTO graph_topics (owner_id, id, parent_id, name, normalized_name, description) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(ownerId, id, parent, name, name.toLowerCase(), description)),
    DB.prepare("INSERT INTO graph_seed (owner_id, content_revision) VALUES (?, ?)").bind(ownerId, 3),
  ]);

  const root = await (await request("/api/graph")).json();
  assert.ok(!root.children.some((topic) => topic.id === "frontend"));
  const oldBranch = await (await request("/api/graph?focus=frontend")).json();
  assert.equal(oldBranch.focus.description, "My frontend notes.");
  assert.deepEqual(oldBranch.breadcrumbs.map((node) => node.id), [
    "software-engineering", "custom-programming", "mindmap-web", "frontend",
  ]);
  const savedConcept = await (await request("/api/graph?focus=custom-programming")).json();
  assert.equal(savedConcept.focus.description, "My programming notes.");
  assert.ok(savedConcept.children.some((node) => node.name === "Control Flow"));
  const { matches } = await (await request("/api/search?q=Next.js")).json();
  assert.deepEqual(matches.map((topic) => topic.id), ["custom-next"]);
  assert.equal(matches[0].description, "My notes about routing.");
  const graph = await (await request("/api/graph?focus=custom-next")).json();
  assert.deepEqual(graph.dependencies.map((topic) => topic.id), ["react"]);
  const newTopic = await request("/api/graph?focus=helm");
  assert.equal(newTopic.status, 200);
});

test("exploring Boilerplates shows its ancestors and linkable dependencies", async () => {
  const { request } = await fixture();
  const graph = await (await request("/api/graph?focus=boilerplates")).json();
  assert.deepEqual(graph.breadcrumbs.map((topic) => topic.name), ["Software Engineering", "Programming", "Web", "Frontend", "Boilerplates"]);
  const starter = await (await request("/api/graph?focus=react-typescript-starter")).json();
  assert.deepEqual(starter.dependencies.map((topic) => topic.name), ["React", "TypeScript", "Vite"]);
});

test("search returns the topic and its full path", async () => {
  const { request } = await fixture();
  const { matches } = await (await request("/api/search?q=postgres")).json();
  assert.equal(matches[0].name, "PostgreSQL");
  assert.deepEqual(matches[0].path, ["Software Engineering", "Data & Storage", "Data", "Databases", "PostgreSQL"]);
});

test("the overview and nested branches can grow past their starter breadth and depth", async () => {
  const { call, request } = await fixture();
  const read = async (id) => (await request("/api/graph?focus=" + id)).json();
  const add = async (parentId, name) => (await call("add_topic", { parentId, name })).structuredContent.topic;
  const root = "software-engineering";
  const extraBranches = await Promise.all(Array.from({ length: 12 }, (_, i) => add(root, "Branch " + (i + 1))));
  assert.equal((await read(root)).children.length, 16);

  const parent = extraBranches[0];
  const children = await Promise.all(Array.from({ length: 15 }, (_, i) => add(parent.id, "Child " + (i + 1))));
  assert.equal((await read(parent.id)).children.length, 15);
  let descendant = children[0];
  for (const label of ["Third level", "Fourth level", "Fifth level", "Sixth level"]) {
    descendant = await add(descendant.id, label);
  }
  const path = (await read(descendant.id)).breadcrumbs.map((topic) => topic.name);
  assert.deepEqual(path, ["Software Engineering", "Branch 1", "Child 1", "Third level", "Fourth level", "Fifth level", "Sixth level"]);
});

test("the catalog supplies deep concept paths while loading one level at a time", async () => {
  const { request } = await fixture();
  const read = async (id) => (await request("/api/graph?focus=" + id)).json();
  const overview = await read("software-engineering");
  assert.deepEqual(overview.children.map((item) => item.id), [
    "programming", "system-design", "data-storage", "quality-delivery",
  ]);
  const eventLoop = await read("event-loop");
  assert.ok(eventLoop.children.some((topic) => topic.id === "task-scheduling"));
  assert.ok(!eventLoop.children.some((topic) => topic.id === "promise-reactions"));
  const reactions = await read("promise-reactions");
  assert.deepEqual(reactions.breadcrumbs.map((topic) => topic.id), [
    "software-engineering", "programming", "javascript",
    "js-execution-model", "event-loop", "task-scheduling", "microtasks", "promise-reactions",
  ]);
  for (const id of ["retry-budgets", "leftmost-prefix", "rollback-triggers"]) {
    const branch = await read(id);
    assert.equal(branch.focus.id, id);
    assert.ok(branch.breadcrumbs.length >= 7);
  }
});

test("branch reads reveal only the requested number of descendant levels", async () => {
  const { request, call } = await fixture();
  const add = async (parentId, name) => (await call("add_topic", { parentId, name })).structuredContent.topic;
  const parent = await add("software-engineering", "Reveal parent");
  const child = await add(parent.id, "Reveal child");
  const grandchild = await add(child.id, "Reveal grandchild");
  const greatGrandchild = await add(grandchild.id, "Reveal great-grandchild");
  await call("add_dependency", { sourceId: grandchild.id, targetId: child.id });

  const read = async (levels) => (await request("/api/graph?focus=" + parent.id + "&levels=" + levels)).json();
  assert.deepEqual((await read(1)).descendants, []);
  const limited = await read(2);
  assert.deepEqual(limited.children.map((item) => item.id), [child.id]);
  assert.deepEqual(limited.descendants.map((item) => [item.id, item.depth]), [[grandchild.id, 2]]);
  assert.deepEqual(limited.visibleDependencies, [{ sourceId: grandchild.id, targetId: child.id }]);
  assert.equal((await read(3)).descendants.at(-1).id, greatGrandchild.id);
  assert.deepEqual(await read(-1), await read(3));
  assert.equal((await request("/api/graph?levels=0")).status, 400);
  assert.equal((await request("/api/graph?levels=-2")).status, 400);
});

test("the depth update follows saved IDs for matching concepts at multiple levels", async () => {
  const { request, DB, ownerId } = await fixture();
  const saved = [
    ["software-engineering", null, "Software Engineering"],
    ["programming", "software-engineering", "Programming"],
    ["frontend", "programming", "Frontend"],
    ["web-fundamentals", "frontend", "Web Fundamentals"],
    ["javascript", "web-fundamentals", "JavaScript"],
    ["owner-execution", "javascript", "Execution Model"],
    ["owner-event-loop", "owner-execution", "Event Loop"],
  ];
  await DB.batch([
    ...saved.map(([id, parent, name]) => DB.prepare(
      "INSERT INTO graph_topics (owner_id, id, parent_id, name, normalized_name, description) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(ownerId, id, parent, name, name.toLowerCase(), "My saved notes")),
    DB.prepare("INSERT INTO graph_seed (owner_id, content_revision) VALUES (?, ?)").bind(ownerId, 4),
  ]);
  const response = await request("/api/graph?focus=promise-reactions");
  assert.equal(response.status, 200);
  const path = (await response.json()).breadcrumbs.map((topic) => topic.id);
  assert.deepEqual(path.slice(3, 5), ["owner-execution", "owner-event-loop"]);
  const savedTopic = await (await request("/api/graph?focus=owner-event-loop")).json();
  assert.equal(savedTopic.focus.description, "My saved notes");
});

test("MCP topic and dependency edits persist to the browser API and are idempotent", async () => {
  const { request, call } = await fixture();
  const args = { parentId: "frontend-frameworks", name: "Astro" };
  const added = await call("add_topic", args);
  const topic = added.structuredContent.topic;
  assert.equal(added.structuredContent.url, "https://map.example.test/?focus=" + topic.id + "&mode=practical");
  const same = await call("add_topic", { ...args, name: " ASTRO " });
  assert.equal(same.structuredContent.topic.id, topic.id);
  assert.equal(same.structuredContent.created, false);

  const link = { sourceId: topic.id, targetId: "vite" };
  assert.equal((await call("add_dependency", link)).structuredContent.created, true);
  assert.equal((await call("add_dependency", link)).structuredContent.created, false);
  const graph = await (await request("/api/graph?focus=" + topic.id)).json();
  assert.deepEqual(graph.dependencies.map((node) => node.name), ["Vite"]);
  const vite = await (await request("/api/graph?focus=vite")).json();
  assert.ok(vite.dependents.some((node) => node.id === topic.id));
});

test("invalid dependencies leave the graph unchanged", async () => {
  const { request, call } = await fixture();
  for (const targetId of ["vite", "missing"]) {
    assert.equal((await call("add_dependency", { sourceId: "vite", targetId })).isError, true);
  }
  const graph = await (await request("/api/graph?focus=vite")).json();
  assert.deepEqual(graph.dependencies, []);
});

test("graph data requires identity and remains private to its owner", async () => {
  const { request, rpc, call } = await fixture();
  assert.equal((await request("/api/graph", { user: null })).status, 401);
  assert.equal((await rpc("tools/call", { name: "get_branch" }, null)).status, 401);
  await call("add_topic", { parentId: "frontend-frameworks", name: "Private Scratch Topic" });
  const { matches } = await (await request("/api/search?q=private+scratch", { user: "other" })).json();
  assert.deepEqual(matches, []);
});

test("MCP discovery advertises the graph and note operations", async () => {
  const { rpc } = await fixture();
  assert.deepEqual((await rpc("server/discover", {}, null)).result.supportedVersions, ["2026-07-28"]);
  assert.deepEqual((await rpc("tools/list", {}, null)).result.tools.map((tool) => tool.name), [
    "search_graph", "get_branch", "add_topic", "add_dependency", "get_topic_note", "save_topic_note",
  ]);
});

test("Theory and Practical offer distinct paths to shared topic notes", async () => {
  const { request } = await fixture();
  const html = await (await request("/api/graph?focus=html&mode=practical")).json();
  assert.deepEqual(html.breadcrumbs.map(({ name }) => name), [
    "Software Engineering", "Programming", "Web", "Structure", "HTML",
  ]);
  const data = await (await request("/api/graph?focus=data-structures&mode=theory")).json();
  assert.deepEqual(data.children.map(({ name }) => name), ["Trees", "Graphs", "Hash Tables"]);
  const note = await (await request("/api/note?topic=programming")).json();
  assert.match(note.body, /Data Structures/);
  assert.equal(note.revision, 0);
});

test("browser and ChatGPT note edits share revisions across sessions", async () => {
  const { request, call } = await fixture();
  const dto = (body, expectedRevision) => ({ topicId: "programming", body, expectedRevision });
  const get = () => request("/api/note?topic=programming").then((response) => response.json());
  const save = (body, expectedRevision) => request("/api/note", { method: "PUT", body: dto(body, expectedRevision) });
  const current = await get();
  const response = await save("Mobile draft", current.revision);
  assert.equal(response.status, 200);
  assert.equal((await call("get_topic_note", { topicId: "programming" })).structuredContent.body, "Mobile draft");
  const [desktop, chat] = await Promise.all([
    save("Desktop edit", 1),
    call("save_topic_note", dto("ChatGPT edit", 1)),
  ]);
  assert.equal(desktop.status === 409, !chat.isError);
  const saved = await get();
  assert.equal(saved.revision, 2);
  const stale = await save("Unsaved draft", 1);
  assert.equal(stale.status, 409);
  const { draftScope, ...savedNote } = saved;
  assert.deepEqual((await stale.json()).note, savedNote);
  const other = await (await request("/api/note?topic=programming", { user: "other" })).json();
  assert.equal(other.revision, 0);
  assert.notEqual(other.body, saved.body);
  assert.notEqual(other.draftScope, draftScope);
  assert.equal((await request("/api/note", { method: "PUT", body: dto("Cross-site write", 2), origin: "https://other.example" })).status, 403);
});

test("the Supabase schema keeps notes and RPCs private from client roles", async () => {
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(postgres.db.transaction(async (tx) => {
      await tx.exec("set local role " + role);
      await tx.query("select public.tm_read_note('another-owner', 'programming')");
    }), /permission denied/);
    await assert.rejects(postgres.db.transaction(async (tx) => {
      await tx.exec("set local role " + role);
      await tx.query("select body from technology_map.notes");
    }), /permission denied/);
  }
});

test("catalog import is verified, atomic, and safe to replay", async () => {
  const owner = { p_owner: "import-rehearsal" };
  const catalog = prepareCatalog();
  const snapshot = structuredClone(catalog);
  snapshot.placements[0].parent_id = "missing-parent";
  await assert.rejects(postgres.rpc("tm_import_catalog", { ...owner, p_catalog: snapshot }));
  assert.equal(await postgres.rpc("tm_has_catalog", owner), false);
  assert.equal(await postgres.rpc("tm_import_catalog", { ...owner, p_catalog: catalog }), true);
  assert.equal(await postgres.rpc("tm_import_catalog", { ...owner, p_catalog: catalog }), false);
  const saved = await postgres.rpc("tm_read_catalog", owner);
  assert.deepEqual(verifyCatalog(saved), verifyCatalog(catalog));
});

test("an unavailable legacy database cannot mark an owner as migrated", async () => {
  const store = new MindStore({ MAP_RPC: postgres.rpc }, "missing-legacy");
  await assert.rejects(store.ensureCatalog(), /D1 binding/);
  assert.equal(await postgres.rpc("tm_has_catalog", { p_owner: "missing-legacy" }), false);
});

test("opening a view batches the colored branch preview and selected note into one database call", async () => {
  const { ownerId, request } = await fixture();
  await request("/api/graph");
  const calls = [];
  const worker = (await import(entry)).createWorker({});
  const response = await worker.fetch(new Request("https://map.example.test/api/view?focus=software-engineering&note=programming", {
    headers: { "oai-authenticated-user-id": ownerId },
  }), { MAP_RPC: async (name, args) => {
    calls.push(name);
    return postgres.rpc(name, args);
  } });
  assert.equal(response.status, 200);
  const view = await response.json();
  assert.deepEqual(calls, ["tm_read_view"]);
  assert.equal(view.graph.children.length, 4);
  assert.ok(view.graph.descendants.some(({ depth }) => depth === 3));
  assert.ok(view.graph.descendants.every(({ depth }) => depth <= 3));
  assert.equal(view.details.focus.id, "programming");
  assert.match(view.note.body, /Data Structures/);
  assert.ok(view.note.draftScope);
  assert.ok(!view.graph.descendants.some(({ id }) => id === "promise-reactions"));
});

test("polling a saved note uses only the note query", async () => {
  const { ownerId, request } = await fixture();
  await request("/api/graph");
  const calls = [];
  const worker = (await import(entry)).createWorker({});
  const response = await worker.fetch(new Request("https://map.example.test/api/note?topic=programming", {
    headers: { "oai-authenticated-user-id": ownerId },
  }), { MAP_RPC: async (name, args) => {
    calls.push(name);
    return postgres.rpc(name, args);
  } });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["tm_read_note"]);
});
