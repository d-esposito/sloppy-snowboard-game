/**
 * World-space coordinate frame:
 *   x  — left/right across the slope (positive = rider's right).
 *   z  — down-mountain distance (positive = further down).
 *
 * The rider always moves in +z; the camera follows behind and above.
 * Height/air is tracked separately on the rider as `airY` in world units.
 */

export type ObstacleKind = 'tree' | 'rock' | 'kicker' | 'rail' | 'flag';

export interface Obstacle {
  id: number;
  kind: ObstacleKind;
  x: number;
  z: number;
  /** Half-width of hit footprint in world units. */
  radius: number;
  /** Visual scale multiplier for variety. */
  scale: number;
  /** Whether the obstacle has been consumed (kicker popped, flag passed). */
  hit: boolean;
}

export interface Chunk {
  index: number;
  startZ: number;
  endZ: number;
  /** Local slope steepness multiplier in roughly [0.7, 1.4]. */
  steepness: number;
  obstacles: Obstacle[];
}

export interface Particle {
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface TrickPopup {
  x: number;
  z: number;
  text: string;
  life: number;
  maxLife: number;
  value: number;
}

export interface GameOverResult {
  distance: number;
  score: number;
  best: number;
}

export interface GameHooks {
  onGameOver: (result: GameOverResult) => void;
  onStart: () => void;
}
