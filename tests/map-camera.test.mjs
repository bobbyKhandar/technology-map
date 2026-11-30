import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");

class Control extends EventTarget {
  style = {};
  captured = new Set();
  clientWidth = 800;
  clientHeight = 500;
  classList = { toggle() {} };
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
}

function send(element, type, properties) {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, properties);
  element.dispatchEvent(event);
  return event;
}

test("the canvas pans beyond the map extents and Return to center restores the root and zoom", async () => {
  assert.match(html, /id="center-map"/, "Provide an accessible Return to center button");
  const { createMapCamera } = await import("../web/map-camera.js");
  const board = new Control();
  const tree = new Control();
  const reset = new Control();
  const zoomIn = new Control();
  const zoomOut = new Control();
  const zoomValue = new Control();
  const camera = createMapCamera(board, tree, { reset, zoomIn, zoomOut, zoomValue });
  const root = { getBoundingClientRect: () => ({ left: 140, top: 70, width: 120, height: 60 }) };

  camera.layout(root, false);
  const initial = tree.style.transform;
  assert.equal(initial, "translate3d(200px, 150px, 0) scale(1)");

  const wheel = send(board, "wheel", { deltaX: 40000, deltaY: -30000, deltaMode: 0 });
  assert.ok(wheel.defaultPrevented);
  assert.equal(tree.style.transform, "translate3d(-39800px, 30150px, 0) scale(1)");
  zoomIn.dispatchEvent(new Event("click"));
  assert.equal(zoomValue.textContent, "120%");

  reset.dispatchEvent(new Event("click"));
  assert.equal(tree.style.transform, initial);
  assert.equal(zoomValue.textContent, "100%");
  camera.destroy();
});

test("wheel zoom keeps the map point under the pointer", async () => {
  assert.match(html, /id="zoom-in"/);
  const { createMapCamera } = await import("../web/map-camera.js");
  const board = new Control();
  const tree = new Control();
  const controls = { reset: new Control(), zoomIn: new Control(), zoomOut: new Control(), zoomValue: new Control() };
  const camera = createMapCamera(board, tree, controls);
  camera.layout({ getBoundingClientRect: () => ({ left: 190, top: 90, width: 20, height: 20 }) }, false);
  send(board, "wheel", { deltaY: -1000, deltaMode: 0, ctrlKey: true, clientX: 600, clientY: 100 });
  assert.equal(tree.style.transform, "translate3d(-300px, 212.5px, 0) scale(2.25)");
  camera.destroy();
});

test("pinch zoom transitions to one-finger panning and suppresses a stray tap", async () => {
  const { createMapCamera } = await import("../web/map-camera.js");
  const board = new Control();
  const tree = new Control();
  const controls = { reset: new Control(), zoomIn: new Control(), zoomOut: new Control(), zoomValue: new Control() };
  const camera = createMapCamera(board, tree, controls);
  camera.layout({ getBoundingClientRect: () => ({ left: 190, top: 90, width: 20, height: 20 }) }, true);
  send(board, "pointerdown", { button: 0, pointerId: 1, clientX: 250, clientY: 200 });
  send(board, "pointerdown", { button: 0, pointerId: 2, clientX: 350, clientY: 200 });
  send(board, "pointermove", { pointerId: 2, clientX: 400, clientY: 200 });
  assert.equal(controls.zoomValue.textContent, "150%");
  send(board, "pointerup", { pointerId: 2 });
  const afterPinch = tree.style.transform;
  send(board, "pointermove", { pointerId: 1, clientX: 550, clientY: 200 });
  assert.notEqual(tree.style.transform, afterPinch);
  send(board, "pointerup", { pointerId: 1 });
  assert.ok(send(board, "click", { detail: 1 }).defaultPrevented);
  controls.reset.dispatchEvent(new Event("click"));
  assert.equal(tree.style.transform, "translate3d(200px, 150px, 0) scale(1)");
  camera.destroy();
});
