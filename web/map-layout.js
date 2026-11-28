export function createCircleIndex(cellSize) {
  const cells = new Map();
  let largestRadius = 0;

  function insert(x, y, radius) {
    const key = Math.floor(x / cellSize) + "/" + Math.floor(y / cellSize);
    const cell = cells.get(key) ?? [];
    cell.push({ x, y, radius });
    cells.set(key, cell);
    largestRadius = Math.max(largestRadius, radius);
  }

  function overlaps(x, y, radius) {
    const reach = radius + largestRadius;
    const left = Math.floor((x - reach) / cellSize);
    const right = Math.floor((x + reach) / cellSize);
    const top = Math.floor((y - reach) / cellSize);
    const bottom = Math.floor((y + reach) / cellSize);
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        for (const other of cells.get(column + "/" + row) ?? []) {
          if ((x - other.x) ** 2 + (y - other.y) ** 2 < (radius + other.radius) ** 2) return true;
        }
      }
    }
    return false;
  }

  return { insert, overlaps };
}

export function placeBubble(index, x, y, angle, clearance) {
  let availableX = x;
  let availableY = y;
  // Keep the proposed position when possible, then search increasingly wide rings around it.
  for (let ring = 1; index.overlaps(availableX, availableY, clearance); ring++) {
    const samples = ring * 8;
    for (let step = 0; step < samples; step++) {
      const direction = angle + step * 2 * Math.PI / samples;
      availableX = x + Math.cos(direction) * ring * clearance;
      availableY = y + Math.sin(direction) * ring * clearance;
      if (!index.overlaps(availableX, availableY, clearance)) break;
    }
  }
  index.insert(availableX, availableY, clearance);
  return { x: availableX, y: availableY, angle };
}

export function layoutNetwork({ focusId, childrenByParent, topics, width, height }) {
  const clearance = 47;
  const occupied = createCircleIndex(clearance * 2);
  const center = { x: width / 2, y: height / 2 };
  occupied.insert(center.x, center.y, clearance);
  const points = new Map([[focusId, center]]);
  const main = childrenByParent.get(focusId) ?? [];
  const compass = {
    1: [Math.PI / 2],
    2: [Math.PI * .8, Math.PI * .2],
    3: [-Math.PI * .75, -Math.PI * .25, Math.PI / 2],
    4: [-Math.PI * .75, -Math.PI * .25, Math.PI * .75, Math.PI * .25],
  };
  main.forEach((topic, index) => {
    const angle = compass[main.length]?.[index] ?? -Math.PI / 2 + index * Math.PI * 2 / main.length;
    const minimumRadius = main.length > 4 ? main.length * clearance / Math.PI : 0;
    const rx = Math.max(minimumRadius, Math.min(width * .42, 318));
    const ry = Math.max(minimumRadius, Math.min(height * .37, 246));
    points.set(topic.id, placeBubble(occupied,
      center.x + Math.cos(angle) * rx,
      center.y + Math.sin(angle) * ry,
      angle, clearance,
    ));
  });
  for (const topic of topics) {
    const parent = points.get(topic.id);
    const children = childrenByParent.get(topic.id) ?? [];
    const spread = Math.min(2.75, .9 + children.length * .35);
    const distance = Math.min(260, 140 + children.length * 12);
    children.forEach((child, indexInBranch) => {
      const bend = children.length === 1 ? ((topic.depth ?? 1) % 2 ? .23 : -.23) : 0;
      const fraction = children.length === 1 ? .5 : indexInBranch / (children.length - 1);
      const angle = parent.angle + (fraction - .5) * spread + bend;
      const gap = distance + (indexInBranch % 2) * 24;
      points.set(child.id, placeBubble(occupied,
        parent.x + Math.cos(angle) * gap,
        parent.y + Math.sin(angle) * gap,
        angle, clearance,
      ));
    });
  }
  return points;
}

export const labelsAppearAt = .7;
export const detailLabelsAppearAt = 1.22;

export function updateCaption(button, bubbleScale, surfaceScale, radius) {
  const baseSize = button.classList.contains("central") ? 13 : 12;
  const size = Math.max(11, Math.min(16, baseSize * bubbleScale));
  const gap = radius + 6 / surfaceScale;
  button.style.setProperty("--caption-size", size + "px");
  button.style.setProperty("--caption-gap", gap + "px");
  return { size, gap };
}
