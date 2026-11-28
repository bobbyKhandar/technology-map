import { movedBranches, seedDependencies, seedTopics } from "./seed.js";

export const ROOT = "software-engineering";
export const MODES = ["theory", "practical"];
export const nameKey = (value) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

const sharedSeeds = new Set([
  ROOT, "programming", "system-design", "data-storage", "quality-delivery",
  "client-server", "networking", "software-testing", "version-control", "javascript",
]);
const practicalSeeds = new Set(["frontend", "backend", "data", "devops", "html", "css",
  "mindmap-web", "mindmap-structure", "mindmap-styling", "mindmap-behavior"]);
const extraTopics = [
  ["mindmap-web", "programming", "Web", "Build for browsers and web servers."],
  ["mindmap-structure", "mindmap-web", "Structure", "Give a web page meaningful structure."],
  ["mindmap-styling", "mindmap-web", "Styling", "Control how a page looks and adapts to different screens."],
  ["mindmap-behavior", "mindmap-web", "Behavior", "Make a web page respond to input and update as users interact."],
];

const starterNotes = {
  programming: `## Overview

Programming is the practice of describing a problem precisely enough that a computer can solve it. Model your inputs, decide what should happen, and check the result against examples.

## Key concepts

- **Data types** describe what a value represents and what you can do with it.
- **Control flow** decides what runs and when.
- **Functions and scope** organize steps and define which values each step can see.
- **Data Structures** organize values around operations such as lookup, insertion, and traversal.
- **Algorithms** describe how a problem is solved and how the cost grows.

## Try it

Write a function that counts repeated words. Test it with an empty input, a repeated word, and mixed capitalization. Compare keeping counts in a list of pairs with keeping them in a map that supports key lookup.

## Where to go next

Follow **Data Structures** in Theory to learn how to represent information, or follow **Web** in Practical to build a page. The branch links below follow the view you selected.`,
  "data-structures": `## Choose around the operations you need

A data structure represents information so common operations have predictable costs. Start by deciding what you need to do most often: look up a record, preserve order, find the next item, or visit connected items.

| Structure | Useful when | Trade-off |
| --- | --- | --- |
| Array | You need indexed access or ordered iteration | Inserting in the middle often shifts later values |
| Hash table | You frequently look up values by key | Collisions need handling and key order may not be useful |
| Tree | Data has a hierarchy or needs an ordered index | Unbalanced search trees can become slow |
| Graph | Relationships connect many items | Traversal needs a visited set when cycles are possible |

## Try it

Model a folder tree, then add shortcuts between folders. The shortcuts turn the tree into a graph. Compare the traversal with and without a visited set, and explain what happens when a shortcut makes a cycle.`,
  html: `## What HTML does

HTML gives a document meaning and structure. Use headings for the outline, links for navigation, buttons for actions, and form labels to describe fields. Browsers and assistive technologies use this structure.

## A small page

\`\`\`html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Field notes</title>
  </head>
  <body>
    <main>
      <h1>Field notes</h1>
      <p>My first structured page.</p>
    </main>
  </body>
</html>
\`\`\`

## Try it

Add a second section with an \`<h2>\` and a list. Navigate it with only the keyboard. Then add CSS for layout and JavaScript for behavior as you explore the neighboring Practical branches.`,
};

export async function readLegacyCatalog(db, owner) {
  if (!db) throw new Error("Missing the D1 binding required to verify the legacy catalog.");
  const [topics, dependencies] = await db.batch([
    db.prepare(`SELECT id, parent_id, name, normalized_name, description, resources, position
      FROM graph_topics WHERE owner_id = ? ORDER BY position, id`).bind(owner),
    db.prepare(`SELECT source_id, target_id FROM graph_dependencies
      WHERE owner_id = ? ORDER BY source_id, target_id`).bind(owner),
  ]);
  return { topics: topics.results, dependencies: dependencies.results };
}

