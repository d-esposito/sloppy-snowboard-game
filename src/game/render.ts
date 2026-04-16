import * as THREE from 'three';
import type { World } from './world';
import type { Rider } from './rider';
import type { Particle, TrickPopup } from './types';

/**
 * Coordinate mapping:
 *
 * The game simulates in an abstract (x, z, airY) frame where +z is
 * down-mountain distance. In the 3D scene we translate that into a
 * right-handed world where:
 *
 *   worldX = gameX
 *   worldY = terrainHeight(gameZ) + airY
 *   worldZ = -gameZ   (Three.js camera looks down -Z)
 *
 * The "terrain height" is a monotonically decreasing function of gameZ
 * plus a small roll so the slope isn't a flat ramp.
 */

const SLOPE_GRADIENT = 0.38;

/**
 * Deterministic slope height at a given game-z. Matches the CPU-side math
 * used by physics so the visual and simulated ground line up exactly.
 */
export const terrainHeight = (gameZ: number): number => {
  const base = -gameZ * SLOPE_GRADIENT;
  const roll = Math.sin(gameZ * 0.0021) * 6 + Math.sin(gameZ * 0.00083) * 14;
  return base + roll;
};

const MAX_TREES = 900;
const MAX_ROCKS = 200;
const MAX_KICKERS = 60;
const MAX_RAILS = 40;
const MAX_FLAGS = 120;

const TERRAIN_SEGMENTS_X = 48;
const TERRAIN_SEGMENTS_Z = 72;
const TERRAIN_WIDTH = 1800;
const TERRAIN_DEPTH = 2200;

/**
 * Derivative of `terrainHeight` with respect to gameZ. Used to compute
 * vertex normals analytically so we don't pay for `computeVertexNormals`
 * every frame.
 */
const terrainSlopeDz = (gameZ: number): number => {
  return (
    -0.38 +
    Math.cos(gameZ * 0.0021) * 6 * 0.0021 +
    Math.cos(gameZ * 0.00083) * 14 * 0.00083
  );
};

