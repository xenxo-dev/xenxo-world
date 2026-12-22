/**
 * La funda de «El Bloque» en Three.js: el esqueleto en pose T con los huesos de VRM, el cuerpo en una
 * malla lisa con colores por vértice (dos materiales: lo mate y lo que brilla) y la cara en dos capas
 * con sus hojas de dibujos (faces.ts). Lo mismo sirve para la vista previa (con los brazos bajados),
 * para verla en movimiento (motion.ts) y para exportarla a VRM (export-vrm.ts).
 */
import * as THREE from "three";
import { buildLp, LP_BONES, type LpBuild, type LpFaceLayer, type LpMesh } from "./build";
import { drawFaceSheets, GRID } from "./faces";
import type { LpRecipe } from "./recipe";

export interface LpObjects {
  root: THREE.Group;
  /** En el orden de LP_BONES (sus nombres son los de VRM). */
  bones: THREE.Bone[];
  meshes: THREE.SkinnedMesh[];
  /** Los materiales de la cara (las expresiones los mueven de casilla). */
  eyes: THREE.MeshStandardMaterial | null;
  mouth: THREE.MeshStandardMaterial | null;
  build: LpBuild;
}

/** Monta la funda. Sin `faces` (en Node, sin lienzo), sin cara. */
export function lpObjects(r: LpRecipe, faces = true): LpObjects {
  const b = buildLp(r);
  const bones = LP_BONES.map(([name]) => {
    const bone = new THREE.Bone();
    bone.name = name;
    return bone;
  });
  LP_BONES.forEach(([, parent], i) => {
    const j = b.joints[i]!;
    if (parent < 0) bones[i]!.position.set(j[0], j[1], j[2]);
    else {
      const p = b.joints[parent]!;
      bones[i]!.position.set(j[0] - p[0], j[1] - p[1], j[2] - p[2]);
      bones[parent]!.add(bones[i]!);
    }
  });
  const root = new THREE.Group();
  root.name = "funda";
  root.add(bones[0]!);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const meshes: THREE.SkinnedMesh[] = [];
  const skinned = (g: THREE.BufferGeometry, m: THREE.Material, name: string) => {
    const mesh = new THREE.SkinnedMesh(g, m);
    mesh.name = name;
    mesh.castShadow = true;
    root.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
    meshes.push(mesh);
    return mesh;
  };
  const body = (m: LpMesh, name: string, roughness: number) => {
    if (!m.pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(m.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(m.nrm, 3));
    // El color en un byte por canal (en lineal; lo que se pierde no se nota en colores lisos).
    const col = new Uint8Array(m.col.length);
    for (let i = 0; i < col.length; i++) col[i] = Math.round(Math.min(1, Math.max(0, m.col[i]!)) * 255);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3, true));
    rigid(g, m.bone);
    g.setIndex(m.index);
    // Lisa, como en el vídeo desde el redondeo (antes, facetada).
    skinned(g, new THREE.MeshStandardMaterial({ name, vertexColors: true, roughness, metalness: 0 }), name);
  };
  body(b.matte, "lp_body", 0.86);
  body(b.gloss, "lp_gloss", 0.36);
  let eyes: THREE.MeshStandardMaterial | null = null;
  let mouth: THREE.MeshStandardMaterial | null = null;
  if (faces) {
    const sheets = drawFaceSheets(r.face);
    const head = LP_BONES.findIndex(([n]) => n === "head");
    const layer = (l: LpFaceLayer, canvas: HTMLCanvasElement, name: string) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(l.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(l.nrm, 3));
      // La primera casilla de la hoja (arriba a la izquierda): las expresiones mueven la textura.
      const uv = new Float32Array(l.uv.length);
      for (let i = 0; i < l.uv.length; i += 2) {
        uv[i] = l.uv[i]! / GRID;
        uv[i + 1] = 1 - (1 - l.uv[i + 1]!) / GRID;
      }
      g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      rigid(g, new Array(l.pos.length / 3).fill(head));
      g.setIndex(l.index);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      // Mezclada (no recortada): de lejos, con las mipmaps, un recorte se comía las cejas y el borde de
      // los ojos (quedaban dos puntos). Va encima de la cabeza y sin escribir profundidad.
      const mat = new THREE.MeshStandardMaterial({ name, map: tex, transparent: true, depthWrite: false, roughness: 0.6, metalness: 0 });
      skinned(g, mat, name);
      return mat;
    };
    eyes = layer(b.eyes, sheets.eyes, "lp_eyes");
    mouth = layer(b.mouth, sheets.mouth, "lp_mouth");
  }
  return { root, bones, meshes, eyes, mouth, build: b };
}

/** Cada vértice, entero con su hueso (piezas rígidas, como en el vídeo): índices y pesos en un byte. */
function rigid(g: THREE.BufferGeometry, bone: number[]) {
  const n = bone.length;
  const idx = new Uint8Array(n * 4);
  const w = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    idx[i * 4] = bone[i]!;
    w[i * 4] = 255;
  }
  g.setAttribute("skinIndex", new THREE.BufferAttribute(idx, 4));
  g.setAttribute("skinWeight", new THREE.BufferAttribute(w, 4, true));
}

/**
 * La vista previa del configurador: la funda con los brazos bajados, quieta. Para la vista de la cara,
 * `top` (la cámara mira 11 cm por debajo: FundaStudio) y `faceDist` dejan la cabeza entera, con el
 * pelo, en el centro (es grande: la de «El Bloque» mide casi medio metro con el pelo).
 */
export function lpPreview(r: LpRecipe): { group: THREE.Group; tris: number; top: number; faceDist: number } {
  const o = lpObjects(r);
  const at = (n: string) => o.bones[LP_BONES.findIndex(([b]) => b === n)]!;
  at("leftUpperArm").rotation.z = -1.25;
  at("rightUpperArm").rotation.z = 1.25;
  // Los codos, algo doblados hacia delante.
  at("leftLowerArm").rotation.y = -0.15;
  at("rightLowerArm").rotation.y = 0.15;
  o.root.updateMatrixWorld(true);
  for (const m of o.meshes) m.frustumCulled = false;
  const { chin, height } = o.build;
  // Con fov 28°, de la barbilla a lo más alto del pelo y un poco de aire.
  const faceDist = Math.max(0.95, ((height - chin) * 1.25) / (2 * Math.tan((14 * Math.PI) / 180)));
  return { group: o.root, tris: o.build.tris, top: (chin + height) / 2 + 0.11, faceDist };
}

/** Libera lo que ha creado `lpObjects` (las texturas de la cara no van a ninguna caché). */
export function disposeLp(root: THREE.Object3D) {
  root.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    const mat = m.material as THREE.MeshStandardMaterial;
    mat.map?.dispose();
    mat.dispose();
  });
}
