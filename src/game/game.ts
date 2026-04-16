import { Input } from './input';
import { Renderer } from './render';
import { Rider } from './rider';
import { World } from './world';
import type { GameHooks, Obstacle, Particle, TrickPopup } from './types';

const BEST_STORAGE_KEY = 'alpine-dusk:best';
const COMBO_WINDOW_S = 2.2;
const BASE_TRICK_SCORE = 120;

interface HudElements {
  speed: HTMLElement;
  distance: HTMLElement;
  score: HTMLElement;
  combo: HTMLElement;
  trick: HTMLElement;
}

/**
 * High-level orchestration: game loop, state transitions, collisions,
 * scoring, and effects.
 */
export class Game {
  private readonly renderer: Renderer;
  private readonly input: Input;
  private world: World;
  private rider: Rider;
  private lastTime = 0;
  private elapsed = 0;
  private particles: Particle[] = [];
  private popups: TrickPopup[] = [];
  private score = 0;
  private comboMultiplier = 1;
  private lastTrickAt = -Infinity;
  private best: number;
  private started = false;
  private readonly hud: HudElements | null;
  private lastAirLabelAt = -Infinity;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly hooks: GameHooks
  ) {
    this.renderer = new Renderer(canvas);
    this.input = new Input(window);
    this.world = new World(Math.floor(Math.random() * 1e9));
    this.rider = new Rider();
    const saved = Number.parseInt(
      localStorage.getItem(BEST_STORAGE_KEY) ?? '0',
      10
    );
    this.best = Number.isFinite(saved) ? saved : 0;

    const speed = document.getElementById('hud-speed');
    const distance = document.getElementById('hud-distance');
    const score = document.getElementById('hud-score');
    const combo = document.getElementById('hud-combo');
    const trick = document.getElementById('hud-trick');
    this.hud =
      speed && distance && score && combo && trick
        ? { speed, distance, score, combo, trick }
        : null;
  }

  /**
   * Initialize canvas sizing and start the render loop in "idle" mode so
   * the start screen shows a living backdrop instead of a static frame.
   */
  boot(): void {
    this.renderer.resize();
    window.addEventListener('resize', () => this.renderer.resize());
    this.lastTime = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.tick(dt);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /**
   * Return whether a run is currently in progress (not crashed).
   */
  isRunning(): boolean {
    return this.started && !this.rider.crashed;
  }

  /**
   * Start or restart a run.
   */
  start(): void {
    this.world = new World(Math.floor(Math.random() * 1e9));
    this.rider.reset();
    this.particles.length = 0;
    this.popups.length = 0;
    this.score = 0;
    this.comboMultiplier = 1;
    this.lastTrickAt = -Infinity;
    this.started = true;
    this.hooks.onStart();
  }

  /**
   * Single tick of simulation + render.
   */
  private tick(dt: number): void {
    this.elapsed += dt;

    if (this.started && !this.rider.crashed) {
      this.updateSimulation(dt);
    } else if (!this.started) {
      // Idle drift so the backdrop has life on the start screen.
      this.rider.z += 120 * dt;
      this.rider.x = Math.sin(this.elapsed * 0.35) * 60;
    } else {
      // Post-crash: keep drifting to a stop for cinematic effect.
      this.updateEnvironment(dt);
    }

    this.world.ensureAround(this.rider.z);

    const speedRatio = Math.max(
      0,
      Math.min(1, (this.rider.speed - 160) / 520)
    );
    this.renderer.drawFrame({
      world: this.world,
      rider: this.rider,
      particles: this.particles,
      popups: this.popups,
      speedRatio
    });

    this.updateHud();
    this.input.endFrame();
  }

  /**
   * Push HUD state into the DOM. Cheap string assignments only.
   */
  private updateHud(): void {
    if (!this.hud) return;
    this.hud.speed.textContent = Math.floor(this.rider.speed)
      .toString()
      .padStart(3, '0');
    this.hud.distance.textContent = `${Math.floor(this.rider.z / 10)} m`;
    this.hud.score.textContent = Math.floor(this.score).toLocaleString();

    if (this.comboMultiplier > 1) {
      this.hud.combo.textContent = `×${this.comboMultiplier.toFixed(1)} combo`;
      this.hud.combo.classList.add('active');
    } else {
      this.hud.combo.classList.remove('active');
    }

    if (this.rider.airborne && !this.rider.crashed) {
      const spins = this.rider.trick.spin / (Math.PI * 2);
      const degrees = Math.round(spins * 360);
      const dir = degrees >= 0 ? 'frontside' : 'backside';
      const label =
        Math.abs(degrees) < 20 ? 'air' : `${Math.abs(degrees)}° ${dir}`;
      const grabMarkup = this.rider.trick.grabbing
        ? '<span class="grab">GRAB</span>'
        : '';
      this.hud.trick.innerHTML = `${label}${grabMarkup}`;
      this.hud.trick.classList.add('active');
      this.lastAirLabelAt = this.elapsed;
    } else if (this.elapsed - this.lastAirLabelAt > 0.3) {
      this.hud.trick.classList.remove('active');
    }
  }

  /**
   * Simulation update when a run is active.
   */
  private updateSimulation(dt: number): void {
    // Handle jump input.
    if (this.input.consumePress('Space')) {
      this.rider.ollie(this.elapsed);
    }

    const slope = this.world.steepnessAt(this.rider.z);
    this.rider.update(dt, this.input, slope);

    this.handleObstacleInteractions();
    this.updateEnvironment(dt);
    this.updateCombo();
  }

  /**
   * Particles, popups, and always-on world bookkeeping.
   */
  private updateEnvironment(dt: number): void {
    // Snow spray while on-ground and moving; more intense when carving.
    if (!this.rider.airborne && !this.rider.crashed && this.rider.speed > 60) {
      const intensity =
        Math.min(1, this.rider.speed / 500) * (this.rider.carve !== 0 ? 2 : 1);
      const emitCount = Math.floor(intensity * 4);
      for (let i = 0; i < emitCount; i += 1) {
        this.particles.push({
          x: this.rider.x + (Math.random() - 0.5) * 40,
          z: this.rider.z - 30 - Math.random() * 20,
          y: Math.random() * 8,
          vx:
            -this.rider.carve * 80 +
            (Math.random() - 0.5) * 120,
          vz: -this.rider.speed * 0.3,
          vy: 50 + Math.random() * 80,
          life: 0.6 + Math.random() * 0.4,
          maxLife: 1,
          size: 3 + Math.random() * 3,
          color: Math.random() < 0.8 ? '#ffffff' : '#c7d0ef'
        });
      }
    }

    // Particles physics.
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 120 * dt;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.y += p.vy * dt;
      if (p.y < 0) {
        p.y = 0;
        p.vy *= -0.2;
        p.vx *= 0.6;
      }
    }

    // Trick popups.
    for (let i = this.popups.length - 1; i >= 0; i -= 1) {
      const popup = this.popups[i]!;
      popup.life -= dt;
      if (popup.life <= 0) {
        this.popups.splice(i, 1);
      }
    }
  }

  /**
   * Check for collisions and trigger effects from obstacles near the rider.
   */
  private handleObstacleInteractions(): void {
    const zMin = this.rider.z - 40;
    const zMax = this.rider.z + 160;
    const obstacles = this.world.obstaclesInRange(zMin, zMax);
    for (const obstacle of obstacles) {
      if (obstacle.hit) continue;
      const dx = obstacle.x - this.rider.x;
      const dz = obstacle.z - this.rider.z;
      const distance = Math.hypot(dx, dz);

      switch (obstacle.kind) {
        case 'tree':
        case 'rock':
          if (!this.rider.airborne && distance < obstacle.radius + 14) {
            this.crash(obstacle);
            return;
          }
          break;
        case 'kicker':
          if (
            !this.rider.airborne &&
            Math.abs(dx) < obstacle.radius + 8 &&
            dz < 18 &&
            dz > -6
          ) {
            obstacle.hit = true;
            this.rider.launchFromKicker(this.elapsed);
            this.renderer.shake(4);
          }
          break;
        case 'rail':
          // Simple rail grind — if lined up, hold height near zero and add
          // continuous score. Implemented as a brief tiny boost.
          if (
            !this.rider.airborne &&
            Math.abs(dx) < obstacle.radius + 6 &&
            Math.abs(dz) < 40
          ) {
            this.score += 1;
          }
          break;
        case 'flag':
          if (Math.abs(dx) < obstacle.radius + 10 && Math.abs(dz) < 18) {
            obstacle.hit = true;
            this.awardTrick('gate!', 60);
          }
          break;
      }
    }

    // Landing detection — if rider just touched down, score the air.
    if (!this.rider.airborne && this.rider.trick.airStartedAt > 0) {
      const airTime = this.elapsed - this.rider.trick.airStartedAt;
      if (airTime > 0.1) {
        this.scoreLanding(airTime);
      }
      this.rider.trick.airStartedAt = 0;
    }
  }

  /**
   * Convert the ended air into score + combo + popup. Sketchy landings cost
   * speed and break the combo; clean landings extend it.
   */
  private scoreLanding(airTime: number): void {
    const spinRotations = Math.abs(this.rider.trick.spin) / (Math.PI * 2);
    const roundedSpins = Math.round(spinRotations);
    const grabBonus = Math.min(1.5, this.rider.trick.grabTime) * 80;
    const airBonus = Math.min(1.5, airTime) * 50;

    if (!this.rider.landingIsClean()) {
      // Sketchy landing: partial credit, speed penalty, combo resets.
      const partial =
        BASE_TRICK_SCORE * spinRotations * 0.35 + grabBonus * 0.4 + airBonus * 0.4;
      if (partial > 20) {
        this.awardTrick('sketchy', Math.round(partial), { breakCombo: true });
      }
      this.rider.speed = Math.max(Rider.minLandingSpeed(), this.rider.speed * 0.7);
      this.renderer.shake(3);
      return;
    }

    let label = 'nice air';
    let value = airBonus;

    if (roundedSpins >= 1) {
      const degrees = roundedSpins * 360;
      const direction = this.rider.trick.spin > 0 ? 'frontside' : 'backside';
      label = `${degrees}° ${direction}`;
      value += BASE_TRICK_SCORE * roundedSpins;
    }
    if (this.rider.trick.grabTime > 0.15) {
      label = `${label} grab`;
      value += grabBonus;
    }

    if (this.rider.trick.peakAirY > 120) {
      label = `stomped ${label}`;
      value *= 1.15;
    }

    this.awardTrick(label, Math.round(value));
  }

  /**
   * Add a trick popup and apply combo bookkeeping.
   */
  private awardTrick(
    label: string,
    baseValue: number,
    opts: { breakCombo?: boolean } = {}
  ): void {
    const now = this.elapsed;
    if (opts.breakCombo) {
      this.comboMultiplier = 1;
    } else if (now - this.lastTrickAt < COMBO_WINDOW_S) {
      this.comboMultiplier = Math.min(6, this.comboMultiplier + 0.5);
    } else {
      this.comboMultiplier = Math.max(1, this.comboMultiplier);
    }
    const awarded = Math.floor(baseValue * this.comboMultiplier);
    this.score += awarded;
    this.lastTrickAt = now;
    this.popups.push({
      x: this.rider.x,
      z: this.rider.z + 20,
      text: label,
      value: awarded,
      life: 1.6,
      maxLife: 1.6
    });
  }

  /**
   * Decay the combo when the window lapses.
   */
  private updateCombo(): void {
    if (this.elapsed - this.lastTrickAt > COMBO_WINDOW_S) {
      this.comboMultiplier = 1;
    }
  }

  /**
   * Trigger a crash: stop scoring, shake the camera, and report final stats.
   */
  private crash(obstacle: Obstacle): void {
    this.renderer.shake(24);
    this.rider.crash();

    // Burst of debris particles.
    for (let i = 0; i < 40; i += 1) {
      this.particles.push({
        x: this.rider.x + (Math.random() - 0.5) * 20,
        z: this.rider.z + (Math.random() - 0.5) * 10,
        y: 10 + Math.random() * 20,
        vx: (Math.random() - 0.5) * 380,
        vz: -120 + (Math.random() - 0.5) * 300,
        vy: 80 + Math.random() * 260,
        life: 0.9 + Math.random() * 0.6,
        maxLife: 1.5,
        size: 3 + Math.random() * 4,
        color: obstacle.kind === 'tree' ? '#1b332c' : '#d9e0f3'
      });
    }

    const distance = this.rider.z / 10;
    const finalScore = Math.floor(this.score + distance);
    if (finalScore > this.best) {
      this.best = finalScore;
      localStorage.setItem(BEST_STORAGE_KEY, this.best.toString());
    }
    this.started = false;
    this.hooks.onGameOver({
      distance,
      score: finalScore,
      best: this.best
    });
  }
}
