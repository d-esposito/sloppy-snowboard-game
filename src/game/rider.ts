import type { Input } from './input';

const MAX_SPEED = 640;
const BASE_ACCEL = 130;
const CARVE_SPEED = 110;
const CARVE_RESPONSIVENESS = 6;
const CARVE_SPEED_PENALTY = 0.4;
const AIR_DRAG = 0.05;
const GROUND_DRAG = 0.2;
const GRAVITY = 1050;
const JUMP_IMPULSE = 220;
const KICKER_LAUNCH = 640;
const MIN_LANDING_SPEED = 120;

/**
 * Lateral carve state driven by left/right input. Used to drive both
 * turning and a visual lean on the board.
 */
export type CarveState = -1 | 0 | 1;

export interface TrickState {
  /** Accumulated spin in radians since leaving the ground. */
  spin: number;
  /** Whether grab is currently held. */
  grabbing: boolean;
  /** Total time grab was held during this air in seconds. */
  grabTime: number;
  /** Timestamp when current air started. */
  airStartedAt: number;
  /** Peak height above ground reached this air. */
  peakAirY: number;
}

export class Rider {
  x = 0;
  z = 0;
  /** World-up height when airborne; 0 when on the ground. */
  airY = 0;
  /** Forward (down-mountain) speed. */
  speed = 240;
  /** Lateral velocity, induced by carving. */
  vx = 0;
  /** Vertical velocity while airborne. */
  vy = 0;
  /** Carve input (-1, 0, +1). */
  carve: CarveState = 0;
  /** Board yaw/lean in radians; used for rendering. */
  yaw = 0;
  /** Accumulated trick spin while airborne. */
  trick: TrickState = {
    spin: 0,
    grabbing: false,
    grabTime: 0,
    airStartedAt: 0,
    peakAirY: 0
  };
  /** Whether the rider is currently airborne. */
  airborne = false;
  /** True after crashing — the rider is disabled pending restart. */
  crashed = false;

  /**
   * Reset all transient state for a fresh run.
   */
  reset(): void {
    this.x = 0;
    this.z = 0;
    this.airY = 0;
    this.speed = 240;
    this.vx = 0;
    this.vy = 0;
    this.carve = 0;
    this.yaw = 0;
    this.airborne = false;
    this.crashed = false;
    this.trick = {
      spin: 0,
      grabbing: false,
      grabTime: 0,
      airStartedAt: 0,
      peakAirY: 0
    };
  }

