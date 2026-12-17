/**
 * Una funda low-poly, sin dibujar nada: la geometría de los personajes de «El Bloque» (el reparto
 * «low-poly 2» del pipeline de vídeo, `bench/xen_toon/reparto_lp2.py` y sus formas de
 * `personajes.py`), pasada de Blender a las cuentas de aquí. Las mismas piezas (esferas, tubos y cajas
 * biseladas, todas facetadas), las mismas medidas y los mismos colores; lo que cambia:
 *
 * - **Pose T**, como pide VRM: los brazos en horizontal y las palmas hacia abajo (en el vídeo cuelgan).
 * - **Huesos de VRM**: los del vídeo más los pies (los zapatos van con ellos), las clavículas y un hueso
 *   por dedo (así se cierran los puños de la guardia). Cada pieza va entera con su hueso, como allí;
 *   el tronco, por alturas (cadera, columna y pecho), para que se doble con las animaciones del mundo.
 * - **Colores por vértice**: todo el cuerpo es una malla y un material (dos: lo mate y lo que brilla),
 *   una sola llamada de dibujo por personaje.
 * - **La cara**: la plantilla del vídeo (la mitad de delante de la cabeza, con sus UV), dos veces: los
 *   ojos y la boca, cada una con su hoja de dibujos (faces.ts) y sus expresiones de VRM.
 * - Lo que en el vídeo es de un personaje se puede poner a cualquiera (los pendientes, las gafas…) y
 *   hay peinados y ropa de más (rapado, calvo, melena, coleta; camiseta, pantalón corto y falda).
 *
 * Se trabaja en las coordenadas de Blender (Z arriba, mirando a −Y) para copiar los números tal cual,
 * y al final se pasa a las de VRM (Y arriba, mirando a +Z): (x, y, z) → (x, z, −y).
 */
import { bodyValue, type LpRecipe } from "./recipe";

export type V3 = [number, number, number];

/** Los huesos, en este orden (los nombres son los de VRM: así no hace falta tabla al exportar). */
export const LP_BONES = [
  ["hips", -1],
  ["spine", 0],
  ["chest", 1],
  ["neck", 2],
  ["head", 3],
  ["leftShoulder", 2],
  ["leftUpperArm", 5],
  ["leftLowerArm", 6],
  ["leftHand", 7],
  ["rightShoulder", 2],
  ["rightUpperArm", 9],
  ["rightLowerArm", 10],
  ["rightHand", 11],
  ["leftUpperLeg", 0],
  ["leftLowerLeg", 13],
  ["leftFoot", 14],
  ["rightUpperLeg", 0],
  ["rightLowerLeg", 16],
  ["rightFoot", 17],
  ["leftThumbMetacarpal", 8],
  ["leftIndexProximal", 8],
  ["leftMiddleProximal", 8],
  ["leftRingProximal", 8],
  ["leftLittleProximal", 8],
  ["rightThumbMetacarpal", 12],
  ["rightIndexProximal", 12],
  ["rightMiddleProximal", 12],
  ["rightRingProximal", 12],
  ["rightLittleProximal", 12],
] as const;
export type LpBoneName = (typeof LP_BONES)[number][0];
const B = Object.fromEntries(LP_BONES.map(([n], i) => [n, i])) as Record<LpBoneName, number>;

/**
 * Una malla con índices: posición, color lineal y hueso por vértice (los vértices se comparten dentro
 * de cada pieza). Sin normales: se dibuja facetada (`flatShading`, y al cargar el VRM, GLTFLoader hace
 * lo mismo con una malla sin normales), que es como se ve en el vídeo y pesa la tercera parte.
 */
export interface LpMesh {
  pos: number[];
  col: number[];
  bone: number[];
  index: number[];
}
/** Una capa de la cara: con UV (0…1 en el cuadro de la cara), toda con la cabeza. */
export interface LpFaceLayer {
  pos: number[];
  uv: number[];
  index: number[];
}
export interface LpBuild {
  /** Posición de cada hueso (en el mundo, ya en las coordenadas de VRM), en el orden de LP_BONES. */
  joints: V3[];
  /** Lo mate (ropa, piel, pelo) y lo que brilla (gafas, zapatos, perlas…). */
  matte: LpMesh;
  gloss: LpMesh;
  eyes: LpFaceLayer;
  mouth: LpFaceLayer;
  tris: number;
  /** Lo alto de la cabeza (sin pelo), para encuadrar la cara. */
  top: number;
  /** Altura total (con el pelo). */
  height: number;
}

/* ------------------------------------------------------------------------------------------------ */
/* Las formas (personajes.py: esfera, tubo, caja), en polígonos                                     */
/* ------------------------------------------------------------------------------------------------ */

