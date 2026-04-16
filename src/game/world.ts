import { Rng, hashSeed } from './rng';
import type { Chunk, Obstacle, ObstacleKind } from './types';

export const CHUNK_LENGTH = 320;
const MOUNTAIN_HALF_WIDTH = 520;
const CHUNKS_AHEAD = 6;
const CHUNKS_BEHIND = 2;

interface ObstacleBudget {
  kind: ObstacleKind;
  /** Average number of this obstacle per chunk. */
  count: number;
  /** Base radius in world units. */
  radius: number;
  /** Visual scale range [min, max]. */
  scaleRange: readonly [number, number];
}

const BASE_BUDGET: readonly ObstacleBudget[] = [
  { kind: 'tree', count: 6, radius: 14, scaleRange: [0.85, 1.6] },
  { kind: 'rock', count: 1.2, radius: 18, scaleRange: [0.8, 1.3] },
  { kind: 'kicker', count: 0.7, radius: 34, scaleRange: [0.9, 1.2] },
  { kind: 'rail', count: 0.3, radius: 10, scaleRange: [0.9, 1.1] },
  { kind: 'flag', count: 1.2, radius: 8, scaleRange: [1, 1] }
];

let nextObstacleId = 1;

/**
 * Procedural mountain manager. Chunks are generated lazily as the rider
 * moves down the slope and old chunks are discarded when far behind.
 */
export class World {
  readonly seed: number;
  private readonly chunks = new Map<number, Chunk>();

  constructor(seed: number) {
    this.seed = seed;
  }

  /**
   * Return the chunk index containing the given z coordinate.
   */
  chunkIndexAt(z: number): number {
    return Math.floor(z / CHUNK_LENGTH);
  }

  /**
   * Ensure chunks around the rider's z position are generated and prune
   * chunks that are far behind to keep memory bounded.
   */
  ensureAround(riderZ: number): void {
    const center = this.chunkIndexAt(riderZ);
    for (let i = center - CHUNKS_BEHIND; i <= center + CHUNKS_AHEAD; i += 1) {
      if (!this.chunks.has(i)) {
        this.chunks.set(i, this.generateChunk(i));
      }
    }
    for (const key of this.chunks.keys()) {
      if (key < center - CHUNKS_BEHIND - 1 || key > center + CHUNKS_AHEAD + 1) {
        this.chunks.delete(key);
      }
    }
  }

  /**
   * Return all currently loaded chunks sorted by index ascending.
   */
  loadedChunks(): Chunk[] {
    return Array.from(this.chunks.values()).sort((a, b) => a.index - b.index);
  }

  /**
   * Return obstacles within a world-z window, inclusive.
   */
  obstaclesInRange(minZ: number, maxZ: number): Obstacle[] {
    const minIdx = this.chunkIndexAt(minZ);
    const maxIdx = this.chunkIndexAt(maxZ);
    const out: Obstacle[] = [];
    for (let i = minIdx; i <= maxIdx; i += 1) {
      const chunk = this.chunks.get(i);
      if (!chunk) continue;
      for (const obstacle of chunk.obstacles) {
        if (obstacle.z >= minZ && obstacle.z <= maxZ) {
          out.push(obstacle);
        }
      }
    }
    return out;
  }

  /**
   * Center-line offset of the run at a given z. Creates a gently snaking
   * piste by summing a couple of low-frequency sinusoids seeded on the run.
   */
  centerlineX(z: number): number {
    const a = this.seed * 0.0001 + 13.37;
    const b = this.seed * 0.0002 + 7.91;
    return (
      Math.sin(z * 0.0022 + a) * 80 +
      Math.sin(z * 0.0009 + b) * 160 +
      Math.sin(z * 0.00037 - a) * 40
    );
  }

  /**
   * Local steepness multiplier blended across chunk boundaries so slope
   * changes feel smooth rather than stepped.
   */
  steepnessAt(z: number): number {
    const idx = this.chunkIndexAt(z);
    const a = this.chunks.get(idx)?.steepness ?? 1;
    const b = this.chunks.get(idx + 1)?.steepness ?? a;
    const t = (z - idx * CHUNK_LENGTH) / CHUNK_LENGTH;
    return a * (1 - t) + b * t;
  }

  /**
   * Generate a single chunk deterministically from the world seed.
   */
  private generateChunk(index: number): Chunk {
    const rng = new Rng(hashSeed(this.seed, index));
    const startZ = index * CHUNK_LENGTH;
    const endZ = startZ + CHUNK_LENGTH;

    // Early chunks are gentle to give the player a warm-up; later chunks can
    // ramp to steeper terrain.
    const difficulty = Math.min(1, Math.max(0, (index - 1) / 20));
    const steepness = 0.85 + rng.range(-0.12, 0.35) + difficulty * 0.25;

    const obstacles: Obstacle[] = [];
    for (const budget of BASE_BUDGET) {
      const desired = budget.count * (0.8 + difficulty * 0.5);
      const whole = Math.floor(desired);
      const remainder = desired - whole;
      const count = whole + (rng.chance(remainder) ? 1 : 0);

      for (let i = 0; i < count; i += 1) {
        const z = startZ + rng.range(0, CHUNK_LENGTH);
        const piste = this.centerlineX(z);
        const obstacle = this.makeObstacle(rng, budget, z, piste, difficulty);
        if (!obstacle) continue;

        // Drop-in safety zone: keep the first ~220 world units of the run
        // clear of hazards so the player has time to get their bearings.
        if (z < 220 && (obstacle.kind === 'tree' || obstacle.kind === 'rock')) {
          continue;
        }
        obstacles.push(obstacle);
      }
    }

    // Sort to make subsequent iteration in z-order cheap (painter's order).
    obstacles.sort((a, b) => a.z - b.z);

    return {
      index,
      startZ,
      endZ,
      steepness,
      obstacles
    };
  }

  /**
   * Build one obstacle with kind-specific placement logic.
   */
  private makeObstacle(
    rng: Rng,
    budget: ObstacleBudget,
    z: number,
    piste: number,
    difficulty: number
  ): Obstacle | null {
    const [minScale, maxScale] = budget.scaleRange;
    const scale = rng.range(minScale, maxScale);

    let x = 0;
    switch (budget.kind) {
      case 'tree': {
        // Trees live along the flanks of the piste, well clear of the
        // natural racing line. Rare singles creep closer for variety.
        const sideSign = rng.chance(0.5) ? -1 : 1;
        const sideBias = rng.range(160, MOUNTAIN_HALF_WIDTH);
        const jitter = rng.range(-20, 20);
        x = piste + sideSign * sideBias + jitter;
        if (rng.chance(0.03 + difficulty * 0.04)) {
          x = piste + sideSign * rng.range(90, 140);
        }
        break;
      }
      case 'rock': {
        x = piste + rng.range(-180, 180);
        break;
      }
      case 'kicker': {
        // Kickers sit near the piste so the player can naturally hit them.
        x = piste + rng.range(-90, 90);
        break;
      }
      case 'rail': {
        x = piste + rng.range(-60, 60);
        break;
      }
      case 'flag': {
        x = piste + rng.range(-120, 120);
        break;
      }
    }

    const radius = budget.radius * scale;
    return {
      id: nextObstacleId++,
      kind: budget.kind,
      x,
      z,
      radius,
      scale,
      hit: false
    };
  }
}