export function prepareCatalog({ topics = [], dependencies = [] } = {}) {
  const rows = new Map(topics.map((topic) => [topic.id, {
    ...topic,
    resources: typeof topic.resources === "string" ? JSON.parse(topic.resources) : topic.resources,
  }]));
  if (rows.size !== topics.length) throw new Error("Duplicate legacy topic ID.");
  const byParent = new Map();
  function index(row) {
    const siblings = byParent.get(row.parent_id) ?? new Map();
    siblings.set(row.normalized_name, row);
    byParent.set(row.parent_id, siblings);
  }
  for (const row of rows.values()) {
    if (!Array.isArray(row.resources)) throw new Error("Invalid legacy resources.");
    index(row);
  }
  const ids = new Map();
  const seedFor = new Map();
  function addSeed([id, parent, name, description, links = []], position) {
    if (parent && !ids.has(parent)) throw new Error("Starter topics must list parents before their children.");
    const parentId = parent ? ids.get(parent) : null;
    const key = nameKey(name);
    let row = rows.get(id) ?? (parent && byParent.get(parentId)?.get(key));
    if (!row) {
      row = { id, parent_id: parentId, name, normalized_name: key, description, position,
        resources: links.map(([label, url]) => ({ label, url })) };
      rows.set(id, row);
    }
    if (movedBranches.includes(id) && row.id === id && row.parent_id !== parentId) {
      const siblings = byParent.get(row.parent_id);
      if (siblings?.get(key) === row) siblings.delete(key);
      row.parent_id = parentId;
    }
    index(row);
    ids.set(id, row.id);
    seedFor.set(row.id, id);
  }
  seedTopics.forEach(addSeed);
  extraTopics.forEach((topic, i) => addSeed(topic, i));

  const allModes = new Map();
  const visiting = new Set();
  function modesFor(id) {
    if (allModes.has(id)) return allModes.get(id);
    if (!rows.has(id) || visiting.has(id)) throw new Error("Legacy topic ancestry is invalid.");
    visiting.add(id);
    const row = rows.get(id);
    const parentModes = row.parent_id ? modesFor(row.parent_id) : [];
    const seed = seedFor.get(id);
    let modes;
    if (id === ROOT || sharedSeeds.has(seed)) modes = MODES;
    else if (practicalSeeds.has(seed)) modes = ["practical"];
    else if (seed && parentModes.length === 2 && (
      seedFor.get(row.parent_id) === "javascript" || seedFor.get(row.parent_id) === "js-execution-model"
      || !sharedSeeds.has(seedFor.get(row.parent_id))
    )) modes = MODES;
    else modes = [parentModes.includes("theory") || !parentModes.length ? "theory" : "practical"];
    allModes.set(id, modes);
    visiting.delete(id);
    return modes;
  }
  const practicalParents = new Map([
    ["frontend", "mindmap-web"], ["html", "mindmap-structure"], ["css", "mindmap-styling"],
    ["javascript", "mindmap-behavior"],
  ]);
  for (const row of rows.values()) modesFor(row.id);
  const placements = [...rows.values()].flatMap((row) => modesFor(row.id).map((mode) => {
    const seed = seedFor.get(row.id);
    const override = mode === "practical" ? practicalParents.get(seed) : seed === "javascript" ? "programming" : undefined;
    let parentId = override ? ids.get(override) : row.parent_id;
    while (parentId && !modesFor(parentId).includes(mode)) parentId = rows.get(parentId).parent_id;
    if (!parentId && row.id !== ROOT) throw new Error("A topic has no path to the root.");
    return { topic_id: row.id, mode, parent_id: parentId, position: row.position };
  }));

  const edges = new Map();
  for (const [source, target] of [
    ...dependencies.map((edge) => [edge.source_id, edge.target_id]),
    ...seedDependencies.map(([source, target]) => [ids.get(source), ids.get(target)]),
  ]) {
    if (!rows.has(source) || !rows.has(target) || source === target) throw new Error("Invalid dependency in catalog.");
    edges.set(JSON.stringify([source, target]), { source_id: source, target_id: target });
  }
  const catalog = {
    topics: [...rows.values()].map(({ parent_id, position, ...topic }) => topic),
    placements,
    dependencies: [...edges.values()],
    notes: Object.entries(starterNotes).map(([id, body]) => ({ topic_id: ids.get(id), body })),
  };
  verifyCatalog(catalog);
  return catalog;
}

export function verifyCatalog({ topics, placements, dependencies }) {
  const ids = new Set(topics.map(({ id }) => id));
  const byMode = new Map(MODES.map((mode) => [mode, new Map()]));
  const placed = new Set();
  for (const { topic_id, mode, parent_id } of placements) {
    const tree = byMode.get(mode);
    if (!ids.has(topic_id) || !tree || tree.has(topic_id)) throw new Error("Invalid topic placement.");
    tree.set(topic_id, parent_id);
    placed.add(topic_id);
  }
  if (placed.size !== ids.size || ids.size !== topics.length) throw new Error("A topic is missing from the map.");
  for (const tree of byMode.values()) {
    if (tree.get(ROOT) !== null) throw new Error("A map has no root.");
    const reached = new Set([ROOT]);
    for (const id of tree.keys()) {
      const path = new Set();
      let at = id;
      while (!reached.has(at)) {
        if (!tree.has(at) || path.has(at)) throw new Error("A topic has an invalid path to the root.");
        path.add(at);
        at = tree.get(at);
      }
      for (const item of path) reached.add(item);
    }
  }
  if (dependencies.some(({ source_id, target_id }) => !ids.has(source_id) || !ids.has(target_id))) {
    throw new Error("A dependency references a missing topic.");
  }
  return { topics: ids.size, placements: placements.length, dependencies: dependencies.length };
}
