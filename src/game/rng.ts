/**
 * Deterministic seeded pseudo-random number generator based on Mulberry32.
 *
 * Use this for procedural content so that a given seed always produces the
 * same mountain. Keeping generation deterministic per-chunk makes infinite
 * worlds stable regardless of the player's path.
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = (seed | 0) || 1;
  }

  /**
   * Return a float in [0, 1).
   */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Return a float in [min, max).
   */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /**
   * Return an integer in [min, max].
   */
  intRange(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /**
   * Return true with the given probability in [0, 1].
   */
  chance(probability: number): boolean {
    return this.next() < probability;
  }

  /**
   * Pick a random element from a non-empty array.
   */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Rng.pick called on empty array.');
    }
    return items[Math.floor(this.next() * items.length)]!;
  }
}

/**
 * Hash two integers into a deterministic 32-bit seed. Useful for combining a
 * world seed with a chunk index.
 */
export const hashSeed = (a: number, b: number): number => {
  let h = (a | 0) ^ Math.imul(b | 0, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};