type Poly = V3[];
type BoneOf = number | ((p: V3) => number);

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Esfera UV (create_uvsphere de Blender): `segs` alrededor, `rings` de polo a polo. */
function sphere(center: V3, radii: V3, segs = 12, rings = 8, touch?: (p: V3) => V3): Poly[] {
  const ring: V3[][] = [];
  for (let i = 1; i < rings; i++) {
    const th = (Math.PI * i) / rings;
    const row: V3[] = [];
    for (let j = 0; j < segs; j++) {
      const ph = (2 * Math.PI * j) / segs;
      row.push([Math.cos(ph) * Math.sin(th), Math.sin(ph) * Math.sin(th), Math.cos(th)]);
    }
    ring.push(row);
  }
  const place = (u: V3): V3 => {
    let p: V3 = [u[0] * radii[0], u[1] * radii[1], u[2] * radii[2]];
    if (touch) p = touch(p);
    return add(p, center);
  };
  const top = place([0, 0, 1]);
  const bot = place([0, 0, -1]);
  const R = ring.map((r) => r.map(place));
  const out: Poly[] = [];
  for (let j = 0; j < segs; j++) {
    const k = (j + 1) % segs;
    out.push([top, R[0]![j]!, R[0]![k]!]);
    for (let i = 0; i < R.length - 1; i++) out.push([R[i]![j]!, R[i + 1]![j]!, R[i + 1]![k]!, R[i]![k]!]);
    out.push([R[R.length - 1]![j]!, bot, R[R.length - 1]![k]!]);
  }
  return out;
}

/** Tubo (create_cone): de p0 (radio r0) a p1 (radio r1), con tapas y `sides` lados; `rings` corta a lo largo. */
function tube(p0: V3, p1: V3, r0: number, r1: number, sides = 8, rings: number[] = [], shape?: (p: V3, u: number) => V3): Poly[] {
  const w = norm(sub(p1, p0));
  // El eje «arriba» de la pieza, lo más parecido a Z (to_track_quat("Z", "Y") en el pipeline).
  let up: V3 = Math.abs(w[2]) > 0.98 ? [0, 1, 0] : [0, 0, 1];
  up = norm(sub(up, mul(w, dot(up, w))));
  const side = cross(up, w);
  const us = [0, ...rings, 1];
  const loops = us.map((u) => {
    const c = lerp(p0, p1, u);
    const r = r0 + (r1 - r0) * u;
    const loop: V3[] = [];
    for (let j = 0; j < sides; j++) {
      const a = Math.PI / sides + (2 * Math.PI * j) / sides;
      let p = add(c, add(mul(side, Math.cos(a) * r), mul(up, Math.sin(a) * r)));
      if (shape) p = shape(p, u);
      loop.push(p);
    }
    return loop;
  });
  const out: Poly[] = [];
  for (let i = 0; i < loops.length - 1; i++) {
    const a = loops[i]!, b = loops[i + 1]!;
    for (let j = 0; j < sides; j++) {
      const k = (j + 1) % sides;
      out.push([a[j]!, a[k]!, b[k]!, b[j]!]);
    }
  }
  if (r0 > 0) out.push([...loops[0]!].reverse());
  if (r1 > 0) out.push([...loops[loops.length - 1]!]);
  return out;
}

/** Caja (create_cube) de medidas `dims` (enteras), con los cantos biselados `bevel` (un segmento). */
function box(center: V3, dims: V3, bevel = 0): Poly[] {
  const h: V3 = [dims[0] / 2, dims[1] / 2, dims[2] / 2];
  const b = Math.min(bevel, 0.49 * Math.min(h[0], h[1], h[2]) * 2);
  const P = (x: number, y: number, z: number): V3 => add(center, [x, y, z]);
  if (b <= 0) {
    const c = (sx: number, sy: number, sz: number) => P(sx * h[0], sy * h[1], sz * h[2]);
    return [
      [c(1, -1, -1), c(1, 1, -1), c(1, 1, 1), c(1, -1, 1)],
      [c(-1, -1, -1), c(-1, -1, 1), c(-1, 1, 1), c(-1, 1, -1)],
      [c(-1, 1, -1), c(-1, 1, 1), c(1, 1, 1), c(1, 1, -1)],
      [c(-1, -1, -1), c(1, -1, -1), c(1, -1, 1), c(-1, -1, 1)],
      [c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1)],
      [c(-1, -1, -1), c(-1, 1, -1), c(1, 1, -1), c(1, -1, -1)],
    ];
  }
  // Cada esquina da tres vértices (uno por cara); las caras se encogen, los cantos son tiras y las
  // esquinas, triángulos.
  const v = (ax: 0 | 1 | 2, sx: number, sy: number, sz: number): V3 => {
    const s = [sx, sy, sz];
    const q = [0, 1, 2].map((i) => s[i]! * (i === ax ? h[i]! : h[i]! - b));
    return P(q[0]!, q[1]!, q[2]!);
  };
  const out: Poly[] = [];
  const S = [-1, 1];
  // Caras: la de X (sx), etc.; con su orden hacia fuera.
  for (const sx of S) out.push(orient([v(0, sx, -1, -1), v(0, sx, 1, -1), v(0, sx, 1, 1), v(0, sx, -1, 1)], [sx, 0, 0]));
  for (const sy of S) out.push(orient([v(1, -1, sy, -1), v(1, 1, sy, -1), v(1, 1, sy, 1), v(1, -1, sy, 1)], [0, sy, 0]));
  for (const sz of S) out.push(orient([v(2, -1, -1, sz), v(2, 1, -1, sz), v(2, 1, 1, sz), v(2, -1, 1, sz)], [0, 0, sz]));
  // Cantos: entre la cara del eje a y la del eje b, a lo largo del tercero.
  const axes: [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2][] = [[0, 1, 2], [0, 2, 1], [1, 2, 0]];
  for (const [a, c, along] of axes) {
    for (const sa of S)
      for (const sc of S) {
        const corner = (t: number): [number, number, number] => {
          const s: [number, number, number] = [0, 0, 0];
          s[a] = sa;
          s[c] = sc;
          s[along] = t;
          return s;
        };
        const q = [v(a, ...corner(-1)), v(a, ...corner(1)), v(c, ...corner(1)), v(c, ...corner(-1))];
        const n: V3 = [0, 0, 0];
        n[a] = sa;
        n[c] = sc;
        out.push(orient(q, n));
      }
  }
  for (const sx of S) for (const sy of S) for (const sz of S) out.push(orient([v(0, sx, sy, sz), v(1, sx, sy, sz), v(2, sx, sy, sz)], [sx, sy, sz]));
  return out;
}

