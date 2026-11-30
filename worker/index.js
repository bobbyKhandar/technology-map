import { ROOT } from "./catalog.js";
import { MindStore, MapError, createSupabaseRpc, inputText, modeValue } from "./mind-store.js";

const VERSION = "2026-07-28";

const string = (description) => ({ type: "string", description });
const id = (description) => ({ ...string(description), minLength: 1, maxLength: 128 });
const schema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const mode = { type: "string", enum: ["theory", "practical"], description: "Mind map view." };
const tools = [
  {
    name: "search_graph",
    description: "Find a topic, its stable ID, and its full path before reading or editing. If a name matches multiple branches, confirm the intended path with the user.",
    inputSchema: schema({ query: { ...string("Full or partial topic name."), minLength: 1, maxLength: 120 }, mode }, ["query"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_branch",
    description: "Read a Technology Map branch, including its direct children, dependencies, and dependents. Omit focusId to read the top-level overview.",
    inputSchema: schema({ focusId: id("Stable topic ID returned by search_graph or get_branch."), mode }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "add_topic",
    description: "When the user explicitly asks to add a topic, save it under the specified parent. Ask for clarification if the parent is ambiguous. A topic with the same name under that parent is returned unchanged.",
    inputSchema: schema({
      parentId: id("Stable ID of the parent topic."),
      mode,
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
  {
    name: "get_topic_note",
    description: "Read the shared Markdown note for a topic. Read the current revision before editing.",
    inputSchema: schema({ topicId: id("Stable topic ID.") }, ["topicId"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "save_topic_note",
    description: "Save the complete Markdown note when the user asks. Use the revision from get_topic_note. On a conflict, show what changed and ask how to merge before saving again.",
    inputSchema: schema({
      topicId: id("Stable topic ID."),
      body: { ...string("Complete Markdown body."), maxLength: 80000 },
      expectedRevision: { type: "integer", minimum: 0 },
    }, ["topicId", "body", "expectedRevision"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

async function includeDraftScope(note, owner) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("technology-map-note/" + owner));
  const draftScope = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { ...note, draftScope };
}

function toolResult(data, summary = JSON.stringify(data)) {
  return { content: [{ type: "text", text: summary }], structuredContent: data };
}

function topicUrl(origin, id, track) {
  const params = new URLSearchParams({ focus: id });
  if (track === "practical") params.set("mode", track);
  return new URL("/?" + params, origin).href;
}

function noteUrl(origin, id) {
  return new URL("/?" + new URLSearchParams({ focus: id, note: id }), origin).href;
}

async function callTool(env, owner, name, args, origin) {
  try {
    const store = new MindStore(env, owner);
    switch (name) {
      case "search_graph": {
        const data = await store.search(inputText(args.query, "Query", 120), modeValue(args.mode));
        return toolResult({ matches: data.matches.map((topic) => ({ ...topic, url: topicUrl(origin, topic.id, topic.mode) })) });
      }
      case "get_branch": {
        const data = await store.branch(args.focusId === undefined ? ROOT : inputText(args.focusId, "Focus ID", 128), { mode: modeValue(args.mode) });
        return toolResult({ ...data, url: topicUrl(origin, data.focus.id, data.mode) });
      }
      case "add_topic": {
        const data = await store.addTopic(args);
        const url = topicUrl(origin, data.topic.id, data.topic.mode);
        return toolResult({ ...data, url }, (data.created ? "Added " : "Already saved ") + data.topic.name + ". " + url);
      }
      case "add_dependency": {
        const data = await store.addDependency(args);
        const url = topicUrl(origin, data.source.id);
        return toolResult({ ...data, url }, data.source.name + " depends on " + data.target.name + ". " + url);
      }
      case "get_topic_note": {
        const note = await store.readNote(args.topicId);
        return toolResult({ ...note, url: noteUrl(origin, note.topicId) });
      }
      case "save_topic_note": {
        const data = await store.saveNote(args);
        if (data.conflict) return {
          ...toolResult(data, "This note has a newer revision. Read the saved note and resolve the conflict before retrying."),
          isError: true,
        };
        const url = noteUrl(origin, data.note.topicId);
        return toolResult({ ...data.note, url }, "Saved note. " + url);
      }
    }
  } catch (error) {
    if (!(error instanceof MapError)) console.error("Technology Map tool failed", error);
    return {
      isError: true,
      content: [{ type: "text", text: error instanceof MapError ? error.message : "The graph could not be updated or read. Try again." }],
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
      return response(await callTool(env, owner, params.name, args, origin));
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
      const noteWrite = url.pathname === "/api/note" && request.method === "PUT";
      if (!noteWrite && request.method !== "GET" && request.method !== "HEAD") {
        const allow = url.pathname === "/api/note" ? "GET, HEAD, PUT" : "GET, HEAD";
        return new Response(null, { status: 405, headers: { Allow: allow } });
      }
      if (request.method === "HEAD" && url.pathname === "/api/health") {
        // Sites service access has no visitor identity. Probe the connection without reading anyone's map.
        const headers = { "Cache-Control": "no-store" };
        try {
          const rpc = env.MAP_RPC ?? createSupabaseRpc(env);
          await rpc("tm_has_catalog", { p_owner: "" });
          return new Response(null, { status: 204, headers });
        } catch (error) {
          console.error("Technology Map database probe failed: " + error.name);
          return new Response(null, { status: 503, headers });
        }
      }
      if (!owner) return json({ error: "Sign in with ChatGPT to access the map." }, 401);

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
      if (!["/api/view", "/api/graph", "/api/search", "/api/note"].includes(url.pathname)) {
        return json({ error: "Page not found." }, 404);
      }

      try {
        const store = new MindStore(env, owner);
        if (noteWrite) {
          const origin = request.headers.get("origin");
          if (origin && origin !== url.origin) throw new MapError("Use the map to save this note.", 403);
          if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
            throw new MapError("Send the note as JSON.", 415);
          }
          let args;
          try { args = await request.json(); }
          catch { throw new MapError("Invalid note request."); }
          if (!args || typeof args !== "object" || Array.isArray(args)) throw new MapError("Invalid note request.");
          const result = await store.saveNote(args);
          return result.conflict ? json(result, 409) : json(result.note);
        }
        if (url.pathname === "/api/note") {
          return json(await includeDraftScope(await store.readNote(url.searchParams.get("topic")), owner));
        }
        const track = modeValue(url.searchParams.get("mode"));
        if (url.pathname === "/api/search") {
          return json(await store.search(inputText(url.searchParams.get("q") ?? "", "Query", 120, { optional: true }), track));
        }
        const focus = inputText(url.searchParams.get("focus") ?? ROOT, "Focus ID", 128);
        if (url.pathname === "/api/view") {
          const note = url.searchParams.get("note");
          const view = await store.view(focus, { mode: track, note: note === null ? null : inputText(note, "Note topic ID", 128) });
          if (view.note) view.note = await includeDraftScope(view.note, owner);
          return json(view);
        }
        const levels = Number(url.searchParams.get("levels") ?? 1);
        if (!Number.isSafeInteger(levels) || (levels !== -1 && levels < 1)) {
          throw new MapError("Use -1 for all levels or enter a positive whole number.");
        }
        return json(await store.branch(focus, { mode: track, levels }));
      } catch (error) {
        if (error instanceof MapError) return json({ error: error.message }, error.status);
        console.error("Technology Map request failed", error);
        return json({ error: "The map is temporarily unavailable. Try again." }, 503);
      }
    },
  };
}
