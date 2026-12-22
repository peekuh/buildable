import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Point3, Ray } from '../editor/ray';
import { type SolidMesh, buildSolid, partOf } from './mesh';
import { type Solid, boxAround, outlineOf, placed } from './model';

const SKY = '#eef1f5';
const BODY = '#f8f7f4';
const PICKED = '#d9f0e6';
const EDGE = '#23272d';
const EDGE_PICKED = '#0b7f56';
const FLOOR = '#9aa1a8';
const EDGE_PX = 1.6;
const FLOOR_OPACITY = 0.75;
const LIT = '#19b27b';
const HOME: Point3 = [0.62, -1, 0.62]; // direction from the middle to the camera
const FIT_ROOM = 1.2;
const FINE_LINES_M = 0.16; // metres per pixel from where lines start to thin out, so far floors don't clog
const EMPTY_VIEW_M = 60;
const MOVE_MS = 420;

export interface Hit {
  id: number;
  side: number;
  at: Point3;
}

interface Entry {
  solid: Solid;
  mesh: SolidMesh;
  group: THREE.Group;
  body: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  edges: LineSegments2;
  floors: LineSegments2 | null;
}

const sameShape = (a: Solid, b: Solid) => a.base === b.base && a.height === b.height && a.corner === b.corner;

/** An endless grid that shows whole metres close by and tens of metres further out, fading with distance. */
function makeGrid(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: 'varying vec3 at; void main() { vec4 w = modelMatrix * vec4(position, 1.0); at = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `varying vec3 at;
      float lines(float step) { vec2 c = at.xy / step; vec2 w = fwidth(c); vec2 g = abs(fract(c - 0.5) - 0.5) / w; return (1.0 - min(min(g.x, g.y), 1.0)) * (1.0 - smoothstep(0.15, 0.6, max(w.x, w.y))); }
      float axis(float v) { return 1.0 - min(abs(v) / fwidth(v) / 1.4, 1.0); }
      void main() {
        float far = 1.0 - smoothstep(150.0, 620.0, distance(at, cameraPosition));
        float a = max(lines(1.0) * 0.1, max(lines(10.0) * 0.42, lines(100.0) * 0.5));
        vec3 color = vec3(0.47, 0.53, 0.61);
        float ax = axis(at.y), ay = axis(at.x);
        color = mix(color, vec3(0.86, 0.33, 0.33), ax); color = mix(color, vec3(0.16, 0.65, 0.42), ay * (1.0 - ax));
        a = max(a, max(ax, ay) * 0.75) * far;
        if (a < 0.01) discard;
        gl_FragColor = vec4(color, a);
      }`,
  });
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), material);
  grid.position.z = -0.01;
  grid.renderOrder = -1;
  return grid;
}

/** The studio's 3D space: draws the solids, finds what is under the pointer and moves the camera. */
export class StudioView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 1, 5000);
  private readonly controls: OrbitControls;
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.1);
  private readonly entries = new Map<number, Entry>();
  private readonly caster = new THREE.Raycaster();
  private readonly watchers = new Set<() => void>();
  private readonly resize: ResizeObserver;
  private lit: THREE.Mesh | null = null;
  private frame = 0;
  private flight = 0;
  private readonly materials = {
    body: new THREE.MeshLambertMaterial({ color: BODY, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    picked: new THREE.MeshLambertMaterial({ color: PICKED, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    edge: new LineMaterial({ color: EDGE, linewidth: EDGE_PX, transparent: true }),
    edgePicked: new LineMaterial({ color: EDGE_PICKED, linewidth: 2.2 }),
    floor: new LineMaterial({ color: FLOOR, linewidth: 1, transparent: true, opacity: FLOOR_OPACITY }),
    lit: new THREE.MeshBasicMaterial({ color: LIT, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
  };

  constructor(private readonly host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    host.append(this.canvas);
    this.scene.background = new THREE.Color(SKY);
    this.camera.up.set(0, 0, 1);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xcfd6df, 1.9));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.25;
    this.scene.add(this.sun, this.sun.target);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShadowMaterial({ opacity: 0.16 }));
    ground.position.z = -0.03;
    ground.receiveShadow = true;
    this.scene.add(ground, makeGrid());

    this.controls = new OrbitControls(this.camera, this.canvas);
    // Both buttons turn; the middle one, or Shift with either, slides.
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.maxPolarAngle = Math.PI * 0.497;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 4000;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => this.draw());
    this.controls.addEventListener('start', () => cancelAnimationFrame(this.flight));

    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(host);
    this.fitCanvas();
    this.look(HOME, [0, 0, 8], EMPTY_VIEW_M, false);
  }

  /** Off while the pointer is doing something to a solid, so the camera stays put. */
  set steerable(on: boolean) {
    this.controls.enabled = on;
  }

  /** Calls back after every picture drawn; returns how to stop. */
  watch(f: () => void): () => void {
    this.watchers.add(f);
    return () => void this.watchers.delete(f);
  }

  show(solids: Solid[], picked: ReadonlySet<number>) {
    const keep = new Set(solids.map((s) => s.id));
    for (const [id, e] of this.entries) if (!keep.has(id)) this.remove(id, e);
    for (const s of solids) {
      let e = this.entries.get(s.id);
      if (e && !sameShape(e.solid, s)) {
        this.remove(s.id, e);
        e = undefined;
      }
      if (!e) this.entries.set(s.id, (e = this.make(s)));
      e.solid = s;
      e.group.position.set(s.x, s.y, s.z);
      e.group.rotation.z = (s.turn * Math.PI) / 180;
      e.group.updateMatrixWorld();
      const on = picked.has(s.id);
      e.body.material = on ? this.materials.picked : this.materials.body;
      e.edges.material = on ? this.materials.edgePicked : this.materials.edge;
    }
    this.aimSun(solids);
    this.draw();
  }

  /** Lights up one side of a solid. */
  light(id: number | null, side = 0) {
    if (this.lit) {
      this.lit.removeFromParent();
      this.lit.geometry.dispose();
      this.lit = null;
    }
    const e = id === null ? null : this.entries.get(id);
    if (e) {
      this.lit = new THREE.Mesh(partOf(e.mesh, side), this.materials.lit);
      this.lit.renderOrder = 2;
      e.group.add(this.lit);
      this.lit.updateMatrixWorld();
    }
    this.draw();
  }

  pick(x: number, y: number, except?: ReadonlySet<number>): Hit | null {
    this.aim(x, y);
    const bodies = [...this.entries].filter(([id]) => !except?.has(id)).map(([, e]) => e.body);
    const [hit] = this.caster.intersectObjects(bodies, false);
    if (!hit || hit.faceIndex == null) return null;
    const [id, e] = [...this.entries].find(([, e]) => e.body === hit.object)!;
    return { id, side: e.mesh.parts[hit.faceIndex], at: hit.point.toArray().map((v) => Math.round(v * 1000) / 1000) as Point3 };
  }

  ray(x: number, y: number): Ray {
    this.aim(x, y);
    const { origin, direction } = this.caster.ray;
    return { from: origin.toArray() as Point3, to: origin.clone().add(direction).toArray() as Point3 };
  }

  /** Where a point shows on the canvas; null when it is behind the camera. */
  project(p: Point3): { x: number; y: number } | null {
    const v = new THREE.Vector3(...p).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -this.camera.near) return null;
    v.applyMatrix4(this.camera.projectionMatrix);
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight };
  }

  get cameraAt(): Point3 {
    return this.camera.position.toArray() as Point3;
  }

  /** Metres one pixel covers at a point. */
  metresPerPixel(p: Point3): number {
    const d = this.camera.position.distanceTo(new THREE.Vector3(...p));
    return (2 * d * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.host.clientHeight);
  }

  /** Frames the solids, or the middle of the grid; `from` is 'above' or the usual corner view. */
  fit(solids: Solid[], from: 'corner' | 'above' | 'same' = 'corner', animate = true) {
    const dir: Point3 = from === 'above' ? [0, -0.001, 1] : from === 'corner' ? HOME : (this.camera.position.clone().sub(this.controls.target).normalize().toArray() as Point3);
    if (!solids.length) return this.look(dir, [0, 0, 8], EMPTY_VIEW_M, animate);
    const { min, max } = boxAround(solids);
    const middle = [0, 1, 2].map((i) => (min[i] + max[i]) / 2) as Point3;
    // As close as keeps every outline in the picture.
    const back = new THREE.Vector3(...dir).normalize();
    const right = new THREE.Vector3(0, 0, 1).cross(back).normalize();
    const up = back.clone().cross(right);
    const tall = Math.tan((this.camera.fov * Math.PI) / 360);
    const c = new THREE.Vector3();
    let distance = 0;
    for (const s of solids) {
      for (const p of outlineOf(s).ring) {
        const [x, y] = placed(s, p);
        for (const z of [s.z, s.z + s.height]) {
          c.set(x - middle[0], y - middle[1], z - middle[2]);
          distance = Math.max(distance, c.dot(back) + Math.max(Math.abs(c.dot(up)) / tall, Math.abs(c.dot(right)) / (tall * this.camera.aspect)));
        }
      }
    }
    this.look(dir, middle, Math.max(24, distance * 2 * tall * Math.min(1, this.camera.aspect)), animate);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.flight);
    this.resize.disconnect();
    this.controls.dispose();
    for (const [id, e] of this.entries) this.remove(id, e);
    for (const m of Object.values(this.materials)) m.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  private aim(x: number, y: number) {
    this.caster.setFromCamera(new THREE.Vector2((2 * x) / this.host.clientWidth - 1, 1 - (2 * y) / this.host.clientHeight), this.camera);
  }

  private make(s: Solid): Entry {
    const mesh = buildSolid(s);
    const group = new THREE.Group();
    const body = new THREE.Mesh(mesh.body, this.materials.body);
    body.castShadow = true;
    body.receiveShadow = true;
    const edges = new LineSegments2(new LineSegmentsGeometry().setPositions(mesh.edges), this.materials.edge);
    const floors = mesh.floors.length ? new LineSegments2(new LineSegmentsGeometry().setPositions(mesh.floors), this.materials.floor) : null;
    group.add(body, edges);
    if (floors) group.add(floors);
    this.scene.add(group);
    return { solid: s, mesh, group, body, edges, floors };
  }

  private remove(id: number, e: Entry) {
    if (this.lit?.parent === e.group) this.light(null);
    e.group.removeFromParent();
    e.mesh.body.dispose();
    e.edges.geometry.dispose();
    e.floors?.geometry.dispose();
    this.entries.delete(id);
  }

  /** Keeps the shadow map tight around what is there. */
  private aimSun(solids: Solid[]) {
    const { min, max } = solids.length ? boxAround(solids) : { min: [0, 0, 0], max: [1, 1, 1] };
    const reach = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 0.75 + 20;
    const c = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).add(new THREE.Vector3(-0.55, -0.7, 1.15).normalize().multiplyScalar(reach * 2));
    const cam = this.sun.shadow.camera;
    Object.assign(cam, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 5 });
    cam.updateProjectionMatrix();
    this.sun.target.updateMatrixWorld();
  }

  private look(dir: Point3, at: Point3, size: number, animate: boolean) {
    cancelAnimationFrame(this.flight);
    const narrow = Math.min(1, this.camera.aspect);
    const distance = (size * FIT_ROOM) / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * narrow);
    const target = new THREE.Vector3(...at);
    const position = target.clone().add(new THREE.Vector3(...dir).normalize().multiplyScalar(distance));
    const [p0, t0] = [this.camera.position.clone(), this.controls.target.clone()];
    const start = performance.now();
    const step = () => {
      const t = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? Math.min(1, (performance.now() - start) / MOVE_MS) : 1;
      const k = 1 - (1 - t) ** 3;
      this.camera.position.lerpVectors(p0, position, k);
      this.controls.target.lerpVectors(t0, target, k);
      this.controls.update();
      this.draw();
      if (t < 1) this.flight = requestAnimationFrame(step);
    };
    step();
  }

  private fitCanvas() {
    const [w, h] = [Math.max(1, this.host.clientWidth), Math.max(1, this.host.clientHeight)];
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const m of [this.materials.edge, this.materials.edgePicked, this.materials.floor]) m.resolution.set(w, h);
    this.draw();
  }

  private draw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const { edge, floor } = this.materials;
      const near = Math.min(1, FINE_LINES_M / this.metresPerPixel(this.controls.target.toArray() as Point3));
      edge.linewidth = EDGE_PX * Math.max(0.5, near);
      edge.opacity = Math.max(0.65, near);
      floor.opacity = FLOOR_OPACITY * Math.max(0.3, near);
      this.renderer.render(this.scene, this.camera);
      for (const f of this.watchers) f();
    });
  }
}
