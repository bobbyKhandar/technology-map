import test from "node:test";
import assert from "node:assert/strict";
import { layoutNetwork } from "../web/map-layout.js";

test("overview positions every node without stacking bubbles", () => {
  const branches = ["programming", "design", "data", "delivery"].map((id) => ({ id }));
  const children = Array.from({ length: 12 }, (_, i) => ({ id: "topic-" + i, depth: 2 }));
  const childrenByParent = new Map([["root", branches], ["programming", children]]);
  const topics = [branches[0], ...children, ...branches.slice(1)];

  for (const width of [296, 880]) {
    const points = layoutNetwork({ focusId: "root", childrenByParent, topics, width, height: 440 });
    assert.equal(points.size, topics.length + 1);
    assert.deepEqual(points.get("root"), { x: width / 2, y: 220 });
    const positions = [...points.values()];
    for (const [index, node] of positions.entries()) {
      assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
      for (const other of positions.slice(index + 1)) {
        assert.ok(Math.hypot(node.x - other.x, node.y - other.y) >= 94 - 1e-8);
      }
    }
  }
});