  /**
   * Advance the rider by one physics step.
   *
   * @param dt Seconds since the last frame.
   * @param input Keyboard input tracker.
   * @param slopeBoost Multiplier >= 1 representing local slope gain.
   */
  update(dt: number, input: Input, slopeBoost: number): void {
    if (this.crashed) {
      // Decelerate to a stop after crash so the scene slows nicely.
      this.speed = Math.max(0, this.speed - 500 * dt);
      this.z += this.speed * dt;
      this.x += this.vx * dt;
      this.vx *= 1 - Math.min(1, dt * 4);
      return;
    }

    const left = input.isAnyDown(['KeyA', 'ArrowLeft']);
    const right = input.isAnyDown(['KeyD', 'ArrowRight']);
    this.carve = left && !right ? -1 : right && !left ? 1 : 0;

    // Forward acceleration from gravity along the slope.
    const accel = BASE_ACCEL * slopeBoost;
    this.speed += accel * dt;

    // Drag — stronger when on-ground so air feels floaty.
    const drag = this.airborne ? AIR_DRAG : GROUND_DRAG;
    this.speed -= this.speed * drag * dt;

    // Carving slows forward speed slightly and produces lateral velocity.
    if (!this.airborne) {
      const carveAmount = this.carve;
      // Ease lateral velocity toward the carve target instead of snapping,
      // so tapping a direction doesn't immediately teleport the rider.
      const targetVx = carveAmount * CARVE_SPEED;
      const blend = Math.min(1, dt * CARVE_RESPONSIVENESS);
      this.vx += (targetVx - this.vx) * blend;
      if (carveAmount !== 0) {
        this.speed -= this.speed * CARVE_SPEED_PENALTY * dt;
      }
      const targetYaw = carveAmount * 0.45;
      this.yaw += (targetYaw - this.yaw) * Math.min(1, dt * 10);
    } else {
      // In the air, maintain lateral velocity but dampen slightly.
      this.vx *= 1 - Math.min(1, dt * 0.7);
    }

    if (this.speed > MAX_SPEED) {
      this.speed = MAX_SPEED;
    }
    if (this.speed < 30) {
      this.speed = 30;
    }

    // Advance world position.
    this.z += this.speed * dt;
    this.x += this.vx * dt;

    // Airborne physics.
    if (this.airborne) {
      this.vy -= GRAVITY * dt;
      this.airY += this.vy * dt;
      if (this.airY > this.trick.peakAirY) {
        this.trick.peakAirY = this.airY;
      }

      // Spin control: J = spin left (negative), K = spin right (positive).
      const spinLeft = input.isAnyDown(['KeyJ']);
      const spinRight = input.isAnyDown(['KeyK']);
      const spinRate = 6.5;
      if (spinLeft && !spinRight) {
        this.trick.spin -= spinRate * dt;
        this.yaw -= spinRate * dt;
      }
      if (spinRight && !spinLeft) {
        this.trick.spin += spinRate * dt;
        this.yaw += spinRate * dt;
      }

      // Grab modifies yaw wobble slightly and accrues grab time.
      this.trick.grabbing = input.isAnyDown(['KeyL']);
      if (this.trick.grabbing) {
        this.trick.grabTime += dt;
      }

      if (this.airY <= 0) {
        this.airY = 0;
        this.airborne = false;
      }
    } else {
      this.airY = 0;
      this.vy = 0;
    }
  }

  /**
   * Attempt to pop off the ground with an ollie. Returns true if a jump
   * was initiated (false if already airborne).
   */
  ollie(now: number): boolean {
    if (this.airborne) {
      return false;
    }
    this.airborne = true;
    this.vy = JUMP_IMPULSE;
    this.trick = {
      spin: 0,
      grabbing: false,
      grabTime: 0,
      airStartedAt: now,
      peakAirY: 0
    };
    return true;
  }

  /**
   * Trigger a bigger launch from a kicker. Adds on top of any existing
   * vertical velocity so chained pops off of kickers feel powerful.
   */
  launchFromKicker(now: number): void {
    const wasAirborne = this.airborne;
    this.airborne = true;
    // Ramps are the true air source — override any in-progress ollie with
    // the full kicker velocity instead of stacking on top.
    this.vy = Math.max(this.vy, KICKER_LAUNCH);
    this.speed = Math.min(MAX_SPEED, this.speed * 1.05 + 40);
    if (!wasAirborne) {
      this.trick = {
        spin: 0,
        grabbing: false,
        grabTime: 0,
        airStartedAt: now,
        peakAirY: 0
      };
    }
  }

  /**
   * Return true if the rider's landing was clean (feet mostly under them
   * relative to full rotations). This allows some forgiveness.
   */
  landingIsClean(): boolean {
    const spins = Math.abs(this.trick.spin) / (Math.PI * 2);
    // Accept if we are within 25% of a full rotation.
    const nearestFull = Math.round(spins);
    return Math.abs(spins - nearestFull) <= 0.25;
  }

  /**
   * Begin a crash sequence — the rider stays in world but is frozen in
   * terms of input control.
   */
  crash(): void {
    this.crashed = true;
    this.airborne = false;
    this.airY = 0;
    this.vy = 0;
  }

  /**
   * Minimum forward speed after a sketchy landing so a bail still feels
   * punishing without dropping to zero unfairly.
   */
  static minLandingSpeed(): number {
    return MIN_LANDING_SPEED;
  }
}
