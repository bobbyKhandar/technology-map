import { seedRevision, movedBranches, seedTopics, seedDependencies } from "./seed.js";

const ROOT = "software-engineering";
const ORDER = "position, name COLLATE NOCASE, id";
const VERSION = "2026-07-28";

class GraphError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const normalize = (value) => value.normalize("NFKC").toLowerCase();
const nameKey = (value) => normalize(value.trim().replace(/\s+/g, " "));

function text(value, label, max, { optional = false } = {}) {
  if (optional && value === undefined) return "";
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length > max) {
    throw new GraphError(label + " must be " + (optional ? "at most " : "between 1 and ") + max + " characters.");
  }
  return value.trim();
}

function resources(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) throw new GraphError("Supply at most 12 resource links.");
  return value.map((link) => {
    const label = text(link?.label, "Resource label", 100);
    const href = text(link?.url, "Resource URL", 2048);
    let url;
    try {
      url = new URL(href);
    } catch {
      throw new GraphError("Resource links must use a valid HTTP or HTTPS URL.");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new GraphError("Resource links must use HTTP or HTTPS without embedded credentials.");
    }
    return { label, url: url.href };
  });
}

function readTopic(row) {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    description: row.description,
    resources: JSON.parse(row.resources),
    hasChildren: Boolean(row.has_children),
  };
}

const topicColumns = `t.*, EXISTS (
  SELECT 1 FROM graph_topics child WHERE child.owner_id = t.owner_id AND child.parent_id = t.id
) AS has_children`;

const mainBranchNames = new Map(seedTopics.filter(([, parent]) => parent === ROOT)
  .map(([id, , name]) => [id, nameKey(name)]));
const starterTopics = seedTopics.map(([id, parent, name, description, links = []], position) => ({
  id, parent, name, description, position,
  parentName: mainBranchNames.get(parent),
  normalizedName: nameKey(name),
  resources: links.map(([label, url]) => ({ label, url })),
}));
const hasRootParent = (topic) => !topic.parent || topic.parent === ROOT;
const starterRoots = JSON.stringify(starterTopics.filter(hasRootParent));
const starterDescendants = JSON.stringify(starterTopics.filter((topic) => !hasRootParent(topic)));
const seedCatalog = JSON.stringify(starterTopics);
const legacyBranches = starterTopics.filter((topic) => movedBranches.includes(topic.id));
const insertStarterTopics = `INSERT INTO graph_topics (owner_id, id, parent_id, name, normalized_name, description, resources, position)
  SELECT ?1, json_extract(seed.value, '$.id'), COALESCE(parent.id, json_extract(seed.value, '$.parent')),
    json_extract(seed.value, '$.name'), json_extract(seed.value, '$.normalizedName'),
    json_extract(seed.value, '$.description'), json_extract(seed.value, '$.resources'), json_extract(seed.value, '$.position')
  FROM json_each(?2) AS seed
  LEFT JOIN graph_topics AS parent ON parent.owner_id = ?1 AND parent.parent_id = ?3
    AND parent.normalized_name = json_extract(seed.value, '$.parentName')
  WHERE true ON CONFLICT DO NOTHING`;

class GraphStore {
  constructor(db, owner) {
    if (!db) throw new Error("Missing D1 binding DB.");
    this.db = db;
    this.owner = owner;
  }

  query(sql, ...args) {
    return this.db.prepare(sql).bind(this.owner, ...args);
  }