export class Renderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;

  private terrainMesh!: THREE.Mesh;
  private terrainGeometry!: THREE.PlaneGeometry;

  private trees!: THREE.InstancedMesh;
  private rocks!: THREE.InstancedMesh;
  private kickers!: THREE.InstancedMesh;
  private rails!: THREE.InstancedMesh;
  private flags!: THREE.InstancedMesh;

  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  private riderGroup!: THREE.Group;
  private riderBoard!: THREE.Mesh;

  private snowParticles!: THREE.Points;
  private snowGeometry!: THREE.BufferGeometry;

  private cameraShake = 0;
  private readonly popupSprites = new Map<TrickPopup, HTMLDivElement>();
  private readonly popupLayer: HTMLDivElement;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(
      62,
      1,
      0.5,
      2400
    );
    this.camera.position.set(0, 50, 120);

    this.buildSkyDome();
    this.scene.fog = new THREE.Fog(0x6a4e74, 280, 1400);

    this.buildLights();
    this.buildDistantMountains();
    this.buildSun();
    this.buildTerrain();
    this.buildObstacleMeshes();
    this.buildRider();
    this.buildSnow();

    this.popupLayer = document.createElement('div');
    this.popupLayer.style.cssText = `
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      z-index: 3;
    `;
    canvas.parentElement?.appendChild(this.popupLayer);
  }

  /**
   * Resize renderer + camera to match the canvas client size.
   */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.renderer.setSize(rect.width, rect.height, false);
    this.camera.aspect = rect.width / Math.max(1, rect.height);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Trigger a camera shake with the given magnitude in world units.
   */
  shake(amount: number): void {
    this.cameraShake = Math.max(this.cameraShake, amount);
  }

  /**
   * Draw one frame. Called every tick from the game loop.
   */
  drawFrame(params: {
    world: World;
    rider: Rider;
    particles: readonly Particle[];
    popups: readonly TrickPopup[];
    speedRatio: number;
  }): void {
    const { world, rider, particles, popups, speedRatio } = params;

    this.updateTerrain(rider.z);
    this.updateDistantMountains(rider.z);
    this.updateObstacles(world, rider.z);
    this.updateRider(rider);
    this.updateSnow(particles);
    this.updateCamera(rider, speedRatio);
    this.skyDome.position.copy(this.camera.position);
    this.updatePopups(popups);

    this.renderer.render(this.scene, this.camera);
  }

  private skyDome!: THREE.Mesh;

  /**
   * Build a large inverted sphere with a custom shader that blends the
   * dusk palette vertically. Following the camera each frame keeps the
   * gradient stable relative to the viewer.
   */
  private buildSkyDome(): void {
    const geo = new THREE.SphereGeometry(1800, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new THREE.Color('#0a0f22') },
        midColor: { value: new THREE.Color('#3a2a5a') },
        hazeColor: { value: new THREE.Color('#ff7a4a') },
        horizonColor: { value: new THREE.Color('#ffb07a') }
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 hazeColor;
        uniform vec3 horizonColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          // h in [-1, 1], where 1 is zenith, -1 is nadir. Map to 0..1.
          float t = clamp(h * 0.5 + 0.5, 0.0, 1.0);
          vec3 col;
          if (t > 0.65) {
            col = mix(midColor, topColor, smoothstep(0.65, 1.0, t));
          } else if (t > 0.42) {
            col = mix(hazeColor, midColor, smoothstep(0.42, 0.65, t));
          } else {
            col = mix(horizonColor, hazeColor, smoothstep(0.22, 0.42, t));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -10;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.skyDome = mesh;
  }

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0xbcd1ff, 0x2a1f38, 0.75);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffd3a0, 1.25);
    sun.position.set(-260, 220, -360);
    this.scene.add(sun);

    // Cold blue fill from the opposite side to tint the shadows.
    const fill = new THREE.DirectionalLight(0x5f7bd6, 0.35);
    fill.position.set(220, 180, 180);
    this.scene.add(fill);
  }

  private buildSun(): void {
    const geo = new THREE.CircleGeometry(38, 48);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd07a,
      transparent: true,
      opacity: 0.95,
      depthWrite: false
    });
    const sun = new THREE.Mesh(geo, mat);
    sun.position.set(-260, 110, -1100);
    sun.renderOrder = -1;
    this.scene.add(sun);

    // Soft halo.
    const halo = new THREE.Mesh(
      new THREE.CircleGeometry(120, 48),
      new THREE.MeshBasicMaterial({
        color: 0xff9a5a,
        transparent: true,
        opacity: 0.35,
        depthWrite: false
      })
    );
    halo.position.copy(sun.position);
    halo.position.z -= 1;
    halo.renderOrder = -2;
    this.scene.add(halo);
  }

  private ridgeMesh!: THREE.Mesh;

  /**
   * Build a ridge silhouette that we reposition each frame to sit at a
   * fixed distance ahead of the camera. Coordinates are stored in local
   * space so we can move the mesh freely.
   */
  private buildDistantMountains(): void {
    const geo = new THREE.BufferGeometry();
    const positions: number[] = [];
    const steps = 80;
    const width = 3200;
    for (let i = 0; i < steps; i += 1) {
      const x0 = -width / 2 + (i / steps) * width;
      const x1 = -width / 2 + ((i + 1) / steps) * width;
      const h0 =
        Math.abs(Math.sin(i * 0.53 + 1.2)) * 140 +
        Math.abs(Math.cos(i * 0.31 + 2.4)) * 90 +
        60;
      const h1 =
        Math.abs(Math.sin((i + 1) * 0.53 + 1.2)) * 140 +
        Math.abs(Math.cos((i + 1) * 0.31 + 2.4)) * 90 +
        60;
      positions.push(x0, 0, 0, x1, 0, 0, x1, h1, 0);
      positions.push(x0, 0, 0, x1, h1, 0, x0, h0, 0);
    }
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(positions, 3)
    );

    const mat = new THREE.MeshBasicMaterial({
      color: 0x2a2c4a,
      fog: false,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.ridgeMesh = mesh;
  }

  /**
   * Reposition the ridge so it sits just beyond the terrain's far edge,
   * at ground level for that slope distance.
   */
  private updateDistantMountains(riderZ: number): void {
    const ridgeGameZ = riderZ + 1800;
    const ridgeWorldY = terrainHeight(ridgeGameZ) + 8;
    const ridgeWorldZ = -ridgeGameZ;
    this.ridgeMesh.position.set(0, ridgeWorldY, ridgeWorldZ);
  }

  /**
   * Terrain is a large plane offset behind/ahead of the rider every frame.
   * Vertex heights are derived analytically from `terrainHeight` so the
   * visual ground always matches the physics ground.
   */
  private buildTerrain(): void {
    const geo = new THREE.PlaneGeometry(
      TERRAIN_WIDTH,
      TERRAIN_DEPTH,
      TERRAIN_SEGMENTS_X,
      TERRAIN_SEGMENTS_Z
    );
    geo.rotateX(-Math.PI / 2);

    // Snow-like material: slightly blueish albedo with a bit of sheen from
    // a hemispheric light. We use MeshLambertMaterial for cheap smooth
    // shading that reads as powder.
    const mat = new THREE.MeshLambertMaterial({
      color: 0xdbe4fb,
      flatShading: false
    });

    this.terrainGeometry = geo;
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = false;
    // The terrain's vertices are rewritten each frame to follow the rider
    // far from the mesh's local origin, so the cached bounding sphere
    // doesn't reflect where the geometry actually is. Disable culling.
    this.terrainMesh.frustumCulled = false;
    this.scene.add(this.terrainMesh);
  }

  /**
   * Rebuild terrain vertex heights so the tile is centered on the rider
   * and extends a fixed depth ahead.
   */
  private updateTerrain(riderZ: number): void {
    const geo = this.terrainGeometry;
    const positions = geo.attributes.position as THREE.BufferAttribute;
    const normals = geo.attributes.normal as THREE.BufferAttribute;
    const count = positions.count;

    const originWorldZ = -riderZ;
    this.terrainMesh.position.set(0, 0, originWorldZ - TERRAIN_DEPTH * 0.35);

    const meshZ = this.terrainMesh.position.z;
    for (let i = 0; i < count; i += 1) {
      const localZ = positions.getZ(i);
      const worldZ = localZ + meshZ;
      const gameZ = -worldZ;
      const y = terrainHeight(gameZ);
      positions.setY(i, y);

      // Analytical normal: surface y(z) has tangent (0, dy/dz, 1) in world
      // space. Normal = normalize((0, 1, -dy/dz)) (since worldZ = -gameZ,
      // dY/dWorldZ = -dY/dGameZ).
      const dYdGameZ = terrainSlopeDz(gameZ);
      const nz = dYdGameZ;
      const ny = 1;
      const inv = 1 / Math.hypot(ny, nz);
      normals.setXYZ(i, 0, ny * inv, nz * inv);
    }
    positions.needsUpdate = true;
    normals.needsUpdate = true;
  }

  private buildObstacleMeshes(): void {
    this.trees = this.buildTreeMesh();
    this.rocks = this.buildRockMesh();
    this.kickers = this.buildKickerMesh();
    this.rails = this.buildRailMesh();
    this.flags = this.buildFlagMesh();
    this.scene.add(this.trees);
    this.scene.add(this.rocks);
    this.scene.add(this.kickers);
    this.scene.add(this.rails);
    this.scene.add(this.flags);
  }

  private buildTreeMesh(): THREE.InstancedMesh {
    // A tree = a cone (snow-dusted green) + a tiny trunk cylinder baked
    // into one merged geometry by stacking two cones so we only need one
    // draw call. We bake trunk into a very short brown cylinder by using
    // a second material via groups.
    const coneHeight = 26;
    const coneRadius = 8;
    const trunk = new THREE.CylinderGeometry(1.2, 1.6, 4, 6);
    trunk.translate(0, 2, 0);

    const canopy = new THREE.ConeGeometry(coneRadius, coneHeight, 10);
    canopy.translate(0, 4 + coneHeight / 2, 0);
    const canopy2 = new THREE.ConeGeometry(
      coneRadius * 0.75,
      coneHeight * 0.85,
      10
    );
    canopy2.translate(0, 4 + coneHeight * 0.7, 0);

    // Merge by creating a group of meshes instead — cheaper than manual
    // buffer merge and still instanced.
    const geometry = mergeGeometriesSafe([trunk, canopy, canopy2]);
    const material = new THREE.MeshLambertMaterial({
      vertexColors: true
    });
    paintTreeColors(geometry);

    const mesh = new THREE.InstancedMesh(geometry, material, MAX_TREES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  private buildRockMesh(): THREE.InstancedMesh {
    const geo = new THREE.IcosahedronGeometry(6, 0);
    // Squash it a bit so rocks read as boulders.
    geo.scale(1.4, 0.7, 1.1);
    const mat = new THREE.MeshLambertMaterial({ color: 0x4a5070 });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_ROCKS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  private buildKickerMesh(): THREE.InstancedMesh {
    // Triangular ramp: wedge shape, lip facing +Z (down-mountain in world
    // means -Z, so we orient the lip toward -Z). We build it as a custom
    // geometry for control.
    const geo = new THREE.BufferGeometry();
    const w = 22;
    const h = 10;
    const d = 28;
    // Vertices: back-bottom-left/right at z=+d/2, front-bottom-left/right
    // at z=-d/2, front-top-left/right at z=-d/2 y=h. Ramp slopes from back
    // ground up to front top.
    const v = new Float32Array([
      -w, 0, d, //0 back bottom left
      w, 0, d, //1 back bottom right
      w, 0, -d, //2 front bottom right
      -w, 0, -d, //3 front bottom left
      w, h, -d, //4 front top right
      -w, h, -d //5 front top left
    ]);
    const idx = [
      // Bottom
      0, 1, 2, 0, 2, 3,
      // Ramp face (slope)
      0, 3, 5, 0, 5, 4, 0, 4, 1,
      // Front vertical (the lip)
      3, 2, 4, 3, 4, 5,
      // Left side
      0, 5, 3,
      // Right side
      1, 4, 2,
      // Back side
      1, 0, 3, 1, 3, 2
    ];
    geo.setAttribute('position', new THREE.BufferAttribute(v, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({ color: 0xe8edfa });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_KICKERS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  private buildRailMesh(): THREE.InstancedMesh {
    const geo = new THREE.BoxGeometry(60, 1.5, 2);
    geo.translate(0, 6, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xc7cde0 });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_RAILS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  private buildFlagMesh(): THREE.InstancedMesh {
    const pole = new THREE.CylinderGeometry(0.3, 0.3, 22, 6);
    pole.translate(0, 11, 0);
    const flag = new THREE.PlaneGeometry(10, 6);
    flag.translate(5, 18, 0);
    const merged = mergeGeometriesSafe([pole, flag]);
    paintFlagColors(merged);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.InstancedMesh(merged, mat, MAX_FLAGS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  /**
   * Rewrite instance matrices from the currently-visible obstacles.
   */
  private updateObstacles(world: World, riderZ: number): void {
    const zMin = riderZ - 120;
    const zMax = riderZ + 1900;
    const obstacles = world.obstaclesInRange(zMin, zMax);

    let treeI = 0;
    let rockI = 0;
    let kickerI = 0;
    let railI = 0;
    let flagI = 0;

    for (const obstacle of obstacles) {
      const worldY = terrainHeight(obstacle.z);
      const worldZ = -obstacle.z;
      const hidden = obstacle.hit && obstacle.kind !== 'rail';

      switch (obstacle.kind) {
        case 'tree': {
          if (treeI >= MAX_TREES) break;
          const s = 0.8 + obstacle.scale * 0.6;
          this.setInstance(
            this.trees,
            treeI,
            obstacle.x,
            worldY,
            worldZ,
            0,
            obstacle.id * 0.173,
            0,
            s
          );
          treeI += 1;
          break;
        }
        case 'rock': {
          if (rockI >= MAX_ROCKS) break;
          const s = 0.7 + obstacle.scale * 0.6;
          this.setInstance(
            this.rocks,
            rockI,
            obstacle.x,
            worldY,
            worldZ,
            0,
            obstacle.id * 0.37,
            0,
            s
          );
          rockI += 1;
          break;
        }
        case 'kicker': {
          if (kickerI >= MAX_KICKERS || hidden) break;
          const s = 0.95 + obstacle.scale * 0.15;
          this.setInstance(
            this.kickers,
            kickerI,
            obstacle.x,
            worldY,
            worldZ,
            0,
            0,
            0,
            s
          );
          kickerI += 1;
          break;
        }
        case 'rail': {
          if (railI >= MAX_RAILS) break;
          const s = obstacle.scale;
          this.setInstance(
            this.rails,
            railI,
            obstacle.x,
            worldY,
            worldZ,
            0,
            Math.PI / 2,
            0,
            s
          );
          railI += 1;
          break;
        }
        case 'flag': {
          if (flagI >= MAX_FLAGS || hidden) break;
          this.setInstance(
            this.flags,
            flagI,
            obstacle.x,
            worldY,
            worldZ,
            0,
            0,
            0,
            1
          );
          flagI += 1;
          break;
        }
      }
    }

    this.trees.count = treeI;
    this.rocks.count = rockI;
    this.kickers.count = kickerI;
    this.rails.count = railI;
    this.flags.count = flagI;
    this.trees.instanceMatrix.needsUpdate = true;
    this.rocks.instanceMatrix.needsUpdate = true;
    this.kickers.instanceMatrix.needsUpdate = true;
    this.rails.instanceMatrix.needsUpdate = true;
    this.flags.instanceMatrix.needsUpdate = true;
  }

  /**
   * Write a single instance matrix with position, euler rotation, and
   * uniform scale. Keeps allocations to zero by reusing scratch objects.
   */
  private setInstance(
    mesh: THREE.InstancedMesh,
    index: number,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    scale: number
  ): void {
    this.tmpPos.set(x, y, z);
    this.tmpEuler.set(rx, ry, rz);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(scale);
    this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    mesh.setMatrixAt(index, this.tmpMatrix);
  }

  /**
   * Build the rider as a small character: board + legs + torso + helmet.
   * Everything lives in a Group so we can translate/rotate it as one.
   */
  private buildRider(): void {
    const group = new THREE.Group();

    const board = new THREE.Mesh(
      new THREE.BoxGeometry(3, 0.6, 12),
      new THREE.MeshLambertMaterial({ color: 0x1a120c })
    );
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(3.05, 0.1, 1.4),
      new THREE.MeshBasicMaterial({ color: 0xff6a2b })
    );
    stripe.position.set(0, 0.3, 0);
    board.add(stripe);
    board.position.y = 0.3;
    group.add(board);

    const pants = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 3.4, 1.8),
      new THREE.MeshLambertMaterial({ color: 0x1b2450 })
    );
    pants.position.y = 2.4;
    group.add(pants);

    const jacket = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 3, 2.2),
      new THREE.MeshLambertMaterial({ color: 0xff6a2b })
    );
    jacket.position.y = 5.6;
    group.add(jacket);

    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(1.3, 16, 12),
      new THREE.MeshLambertMaterial({ color: 0xe8ecff })
    );
    helmet.position.y = 8;
    group.add(helmet);

    const goggles = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.5, 0.4),
      new THREE.MeshBasicMaterial({ color: 0x0e1a30 })
    );
    goggles.position.set(0, 7.9, -1.2);
    group.add(goggles);

    this.scene.add(group);
    this.riderGroup = group;
    this.riderBoard = board;
  }

  private updateRider(rider: Rider): void {
    const worldY = terrainHeight(rider.z) + rider.airY;
    const worldZ = -rider.z;
    this.riderGroup.position.set(rider.x, worldY, worldZ);

    // Slope tilt: lean the rider forward down the hill.
    const slopeTilt = -Math.atan(SLOPE_GRADIENT);
    this.riderGroup.rotation.x = slopeTilt * 0.7;

    // Yaw from carving / spinning.
    this.riderGroup.rotation.y = -rider.yaw;

    // Board roll when carving for visual commitment.
    this.riderBoard.rotation.z = -rider.carve * 0.25;

    // A subtle "pop" scale when airborne.
    const pop = rider.airborne ? 1.04 : 1;
    this.riderGroup.scale.setScalar(pop);

    // Grab pose: tilt torso down when grabbing.
    this.riderBoard.rotation.x = rider.trick.grabbing ? 0.2 : 0;
  }

  /**
   * Update camera to chase the rider with a springy follow.
   */
  private updateCamera(rider: Rider, speedRatio: number): void {
    const back = 50 + speedRatio * 14;
    const up = 46 + speedRatio * 6;

    const target = new THREE.Vector3(
      rider.x * 0.55,
      terrainHeight(rider.z) + rider.airY * 0.7 + up,
      -rider.z + back
    );

    this.camera.position.lerp(target, 0.18);

    // Aim further down the slope so the ground just ahead of the rider is
    // well inside the frame.
    const lookAhead = 110;
    const lookAt = new THREE.Vector3(
      rider.x * 0.3,
      terrainHeight(rider.z + lookAhead) + rider.airY * 0.5 + 4,
      -(rider.z + lookAhead)
    );
    this.camera.lookAt(lookAt);

    if (this.cameraShake > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * this.cameraShake;
      this.camera.position.y += (Math.random() - 0.5) * this.cameraShake;
      this.cameraShake *= 0.85;
    }
  }

  private buildSnow(): void {
    const max = 4000;
    const positions = new Float32Array(max * 3);
    const sizes = new Float32Array(max);
    for (let i = 0; i < max; i += 1) {
      positions[i * 3] = 10000;
      positions[i * 3 + 1] = -10000;
      positions[i * 3 + 2] = 0;
      sizes[i] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

    const mat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 1.8,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false
    });
    this.snowGeometry = geo;
    this.snowParticles = new THREE.Points(geo, mat);
    this.snowParticles.frustumCulled = false;
    this.scene.add(this.snowParticles);
  }

  private updateSnow(particles: readonly Particle[]): void {
    const pos = this.snowGeometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const max = arr.length / 3;
    const n = Math.min(max, particles.length);
    for (let i = 0; i < n; i += 1) {
      const p = particles[i]!;
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = terrainHeight(p.z) + p.y;
      arr[i * 3 + 2] = -p.z;
    }
    for (let i = n; i < max; i += 1) {
      arr[i * 3] = 10000;
      arr[i * 3 + 1] = -10000;
      arr[i * 3 + 2] = 0;
    }
    pos.needsUpdate = true;
    (this.snowParticles.geometry as THREE.BufferGeometry).setDrawRange(0, n);
  }

  private updatePopups(popups: readonly TrickPopup[]): void {
    const rect = this.canvas.getBoundingClientRect();
    const seen = new Set<TrickPopup>();

    for (const popup of popups) {
      seen.add(popup);
      let el = this.popupSprites.get(popup);
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = `
          position: absolute;
          transform: translate(-50%, -50%);
          text-align: center;
          font-family: 'Fraunces', serif;
          font-style: italic;
          font-weight: 700;
          color: #ff6a2b;
          text-shadow: 0 2px 12px rgba(0,0,0,0.55);
          pointer-events: none;
          white-space: nowrap;
          will-change: transform, opacity;
        `;
        this.popupLayer.appendChild(el);
        this.popupSprites.set(popup, el);
      }
      const world = new THREE.Vector3(
        popup.x,
        terrainHeight(popup.z) + 18,
        -popup.z
      );
      const projected = world.project(this.camera);
      const sx = (projected.x * 0.5 + 0.5) * rect.width;
      const sy = (-projected.y * 0.5 + 0.5) * rect.height;
      const rise = (1 - popup.life / popup.maxLife) * 40;
      const alpha = Math.max(0, Math.min(1, popup.life / popup.maxLife));
      const depthOk = projected.z > -1 && projected.z < 1;
      el.style.opacity = depthOk ? alpha.toString() : '0';
      el.style.left = `${sx}px`;
      el.style.top = `${sy - rise}px`;
      el.innerHTML = `
        <div style="font-size:26px;line-height:1">${escapeHtml(popup.text)}</div>
        <div style="font-family:'Space Mono',monospace;font-size:13px;color:#e8ecff;font-style:normal;font-weight:700;letter-spacing:0.08em;margin-top:4px">+${popup.value}</div>
      `;
    }

    for (const [popup, el] of this.popupSprites) {
      if (!seen.has(popup)) {
        el.remove();
        this.popupSprites.delete(popup);
      }
    }
  }
}

