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

  async lookup(name, args, { catalogAware = false } = {}) {
    const result = await this.query(name, args);
    if (result !== null) return result;
    if (!catalogAware && await this.query("tm_has_catalog")) return null;
    await this.importLegacy();
    return this.query(name, args);
  }

  async view(id = ROOT, { mode = null, levels = 3, preview = 2, note = null, includeNote = true } = {}) {
    const result = await this.lookup("tm_read_view", {
      p_id: id, p_mode: mode, p_levels: levels, p_preview: preview, p_note: note, p_note_view: includeNote,
    }, { catalogAware: true });
    if (!result?.graph) throw new MapError("Topic not found. Search the map for its name.", 404);
    return result;
  }

  async branch(id, { mode = null, levels = 1 } = {}) {
    const { graph } = await this.view(id, { mode, levels, preview: null, includeNote: false });
    return graph;
  }

  async search(query, mode) {
    if (!query) return { matches: [] };
    return this.lookup("tm_search_map", { p_query: nameKey(query), p_mode: mode }, { catalogAware: true });
  }

  async addTopic(args) {
    const parent = inputText(args.parentId, "Parent ID", 128);
    const name = inputText(args.name, "Topic name", 120).replace(/\s+/g, " ");
    const description = inputText(args.description, "Description", 2000, { optional: true });
    const links = resources(args.resources);
    const mode = modeValue(args.mode);
    const result = await this.lookup("tm_add_topic", {
      p_mode: mode, p_parent: parent, p_id: crypto.randomUUID(), p_name: name,
      p_key: nameKey(name), p_description: description, p_resources: links,
    });
    if (!result) throw new MapError("Parent topic not found in that map.", 404);
    const { focus: topic } = await this.branch(result.id, { mode: result.mode });
    return { topic, created: result.created };
  }

  async addDependency(args) {
    const source = inputText(args.sourceId, "Source topic ID", 128);
    const target = inputText(args.targetId, "Required topic ID", 128);
    if (source === target) throw new MapError("A topic cannot depend on itself.");
    const result = await this.lookup("tm_add_dependency", { p_source: source, p_target: target });
    if (!result) throw new MapError("One or both topics could not be found.", 404);
    return result;
  }

  async readNote(topic) {
    const id = inputText(topic, "Topic ID", 128);
    const result = await this.lookup("tm_read_note", { p_topic: id });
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
    const result = await this.lookup("tm_save_note", { p_topic: id, p_body: body, p_revision: expectedRevision });
    if (!result) throw new MapError("Topic note not found.", 404);
    return result;
  }
}
