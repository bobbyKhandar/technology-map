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