  async initialize() {
    const status = await this.query("SELECT content_revision FROM graph_seed WHERE owner_id = ?").first();
    if (status?.content_revision >= seedRevision) return;

    await this.db.batch([
      this.query(insertStarterTopics, starterRoots, ROOT),
      // If a user already named a branch, keep it and place the legacy catalog inside it.
      ...legacyBranches.map((topic) => this.query(`WITH RECURSIVE destinations(id, depth) AS (
          SELECT id, 0 FROM graph_topics WHERE owner_id = ?1 AND parent_id = ?2 AND normalized_name = ?3
          UNION ALL
          SELECT child.id, parent.depth + 1 FROM graph_topics AS child
          JOIN destinations AS parent ON child.parent_id = parent.id
          WHERE child.owner_id = ?1 AND child.normalized_name = ?4 AND child.id <> ?5
        )
        UPDATE graph_topics
        SET parent_id = (SELECT id FROM destinations ORDER BY depth DESC LIMIT 1), position = ?6
        WHERE owner_id = ?1 AND id = ?5
          AND parent_id <> (SELECT id FROM destinations ORDER BY depth DESC LIMIT 1)`,
      ROOT, topic.parentName, topic.normalizedName, topic.id, topic.position)),
      this.query(insertStarterTopics, starterDescendants, ROOT),
      // Use the saved ID if a user already created a topic at the same path.
      this.query(`WITH topic_ids AS MATERIALIZED (
          SELECT json_extract(catalog.value, '$.id') AS seed_id, topic.id AS saved_id
          FROM json_each(?2) AS catalog
          JOIN graph_topics AS topic ON topic.owner_id = ?1 AND (
            topic.id = json_extract(catalog.value, '$.id') OR (
              topic.parent_id = json_extract(catalog.value, '$.parent') AND
              topic.normalized_name = json_extract(catalog.value, '$.normalizedName')
            )
          )
        )
        INSERT INTO graph_dependencies (owner_id, source_id, target_id)
        SELECT ?1, source.saved_id, target.saved_id
        FROM json_each(?3) AS link
        JOIN topic_ids AS source ON source.seed_id = json_extract(link.value, '$[0]')
        JOIN topic_ids AS target ON target.seed_id = json_extract(link.value, '$[1]')
        WHERE source.saved_id <> target.saved_id
        ON CONFLICT DO NOTHING`, seedCatalog, JSON.stringify(seedDependencies)),
      this.query(`INSERT INTO graph_seed (owner_id, content_revision) VALUES (?, ?)
        ON CONFLICT (owner_id) DO UPDATE SET content_revision = excluded.content_revision
        WHERE graph_seed.content_revision < excluded.content_revision`, seedRevision),
    ]);
  }

  ancestors(id) {
    return this.query(`WITH RECURSIVE lineage(owner_id, id, parent_id, name, depth) AS (
      SELECT owner_id, id, parent_id, name, 0 FROM graph_topics WHERE owner_id = ? AND id = ?
      UNION ALL
      SELECT t.owner_id, t.id, t.parent_id, t.name, p.depth + 1
      FROM graph_topics t JOIN lineage p ON t.owner_id = p.owner_id AND t.id = p.parent_id
    )
    SELECT id, name FROM lineage ORDER BY depth DESC`, id);
  }

  async branch(id) {
    const [focusResult, crumbs, children, relations, visibleEdges] = await this.db.batch([
      this.query(`SELECT ${topicColumns} FROM graph_topics t WHERE t.owner_id = ? AND t.id = ?`, id),
      this.ancestors(id),
      this.query(`SELECT ${topicColumns} FROM graph_topics t WHERE t.owner_id = ? AND t.parent_id = ?
        ORDER BY ${ORDER}`, id),
      this.query(`SELECT ${topicColumns}, CASE WHEN d.source_id = ?2 THEN 'dependency' ELSE 'dependent' END AS direction
        FROM graph_dependencies d
        JOIN graph_topics t ON t.owner_id = d.owner_id AND t.id = CASE WHEN d.source_id = ?2 THEN d.target_id ELSE d.source_id END
        WHERE d.owner_id = ?1 AND (d.source_id = ?2 OR d.target_id = ?2)
        ORDER BY t.name COLLATE NOCASE, t.id`, id),
      this.query(`WITH visible AS (SELECT id FROM graph_topics WHERE owner_id = ?1 AND (parent_id = ?2 OR id = ?2))
        SELECT source_id AS sourceId, target_id AS targetId FROM graph_dependencies
        WHERE owner_id = ?1 AND source_id IN visible AND target_id IN visible
        ORDER BY source_id, target_id`, id),
    ]);
    const row = focusResult.results[0];
    if (!row) throw new GraphError("Topic not found. Search the map for the correct topic.", 404);
    return {
      focus: readTopic(row),
      breadcrumbs: crumbs.results,
      children: children.results.map(readTopic),
      dependencies: relations.results.filter((row) => row.direction === "dependency").map(readTopic),
      dependents: relations.results.filter((row) => row.direction === "dependent").map(readTopic),
      visibleDependencies: visibleEdges.results,
    };
  }

  async search(key) {
    if (!key) return { matches: [] };
    const { results } = await this.query(`SELECT ${topicColumns} FROM graph_topics t WHERE t.owner_id = ?1
      AND instr(t.normalized_name, ?2) > 0
      ORDER BY CASE WHEN t.normalized_name = ?2 THEN 0 ELSE 1 END, length(t.normalized_name), t.normalized_name, t.id
      LIMIT 25`, nameKey(key)).all();
    if (!results.length) return { matches: [] };
    const paths = await this.db.batch(results.map((row) => this.ancestors(row.id)));
    return { matches: results.map((row, i) => ({
      ...readTopic(row), path: paths[i].results.map((node) => node.name),
    })) };
  }

