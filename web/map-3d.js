import {
  AmbientLight, BufferGeometry, Color, DirectionalLight, Float32BufferAttribute,
  InstancedMesh, LineBasicMaterial, LineDashedMaterial, LineSegments, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, Object3D, PerspectiveCamera, Scene,
  SphereGeometry, TorusGeometry, Vector3, WebGLRenderer,
} from "three";
import { createCircleIndex, detailLabelsAppearAt, labelsAppearAt, updateCaption } from "./map-layout.js";

const fieldOfView = 46;
const halfAngle = Math.tan(fieldOfView * Math.PI / 360);
const minimumZoom = .08;
const maximumZoom = 4;
const initialAzimuth = -.19;
const initialElevation = .13;

function depthOffset(id) {
  let hash = 0;
  for (const character of id) hash = Math.imul(31, hash) + character.codePointAt(0) | 0;
  return (hash >>> 0) % 997 / 996 - .5;
}

function toLineSet(points, edges, material) {
  const positions = [];
  const colors = [];
  const color = new Color();
  for (const edge of edges) {
    const from = points.get(edge.sourceId);
    const to = points.get(edge.targetId);
    if (!from || !to) continue;
    positions.push(...from.position.toArray(), ...to.position.toArray());
    color.set(edge.color);
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return new LineSegments(geometry, material).computeLineDistances();
}

export function createSpatialGraph(host, onContextLost) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) throw new Error("WebGL 2 is unavailable");
  canvas.className = "graph-renderer";
  canvas.setAttribute("aria-hidden", "true");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  host.querySelector("#surface").before(canvas);

  const camera = new PerspectiveCamera(fieldOfView, 1, .1, 100000);
  const scene = new Scene();
  const light = new DirectionalLight("#e1eeff", 1.9);
  light.position.set(-230, 220, 380);
  scene.add(new AmbientLight("#bed0ff", 1.25), light);

  const sphere = new SphereGeometry(1, 18, 12);
  const nodeMaterial = new MeshLambertMaterial();
  const branchMaterial = new LineBasicMaterial({ vertexColors: true, opacity: .62, transparent: true });
  const dependencyMaterial = new LineDashedMaterial({
    vertexColors: true, opacity: .83, transparent: true, dashSize: 5, gapSize: 6,
  });
  const selection = new Mesh(new TorusGeometry(1, .075, 8, 32), new MeshBasicMaterial({ color: "#e9e3ff" }));
  scene.add(selection);
  const points = new Map();
  const target = new Vector3();
  const offset = new Vector3();
  const projected = new Vector3();
  const transform = new Object3D();
  let azimuth = initialAzimuth;
  let elevation = initialElevation;
  let width = 1;
  let height = 1;
  let distance = 280;
  let homeDistance = distance;
  let layoutKey;
  let instances;
  let branches;
  let dependencies;
  let labelOrder = [];

  const onLoss = (event) => {
    event.preventDefault();
    onContextLost();
  };
  canvas.addEventListener("webglcontextlost", onLoss);

  function updateCamera() {
    const horizontal = Math.cos(elevation) * distance;
    offset.set(Math.sin(azimuth) * horizontal, Math.sin(elevation) * distance, Math.cos(azimuth) * horizontal);
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }

  function fit() {
    if (!points.size) return;
    target.set(0, 0, 0);
    for (const node of points.values()) target.add(node.position);
    target.multiplyScalar(1 / points.size);
    updateCamera();
    const inverse = camera.quaternion.clone().invert();
    const horizontal = halfAngle * camera.aspect * Math.max(.52, 1 - 115 / width);
    const vertical = halfAngle * Math.max(.65, 1 - 75 / height);
    distance = 32;
    for (const { position, radius } of points.values()) {
      projected.copy(position).sub(target).applyQuaternion(inverse);
      const dx = (Math.abs(projected.x) + radius) / horizontal;
      const dy = (Math.abs(projected.y) + radius) / vertical;
      distance = Math.max(distance, Math.max(dx, dy) + projected.z + radius);
    }
  }

  function reset() {
    azimuth = initialAzimuth;
    elevation = initialElevation;
    fit();
    homeDistance = distance;
  }

  function clearGraph() {
    if (instances) {
      scene.remove(instances, branches, dependencies);
      instances.dispose();
      branches.geometry.dispose();
      dependencies.geometry.dispose();
    }
    points.clear();
  }

  function setGraph(nodes, edges, nextWidth, nextHeight, focusId) {
    if (!nodes.length || !nextWidth || !nextHeight) return;
    const nextKey = JSON.stringify([focusId, nextWidth, nextHeight, nodes.map(({ id }) => id)]);
    const shouldFit = nextKey !== layoutKey;
    layoutKey = nextKey;
    if (width !== nextWidth || height !== nextHeight) {
      width = nextWidth;
      height = nextHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
    clearGraph();
    const origin = nodes[0];
    const depthRange = Math.min(190, Math.max(105, width * .45));
    const color = new Color();
    instances = new InstancedMesh(sphere, nodeMaterial, nodes.length);
    instances.frustumCulled = false;
    nodes.forEach(({ id, x, y, radius, color: tint, button, parentId }, index) => {
      const parent = points.get(parentId);
      const z = index ? (parent?.position.z ?? 0) * .64 + depthOffset(id) * depthRange : 0;
      transform.position.set(x - origin.x, origin.y - y, z);
      transform.scale.setScalar(radius);
      transform.updateMatrix();
      instances.setMatrixAt(index, transform.matrix);
      instances.setColorAt(index, color.set(tint));
      points.set(id, {
        button, position: transform.position.clone(), radius, index, overlapped: false,
        depth: Number(button.dataset.depth), nameLength: button.textContent.length,
      });
    });
    labelOrder = [...points.values()].sort((a, b) => a.depth - b.depth);
    branches = toLineSet(points, edges.branches, branchMaterial);
    dependencies = toLineSet(points, edges.dependencies, dependencyMaterial);
    scene.add(instances, branches, dependencies);
    if (shouldFit) reset();
  }

  function render(selectedId, showDependencies) {
    if (!instances) return;
    updateCamera();
    const selected = points.get(selectedId);
    selection.visible = Boolean(selected);
    if (selected) {
      selection.position.copy(selected.position);
      selection.quaternion.copy(camera.quaternion);
      selection.scale.setScalar(selected.radius * 1.48);
    }
    dependencies.visible = showDependencies;
    const matrix = camera.matrixWorldInverse.elements;
    const scale = zoomScale();
    const focused = labelOrder.find(({ button }) => button === document.activeElement && button.matches(":focus-visible"));
    for (const node of labelOrder) {
      const { position, radius, button } = node;
      projected.copy(position).project(camera);
      const visible = projected.z >= -1 && projected.z <= 1;
      const depth = matrix[2] * position.x + matrix[6] * position.y + matrix[10] * position.z + matrix[14];
      node.x = visible ? (projected.x + 1) * width / 2 : -10000;
      node.y = visible ? (1 - projected.y) * height / 2 : -10000;
      node.cameraDistance = Math.max(1, -depth);
      node.radiusPx = radius * height / (2 * halfAngle * node.cameraDistance);
      node.visible = visible;
      button.style.setProperty("--x", node.x + "px");
      button.style.setProperty("--y", node.y + "px");
      button.style.setProperty("--depth-order", Math.round(999 / (1 + Math.max(0, -depth) / 400)));
    }

    // Depth keeps spheres apart in space. This pass also prevents overlapping silhouettes when orbiting.
    const bubbles = createCircleIndex(32);
    const priority = (node) => node === focused ? 0 : node === selected ? 1 : 2;
    const nearestFirst = [...labelOrder].sort((a, b) => priority(a) - priority(b) || a.cameraDistance - b.cameraDistance);
    let instancesChanged = false;
    for (const node of nearestFirst) {
      const { x, y, radiusPx } = node;
      const radius = Math.min(Math.hypot(width, height), radiusPx * (node === selected ? 1.56 : 1.12) + 1);
      const inFrame = node.visible && x + radius >= 0 && x - radius <= width && y + radius >= 0 && y - radius <= height;
      const overlapped = inFrame && bubbles.overlaps(x, y, radius);
      if (inFrame && !overlapped) bubbles.insert(x, y, radius);
      node.button.classList.toggle("is-overlapped", overlapped);
      if (overlapped !== node.overlapped) {
        node.overlapped = overlapped;
        transform.position.copy(node.position);
        transform.scale.setScalar(overlapped ? 0 : node.radius);
        transform.updateMatrix();
        instances.setMatrixAt(node.index, transform.matrix);
        instancesChanged = true;
      }
    }
    if (instancesChanged) instances.instanceMatrix.needsUpdate = true;
    selection.visible = Boolean(selected && !selected.overlapped);

    const occupied = [];
    const captionsFirst = [...labelOrder].sort((a, b) => priority(a) - priority(b) || a.depth - b.depth);
    for (const node of captionsFirst) {
      const { x, y, button } = node;
      const { size, gap } = updateCaption(button, homeDistance / node.cameraDistance, 1, node.radiusPx);
      const textWidth = node.nameLength * size * .55 + 10;
      const labelWidth = Math.min(node.depth ? 132 : 166, textWidth);
      const labelHeight = size * 1.25 * Math.ceil(textWidth / labelWidth) + 4;
      const left = x - labelWidth / 2 - 2;
      const right = x + labelWidth / 2 + 2;
      const top = y + gap;
      const bottom = top + labelHeight + 2;
      const hiddenByZoom = node !== focused && (scale <= labelsAppearAt || (node !== selected && node.depth > 2 && scale < detailLabelsAppearAt));
      const offscreen = node.overlapped || right < 0 || left > width || bottom < 0 || top > height;
      const crowded = !offscreen && !hiddenByZoom && occupied.some((item) => (
        item.left < right && left < item.right && item.top < bottom && top < item.bottom
      ));
      button.classList.toggle("is-label-crowded", crowded);
      if (!crowded && !offscreen && !hiddenByZoom) occupied.push({ left, right, top, bottom });
    }
    renderer.render(scene, camera);
  }

  function rotate(dx, dy) {
    azimuth -= dx * .008;
    elevation = Math.max(-1.43, Math.min(1.43, elevation + dy * .008));
  }

  function pan(dx, dy) {
    updateCamera();
    const scale = distance * halfAngle * 2 / height;
    target.add(offset.set(-dx * scale, dy * scale, 0).applyQuaternion(camera.quaternion));
  }

  function zoom(factor) {
    distance = Math.max(homeDistance / maximumZoom, Math.min(homeDistance / minimumZoom, distance / factor));
  }

  const zoomScale = () => homeDistance / distance;

  function center(id) {
    const node = points.get(id);
    if (node) target.copy(node.position);
  }

  function dispose() {
    canvas.removeEventListener("webglcontextlost", onLoss);
    canvas.remove();
    clearGraph();
    sphere.dispose();
    nodeMaterial.dispose();
    branchMaterial.dispose();
    dependencyMaterial.dispose();
    selection.geometry.dispose();
    selection.material.dispose();
    renderer.dispose();
  }

  return {
    canvas, setGraph, render, reset, fit, rotate, pan, zoom, center, dispose,
    get scale() { return zoomScale(); },
    get atMinimumZoom() { return distance >= homeDistance / minimumZoom; },
  };
}
