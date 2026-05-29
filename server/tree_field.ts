import { readFileSync, statSync } from 'node:fs';
import type { Point2 } from '../shared/tree_avoidance.ts';

// Trunk obstacles dumped by the Isaac Sim spawner (core/tree_avoidance.py).
// Centers/radii are in stage-local terrain meters; clearance is added by the
// router, and canopyTopM gates avoidance off when the drone flies above the trees.
export type TreeFieldData = {
  centers: Point2[];
  radii: number[];
  canopyTopM: number;
  clearanceM: number;
  marginM: number;
};

type TreeFieldFile = {
  centers?: Array<[number, number]>;
  radii?: number[];
  canopyTopM?: number;
  clearanceM?: number;
  marginM?: number;
};

// Reads the dump fresh whenever it changes on disk (the spawner rewrites it on
// every scene spawn) and caches by mtime so drags don't hit the disk needlessly.
export class TreeFieldSource {
  private readonly path: string | null;
  private cached: TreeFieldData | null = null;
  private cachedMtimeMs = Number.NaN;

  constructor(path: string | null | undefined) {
    this.path = path ?? null;
  }

  get(): TreeFieldData | null {
    if (!this.path) {
      return null;
    }

    let mtimeMs: number;
    try {
      mtimeMs = statSync(this.path).mtimeMs;
    } catch {
      this.cached = null;
      this.cachedMtimeMs = Number.NaN;
      return null;
    }

    if (mtimeMs === this.cachedMtimeMs) {
      return this.cached;
    }
    this.cachedMtimeMs = mtimeMs;

    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as TreeFieldFile;
      const centers = (raw.centers ?? []).map(([x, y]) => ({ x, y }));
      const radii = raw.radii ?? [];
      if (centers.length === 0 || centers.length !== radii.length) {
        this.cached = null;
        return null;
      }
      this.cached = {
        centers,
        radii,
        canopyTopM: raw.canopyTopM ?? 30,
        clearanceM: raw.clearanceM ?? 1.5,
        marginM: raw.marginM ?? 0.1,
      };
    } catch (error) {
      console.warn(`Failed to read tree field from ${this.path}:`, error);
      this.cached = null;
    }
    return this.cached;
  }
}
