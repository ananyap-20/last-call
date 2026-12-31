import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
export function canopy() {
  const leaf = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ color: 0x6e9f9d, transparent: true, depthWrite: false }),
  );
  leaf.renderOrder = 50;
  return leaf;
}