/** Aro (toro): centro, eje del aro, radio mayor y menor. */
function torus(center: V3, axis: "x" | "y", R: number, r: number, nu = 10, nv = 4): Poly[] {
  const q: V3[][] = [];
  for (let i = 0; i < nu; i++) {
    const a = (2 * Math.PI * i) / nu;
    const row: V3[] = [];
    for (let j = 0; j < nv; j++) {
      const b = (2 * Math.PI * j) / nv;
      const ring = R + r * Math.cos(b);
      // En el plano perpendicular al eje: (u, w) del aro, y lo que sobresale a lo largo del eje.
      const u = ring * Math.cos(a), w = ring * Math.sin(a), e = r * Math.sin(b);
      row.push(axis === "x" ? add(center, [e, u, w]) : add(center, [u, e, w]));
    }
    q.push(row);
  }
  const out: Poly[] = [];
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      const i2 = (i + 1) % nu, j2 = (j + 1) % nv;
      const f = [q[i]![j]!, q[i2]![j]!, q[i2]![j2]!, q[i]![j2]!];
      // Hacia fuera del tubo: el centro del tubo en ese ángulo.
      const a = (2 * Math.PI * (i + 0.5)) / nu;
      const tc: V3 = axis === "x" ? add(center, [0, R * Math.cos(a), R * Math.sin(a)]) : add(center, [R * Math.cos(a), 0, R * Math.sin(a)]);
      out.push(orient(f, sub(centroid(f), tc)));
    }
  return out;
}

function centroid(p: Poly): V3 {
  let c: V3 = [0, 0, 0];
  for (const v of p) c = add(c, v);
  return mul(c, 1 / p.length);
}
function normalOf(p: Poly): V3 {
  // Newell: vale para polígonos no del todo planos.
  let n: V3 = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!;
    n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]);
  }
  return n;
}
/** El polígono con su cara hacia `out`. */
function orient(p: Poly, out: V3): Poly {
  return dot(normalOf(p), out) < 0 ? [...p].reverse() : p;
}
/** Todos los polígonos hacia fuera de su centro (piezas convexas hechas a mano: la nariz). */
function outward(ps: Poly[]): Poly[] {
  let c: V3 = [0, 0, 0];
  let n = 0;
  for (const p of ps) for (const v of p) (c = add(c, v)), n++;
  c = mul(c, 1 / n);
  return ps.map((p) => orient(p, sub(centroid(p), c)));
}
/** Gira las piezas alrededor de un punto (gira() del pipeline), grados, eje X o Y. */
function turn(ps: Poly[], center: V3, deg: number, axis: "X" | "Y"): Poly[] {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const f = (p: V3): V3 => {
    const d = sub(p, center);
    const r: V3 = axis === "X" ? [d[0], d[1] * c - d[2] * s, d[1] * s + d[2] * c] : [d[0] * c + d[2] * s, d[1], -d[0] * s + d[2] * c];
    return add(center, r);
  };
  return ps.map((p) => p.map(f));
}
/** Recorta con un plano (bisect_plane con clear_outer): se queda lo que tiene dot(p − o, n) ≤ 0. */
function clip(ps: Poly[], o: V3, n: V3): Poly[] {
  const out: Poly[] = [];
  for (const p of ps) {
    const res: V3[] = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      const da = dot(sub(a, o), n), db = dot(sub(b, o), n);
      if (da <= 0) res.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) res.push(lerp(a, b, da / (da - db)));
    }
    if (res.length >= 3) out.push(res);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ */
/* El personaje (persona() de reparto_lp2.py)                                                       */
/* ------------------------------------------------------------------------------------------------ */

