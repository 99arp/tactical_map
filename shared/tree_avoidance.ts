// Geometric tree avoidance ported from core/tree_avoidance.py (Isaac side).
// Detour a straight leg around known trunk discs by inserting a waypoint just
// outside the first blocking trunk, then re-checking the new sub-legs. Pure 2D
// geometry in stage-local meters; no obstacles -> just [goal].

export type Point2 = { x: number; y: number };

export type RouteOptions = {
  clearance?: number;
  margin?: number;
  maxWaypoints?: number;
};

type Blocker = { center: Point2; radius: number };

export function routeAround(
  start: Point2,
  goal: Point2,
  centers: ReadonlyArray<Point2>,
  radii: ReadonlyArray<number>,
  options: RouteOptions = {},
): Point2[] {
  const clearance = options.clearance ?? 0.5;
  const margin = options.margin ?? 0.1;
  const maxWaypoints = options.maxWaypoints ?? 24;

  if (centers.length === 0) {
    return [{ x: goal.x, y: goal.y }];
  }
  const eff = radii.map((r) => r + clearance);

  // Best effort: a goal inside a trunk's clearance disc is unreachable, so aim
  // for the nearest point just outside instead of driving into the trunk.
  const target = nearestFreePoint(goal, start, centers, eff, margin);

  const result: Point2[] = [];
  let a: Point2 = { x: start.x, y: start.y };
  const targets: Point2[] = [{ x: target.x, y: target.y }];
  let guard = 0;
  while (targets.length > 0 && guard < maxWaypoints) {
    guard += 1;
    const b = targets[targets.length - 1];
    const blocker = firstBlocking(a, b, centers, eff);
    if (!blocker) {
      result.push({ x: b.x, y: b.y });
      a = b;
      targets.pop();
    } else {
      targets.push(detourPoint(a, b, blocker.center, blocker.radius, margin));
    }
  }

  if (guard >= maxWaypoints) {
    // Dense thicket we could not resolve; fall back to the best-effort target.
    return [{ x: target.x, y: target.y }];
  }
  return result;
}

// Push `p` just outside any trunk disc it lies inside, toward open space.
// Iterates because one disc's boundary can fall inside an overlapping neighbour;
// each step escapes the disc `p` penetrates deepest.
function nearestFreePoint(
  p: Point2,
  a: Point2,
  centers: ReadonlyArray<Point2>,
  eff: ReadonlyArray<number>,
  margin: number,
  maxIter = 8,
): Point2 {
  let px = p.x;
  let py = p.y;
  for (let iter = 0; iter < maxIter; iter += 1) {
    let k = -1;
    let deepest = 0;
    for (let i = 0; i < centers.length; i += 1) {
      const pen = Math.hypot(centers[i].x - px, centers[i].y - py) - eff[i];
      if (pen < 0 && pen < deepest) {
        deepest = pen;
        k = i;
      }
    }
    if (k < 0) {
      return { x: px, y: py };
    }
    const c = centers[k];
    let vx = px - c.x;
    let vy = py - c.y;
    let n = Math.hypot(vx, vy);
    if (n < 1e-9) {
      // p is at the trunk center: step out toward the approach side.
      vx = a.x - c.x;
      vy = a.y - c.y;
      n = Math.hypot(vx, vy);
      if (n < 1e-9) {
        vx = 1;
        vy = 0;
        n = 1;
      }
    }
    px = c.x + (vx / n) * (eff[k] + margin);
    py = c.y + (vy / n) * (eff[k] + margin);
  }
  return { x: px, y: py };
}

// The blocking trunk nearest `a` along segment a->b, or null.
function firstBlocking(
  a: Point2,
  b: Point2,
  centers: ReadonlyArray<Point2>,
  eff: ReadonlyArray<number>,
): Blocker | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dd = dx * dx + dy * dy;
  if (dd < 1e-12) {
    return null;
  }
  let bestIdx = -1;
  let bestT = Infinity;
  for (let i = 0; i < centers.length; i += 1) {
    const c = centers[i];
    let t = ((c.x - a.x) * dx + (c.y - a.y) * dy) / dd;
    if (t < 0) {
      t = 0;
    } else if (t > 1) {
      t = 1;
    }
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const dist = Math.hypot(c.x - px, c.y - py);
    if (dist < eff[i] && t < bestT) {
      bestT = t;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) {
    return null;
  }
  return { center: centers[bestIdx], radius: eff[bestIdx] };
}

// A waypoint that clears trunk `c` (effective radius `r`) for the leg a->b,
// placed just past the trunk on the opposite side of the line from `c`.
function detourPoint(a: Point2, b: Point2, c: Point2, r: number, margin: number): Point2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dd = dx * dx + dy * dy;
  let t = dd > 1e-12 ? ((c.x - a.x) * dx + (c.y - a.y) * dy) / dd : 0;
  if (t < 0) {
    t = 0;
  } else if (t > 1) {
    t = 1;
  }
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  let sx = px - c.x;
  let sy = py - c.y;
  const n = Math.hypot(sx, sy);
  if (n < 1e-9) {
    // Path aims through the center: step off perpendicular to the segment.
    const perpX = -dy;
    const perpY = dx;
    const pn = Math.hypot(perpX, perpY);
    if (pn > 1e-9) {
      sx = perpX / pn;
      sy = perpY / pn;
    } else {
      sx = 1;
      sy = 0;
    }
  } else {
    sx /= n;
    sy /= n;
  }
  return { x: c.x + sx * (r + margin), y: c.y + sy * (r + margin) };
}