  async addTopic(args) {
    const parentId = text(args.parentId, "Parent ID", 128);
    const name = text(args.name, "Topic name", 120).replace(/\s+/g, " ");
    const description = text(args.description, "Description", 2000, { optional: true });
    const links = resources(args.resources);
    const key = nameKey(name);

    const [insert, select] = await this.db.batch([
      this.query(`INSERT INTO graph_topics (owner_id, id, parent_id, name, normalized_name, description, resources)
        SELECT owner_id, ?2, id, ?4, ?5, ?6, ?7 FROM graph_topics WHERE owner_id = ?1 AND id = ?3
        ON CONFLICT (owner_id, parent_id, normalized_name) DO NOTHING`,
      crypto.randomUUID(), parentId, name, key, description, JSON.stringify(links)),
      this.query(`SELECT ${topicColumns} FROM graph_topics t WHERE t.owner_id = ? AND t.parent_id = ? AND t.normalized_name = ?`,
        parentId, key),
    ]);
    if (!select.results.length) throw new GraphError("Parent topic not found. Search the map to find its ID.", 404);
    return { topic: readTopic(select.results[0]), created: insert.meta.changes === 1 };
  }

  async addDependency(args) {
    const sourceId = text(args.sourceId, "Source topic ID", 128);
    const targetId = text(args.targetId, "Required topic ID", 128);
    if (sourceId === targetId) throw new GraphError("A topic cannot depend on itself.");

    const [endpoints, insert] = await this.db.batch([
      this.query("SELECT id, name FROM graph_topics WHERE owner_id = ? AND id IN (?, ?)", sourceId, targetId),
      this.query(`INSERT INTO graph_dependencies (owner_id, source_id, target_id)
        SELECT s.owner_id, s.id, t.id FROM graph_topics s JOIN graph_topics t ON t.owner_id = s.owner_id
        WHERE s.owner_id = ? AND s.id = ? AND t.id = ?
        ON CONFLICT (owner_id, source_id, target_id) DO NOTHING`, sourceId, targetId),
    ]);
    if (endpoints.results.length !== 2) throw new GraphError("One or both topics could not be found. Search the map for their IDs.", 404);
    return {
      source: endpoints.results.find((row) => row.id === sourceId),
      target: endpoints.results.find((row) => row.id === targetId),
      created: insert.meta.changes === 1,
    };
  }
}

