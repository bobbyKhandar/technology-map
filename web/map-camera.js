const minZoom = 0.25;
const maxZoom = 2.25;
const zoomStep = 1.2;

export function createMapCamera(board, tree, { reset, zoomIn, zoomOut, zoomValue }) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map();
  let scale = 1;
  let offset = { x: 0, y: 0 };
  let origin = { x: 0, y: 0 };
  let center = { x: 0, y: 0 };
  let positioned = false;
  let dragging = false;
  let suppressClick = false;

  function paint() {
    const x = center.x + offset.x - origin.x * scale;
    const y = center.y + offset.y - origin.y * scale;
    tree.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    board.style.backgroundPosition = `${x % 20}px ${y % 20}px`;
    zoomValue.textContent = Math.round(scale * 100) + "%";
    zoomIn.disabled = scale === maxZoom;
    zoomOut.disabled = scale === minZoom;
  }

  function move(x, y) {
    offset.x += x;
    offset.y += y;
  }

  function zoomAt(amount, point = center) {
    const next = Math.min(maxZoom, Math.max(minZoom, amount));
    const ratio = next / scale;
    offset.x = point.x - center.x + (center.x + offset.x - point.x) * ratio;
    offset.y = point.y - center.y + (center.y + offset.y - point.y) * ratio;
    scale = next;
  }

  function resetView() {
    offset = { x: 0, y: 0 };
    scale = 1;
    paint();
  }

  function nodePoint(node, relativeTo) {
    const rect = node.getBoundingClientRect();
    const relative = relativeTo.getBoundingClientRect();
    return { x: rect.left - relative.left + rect.width / 2, y: rect.top - relative.top + rect.height / 2 };
  }

  function layout(root, vertical, pin) {
    if (!board.clientWidth || !board.clientHeight) return;
    center = { x: board.clientWidth / 2, y: board.clientHeight / 2 };
    if (!positioned && vertical) offset.y = Math.min(87 - center.y, 0);
    positioned = true;
    const rootPoint = nodePoint(root, tree);
    origin = { x: rootPoint.x / scale, y: rootPoint.y / scale };
    if (pin) {
      const point = nodePoint(pin.node, tree);
      offset = { x: pin.at.x - center.x - point.x + rootPoint.x, y: pin.at.y - center.y - point.y + rootPoint.y };
    }
    paint();
  }

  function point(clientX, clientY) {
    const rect = board.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function gesture() {
    const [a, b] = pointers.values();
    if (!b) return a;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  function startDrag() {
    dragging = true;
    suppressClick = true;
    board.classList.toggle("is-dragging", true);
    for (const id of pointers.keys()) board.setPointerCapture(id);
  }

  board.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (!pointers.size) suppressClick = false;
    const position = point(event.clientX, event.clientY);
    pointers.set(event.pointerId, { ...position, start: position });
    if (pointers.size === 2 || event.button === 1) {
      event.preventDefault();
      startDrag();
    }
  }, { signal });

  board.addEventListener("pointermove", (event) => {
    const current = pointers.get(event.pointerId);
    if (!current) return;
    const previous = gesture();
    const position = point(event.clientX, event.clientY);
    if (!dragging && Math.hypot(position.x - current.start.x, position.y - current.start.y) < 5) return;
    if (!dragging) startDrag();
    pointers.set(event.pointerId, { ...position, start: current.start });
    const next = gesture();
    move(next.x - previous.x, next.y - previous.y);
    if (previous.distance > 0 && next.distance > 0) zoomAt(scale * next.distance / previous.distance, next);
    paint();
  }, { signal });

  function endPointer(event) {
    pointers.delete(event.pointerId);
    if (pointers.size === 0) {
      dragging = false;
      board.classList.toggle("is-dragging", false);
    }
  }

  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"]) {
    board.addEventListener(type, (event) => {
      if (type === "lostpointercapture" && event.target !== board) return;
      if (type !== "pointerleave" || !board.hasPointerCapture(event.pointerId)) endPointer(event);
    }, { signal });
  }
  board.addEventListener("dragstart", (event) => event.preventDefault(), { signal });
  board.addEventListener("click", (event) => {
    if (suppressClick && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
    }
  }, { signal, capture: true });

  board.addEventListener("wheel", (event) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? board.clientHeight : 1;
    if (event.ctrlKey || event.metaKey) {
      zoomAt(scale * Math.exp(-event.deltaY * unit * 0.005), point(event.clientX, event.clientY));
    } else {
      const sideways = event.shiftKey && event.deltaX === 0;
      move(-(sideways ? event.deltaY : event.deltaX) * unit, sideways ? 0 : -event.deltaY * unit);
    }
    paint();
  }, { signal, passive: false });

  board.addEventListener("keydown", (event) => {
    if (event.target !== board) return;
    switch (event.key) {
      case "ArrowLeft": move(60, 0); break;
      case "ArrowRight": move(-60, 0); break;
      case "ArrowUp": move(0, 60); break;
      case "ArrowDown": move(0, -60); break;
      case "+": case "=": zoomAt(scale * zoomStep); break;
      case "-": zoomAt(scale / zoomStep); break;
      case "Home": resetView(); break;
      default: return;
    }
    event.preventDefault();
    paint();
  }, { signal });

  board.addEventListener("focusin", (event) => {
    if (event.target === board || !event.target.matches(":focus-visible")) return;
    const { x, y } = nodePoint(event.target, board);
    const within = (value, limit) => Math.min(limit - 28, Math.max(28, value));
    move(within(x, board.clientWidth) - x, within(y, board.clientHeight) - y);
    paint();
  }, { signal });

  reset.addEventListener("click", resetView, { signal });
  zoomIn.addEventListener("click", () => { zoomAt(scale * zoomStep); paint(); }, { signal });
  zoomOut.addEventListener("click", () => { zoomAt(scale / zoomStep); paint(); }, { signal });

  return {
    layout,
    pin: (node) => nodePoint(node, board),
    get scale() { return scale; },
    destroy: () => listeners.abort(),
  };
}
