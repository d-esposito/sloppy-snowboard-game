# Alpine Dusk

A browser-based procedurally generated snowboarding game. Drop in on an
endless mountain, carve between pines, pop off kickers, and stomp spins
through a permanent alpine sunset.

## Tech stack

- TypeScript (strict mode)
- [Three.js](https://threejs.org/) (WebGL) for the 3D scene
- Vite for the dev server and production bundles

The renderer is a real 3D scene: a deformable terrain mesh that re-tiles
around the rider, instanced trees/rocks/kickers/rails/flags, a custom
shader sky dome for the dusk gradient, hemisphere + directional lighting,
and world-space fog for depth. Game logic (physics, generation, scoring)
stays in plain TypeScript and is rendered into the 3D world.

## Running locally

Requires Node 18+ (tested on 22).

```bash
npm install
npm run dev
```

The dev server opens at [http://localhost:5173](http://localhost:5173).

### Production build

```bash
npm run build
npm run preview
```

## Controls

| Key            | Action                               |
| -------------- | ------------------------------------ |
| `A` / `←`      | Carve left                           |
| `D` / `→`      | Carve right                          |
| `Space`        | Ollie / drop in                      |
| `J`            | Spin left (airborne)                 |
| `K`            | Spin right (airborne)                |
| `L`            | Grab (hold for style)                |
| `R`            | Reset run                            |

## How it works

### Procedural mountain

The world is divided into chunks along the `z` axis (down-mountain). Each
chunk is deterministically seeded from a world seed plus its index, so
generation is stable and infinite. Per-chunk content includes:

- Trees clustered to the sides of the piste, with occasional hazards on the
  main line.
- Rocks that can wreck a run if you hit them on the ground.
- Kickers that launch you skyward when you ride over them.
- Rails to grind for small score bumps.
- Flag gates that reward clean passes.

The first ~220 world units are guaranteed hazard-free so you have time to
drop in without getting immediately punished.

### Physics

The rider has forward speed (`z`), lateral velocity (`x`), and an air
coordinate (`airY`). Gravity only applies when airborne. Carving converts
forward speed into lateral motion and incurs a small speed penalty, so
dodging through tight gaps is a real decision. Kickers add a vertical
impulse plus a small speed boost. Sketchy landings (off-axis spins) cost
speed and break your combo; clean landings extend it.

### Tricks and scoring

- Rotation is tracked as accumulated radians while airborne.
- Landing within 25% of a full rotation counts as "clean".
- Clean landings award a base score per rotation plus bonuses for grab
  time and total air time, multiplied by the current combo.
- Chaining tricks within 2.2 seconds of each other raises the multiplier,
  up to 6×.

Your best score persists in `localStorage` across sessions.

## Project layout

```
src/
  main.ts            // bootstraps the game, wires up overlays and input
  game/
    game.ts          // orchestration, collisions, scoring, combos
    rider.ts         // rider physics, jumps, trick state
    world.ts         // chunk generation and obstacle placement
    render.ts        // Three.js scene: terrain, instanced obstacles,
                     //                 rider model, sky shader, snow
    input.ts         // keyboard tracker with one-shot press consumption
    rng.ts           // deterministic Mulberry32 + seed hashing
    types.ts         // shared interfaces
```

## Design notes

The aesthetic is "Alpine Dusk" — navy sky melting into peach at the horizon,
powder-white slopes, nearly-black pines, and a single hot orange as the
accent across the HUD, trick text, and kicker lips. Typography pairs
`Space Mono` (mechanical rally-computer numerics) with `Fraunces` italic
(editorial trick names). Motion and juice include:

- Snow spray particles from the board, doubled while carving.
- Debris burst on crash.
- Camera shake on kicker pops and impacts.
- Speed lines that intensify with velocity.
- Trick popups that rise, fade, and scale with world-depth.
- A subtle film-grain overlay over the whole canvas.