const string = (description) => ({ type: "string", description });
const id = (description) => ({ ...string(description), minLength: 1, maxLength: 128 });
const schema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const tools = [
  {
    name: "search_graph",
    description: "Find a topic, its stable ID, and its full path before reading or editing. If a name matches multiple branches, confirm the intended path with the user.",
    inputSchema: schema({ query: { ...string("Full or partial topic name."), minLength: 1, maxLength: 120 } }, ["query"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_branch",
    description: "Read a Technology Map branch, including its direct children, dependencies, and dependents. Omit focusId to read the top-level overview.",
    inputSchema: schema({ focusId: id("Stable topic ID returned by search_graph or get_branch.") }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "add_topic",
    description: "When the user explicitly asks to add a topic, save it under the specified parent. Ask for clarification if the parent is ambiguous. A topic with the same name under that parent is returned unchanged.",
    inputSchema: schema({
      parentId: id("Stable ID of the parent topic."),
      name: { ...string("Display name for the new topic."), minLength: 1, maxLength: 120 },
      description: { ...string("Optional concise description."), maxLength: 2000 },
      resources: {
        type: "array",
        maxItems: 12,
        items: schema({ label: string("Link label."), url: string("HTTP or HTTPS URL.") }, ["label", "url"]),
      },
    }, ["parentId", "name"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "add_dependency",
    description: "When the user explicitly asks for a dependency, save the directed relationship source depends on target. Resolve both IDs first. Ask if the direction or either endpoint is ambiguous.",
    inputSchema: schema({
      sourceId: id("Stable ID of the topic that depends on the target."),
      targetId: id("Stable ID of the topic required by the source."),
    }, ["sourceId", "targetId"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

function toolResult(data, summary = JSON.stringify(data)) {
  return { content: [{ type: "text", text: summary }], structuredContent: data };
}

function topicUrl(origin, id) {
  return new URL("/?focus=" + encodeURIComponent(id), origin).href;
}

async function callTool(store, name, args, origin) {
  try {
    switch (name) {
      case "search_graph": {
        const data = await store.search(text(args.query, "Query", 120));
        return toolResult({ matches: data.matches.map((topic) => ({ ...topic, url: topicUrl(origin, topic.id) })) });
      }
      case "get_branch": {
        const data = await store.branch(args.focusId === undefined ? ROOT : text(args.focusId, "Focus ID", 128));
        return toolResult({ ...data, url: topicUrl(origin, data.focus.id) });
      }
      case "add_topic": {
        const data = await store.addTopic(args);
        const url = topicUrl(origin, data.topic.id);
        return toolResult({ ...data, url }, (data.created ? "Added " : "Already saved ") + data.topic.name + ". " + url);
      }
      case "add_dependency": {
        const data = await store.addDependency(args);
        const url = topicUrl(origin, data.source.id);
        return toolResult({ ...data, url }, data.source.name + " depends on " + data.target.name + ". " + url);
      }
    }
  } catch (error) {
    if (!(error instanceof GraphError)) console.error("Technology Map tool failed", error);
    return {
      isError: true,
      content: [{ type: "text", text: error instanceof GraphError ? error.message : "The graph could not be updated or read. Try again." }],
    };
  }
}

async function mcp(request, env, owner, origin) {
  let message;
  try {
    message = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, 400);
  }
  const response = (result) => json({ jsonrpc: "2.0", id: message.id ?? null, result });
  const failure = (code, error, status = 200) => json({
    jsonrpc: "2.0", id: message?.id ?? null, error: { code, message: error },
  }, status);
  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return failure(-32600, "Invalid request", 400);

  switch (message.method) {
    case "server/discover": return response({ supportedVersions: [VERSION], capabilities: { tools: {} } });
    case "initialize":
      return response({ protocolVersion: VERSION, serverInfo: { name: "Technology Map", version: "1.0.0" }, capabilities: { tools: {} } });
    case "notifications/initialized": return new Response(null, { status: 202 });
    case "tools/list": return response({ tools });
    case "tools/call": {
      if (!owner) return failure(-32001, "Sign in with ChatGPT to access the graph.", 401);
      const params = message.params;
      const args = params?.arguments ?? {};
      if (!tools.some((tool) => tool.name === params?.name) || typeof args !== "object" || Array.isArray(args)) {
        return failure(-32602, "Invalid tool name or arguments.");
      }
      const store = new GraphStore(env.DB, owner);
      try {
        await store.initialize();
      } catch (error) {
        console.error("Technology Map initialization failed", error);
        return failure(-32603, "The graph is temporarily unavailable.", 503);
      }
      return response(await callTool(store, params.name, args, origin));
    }
    default: return failure(-32601, "Method not found.");
  }
}

export function createWorker(assets) {
  const font = assets.font && Uint8Array.from(atob(assets.font), (character) => character.charCodeAt(0));
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const owner = request.headers.get("oai-authenticated-user-id");
      if (url.pathname === "/mcp") {
        return request.method === "POST" ? mcp(request, env, owner, url.origin)
          : new Response(null, { status: 405, headers: { Allow: "POST" } });
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      if (!owner) return json({ error: "Sign in with ChatGPT to access the graph." }, 401);

      const asset = {
        "/": [assets.html, "text/html"],
        "/map.css": [assets.style, "text/css"],
        "/map.js": [assets.script, "text/javascript"],
        "/manrope.woff2": [font, "font/woff2"],
      }[url.pathname];
      if (asset?.[0] !== undefined) {
        const [body, type] = asset;
        return new Response(request.method === "HEAD" ? null : body, { headers: {
          "Content-Type": type.startsWith("text/") ? type + "; charset=utf-8" : type,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
          "Referrer-Policy": "no-referrer",
        } });
      }
      if (url.pathname !== "/api/graph" && url.pathname !== "/api/search") {
        return json({ error: "Page not found." }, 404);
      }

      try {
        const store = new GraphStore(env.DB, owner);
        await store.initialize();
        if (url.pathname === "/api/search") {
          return json(await store.search(text(url.searchParams.get("q") ?? "", "Query", 120, { optional: true })));
        }
        return json(await store.branch(text(url.searchParams.get("focus") ?? ROOT, "Focus ID", 128)));
      } catch (error) {
        if (error instanceof GraphError) return json({ error: error.message }, error.status);
        console.error("Technology Map request failed", error);
        return json({ error: "The map is temporarily unavailable. Try again." }, 503);
      }
    },
  };
}
