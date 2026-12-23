import * as THREE from 'three';
import { buildSolid } from './mesh';
import { type Solid, boxAround } from './model';

/** Small pictures of buildings, all from the same corner. */
export function picturesOf(buildings: Solid[][], px: number): string[] {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(2);
  renderer.setSize(px, px);
  const body = new THREE.MeshLambertMaterial({ color: '#f8f7f4', polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const line = new THREE.LineBasicMaterial({ color: '#4a5058', transparent: true, opacity: 0.55 });
  const back = new THREE.Vector3(0.62, -1, 0.5).normalize();
  const out = buildings.map((solids) => {
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cd, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(-0.55, -0.7, 1.15);
    scene.add(sun);
    const made: THREE.BufferGeometry[] = [];
    for (const s of solids) {
      const mesh = buildSolid(s);
      const edges = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(mesh.edges, 3));
      const group = new THREE.Group();
      group.add(new THREE.Mesh(mesh.body, body), new THREE.LineSegments(edges, line));
      group.position.set(s.x, s.y, s.z);
      group.rotation.z = (s.turn * Math.PI) / 180;
      scene.add(group);
      made.push(mesh.body, edges);
    }
    const { min, max } = boxAround(solids);
    const middle = new THREE.Vector3(...min).add(new THREE.Vector3(...max)).multiplyScalar(0.5);
    const r = new THREE.Vector3(...max).sub(new THREE.Vector3(...min)).length() / 2;
    const camera = new THREE.OrthographicCamera(-r, r, r, -r, 0, 4 * r);
    camera.up.set(0, 0, 1);
    camera.position.copy(middle).addScaledVector(back, 2 * r);
    camera.lookAt(middle);
    renderer.render(scene, camera);
    for (const g of made) g.dispose();
    return renderer.domElement.toDataURL();
  });
  body.dispose();
  line.dispose();
  renderer.dispose();
  renderer.forceContextLoss();
  return out;
}