/** sRGB (#rrggbb) → lineal, como hace Three.js con los colores. */
function lin(hex: string): V3 {
  const c = (i: number) => {
    const s = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [c(0), c(1), c(2)];
}

class Builder {
  matte: LpMesh = { pos: [], col: [], bone: [], index: [] };
  gloss: LpMesh = { pos: [], col: [], bone: [], index: [] };
  tris = 0;
  /** Añade polígonos (en coordenadas de Blender) con su color y su hueso. */
  put(ps: Poly[], color: V3, bone: BoneOf, shiny = false) {
    const m = shiny ? this.gloss : this.matte;
    // Dentro de una pieza, un vértice por sitio (con su color y su hueso).
    const seen = new Map<string, number>();
    const at = (v: V3) => {
      // Con una función, el hueso de cada vértice (el tronco se dobla por sus anillos, sin abrirse).
      const bo = typeof bone === "number" ? bone : bone(v);
      const key = `${v[0].toFixed(5)},${v[1].toFixed(5)},${v[2].toFixed(5)},${bo}`;
      let i = seen.get(key);
      if (i === undefined) {
        i = m.pos.length / 3;
        m.pos.push(v[0], v[2], -v[1]);
        m.col.push(color[0], color[1], color[2]);
        m.bone.push(bo);
        seen.set(key, i);
      }
      return i;
    };
    for (const p of ps) {
      const ids = p.map(at);
      for (let i = 1; i + 1 < ids.length; i++) {
        // Sin triángulos que no tapan nada (los del pelo pegado a la frente).
        if (ids[0] === ids[i] || ids[i] === ids[i + 1] || ids[0] === ids[i + 1]) continue;
        m.index.push(ids[0]!, ids[i]!, ids[i + 1]!);
        this.tris++;
      }
    }
  }
}

/** El personaje entero, de pie en el suelo, mirando a +Z (VRM), en pose T. */
export function buildLp(r: LpRecipe): LpBuild {
  const alto = bodyValue(r, "height");
  const ca = bodyValue(r, "width");
  const barriga = Math.max(0, bodyValue(r, "belly"));
  const caraAncha = bodyValue(r, "face");
  const nz = bodyValue(r, "nose");
  const zc = 1.42 * alto;
  const hz = 1.18 * alto;
  const g = new Builder();

  const piel = lin(r.skin);
  const sonrosada: V3 = [Math.min(1, piel[0] * 0.98), Math.min(1, piel[1] * 0.78), Math.min(1, piel[2] * 0.74)];
  const housecoat = r.top === "housecoat";
  const suit = r.top === "suit";
  const top = lin(r.colors.top);
  const top2 = lin(r.colors.top2);
  const pant = lin(r.colors.bottom);
  const legs = lin(r.colors.legs);
  const zap = lin(r.colors.shoes);
  const suela = lin("#e1deda");
  const pelo = lin(r.hairColor);
  const negro = lin("#27272c");
  const brillo = lin("#c4cee1");

  // --- los huesos (Blender), en pose T: los brazos en horizontal desde el hombro
  const J: Record<string, V3> = {};
  J.hips = [0, 0, 0.6 * alto];
  J.spine = [0, 0, 0.78 * alto];
  J.chest = [0, 0, 0.98 * alto];
  J.neck = [0, 0, hz];
  J.head = [0, 0, zc - 0.17];
  const arm = { upper: 0.242, fore: 0.232, hand: 0.11 };
  for (const [side, sx] of [["left", 1], ["right", -1]] as const) {
    const S: V3 = [sx * 0.2 * ca, 0, hz - 0.03];
    const E = add(S, [sx * arm.upper, 0, 0]);
    const W = add(E, [sx * arm.fore, 0, 0]);
    J[`${side}Shoulder`] = [sx * 0.04, 0, hz - 0.03];
    J[`${side}UpperArm`] = S;
    J[`${side}LowerArm`] = E;
    J[`${side}Hand`] = W;
    J[`${side}UpperLeg`] = [sx * 0.09, 0, 0.6 * alto];
    J[`${side}LowerLeg`] = [sx * 0.092, 0, 0.33 * alto];
    J[`${side}Foot`] = [sx * 0.095, 0, 0.06];
    // La mano en pose T: los dedos hacia fuera, la palma hacia abajo y el pulgar hacia delante (−Y).
    const fingerY = (i: number) => -0.027 + 0.018 * i;
    J[`${side}ThumbMetacarpal`] = add(W, [sx * 0.02, -0.028, -0.008]);
    (["Index", "Middle", "Ring", "Little"] as const).forEach((f, i) => (J[`${side}${f}Proximal`] = add(W, [sx * 0.072, fingerY(i), -0.004])));
  }
  const bz = (z: number) => (z >= J.chest![2] ? B.chest : z >= J.spine![2] ? B.spine : B.hips);
  const byHeight = (p: V3) => bz(p[2]);

  // --- la cabeza: la de siempre, con mandíbula, orejas y nariz
  const cabeza = (co: V3): V3 => {
    const z = co[2] / 0.18;
    const k = 1.0 - 0.1 * Math.max(0, -z - 0.25);
    return [co[0] * k * caraAncha, co[1] * k, co[2]];
  };
  g.put(sphere([0, 0, zc], [0.17, 0.165, 0.18], 12, 9, cabeza), piel, B.head);
  // La plantilla de la cara (la mitad de delante, algo por fuera) con sus UV: dos capas, ojos y boca.
  const plantilla = (scale: number): LpFaceLayer => {
    const layer: LpFaceLayer = { pos: [], uv: [], index: [] };
    const seen = new Map<string, number>();
    // Lo que se sale del cuadro (lo alto de la frente, los lados de una cara ancha) es transparente:
    // se queda en su borde, para no mirar la casilla de al lado de la hoja.
    const cl = (x: number) => Math.min(0.995, Math.max(0.005, x));
    const at = (v: V3) => {
      const key = `${v[0].toFixed(5)},${v[1].toFixed(5)},${v[2].toFixed(5)}`;
      let i = seen.get(key);
      if (i === undefined) {
        i = layer.pos.length / 3;
        layer.pos.push(v[0], v[2], -v[1]);
        layer.uv.push(cl((v[0] + 0.17) / 0.34), cl((v[2] - (zc - 0.19)) / 0.34));
        seen.set(key, i);
      }
      return i;
    };
    for (const p of sphere([0, 0, 0], [0.17, 0.165, 0.18], 12, 9, cabeza)) {
      const q = p.map((v) => add(mul(v, scale), [0, 0, zc]));
      if (centroid(q)[1] > -0.03) continue;
      const ids = q.map(at);
      for (let i = 1; i + 1 < ids.length; i++) layer.index.push(ids[0]!, ids[i]!, ids[i + 1]!);
    }
    return layer;
  };
  const eyes = plantilla(1.012);
  const mouth = plantilla(1.016);
  g.tris += (eyes.index.length + mouth.index.length) / 3;
  {
    // La nariz: una cuña facetada.
    const y0 = -0.158, zn = zc - 0.028;
    const pts: V3[] = [
      [-0.012 * nz, y0, zn + 0.035], [0.012 * nz, y0, zn + 0.035], [-0.024 * nz, y0, zn - 0.02], [0.024 * nz, y0, zn - 0.02],
      [0, y0 - 0.034 * nz, zn - 0.012], [0, y0 - 0.006, zn - 0.028],
    ];
    const faces = [[0, 2, 4], [1, 4, 3], [0, 4, 1], [2, 5, 4], [4, 5, 3], [0, 1, 3, 5, 2]];
    g.put(outward(faces.map((f) => f.map((i) => pts[i]!))), sonrosada, B.head);
  }
  for (const sx of [1, -1]) g.put(sphere([sx * 0.168 * caraAncha, 0.005, zc - 0.005], [0.02, 0.03, 0.042], 7, 5), sonrosada, B.head);

  // --- el pelo
  /** El pelo acaba pegado a la frente a la altura zh (sobre el centro de la cabeza); por detrás de y0, entero. */
  const raya = (oy: number, oz: number, zh: number, y0: number) => {
    const k = Math.sqrt(1 - (zh / 0.18) ** 2) * 1.004;
    return (co: V3): V3 => {
      const x = co[0], y = co[1] + oy, z = co[2] + oz;
      if (z > zh || y > y0) return co;
      if (Math.hypot(x, y) < 0.02) return [0, -oy, zh - oz];
      const a = Math.atan2(y / 0.165, x / 0.17);
      return [0.17 * caraAncha * k * Math.cos(a), 0.165 * k * Math.sin(a) - oy, zh - oz];
    };
  };
  const head = (ps: Poly[], c = pelo, shiny = false) => g.put(ps, c, B.head, shiny);
  switch (r.hair) {
    case "bun": {
      head(sphere([0, 0.022, zc + 0.035], [0.186, 0.18, 0.172], 14, 10, raya(0.022, 0.035, 0.1, 0.045)));
      [-74, -45, -15, 15, 45, 74].forEach((a, i) => {
        const rr = i === 2 || i === 3 ? 0.046 : 0.043;
        const ra = (a * Math.PI) / 180;
        head(sphere([0.152 * Math.sin(ra), -0.142 * Math.cos(ra), zc + 0.118 - (0.02 * Math.abs(a)) / 74], [rr, rr * 0.85, rr * 0.9], 7, 5));
      });
      head(sphere([0, 0.1, zc + 0.185], [0.08, 0.075, 0.07], 9, 6));
      head(tube([0, 0.07, zc + 0.135], [0, 0.083, zc + 0.155], 0.055, 0.05, 9), lin("#e16fad"));
      break;
    }
    case "slick": {
      head(sphere([0, 0.018, zc + 0.05], [0.178, 0.174, 0.15], 14, 10, raya(0.018, 0.05, 0.112, 0.045)));
      head(tube([0, -0.135, zc + 0.128], [0, -0.1665, zc + 0.082], 0.032, 0.003, 6));
      const ct: V3 = [0.028, -0.07, zc + 0.168];
      head(turn(sphere(ct, [0.112, 0.084, 0.062], 10, 7), ct, 14, "Y"));
      for (const sx of [1, -1]) head(box([sx * 0.158, -0.045, zc + 0.01], [0.02, 0.04, 0.09], 0.005));
      break;
    }
    case "curlers": {
      head(sphere([0, 0.02, zc + 0.035], [0.186, 0.181, 0.17], 14, 10, raya(0.02, 0.035, 0.095, 0.045)));
      const rulo = lin("#f999c8");
      const at: V3[] = [[-0.105, -0.1, 0.135], [0.0, -0.125, 0.16], [0.105, -0.1, 0.135], [-0.1, 0.02, 0.2], [0.0, 0.0, 0.222], [0.1, 0.02, 0.2]];
      for (const [x, y, z] of at) {
        const gg = Math.abs(x) > 0.01 ? 0.022 : 0.0;
        const sg = x > 0 ? 1 : -1;
        head(tube([x - 0.042, y, zc + z + sg * gg], [x + 0.042, y, zc + z - sg * gg], 0.036, 0.036, 8), rulo);
        head(tube([x - 0.046, y, zc + z + sg * gg], [x + 0.046, y, zc + z - sg * gg], 0.02, 0.02, 6));
      }
      break;
    }
    case "spiky": {
      head(sphere([0, 0.012, zc + 0.065], [0.182, 0.176, 0.13], 14, 10, raya(0.012, 0.065, 0.1, 0.055)));
      const tips: V3[] = [[-0.1, -0.06, 0.05], [-0.05, -0.085, 0.07], [0.0, -0.09, 0.085], [0.052, -0.085, 0.072], [0.1, -0.06, 0.05], [-0.07, 0.01, 0.055], [0.0, 0.0, 0.07], [0.07, 0.01, 0.055]];
      for (const [x, y, h] of tips) {
        const zb = zc + 0.065 + 0.125 * Math.sqrt(Math.max(0.05, 1 - (x / 0.182) ** 2 - ((y - 0.012) / 0.176) ** 2));
        head(tube([x, y, zb - 0.02], [x * 1.12, y - 0.03, zb + h], 0.042, 0.004, 5));
      }
      break;
    }
    case "buzz":
      head(sphere([0, 0.01, zc + 0.02], [0.176, 0.171, 0.166], 14, 10, raya(0.01, 0.02, 0.085, 0.05)));
      break;
    case "bob": {
      // Media melena: un casco que por detrás de las orejas baja hasta la mandíbula, y el flequillo.
      head(sphere([0, 0.03, zc - 0.005], [0.2, 0.19, 0.2], 14, 10, raya(0.03, -0.005, 0.095, -0.02)));
      head(sphere([0, -0.1, zc + 0.125], [0.15, 0.07, 0.05], 10, 6));
      break;
    }
    case "ponytail": {
      head(sphere([0, 0.02, zc + 0.035], [0.184, 0.178, 0.17], 14, 10, raya(0.02, 0.035, 0.1, 0.045)));
      head(tube([0, 0.17, zc + 0.07], [0, 0.235, zc - 0.17], 0.05, 0.022, 7, [0.35, 0.7], (p, u) => add(p, [0, 0.035 * Math.sin(u * Math.PI), 0])));
      head(tube([0, 0.158, zc + 0.095], [0, 0.18, zc + 0.05], 0.044, 0.044, 8), lin("#e16fad"));
      break;
    }
    case "bald":
      break;
  }
  // --- las gafas
  if (r.glasses === "round") {
    const mont = lin("#ceb86f");
    for (const sx of [-1, 1]) {
      g.put(torus([sx * 0.064, -0.184, zc + 0.004], "y", 0.054, 0.0062, 16, 5), mont, B.head, true);
      g.put(tube([sx * 0.118, -0.18, zc + 0.012], [sx * 0.17, -0.01, zc + 0.012], 0.005, 0.005, 5), mont, B.head, true);
    }
    g.put(tube([-0.012, -0.186, zc + 0.012], [0.012, -0.186, zc + 0.012], 0.006, 0.006, 5), mont, B.head, true);
  } else if (r.glasses === "sun") {
    for (const sx of [-1, 1]) {
      g.put(box([sx * 0.06, -0.176, zc + 0.004], [0.1, 0.014, 0.062], 0.012), negro, B.head, true);
      g.put(box([sx * 0.06 - 0.018, -0.1845, zc + 0.016], [0.03, 0.002, 0.008]), brillo, B.head, true);
      g.put(tube([sx * 0.112, -0.172, zc + 0.016], [sx * 0.17, -0.01, zc + 0.014], 0.006, 0.006, 5), negro, B.head, true);
    }
    g.put(box([0, -0.18, zc + 0.016], [0.04, 0.01, 0.01]), negro, B.head, true);
  } else if (r.glasses === "onhead") {
    for (const sx of [-1, 1]) {
      const cg: V3 = [sx * 0.058, -0.147, zc + 0.135];
      g.put(turn(box(cg, [0.1, 0.014, 0.058], 0.012), cg, -38, "X"), negro, B.head, true);
      const cb: V3 = [sx * 0.058 - 0.018, -0.156, zc + 0.142];
      g.put(turn(box(cb, [0.03, 0.002, 0.008]), cb, -38, "X"), brillo, B.head, true);
      g.put(tube([sx * 0.105, -0.135, zc + 0.14], [sx * 0.178, 0.0, zc + 0.06], 0.006, 0.006, 5), negro, B.head, true);
    }
    g.put(box([0, -0.15, zc + 0.14], [0.04, 0.012, 0.012]), negro, B.head, true);
  }
  // --- los pendientes
  if (r.earrings === "pearls") {
    for (const sx of [1, -1]) g.put(sphere([sx * 0.172 * caraAncha, -0.01, zc - 0.058], [0.013, 0.013, 0.013], 7, 5), lin("#f9f7f1"), B.head, true);
  } else if (r.earrings === "hoops") {
    for (const sx of [1, -1]) g.put(torus([sx * 0.175 * caraAncha, -0.01, zc - 0.075], "x", 0.03, 0.005, 10, 4), lin("#f9da7c"), B.head, true);
  }
  if (r.mustache) for (const sx of [-1, 1]) head(tube([sx * 0.002, -0.178, zc - 0.058], [sx * 0.062, -0.16, zc - 0.072], 0.015, 0.005, 5));
  if (r.goatee) head(tube([0, -0.112, zc - 0.135], [0, -0.14, zc - 0.185], 0.036, 0.012, 6));

  // --- el cuerpo
  const zBajo = housecoat ? 0.36 * alto : 0.58 * alto;
  const zTop = hz + 0.02;
  {
    // El tronco: un tubo de diez lados con anillos, para que la barriga y la cintura tengan forma.
    const shape = (p: V3, u: number): V3 => {
      let k = 1 + barriga * Math.max(0, 1 - Math.abs(u - 0.32) / 0.5) - 0.05 * Math.max(0, 1 - Math.abs(u - 0.62) / 0.3);
      if (housecoat) k += 0.12 * (1 - u);
      if (u > 0.9) k *= 0.86;
      return [p[0] * 0.185 * ca * k, p[1] * 0.125 * k * (p[1] < 0 ? 1.22 : 1.0), p[2]];
    };
    // tube() hace los anillos de radio 1 → 0,9 y shape los ensancha.
    const t = tube([0, 0, zBajo], [0, 0, zTop], 1.0, 0.9, 10, [0.2, 0.4, 0.6, 0.8], shape);
    g.put(t, top, byHeight);
  }
  g.put(tube([0, 0, hz - 0.02], [0, 0, zc - 0.14], 0.052, 0.05, 8), piel, B.neck);
  const yf = -0.125 * 1.22 * (1 + barriga * 0.5);
  // Abajo: el pantalón (cadera), la falda o nada (la bata ya llega a las rodillas).
  if (!housecoat) {
    if (r.bottom === "skirt") {
      const sk = tube([0, 0, 0.62 * alto], [0, 0, 0.4 * alto], 1.0, 1.22, 10, [0.5]);
      g.put(sk.map((p) => p.map(([x, y, z]): V3 => [x * 0.17 * ca * (1 + 0.3 * barriga), y * 0.125 * (1 + 0.5 * barriga) * (y < 0 ? 1.15 : 1), z])), pant, B.hips);
    } else {
      const cad = tube([0, 0, 0.5 * alto], [0, 0, 0.6 * alto], 1.0, 1.04, 10);
      g.put(cad.map((p) => p.map(([x, y, z]): V3 => [x * 0.165 * ca * (1 + 0.3 * barriga), y * 0.12 * (1 + 0.5 * barriga), z])), pant, B.hips);
    }
  }
  if (r.top === "tee") {
    // Camiseta: un cuello redondo del color del detalle.
    g.put(tube([0, 0, hz + 0.004], [0, 0, hz + 0.026], 0.07, 0.064, 10), top2, B.chest);
  }
  if (r.top === "polo") {
    for (const sx of [-1, 1]) g.put(box([sx * 0.048, -0.1, hz + 0.012], [0.075, 0.07, 0.022], 0.006), top2, B.chest);
    g.put(box([0, -0.137, hz - 0.075], [0.034, 0.03, 0.13], 0.004), top2, B.chest);
    for (let i = 0; i < 2; i++) g.put(sphere([0, -0.155, hz - 0.045 - 0.05 * i], [0.008, 0.005, 0.008], 6, 4), suela, B.chest);
  }
  if (suit) {
    // La americana abierta (el color de la prenda), la camisa (el detalle) y la corbata.
    const cq = top, cq2: V3 = mul(top, 0.7);
    for (const sx of [-1, 1]) {
      let t = tube([0, 0, 0.5 * alto], [0, 0, hz + 0.025], 1.0, 0.92, 12).map((p) => p.map(([x, y, z]): V3 => [x * 0.205 * ca, y * 0.15 * (y < 0 ? 1.2 : 1.0), z]));
      t = clip(t, [sx * 0.045, 0, 0], [-sx, 0, 0]);
      g.put(t, cq, byHeight);
      g.put(box([sx * 0.085, -0.185, hz - 0.12], [0.055, 0.02, 0.19], 0.006), cq2, B.chest);
    }
    const cor = lin(r.colors.tie);
    g.put(box([0, -0.158, hz - 0.02], [0.036, 0.03, 0.034], 0.008), cor, B.chest);
    g.put(box([0, -0.162, hz - 0.17], [0.05, 0.014, 0.27], 0.01), cor, B.chest);
  }
  if (r.top === "cardigan") {
    for (let i = 0; i < 4; i++) {
      const z = hz - 0.1 - 0.085 * i;
      g.put(sphere([0, yf * 1.02, z], [0.011, 0.007, 0.011], 6, 4), suela, bz(z));
    }
    g.put(box([0, yf * 0.985, 0.82 * alto], [0.03, 0.02, 0.5 * alto], 0.004), top2, byHeight);
    for (const sx of [-1, 1]) {
      g.put(box([sx * 0.1, yf * 0.93, 0.68 * alto], [0.085, 0.025, 0.08], 0.006), top2, B.hips);
      g.put(box([sx * 0.045, -0.095, hz + 0.01], [0.07, 0.06, 0.02], 0.006), suela, B.chest);
    }
  }
  if (housecoat) {
    // La bata de boatiné: solapa, cinturón y los puntos cosidos.
    for (const sx of [-1, 1]) g.put(box([sx * 0.055, -0.137, hz - 0.1], [0.05, 0.03, 0.22], 0.008), top2, B.chest);
    const cint = tube([0, 0, 0.7 * alto], [0, 0, 0.74 * alto], 1.0, 1.0, 10);
    g.put(cint.map((p) => p.map(([x, y, z]): V3 => [x * 0.192 * ca * (1 + barriga * 0.75), y * 0.13 * (1 + barriga * 0.75) * (y < 0 ? 1.22 : 1.0), z])), top2, B.spine);
    const dots: [number, number][] = [[-0.09, 0.85], [0.09, 0.85], [-0.11, 0.58], [0.0, 0.58], [0.11, 0.58], [-0.06, 0.48], [0.06, 0.48]];
    for (const [x, z] of dots) {
      const y = -0.152 * (1 + 0.6 * barriga) * Math.sqrt(Math.max(0.1, 1 - (x / 0.24) ** 2));
      g.put(sphere([x, y, z * alto], [0.013, 0.008, 0.013], 6, 4), top2, bz(z * alto));
    }
  }

  // --- brazos (en pose T) y piernas
  const shortSleeves = r.top === "tee" || r.top === "polo";
  for (const [side, sx] of [["left", 1], ["right", -1]] as const) {
    const S = J[`${side}UpperArm`]!, E = J[`${side}LowerArm`]!, W = J[`${side}Hand`]!;
    const up = B[`${side}UpperArm` as LpBoneName], fore = B[`${side}LowerArm` as LpBoneName], hand = B[`${side}Hand` as LpBoneName];
    const manga = top;
    g.put(sphere(S, [0.063, 0.063, 0.063], 9, 6), manga, up);
    if (shortSleeves) {
      const med = lerp(S, E, 0.55);
      g.put(tube(S, med, 0.062, 0.066, 9), manga, up);
      g.put(tube(med, E, 0.046, 0.042, 8), piel, up);
      g.put(sphere(E, [0.046, 0.046, 0.046], 8, 6), piel, fore);
      g.put(tube(E, W, 0.043, 0.033, 8), piel, fore);
    } else {
      g.put(tube(S, E, 0.06, 0.052, 8), manga, up);
      g.put(sphere(E, [0.056, 0.056, 0.056], 8, 6), manga, fore);
      g.put(tube(E, W, 0.051, 0.046, 8), manga, fore);
      g.put(tube(lerp(E, W, 0.84), W, 0.051, 0.051, 8), suit ? suela : top2, fore);
    }
    // La mano: palma hacia abajo, cuatro dedos hacia fuera y el pulgar hacia delante.
    g.put(box(add(W, [sx * 0.042, 0, -0.002]), [0.075, 0.072, 0.036], 0.012), piel, hand);
    (["Index", "Middle", "Ring", "Little"] as const).forEach((f, i) => {
      const y = -0.027 + 0.018 * i;
      const k = J[`${side}${f}Proximal`]!;
      g.put(tube(k, add(W, [sx * (0.118 - 0.006 * Math.abs(i - 1.4)), y * 1.05, -0.014]), 0.0105, 0.008, 6), piel, B[`${side}${f}Proximal` as LpBoneName]);
    });
    g.put(tube(J[`${side}ThumbMetacarpal`]!, add(W, [sx * 0.068, -0.056, -0.026]), 0.0135, 0.009, 6), piel, B[`${side}ThumbMetacarpal` as LpBoneName]);

    const T0 = J[`${side}UpperLeg`]!, K = J[`${side}LowerLeg`]!, A = J[`${side}Foot`]!;
    const thigh = B[`${side}UpperLeg` as LpBoneName], shin = B[`${side}LowerLeg` as LpBoneName], foot = B[`${side}Foot` as LpBoneName];
    // Con bata o falda, las piernas van con medias (o piel); con pantalón corto, del muslo para abajo.
    const bare = housecoat || r.bottom === "skirt";
    const legUp = bare ? legs : pant;
    const legDown = bare || r.bottom === "shorts" ? legs : pant;
    g.put(tube(add(T0, [0, 0, 0.02]), K, 0.078, 0.062, 8), legUp, thigh);
    g.put(sphere(K, [0.061, 0.061, 0.061], 8, 6), legDown, shin);
    g.put(tube(K, A, 0.06, housecoat ? 0.05 : 0.056, 8), legDown, shin);
    g.put(box([sx * 0.097, -0.035, 0.048], [0.1, 0.2, 0.07], 0.02), zap, foot, true);
    g.put(box([sx * 0.097, -0.037, 0.011], [0.108, 0.212, 0.022], 0.006), suela, foot);
  }

  const toVrm = (p: V3): V3 => [p[0], p[2], -p[1]];
  const joints = LP_BONES.map(([n]) => toVrm(J[n]!));
  let height = 0;
  for (const m of [g.matte, g.gloss]) for (let i = 1; i < m.pos.length; i += 3) height = Math.max(height, m.pos[i]!);
  return { joints, matte: g.matte, gloss: g.gloss, eyes, mouth, tris: g.tris, top: zc + 0.18, height };
}

/** Las formas sueltas, para las pruebas (test/lowpoly.mts). */
export const _shapes = { sphere, tube, box, torus, clip };
