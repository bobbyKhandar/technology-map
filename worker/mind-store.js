import { MODES, ROOT, nameKey, prepareCatalog, readLegacyCatalog } from "./catalog.js";

export class MapError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function inputText(value, label, max, { optional = false } = {}) {
  if (optional && value === undefined) return "";
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length > max) {
    throw new MapError(label + " must be " + (optional ? "at most " : "between 1 and ") + max + " characters.");
  }
  return value.trim();
}

export function modeValue(value) {
  if (value === undefined || value === null) return null;
  if (!MODES.includes(value)) throw new MapError("Choose Theory or Practical.");
  return value;
}

function resources(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) throw new MapError("Supply at most 12 resource links.");
  return value.map((link) => {
    const label = inputText(link?.label, "Resource label", 100);
    let url;
    try {
      url = new URL(inputText(link?.url, "Resource URL", 2048));
    } catch {
      throw new MapError("Resource links must use a valid HTTP or HTTPS URL.");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new MapError("Resource links must use HTTP or HTTPS without embedded credentials.");
    }
    return { label, url: url.href };
  });
}

export function createSupabaseRpc(env) {
  const bridgeToken = env.SUPABASE_BRIDGE_TOKEN;
  if (!env.SUPABASE_URL || (!bridgeToken && !env.SUPABASE_SECRET_KEY)) throw new Error("Missing Supabase environment variables.");
  const origin = new URL(env.SUPABASE_URL);
  if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("Invalid Supabase URL.");
  return async (name, args) => {
    const path = bridgeToken ? "/functions/v1/technology-map-rpc" : "/rest/v1/rpc/" + name;
    const auth = bridgeToken ? { Authorization: "Bearer " + bridgeToken } : { apikey: env.SUPABASE_SECRET_KEY };
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(bridgeToken ? { name, args } : args),
      // Hosted Workers on the current compatibility date reject the "error" mode.
      // A manual redirect is returned as a non-OK response without forwarding credentials.
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("Supabase request failed (" + response.status + ") for " + name);
    return response.json();
  };
}

class Catalog {
  constructor(snapshot) {
    this.topics = new Map(snapshot.topics.map((topic) => [topic.id, topic]));
    this.dependencies = snapshot.dependencies;
    this.placements = new Map(MODES.map((mode) => [mode, new Map()]));
    this.children = new Map(MODES.map((mode) => [mode, new Map()]));
    for (const placement of snapshot.placements) {
      const { mode, topic_id: id, parent_id: parent } = placement;
      this.placements.get(mode).set(id, placement);
      if (parent === null) continue;
      const byParent = this.children.get(mode);
      const siblings = byParent.get(parent) ?? [];
      siblings.push(placement);
      byParent.set(parent, siblings);
    }
    for (const family of this.children.values()) {
      for (const siblings of family.values()) {
        siblings.sort((a, b) => a.position - b.position
          || this.topics.get(a.topic_id).name.localeCompare(this.topics.get(b.topic_id).name)
          || a.topic_id.localeCompare(b.topic_id));
      }
    }
  }

  modeFor(id, preferred) {
    return (preferred && this.placements.get(preferred).has(id)) ? preferred
      : MODES.find((mode) => this.placements.get(mode).has(id));
  }

  topic(id, preferred) {
    const row = this.topics.get(id);
    const mode = this.modeFor(id, preferred);
    if (!row || !mode) return null;
    return {
      id, mode, modes: MODES.filter((track) => this.placements.get(track).has(id)),
      name: row.name, description: row.description, resources: row.resources,
      parentId: this.placements.get(mode).get(id).parent_id,
      hasChildren: this.children.get(mode).has(id),
    };
  }

  breadcrumbs(id, mode) {
    const tree = this.placements.get(mode);
    const path = [];
    const seen = new Set();
    for (let at = id; at !== null; at = tree.get(at).parent_id) {
      if (seen.has(at) || !tree.has(at)) throw new Error("Invalid map ancestry.");
      seen.add(at);
      path.push({ id: at, name: this.topics.get(at).name, mode, modes: MODES.filter((track) => this.placements.get(track).has(at)) });
    }
    return path.reverse();
  }