/**
 * Merge a small array of BufferGeometries into one without relying on
 * three/examples utilities. We concatenate position + normal attributes
 * and set non-indexed geometry (small enough for instances).
 */
const mergeGeometriesSafe = (
  geometries: readonly THREE.BufferGeometry[]
): THREE.BufferGeometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  for (const geo of geometries) {
    const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
    const pos = nonIndexed.attributes.position as THREE.BufferAttribute;
    const nor = nonIndexed.attributes.normal as THREE.BufferAttribute | undefined;
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (nor) {
        normals.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      } else {
        normals.push(0, 1, 0);
      }
      colors.push(1, 1, 1);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3)
  );
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  out.computeBoundingSphere();
  return out;
};

/**
 * Paint vertex colors for a tree: trunk brown, canopy dark green with a
 * snow-dusted tip. Expects the merged order [trunk, canopy1, canopy2].
 */
const paintTreeColors = (geo: THREE.BufferGeometry): void => {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = geo.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const y = pos.getY(i);
    if (y < 4) {
      col.setXYZ(i, 0.16, 0.1, 0.07);
    } else {
      const snowT = Math.max(0, (y - 24) / 14);
      const g = 0.08 + 0.1 * (1 - snowT);
      const snowMix = Math.min(1, snowT);
      col.setXYZ(
        i,
        0.04 * (1 - snowMix) + 0.92 * snowMix,
        g * (1 - snowMix) + 0.94 * snowMix,
        0.06 * (1 - snowMix) + 0.98 * snowMix
      );
    }
  }
  col.needsUpdate = true;
};

const paintFlagColors = (geo: THREE.BufferGeometry): void => {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = geo.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    if (x > 0.5) {
      col.setXYZ(i, 1.0, 0.42, 0.17);
    } else {
      col.setXYZ(i, 0.16, 0.18, 0.32);
    }
  }
  col.needsUpdate = true;
};

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    c === '&'
      ? '&amp;'
      : c === '<'
        ? '&lt;'
        : c === '>'
          ? '&gt;'
          : c === '"'
            ? '&quot;'
            : '&#39;'
  );