  branch(id, preferred, levels) {
    const focus = this.topic(id, preferred);
    if (!focus) throw new MapError("Topic not found. Search the map for its name.", 404);
    const { mode } = focus;
    const children = this.children.get(mode);
    const visible = new Set([id]);
    const descendants = [];
    let active = [id];
    let directChildren = [];
    for (let depth = 1; active.length && (levels === -1 || depth <= levels); depth++) {
      active = active.flatMap((parent) => (children.get(parent) ?? []).map((placement) => placement.topic_id));
      for (const child of active) visible.add(child);
      if (depth === 1) directChildren = active.map((child) => this.topic(child, mode));
      else descendants.push(...active.map((child) => ({ ...this.topic(child, mode), depth })));
    }
    const sort = (a, b) => a.name.localeCompare(b.name);
    return {
      focus, mode, breadcrumbs: this.breadcrumbs(id, mode), children: directChildren, descendants,
      dependencies: this.dependencies.filter((edge) => edge.source_id === id)
        .map((edge) => this.topic(edge.target_id, mode)).sort(sort),
      dependents: this.dependencies.filter((edge) => edge.target_id === id)
        .map((edge) => this.topic(edge.source_id, mode)).sort(sort),
      visibleDependencies: this.dependencies.filter((edge) => visible.has(edge.source_id) && visible.has(edge.target_id))
        .map(({ source_id: sourceId, target_id: targetId }) => ({ sourceId, targetId })),
    };
  }

  search(query, mode) {
    const key = nameKey(query);
    if (!key) return { matches: [] };
    const matches = [...this.topics.values()].filter((topic) => topic.normalized_name.includes(key));
    matches.sort((a, b) => Number(b.normalized_name === key) - Number(a.normalized_name === key)
      || a.normalized_name.length - b.normalized_name.length || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { matches: matches.slice(0, 25).map(({ id }) => {
      const topic = this.topic(id, mode);
      return { ...topic, path: this.breadcrumbs(id, topic.mode).map((node) => node.name) };
    }) };
  }
}

export class MindStore {
  constructor(env, owner) {
    this.owner = owner;
    this.legacy = env.DB;
    this.rpc = env.MAP_RPC ?? createSupabaseRpc(env);
  }

  query(name, args = {}) {
    return this.rpc(name, { p_owner: this.owner, ...args });
  }

  async importLegacy() {
    const snapshot = await readLegacyCatalog(this.legacy, this.owner);
    return this.query("tm_import_catalog", { p_catalog: prepareCatalog(snapshot) });
  }

  async ensureCatalog() {
    if (!await this.query("tm_has_catalog")) await this.importLegacy();
  }

  async catalog() {
    let snapshot = await this.query("tm_read_catalog");
    if (!snapshot) {
      await this.importLegacy();
      snapshot = await this.query("tm_read_catalog");
    }
    if (!snapshot) throw new Error("Catalog import did not complete.");
    return new Catalog(snapshot);
  }

  async branch(id = ROOT, { mode = null, levels = 1 } = {}) {
    return (await this.catalog()).branch(id, mode, levels);
  }

  async search(query, mode) {
    if (!query) return { matches: [] };
    return (await this.catalog()).search(query, mode);
  }

  async addTopic(args) {
    const parent = inputText(args.parentId, "Parent ID", 128);
    const name = inputText(args.name, "Topic name", 120).replace(/\s+/g, " ");
    const description = inputText(args.description, "Description", 2000, { optional: true });
    const links = resources(args.resources);
    const mode = modeValue(args.mode);
    await this.ensureCatalog();
    const result = await this.query("tm_add_topic", {
      p_mode: mode, p_parent: parent, p_id: crypto.randomUUID(), p_name: name,
      p_key: nameKey(name), p_description: description, p_resources: links,
    });
    if (!result) throw new MapError("Parent topic not found in that map.", 404);
    const catalog = await this.catalog();
    return { topic: catalog.topic(result.id, result.mode), created: result.created };
  }

  async addDependency(args) {
    const source = inputText(args.sourceId, "Source topic ID", 128);
    const target = inputText(args.targetId, "Required topic ID", 128);
    if (source === target) throw new MapError("A topic cannot depend on itself.");
    await this.ensureCatalog();
    const result = await this.query("tm_add_dependency", { p_source: source, p_target: target });
    if (!result) throw new MapError("One or both topics could not be found.", 404);
    return result;
  }

  async readNote(topic) {
    const id = inputText(topic, "Topic ID", 128);
    await this.ensureCatalog();
    const result = await this.query("tm_read_note", { p_topic: id });
    if (!result) throw new MapError("Topic note not found.", 404);
    return result;
  }

  async saveNote({ topicId, body, expectedRevision }) {
    const id = inputText(topicId, "Topic ID", 128);
    if (typeof body !== "string" || body.length > 80000 || body.includes("\0")) {
      throw new MapError("A note must be text with at most 80,000 characters.");
    }
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= 2147483647) {
      throw new MapError("Use the revision returned when you read the note.");
    }
    await this.ensureCatalog();
    const result = await this.query("tm_save_note", { p_topic: id, p_body: body, p_revision: expectedRevision });
    if (!result) throw new MapError("Topic note not found.", 404);
    return result;
  }
}
