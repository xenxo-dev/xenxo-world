/**
 * Una funda de «El Bloque», sin dibujar nada: la geometría de los personajes de la serie de vídeos (el
 * reparto «low-poly 2» del pipeline, `bench/xen_toon/reparto_lp2.py` y sus formas de `personajes.py`)
 * con su aspecto «redondito» (`video_pipeline/shorts/lp2_redondear.py`, del 20/12/2026), pasada de
 * Blender a las cuentas de aquí. Las mismas piezas (esferas, tubos, cajas y aros), las mismas medidas y
 * los mismos colores, y el mismo redondeo (`LP_ROUND`, con sus números):
 *
 * - **Bisel** en cada pieza: de ancho, el 45 % de su medida mediana (con un mínimo), recortado para que
 *   no se pise (como `use_clamp_overlap` de Blender: el mismo en toda la pieza); los tramos, de 1 a 4
 *   según esa medida. Aquí cada forma sale ya biselada: los tubos, con las aristas y el canto de las
 *   tapas en curva (si el bisel llega a media cara, la sección queda redonda); las cajas, redondas; los
 *   aros, con su sección redonda; la nariz, con sus cantos.
 * - **Bolas** (la cabeza, el pelo, los rizos, el moño, las orejas, los hombros y las perlas): en el
 *   vídeo, una subdivisión que pasa por los vértices de siempre; aquí, la misma superficie, más fina
 *   (unos 3 cm de arista), con su tamaño (algo menos que 1: la bola abulta más que su polígono).
 * - **Más anchos** los puños y el cinturón (si no, se cruzaban con la manga y la bata).
 * - **Lisas**: normales suaves (vivas donde la pieza dobla mucho, como el borde del pelo en la frente).
 * - **La cabeza, un 18 % más grande** (todo lo que va con su hueso), y la cara pegada a ella, 2,5 mm
 *   por fuera.
 *
 * Lo que cambia respecto al vídeo:
 *
 * - **Pose T**, como pide VRM: los brazos en horizontal y las palmas hacia abajo (en el vídeo cuelgan).
 * - **Huesos de VRM**: los del vídeo más los pies (los zapatos van con ellos), las clavículas y un hueso
 *   por dedo (así se cierran los puños de la guardia). Cada pieza va entera con su hueso, como allí;
 *   el tronco, por alturas (cadera, columna y pecho), para que se doble con las animaciones del mundo.
 * - **Colores por vértice**: todo el cuerpo es una malla y un material (dos: lo mate y lo que brilla),
 *   una sola llamada de dibujo por personaje.
 * - **La cara**: la plantilla del vídeo (la mitad de delante de la cabeza, con sus UV), dos veces: los
 *   ojos y la boca, cada una con su hoja de dibujos (faces.ts) y sus expresiones de VRM; de cada una,
 *   solo la parte donde se dibuja algo.
 * - **Las bocas de los tubos que quedan dentro de otra pieza** (los brazos en los hombros y los codos,
 *   las piernas, el cuello, los dedos en la mano…) van abiertas: no se ven y no pesan.
 * - Lo que en el vídeo es de un personaje se puede poner a cualquiera (los pendientes, las gafas…) y
 *   hay peinados y ropa de más (rapado, calvo, melena, coleta; camiseta, pantalón corto y falda).
 *
 * Se trabaja en las coordenadas de Blender (Z arriba, mirando a −Y) para copiar los números tal cual,
 * y al final se pasa a las de VRM (Y arriba, mirando a +Z): (x, y, z) → (x, z, −y).
 */
import { bodyValue, type LpRecipe } from "./recipe";

export type V3 = [number, number, number];

/**
 * El redondeo del vídeo (lp2_redondear.py), con sus números. `test:lowpoly` los compara con los que se
 * trajeron (reparto.json → redondeo): si allí cambian, se cambian aquí.
 */
export const LP_ROUND = {
  /** FR: el ancho del bisel, por la medida mediana de la pieza. */
  fraction: 0.45,
  /** El ancho más pequeño (antes de recortarlo para que no se pise). */
  minWidth: 0.002,
  /** Los tramos del bisel según la medida mediana: `segs[i]` por debajo de `steps[i]`; por encima, el último. */
  steps: [0.03, 0.09, 0.2],
  segs: [1, 2, 3, 4],
  /** Solo se biselan las aristas de más de estos grados. */
  angle: 25,
  /** CAB: la cabeza y todo lo que va con su hueso, más grande desde el arranque del hueso. */
  head: 1.18,
  /** El molde de la cara, por fuera de la cabeza. */
  mould: 0.0025,
  /** BOLAS: [tramos de la subdivisión, tamaño, aristas que se respetan (grados)]. La capucha es de Xen. */
  balls: {
    _cabeza: [2, 0.985, 180],
    _pelo: [1, 1.0, 50],
    _mono: [2, 0.97, 180],
    "_rizo.": [1, 0.94, 180],
    "_perla.": [1, 1.0, 180],
    "_oreja.": [1, 0.97, 180],
    "_hombro.": [2, 0.94, 180],
    xen_capucha: [1, 1.0, 50],
  } as Record<string, readonly [number, number, number]>,
  /** ANCHAS: más anchas alrededor del eje de su hueso. */
  wide: { "_puno.": 1.13, _cinturon: 1.035 } as Record<string, number>,
};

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
 * Una malla con índices: posición, normal, color lineal y hueso por vértice (los vértices se comparten
 * dentro de cada pieza mientras la normal sea la misma).
 */
export interface LpMesh {
  pos: number[];
  nrm: number[];
  col: number[];
  bone: number[];
  index: number[];
}
/** Una capa de la cara: con UV (0…1 en el cuadro de la cara), toda con la cabeza. */
export interface LpFaceLayer {
  pos: number[];
  nrm: number[];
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
  /** Lo alto de la cabeza (sin pelo) y la barbilla, para encuadrar la cara. */
  top: number;
  chin: number;
  /** Altura total (con el pelo). */
  height: number;
}

/* ------------------------------------------------------------------------------------------------ */
/* Las formas (personajes.py: esfera, tubo, caja) con el redondeo (lp2_redondear.py), en polígonos  */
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

/** La arista de lo liso (las bolas y las esferas): unos 3 cm, nunca con menos segmentos que en el vídeo. */
const EDGE = 0.03;
/** Lo que dobla más que esto entre dos caras de una pieza se queda vivo al sombrear (el resto, liso). */
const SHARP = 60;

/** El bisel del vídeo para una pieza de estas medidas: el ancho que pide y sus tramos. */
function bevelOf(dims: readonly number[]): { w: number; segs: number } {
  const m = [...dims].sort((a, b) => a - b)[1]!;
  const i = LP_ROUND.steps.findIndex((s) => m < s);
  return { w: Math.max(LP_ROUND.minWidth, LP_ROUND.fraction * m), segs: LP_ROUND.segs[i < 0 ? LP_ROUND.steps.length : i]! };
}

/**
 * El perfil del bisel (el de Blender, 0,5) en la esquina P, de P + a a P + b: un cuarto de círculo si
 * la esquina es recta (una elipse si no), con `segs` tramos.
 */
function profile(P: V3, a: V3, b: V3, segs: number): V3[] {
  const out: V3[] = [];
  for (let k = 0; k <= segs; k++) {
    const t = (Math.PI / 2) * (k / segs);
    out.push(add(P, add(mul(a, 1 - Math.sin(t)), mul(b, 1 - Math.cos(t)))));
  }
  return out;
}

/** Un polígono cerrado con cada esquina en curva: de `w` antes de la esquina a `w` después. */
function roundLoop(loop: V3[], w: number, segs: number): V3[] {
  if (w <= 1e-7) return loop;
  const n = loop.length;
  const out: V3[] = [];
  for (let j = 0; j < n; j++) {
    const P = loop[j]!;
    const a = sub(loop[(j + n - 1) % n]!, P), c = sub(loop[(j + 1) % n]!, P);
    out.push(...profile(P, mul(a, w / (len(a) || 1)), mul(c, w / (len(c) || 1)), segs));
  }
  return out;
}

/**
 * Cuántos segmentos (alrededor y de polo a polo) para que una esfera lisa tenga unos 3 cm de arista; las
 * pequeñas (botones, puntos), al menos 8 × 6, para que de frente no parezcan rombos.
 */
function res(radii: V3, segs: number, rings: number, k: number): { S: number; G: number } {
  const R = Math.max(radii[0], radii[1]) * k;
  const S = Math.max(segs, 8, 2 * Math.round((Math.PI * R) / EDGE));
  return { S, G: Math.max(rings, 6, Math.round(S / 2)) };
}

/** La rejilla de una esfera UV: filas de polo a polo (cada polo, una fila de un mismo punto). */
function grid(center: V3, radii: V3, S: number, G: number, touch: ((p: V3) => V3) | undefined, k: number): V3[][] {
  const rows: V3[][] = [];
  for (let i = 0; i <= G; i++) {
    const th = (Math.PI * i) / G;
    const row: V3[] = [];
    for (let j = 0; j < S; j++) {
      const ph = (2 * Math.PI * j) / S;
      let p: V3 = [Math.cos(ph) * Math.sin(th) * radii[0], Math.sin(ph) * Math.sin(th) * radii[1], Math.cos(th) * radii[2]];
      if (touch) p = touch(p);
      row.push(add(center, mul(p, k)));
    }
    rows.push(row);
  }
  return rows;
}
function gridPolys(rows: V3[][]): Poly[] {
  const out: Poly[] = [];
  const S = rows[0]!.length;
  for (let i = 0; i + 1 < rows.length; i++)
    for (let j = 0; j < S; j++) {
      const k = (j + 1) % S;
      out.push([rows[i]![j]!, rows[i + 1]![j]!, rows[i + 1]![k]!, rows[i]![k]!]);
    }
  return out;
}
/** La normal de cada punto de una rejilla (hacia fuera): de las diferencias con sus vecinos. */
function gridNormals(rows: V3[][]): V3[][] {
  const G = rows.length - 1, S = rows[0]!.length;
  return rows.map((row, i) =>
    row.map((p, j) => {
      if (i === 0 || i === G) {
        // El polo: la media de las de la fila de al lado.
        const next = rows[i === 0 ? 1 : G - 1]!;
        let s: V3 = [0, 0, 0];
        for (let k = 0; k < S; k++) s = add(s, cross(sub(next[(k + 1) % S]!, p), sub(next[k]!, p)));
        return norm(i === 0 ? mul(s, -1) : s);
      }
      const around = sub(row[(j + 1) % S]!, row[(j + S - 1) % S]!);
      const down = sub(rows[i + 1]![j]!, rows[i - 1]![j]!);
      return norm(cross(down, around));
    }),
  );
}

/** Lo que encoge una esfera que el vídeo bisela (no es una bola): queda algo por dentro de sus vértices. */
const beveledBall = (segs: number, rings: number) => (1 + Math.cos(Math.PI / segs) * Math.cos(Math.PI / (2 * rings))) / 2;

/**
 * Esfera UV (create_uvsphere de Blender: `segs` alrededor, `rings` de polo a polo), lisa: la misma
 * superficie, con más segmentos. Una bola (`tam`, lp2_redondear.BOLAS) pasa por sus vértices de siempre
 * con su tamaño; si no, el vídeo la bisela y queda algo por dentro de sus vértices.
 */
function sphere(center: V3, radii: V3, segs = 12, rings = 8, o: { touch?: (p: V3) => V3; tam?: number } = {}): Poly[] {
  const k = o.tam ?? beveledBall(segs, rings);
  const { S, G } = res(radii, segs, rings, k);
  return gridPolys(grid(center, radii, S, G, o.touch, k));
}

/** Una boca de tubo para una junta: su sección (ya biselada), la del anillo de al lado y el eje del tubo. */
type Mouth = { loop: V3[]; next: V3[]; axis: V3 };

/**
 * La bola de una junta (los hombros, los codos y las rodillas): de revolución alrededor del eje de los
 * tubos que entran en ella y, en cada mitad, con la sección de su tubo (`after`, el del hueso de la bola,
 * por el lado de +eje; `before`, el del otro hueso, por el otro) tal como está donde se cortan: sus
 * anillos son esa sección a escala, del radio `R`, así que se juntan por un anillo plano, sin dientes.
 * Lo que queda dentro de `after` (va con la bola) no se hace; la mitad de `before`, entera: al doblarse
 * la junta, tapa la boca del otro tubo. Sin `before` (el hombro, hacia el cuerpo), con la sección de
 * `after`. En el vídeo los brazos cuelgan y sus esferas, con los polos hacia arriba, ya van a lo largo
 * del brazo; y el codo y la rodilla son octógonos biselados como los tubos («así no se nota la junta»,
 * lp2_redondear.py).
 */
function joint(center: V3, R: number, after: Mouth, before: Mouth | null = null): Poly[] {
  const w = norm(after.axis);
  const u = norm(cross(w, Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]));
  const v = cross(w, u);
  const flat = (p: V3, c: V3): [number, number] => [dot(sub(p, c), u), dot(sub(p, c), v)];
  /** La sección del tubo donde corta la bola (entre su boca y el anillo de al lado) y a qué ángulo. */
  const cut = (m: Mouth) => {
    const c = centroid(m.loop);
    const far = Math.max(...m.loop.map((p) => Math.hypot(...flat(p, c))));
    const d = Math.sqrt(Math.max(0, R * R - far * far));
    const span = Math.abs(dot(sub(centroid(m.next), c), w)) || 1;
    const t = Math.min(1, d / span);
    return { loop: m.loop.map((p, k) => lerp(p, m.next[k]!, t)), at: Math.asin(Math.min(1, far / R)) };
  };
  /** Una sección: sus direcciones (sin repetir) y a qué distancia está su borde en cada una (1, lo más lejos). */
  const section = (loop: V3[]) => {
    const c = centroid(loop);
    const pts = loop.map((p) => flat(p, c));
    const far = Math.max(...pts.map(([x, y]) => Math.hypot(x, y)));
    const phis = pts
      .map(([x, y]) => (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI))
      .sort((a, b) => a - b)
      .filter((a, i, all) => i === 0 || a - all[i - 1]! > 1e-4);
    if (phis.length > 1 && 2 * Math.PI - phis[phis.length - 1]! + phis[0]! < 1e-4) phis.pop();
    const f = (phi: number) => {
      const dx = Math.cos(phi), dy = Math.sin(phi);
      let t = far;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i]!, [bx, by] = pts[(i + 1) % pts.length]!;
        const ex = bx - ax, ey = by - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-14) continue;
        const k = (ax * ey - ay * ex) / den, q = (ax * dy - ay * dx) / den;
        if (k > 0 && q >= -1e-9 && q <= 1 + 1e-9) t = Math.min(t, k);
      }
      return t / far;
    };
    return { phis, f };
  };
  const ring = (th: number, s: ReturnType<typeof section>) => {
    const at = add(center, mul(w, R * Math.cos(th)));
    return s.phis.map((phi) => add(at, mul(add(mul(u, Math.cos(phi)), mul(v, Math.sin(phi))), R * Math.sin(th) * s.f(phi))));
  };
  const eps = 0.05, slack = (15 * Math.PI) / 180;
  const ca = cut(after), sa = section(ca.loop);
  // Por el lado de +eje: desde dentro de su tubo (15° antes de donde corta) hasta casi el ecuador.
  const a0 = Math.max(0, ca.at - slack);
  const top = [a0, (a0 + Math.PI / 2 - eps) / 2, Math.PI / 2 - eps].map((th) => ring(th, sa));
  const sb = before ? section(cut(before).loop) : sa;
  const bottom = [Math.PI / 2 + eps, (2 * Math.PI) / 3, (5 * Math.PI) / 6, Math.PI].map((th) => ring(th, sb));
  const out = [...gridPolys(top), ...gridPolys(bottom)];
  // Entre las dos mitades, cosidas por sus ángulos (cada una con los suyos).
  const P = top[top.length - 1]!, Q = bottom[0]!;
  const angle = (p: V3) => (Math.atan2(...(flat(p, center).reverse() as [number, number])) + 2 * Math.PI) % (2 * Math.PI);
  const pa = P.map(angle), qa = Q.map(angle);
  let i = 0, j = 0;
  const m = P.length, n = Q.length;
  const next = (arr: number[], k: number, len: number) => arr[(k + 1) % len]! + (k + 1 >= len ? 2 * Math.PI : 0);
  // Las dos empiezan por su ángulo más pequeño (están ordenadas): se avanza por la que va detrás.
  while (i < m || j < n) {
    if (j >= n || (i < m && next(pa, i, m) <= next(qa, j, n))) {
      out.push([P[i % m]!, P[(i + 1) % m]!, Q[j % n]!]);
      i++;
    } else {
      out.push([P[i % m]!, Q[(j + 1) % n]!, Q[j % n]!]);
      j++;
    }
  }
  return out.map((p) => orient(p, sub(centroid(p), center)));
}

interface TubeOpts {
  /** Dónde se corta a lo largo (0…1), además de las puntas. */
  rings?: number[];
  /** Retoca cada punto (u: dónde va a lo largo, 0…1). */
  shape?: (p: V3, u: number) => V3;
  /** Las bocas que quedan dentro de otra pieza van sin tapa: [la de p0, la de p1]. */
  open?: [boolean, boolean];
  /** ANCHAS: más ancho alrededor de su eje, desde el centro de sus vértices (antes del bisel). */
  wide?: number;
  /** Para las juntas: cada boca (su sección ya biselada y la del anillo de al lado) y el eje del tubo. */
  ends?: (start: Mouth, end: Mouth) => void;
}

/**
 * Tubo (create_cone, con tapas): de p0 (radio r0) a p1 (radio r1), de `sides` lados, biselado como en
 * el vídeo: las aristas a lo largo, en curva (si el bisel llega a media cara, la sección queda redonda),
 * y el canto de las tapas, también.
 */
function tube(p0: V3, p1: V3, r0: number, r1: number, sides = 8, o: TubeOpts = {}): Poly[] {
  const w = norm(sub(p1, p0));
  // El eje «arriba» de la pieza, lo más parecido a Z (to_track_quat("Z", "Y") en el pipeline).
  let up: V3 = Math.abs(w[2]) > 0.98 ? [0, 1, 0] : [0, 0, 1];
  up = norm(sub(up, mul(w, dot(up, w))));
  const side = cross(up, w);
  const us = [0, ...(o.rings ?? []), 1];
  let loops = us.map((u) => {
    const c = lerp(p0, p1, u);
    const r = r0 + (r1 - r0) * u;
    return Array.from({ length: sides }, (_, j): V3 => {
      const a = Math.PI / sides + (2 * Math.PI * j) / sides;
      const p = add(c, add(mul(side, Math.cos(a) * r), mul(up, Math.sin(a) * r)));
      return o.shape ? o.shape(p, u) : p;
    });
  });
  if (o.wide) {
    const k = o.wide;
    const cen = centroid(loops.flat());
    loops = loops.map((l) =>
      l.map((p) => {
        const d = sub(p, cen);
        const along = mul(w, dot(d, w));
        return add(cen, add(along, mul(sub(d, along), k)));
      }),
    );
  }
  // El bisel, por las medidas de la pieza (de lado, de arriba abajo y a lo largo).
  const size = (ax: V3) => {
    let lo = Infinity, hi = -Infinity;
    for (const l of loops)
      for (const p of l) {
        const t = dot(p, ax);
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
    return hi - lo;
  };
  const { w: want, segs } = bevelOf([size(side), size(up), size(w)]);
  const n = loops.length - 1;
  const caps = [r0 > 0 && !o.open?.[0], r1 > 0 && !o.open?.[1]];
  // Recortado para que no se pise, igual en toda la pieza: media arista de cada anillo y, en las tapas,
  // lo que hay hasta el anillo de al lado (la mitad si al otro lado hay otra tapa).
  let bw = want;
  for (const l of loops) for (let j = 0; j < sides; j++) bw = Math.min(bw, len(sub(l[(j + 1) % sides]!, l[j]!)) / 2);
  const gap = (i: number, k: number) => Math.abs(dot(sub(centroid(loops[k]!), centroid(loops[i]!)), w));
  if (caps[0]) bw = Math.min(bw, gap(0, 1) / (n === 1 && caps[1] ? 2 : 1));
  if (caps[1]) bw = Math.min(bw, gap(n - 1, n) / (n === 1 && caps[0] ? 2 : 1));
  for (const i of [0, n])
    if (caps[i ? 1 : 0]) {
      const c = centroid(loops[i]!);
      for (const p of loops[i]!) bw = Math.min(bw, 0.9 * len(sub(p, c)));
    }
  const R = loops.map((l) => roundLoop(l, bw, segs));
  o.ends?.({ loop: R[0]!, next: R[1]!, axis: w }, { loop: R[n]!, next: R[n - 1]!, axis: w });
  // El canto de una tapa: del lado del tubo (a bw del canto, hacia el anillo de al lado) a la tapa (a bw, hacia su centro).
  const fillet = (i: number, next: number) => {
    const c = centroid(loops[i]!);
    const rows: V3[][] = Array.from({ length: segs + 1 }, () => []);
    R[i]!.forEach((q, k) => {
      const a = sub(R[next]![k]!, q), b = sub(c, q);
      profile(q, mul(a, bw / (len(a) || 1)), mul(b, bw / (len(b) || 1)), segs).forEach((p, t) => rows[t]!.push(p));
    });
    return { rows, c };
  };
  const seq: V3[][] = [];
  let c0: V3 | null = null, c1: V3 | null = null;
  if (caps[0] && bw > 1e-7) {
    const f = fillet(0, 1);
    seq.push(...f.rows.reverse());
    c0 = f.c;
  } else {
    seq.push(R[0]!);
    if (caps[0]) c0 = centroid(loops[0]!);
  }
  for (let i = 1; i < n; i++) seq.push(R[i]!);
  if (caps[1] && bw > 1e-7) {
    const f = fillet(n, n - 1);
    seq.push(...f.rows);
    c1 = f.c;
  } else {
    seq.push(R[n]!);
    if (caps[1]) c1 = centroid(loops[n]!);
  }
  const out: Poly[] = [];
  const m = seq[0]!.length;
  if (c0) for (let j = 0; j < m; j++) out.push([c0, seq[0]![(j + 1) % m]!, seq[0]![j]!]);
  for (let i = 0; i + 1 < seq.length; i++) {
    const a = seq[i]!, b = seq[i + 1]!;
    for (let j = 0; j < m; j++) {
      const k = (j + 1) % m;
      out.push([a[j]!, a[k]!, b[k]!, b[j]!]);
    }
  }
  if (c1) {
    const l = seq[seq.length - 1]!;
    for (let j = 0; j < m; j++) out.push([l[j]!, l[(j + 1) % m]!, c1]);
  }
  return out;
}

/**
 * Caja (create_cube) de medidas `dims` (enteras), con los cantos cortados `bevel` (un tramo, como
 * personajes.caja) y redondeada como en el vídeo: la caja de dentro más una esfera del radio del bisel
 * (en cada esquina, un octante de esfera; en cada canto, un cuarto de cilindro; las caras, planas).
 */
function box(center: V3, dims: V3, bevel = 0): Poly[] {
  const d0 = Math.min(...dims);
  const b = Math.min(bevel, 0.49 * d0);
  const { w, segs: s } = bevelOf(dims);
  // Con el canto ya cortado, el bisel del vídeo lo deja como un redondeo de 1,7 veces el corte.
  const R = Math.min(b > 0 ? Math.min(b * (1 + Math.SQRT1_2), b + w) : w, 0.499 * d0);
  const k: V3 = [dims[0] / 2 - R, dims[1] / 2 - R, dims[2] / 2 - R];
  const at = (sg: V3, d: V3): V3 => add(center, [sg[0] * k[0] + R * d[0], sg[1] * k[1] + R * d[1], sg[2] * k[2] + R * d[2]]);
  const out: Poly[] = [];
  const S = [-1, 1];
  for (const sx of S)
    for (const sy of S)
      for (const sz of S) {
        const sg: V3 = [sx, sy, sz];
        const P = (i: number, j: number) => at(sg, norm([sx * (i - j), sy * j, sz * (s - i)]));
        for (let i = 0; i < s; i++)
          for (let j = 0; j <= i; j++) {
            out.push([P(i, j), P(i + 1, j), P(i + 1, j + 1)]);
            if (j < i) out.push([P(i, j), P(i + 1, j + 1), P(i, j + 1)]);
          }
      }
  // Los cantos: a lo largo del eje A, entre los dos octantes que solo cambian en él.
  for (const A of [0, 1, 2] as const) {
    const [e1, e2] = ([0, 1, 2] as const).filter((x) => x !== A) as [0 | 1 | 2, 0 | 1 | 2];
    for (const s1 of S)
      for (const s2 of S) {
        const sg = (sa: number): V3 => {
          const v: V3 = [0, 0, 0];
          v[A] = sa;
          v[e1] = s1;
          v[e2] = s2;
          return v;
        };
        const d = (t: number): V3 => {
          const v: V3 = [0, 0, 0];
          v[e1] = s1 * (s - t);
          v[e2] = s2 * t;
          return norm(v);
        };
        for (let t = 0; t < s; t++) out.push([at(sg(-1), d(t)), at(sg(-1), d(t + 1)), at(sg(1), d(t + 1)), at(sg(1), d(t))]);
      }
    // Y las dos caras de este eje.
    for (const sa of S) {
      const n: V3 = [0, 0, 0];
      n[A] = sa;
      const corner = (a: number, c: number): V3 => {
        const v: V3 = [0, 0, 0];
        v[A] = sa;
        v[e1] = a;
        v[e2] = c;
        return at(v, n);
      };
      out.push([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]);
    }
  }
  return out.map((p) => orient(p, sub(centroid(p), center)));
}

/** Aro (toro): centro, eje del aro, radio mayor y menor; con su sección redonda (el bisel del vídeo). */
function torus(center: V3, axis: "x" | "y", R: number, r: number, nu = 10, nv = 4): Poly[] {
  const { w, segs } = bevelOf([2 * r, 2 * (R + r), 2 * (R + r)]);
  // Las aristas de la sección siempre doblan más de 25°; las del aro, solo si tiene pocos segmentos.
  const ring = 360 / nu > LP_ROUND.angle;
  let bw = Math.min(w, r * Math.sin(Math.PI / nv));
  if (ring) bw = Math.min(bw, (R - r) * Math.sin(Math.PI / nu));
  // La sección: (lo que sale del aro, lo que sobresale a lo largo del eje); fina: como mucho dos tramos por esquina.
  const sec = roundLoop(
    Array.from({ length: nv }, (_, j): V3 => [r * Math.cos((2 * Math.PI * j) / nv), r * Math.sin((2 * Math.PI * j) / nv), 0]),
    bw,
    Math.min(segs, 2),
  );
  const NU = ring ? nu * 2 : nu;
  const q = Array.from({ length: NU }, (_, i) => {
    const a = (2 * Math.PI * i) / NU;
    return sec.map(([rho, e]): V3 => {
      const u = (R + rho) * Math.cos(a), v = (R + rho) * Math.sin(a);
      return axis === "x" ? add(center, [e, u, v]) : add(center, [u, e, v]);
    });
  });
  const out: Poly[] = [];
  const m = sec.length;
  for (let i = 0; i < NU; i++)
    for (let j = 0; j < m; j++) {
      const i2 = (i + 1) % NU, j2 = (j + 1) % m;
      const f = [q[i]![j]!, q[i2]![j]!, q[i2]![j2]!, q[i]![j2]!];
      // Hacia fuera del tubo: el centro del tubo en ese ángulo.
      const a = (2 * Math.PI * (i + 0.5)) / NU;
      const tc: V3 = axis === "x" ? add(center, [0, R * Math.cos(a), R * Math.sin(a)]) : add(center, [R * Math.cos(a), 0, R * Math.sin(a)]);
      out.push(orient(f, sub(centroid(f), tc)));
    }
  return out;
}

/**
 * Una pieza convexa hecha a mano (la nariz), biselada como en el vídeo: sus vértices algo hacia dentro
 * y, alrededor, una esfera del ancho del bisel (cada canto, en curva; cada cara, casi plana).
 */
function roundedHull(ps: Poly[]): Poly[] {
  const V: V3[] = [];
  for (const p of ps) for (const v of p) if (!V.some((u) => len(sub(u, v)) < 1e-9)) V.push(v);
  const c = centroid(V);
  const dims = [0, 1, 2].map((i) => Math.max(...V.map((v) => v[i]!)) - Math.min(...V.map((v) => v[i]!)));
  const { w, segs } = bevelOf(dims);
  let edge = Infinity, inner = Infinity;
  for (const p of ps) {
    for (let i = 0; i < p.length; i++) edge = Math.min(edge, len(sub(p[(i + 1) % p.length]!, p[i]!)));
    inner = Math.min(inner, dot(sub(p[0]!, c), norm(normalOf(p))));
  }
  const bw = Math.min(w, edge / 2, 0.8 * inner);
  const k = 1 - bw / inner;
  const Vi = V.map((v) => add(c, mul(sub(v, c), k)));
  const S = 8 + 2 * segs, G = 4 + segs;
  const rows: V3[][] = [];
  for (let i = 0; i <= G; i++) {
    const th = (Math.PI * i) / G;
    const row: V3[] = [];
    for (let j = 0; j < S; j++) {
      const ph = (2 * Math.PI * j) / S;
      const u: V3 = [Math.cos(ph) * Math.sin(th), Math.sin(ph) * Math.sin(th), Math.cos(th)];
      let best = Vi[0]!;
      for (const v of Vi) if (dot(v, u) > dot(best, u)) best = v;
      row.push(add(best, mul(u, bw)));
    }
    rows.push(row);
  }
  return gridPolys(rows);
}

function centroid(p: Poly): V3 {
  let c: V3 = [0, 0, 0];
  for (const v of p) c = add(c, v);
  return mul(c, 1 / p.length);
}
function normalOf(p: Poly): V3 {
  // Newell: vale para polígonos no del todo planos (y su largo es el doble del área).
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

const key = (v: V3) => `${v[0].toFixed(5)},${v[1].toFixed(5)},${v[2].toFixed(5)}`;

class Builder {
  matte: LpMesh = { pos: [], nrm: [], col: [], bone: [], index: [] };
  gloss: LpMesh = { pos: [], nrm: [], col: [], bone: [], index: [] };
  tris = 0;
  /**
   * Añade una pieza (polígonos en coordenadas de Blender) con su color y su hueso. Lisa: en cada esquina,
   * la media de las caras de alrededor que no doblan más de `sharp` grados respecto a la suya.
   */
  put(ps: Poly[], color: V3 | ((p: V3) => V3), bone: BoneOf, shiny = false, sharp = SHARP) {
    const m = shiny ? this.gloss : this.matte;
    // Dentro de una pieza, un sitio por vértice.
    const ids = new Map<string, number>();
    const P: V3[] = [];
    const polys: number[][] = [];
    for (const p of ps) {
      const q: number[] = [];
      for (const v of p) {
        const k = key(v);
        let i = ids.get(k);
        if (i === undefined) {
          i = P.length;
          ids.set(k, i);
          P.push(v);
        }
        // Sin vértices repetidos (los de las puntas y los polos, o los del bisel que llega a media cara).
        if (!q.includes(i)) q.push(i);
      }
      if (q.length >= 3) polys.push(q);
    }
    const pn = polys.map((q) => normalOf(q.map((i) => P[i]!)));
    const un = pn.map(norm);
    const around: number[][] = P.map(() => []);
    polys.forEach((q, k) => q.forEach((i) => around[i]!.push(k)));
    const lim = Math.cos((sharp * Math.PI) / 180) - 1e-9;
    const out = new Map<string, number>();
    polys.forEach((q, k) => {
      // Sin área: no tapa nada (como lo del pelo pegado a la frente).
      if (len(pn[k]!) < 1e-12) return;
      const corner = q.map((i) => {
        let s: V3 = [0, 0, 0];
        for (const k2 of around[i]!) if (dot(un[k2]!, un[k]!) >= lim) s = add(s, pn[k2]!);
        const n = norm(s);
        const nk = `${i}|${n[0].toFixed(3)},${n[1].toFixed(3)},${n[2].toFixed(3)}`;
        let o = out.get(nk);
        if (o === undefined) {
          o = m.pos.length / 3;
          const v = P[i]!;
          m.pos.push(v[0], v[2], -v[1]);
          m.nrm.push(n[0], n[2], -n[1]);
          const cv = typeof color === "function" ? color(v) : color;
          m.col.push(cv[0], cv[1], cv[2]);
          m.bone.push(typeof bone === "number" ? bone : bone(v));
          out.set(nk, o);
        }
        return o;
      });
      for (let t = 1; t + 1 < corner.length; t++) {
        m.index.push(corner[0]!, corner[t]!, corner[t + 1]!);
        this.tris++;
      }
    });
  }
}

/** Dónde se dibuja algo en cada capa de la cara (u y v de 0 a 1 en el cuadro de la cara; faces.ts, con margen). */
const EYES_AT = [0.15, 0.85, 0.28, 0.92] as const;
const MOUTH_AT = [0.28, 0.72, 0.08, 0.56] as const;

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

  // --- la cabeza y lo que va con ella: un 18 % más grande, desde el arranque de su hueso (CAB)
  const H0 = J.head!;
  const big = (v: V3): V3 => add(H0, mul(sub(v, H0), LP_ROUND.head));
  const head = (ps: Poly[], c: V3 = pelo, shiny = false, sharp = SHARP) =>
    g.put(
      ps.map((p) => p.map(big)),
      c,
      B.head,
      shiny,
      sharp,
    );
  const ball = (k: string) => LP_ROUND.balls[k]!;

  // La cabeza: una bola, con su mandíbula.
  const cabeza = (co: V3): V3 => {
    const z = co[2] / 0.18;
    const k = 1.0 - 0.1 * Math.max(0, -z - 0.25);
    return [co[0] * k * caraAncha, co[1] * k, co[2]];
  };
  const HR: V3 = [0.17, 0.165, 0.18];
  const hc: V3 = [0, 0, zc];
  const [, tamC, vivC] = ball("_cabeza");
  const { S: hS, G: hG } = res([HR[0] * caraAncha, HR[1], HR[2]], 12, 9, tamC);
  // La de siempre (las UV de la cara salen de aquí) y la lisa, con su tamaño.
  const base = grid(hc, HR, hS, hG, cabeza, 1);
  const surf = base.map((row) => row.map((p) => add(hc, mul(sub(p, hc), tamC))));
  head(gridPolys(surf), piel, false, vivC);
  const hn = gridNormals(surf);
  /**
   * Una capa de la cara: el molde del vídeo (la mitad de delante de la cabeza, con sus UV), pegado a la
   * cabeza nueva `off` por fuera (en el vídeo, con un shrinkwrap), solo donde su hoja dibuja algo.
   */
  const plantilla = (scale: number, off: number, at: readonly [number, number, number, number]): LpFaceLayer => {
    const layer: LpFaceLayer = { pos: [], nrm: [], uv: [], index: [] };
    // Lo que se sale del cuadro (lo alto de la frente, los lados de una cara ancha) es transparente:
    // se queda en su borde, para no mirar la casilla de al lado de la hoja.
    const cl = (x: number) => Math.min(0.995, Math.max(0.005, x));
    const q = (i: number, j: number) => add(hc, mul(sub(base[i]![j]!, hc), scale));
    const uvOf = (p: V3): [number, number] => [(p[0] + 0.17) / 0.34, (p[2] - (zc - 0.19)) / 0.34];
    const seen = new Map<string, number>();
    const id = (i: number, j: number) => {
      const k = i === 0 || i === hG ? `${i}` : `${i},${j % hS}`;
      let n = seen.get(k);
      if (n === undefined) {
        n = layer.pos.length / 3;
        const nv = hn[i]![j % hS]!;
        const p = big(add(surf[i]![j % hS]!, mul(nv, off)));
        layer.pos.push(p[0], p[2], -p[1]);
        layer.nrm.push(nv[0], nv[2], -nv[1]);
        const [u, v] = uvOf(q(i, j % hS));
        layer.uv.push(cl(u), cl(v));
        seen.set(k, n);
      }
      return n;
    };
    for (let i = 0; i < hG; i++)
      for (let j = 0; j < hS; j++) {
        const cs: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        const ps = cs.map(([a, b]) => q(a, b % hS));
        if (centroid(ps)[1] > -0.03) continue;
        const uv = ps.map(uvOf);
        const u0 = Math.min(...uv.map((x) => x[0])), u1 = Math.max(...uv.map((x) => x[0]));
        const v0 = Math.min(...uv.map((x) => x[1])), v1 = Math.max(...uv.map((x) => x[1]));
        if (u1 < at[0] || u0 > at[1] || v1 < at[2] || v0 > at[3]) continue;
        const ids = cs.map(([a, b]) => id(a, b));
        for (const [x, y, z] of [[0, 1, 2], [0, 2, 3]] as const)
          if (ids[x] !== ids[y] && ids[y] !== ids[z] && ids[x] !== ids[z]) layer.index.push(ids[x]!, ids[y]!, ids[z]!);
      }
    return layer;
  };
  const eyes = plantilla(1.012, LP_ROUND.mould, EYES_AT);
  const mouth = plantilla(1.016, LP_ROUND.mould + 0.0007, MOUTH_AT);
  g.tris += (eyes.index.length + mouth.index.length) / 3;
  {
    // La nariz: una cuña, con sus cantos biselados.
    const y0 = -0.158, zn = zc - 0.028;
    const pts: V3[] = [
      [-0.012 * nz, y0, zn + 0.035], [0.012 * nz, y0, zn + 0.035], [-0.024 * nz, y0, zn - 0.02], [0.024 * nz, y0, zn - 0.02],
      [0, y0 - 0.034 * nz, zn - 0.012], [0, y0 - 0.006, zn - 0.028],
    ];
    const faces = [[0, 2, 4], [1, 4, 3], [0, 4, 1], [2, 5, 4], [4, 5, 3], [0, 1, 3, 5, 2]];
    head(roundedHull(outward(faces.map((f) => f.map((i) => pts[i]!)))), sonrosada);
  }
  for (const sx of [1, -1]) head(sphere([sx * 0.168 * caraAncha, 0.005, zc - 0.005], [0.02, 0.03, 0.042], 7, 5, { tam: ball("_oreja.")[1] }), sonrosada);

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
  const [, tamP, vivP] = ball("_pelo");
  /** El pelo que cubre la cabeza: una bola (en el vídeo, `<quien>_pelo`), con el borde de la frente vivo. */
  const cap = (center: V3, radii: V3, touch: (p: V3) => V3) => head(sphere(center, radii, 14, 10, { touch, tam: tamP }), pelo, false, vivP);
  switch (r.hair) {
    case "bun": {
      cap([0, 0.022, zc + 0.035], [0.186, 0.18, 0.172], raya(0.022, 0.035, 0.1, 0.045));
      [-74, -45, -15, 15, 45, 74].forEach((a, i) => {
        const rr = i === 2 || i === 3 ? 0.046 : 0.043;
        const ra = (a * Math.PI) / 180;
        head(sphere([0.152 * Math.sin(ra), -0.142 * Math.cos(ra), zc + 0.118 - (0.02 * Math.abs(a)) / 74], [rr, rr * 0.85, rr * 0.9], 7, 5, { tam: ball("_rizo.")[1] }));
      });
      head(sphere([0, 0.1, zc + 0.185], [0.08, 0.075, 0.07], 9, 6, { tam: ball("_mono")[1] }));
      head(tube([0, 0.07, zc + 0.135], [0, 0.083, zc + 0.155], 0.055, 0.05, 9), lin("#e16fad"));
      break;
    }
    case "slick": {
      cap([0, 0.018, zc + 0.05], [0.178, 0.174, 0.15], raya(0.018, 0.05, 0.112, 0.045));
      head(tube([0, -0.135, zc + 0.128], [0, -0.1665, zc + 0.082], 0.032, 0.003, 6));
      const ct: V3 = [0.028, -0.07, zc + 0.168];
      head(turn(sphere(ct, [0.112, 0.084, 0.062], 10, 7), ct, 14, "Y"));
      for (const sx of [1, -1]) head(box([sx * 0.158, -0.045, zc + 0.01], [0.02, 0.04, 0.09], 0.005));
      break;
    }
    case "curlers": {
      cap([0, 0.02, zc + 0.035], [0.186, 0.181, 0.17], raya(0.02, 0.035, 0.095, 0.045));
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
      cap([0, 0.012, zc + 0.065], [0.182, 0.176, 0.13], raya(0.012, 0.065, 0.1, 0.055));
      const tips: V3[] = [[-0.1, -0.06, 0.05], [-0.05, -0.085, 0.07], [0.0, -0.09, 0.085], [0.052, -0.085, 0.072], [0.1, -0.06, 0.05], [-0.07, 0.01, 0.055], [0.0, 0.0, 0.07], [0.07, 0.01, 0.055]];
      for (const [x, y, h] of tips) {
        const zb = zc + 0.065 + 0.125 * Math.sqrt(Math.max(0.05, 1 - (x / 0.182) ** 2 - ((y - 0.012) / 0.176) ** 2));
        // La base de cada punta, dentro del pelo.
        head(tube([x, y, zb - 0.02], [x * 1.12, y - 0.03, zb + h], 0.042, 0.004, 5, { open: [true, false] }));
      }
      break;
    }
    case "buzz":
      cap([0, 0.01, zc + 0.02], [0.176, 0.171, 0.166], raya(0.01, 0.02, 0.085, 0.05));
      break;
    case "bob": {
      // Media melena: un casco que por detrás de las orejas baja hasta la mandíbula, y el flequillo.
      cap([0, 0.03, zc - 0.005], [0.2, 0.19, 0.2], raya(0.03, -0.005, 0.095, -0.02));
      head(sphere([0, -0.1, zc + 0.125], [0.15, 0.07, 0.05], 10, 6, { tam: tamP }));
      break;
    }
    case "ponytail": {
      cap([0, 0.02, zc + 0.035], [0.184, 0.178, 0.17], raya(0.02, 0.035, 0.1, 0.045));
      head(tube([0, 0.17, zc + 0.07], [0, 0.235, zc - 0.17], 0.05, 0.022, 7, { rings: [0.35, 0.7], shape: (p, u) => add(p, [0, 0.035 * Math.sin(u * Math.PI), 0]), open: [true, false] }));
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
      head(torus([sx * 0.064, -0.184, zc + 0.004], "y", 0.054, 0.0062, 16, 5), mont, true);
      head(tube([sx * 0.118, -0.18, zc + 0.012], [sx * 0.17, -0.01, zc + 0.012], 0.005, 0.005, 5), mont, true);
    }
    head(tube([-0.012, -0.186, zc + 0.012], [0.012, -0.186, zc + 0.012], 0.006, 0.006, 5), mont, true);
  } else if (r.glasses === "sun") {
    for (const sx of [-1, 1]) {
      head(box([sx * 0.06, -0.176, zc + 0.004], [0.1, 0.014, 0.062], 0.012), negro, true);
      head(box([sx * 0.06 - 0.018, -0.1845, zc + 0.016], [0.03, 0.002, 0.008]), brillo, true);
      head(tube([sx * 0.112, -0.172, zc + 0.016], [sx * 0.17, -0.01, zc + 0.014], 0.006, 0.006, 5), negro, true);
    }
    head(box([0, -0.18, zc + 0.016], [0.04, 0.01, 0.01]), negro, true);
  } else if (r.glasses === "onhead") {
    for (const sx of [-1, 1]) {
      const cg: V3 = [sx * 0.058, -0.147, zc + 0.135];
      head(turn(box(cg, [0.1, 0.014, 0.058], 0.012), cg, -38, "X"), negro, true);
      const cb: V3 = [sx * 0.058 - 0.018, -0.156, zc + 0.142];
      head(turn(box(cb, [0.03, 0.002, 0.008]), cb, -38, "X"), brillo, true);
      head(tube([sx * 0.105, -0.135, zc + 0.14], [sx * 0.178, 0.0, zc + 0.06], 0.006, 0.006, 5), negro, true);
    }
    head(box([0, -0.15, zc + 0.14], [0.04, 0.012, 0.012]), negro, true);
  }
  // --- los pendientes
  if (r.earrings === "pearls") {
    for (const sx of [1, -1]) head(sphere([sx * 0.172 * caraAncha, -0.01, zc - 0.058], [0.013, 0.013, 0.013], 7, 5, { tam: ball("_perla.")[1] }), lin("#f9f7f1"), true);
  } else if (r.earrings === "hoops") {
    for (const sx of [1, -1]) head(torus([sx * 0.175 * caraAncha, -0.01, zc - 0.075], "x", 0.03, 0.005, 10, 4), lin("#f9da7c"), true);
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
    // tube() hace los anillos de radio 1 → 0,9 y shape los ensancha. Con traje, por delante el tronco es
    // la camisa (se ve entre la americana abierta: en el vídeo, `ropa`); por detrás, la americana, que
    // está cortada por un plano también por la espalda.
    const shirt = (p: V3) => (p[1] < 0 ? top2 : top);
    g.put(tube([0, 0, zBajo], [0, 0, zTop], 1.0, 0.9, 10, { rings: [0.2, 0.4, 0.6, 0.8], shape }), suit ? shirt : top, byHeight);
  }
  // El cuello, de dentro del tronco a dentro de la cabeza.
  g.put(tube([0, 0, hz - 0.02], [0, 0, zc - 0.14], 0.052, 0.05, 8, { open: [true, true] }), piel, B.neck);
  const yf = -0.125 * 1.22 * (1 + barriga * 0.5);
  // Abajo: el pantalón (cadera), la falda o nada (la bata ya llega a las rodillas); arriba, dentro del tronco.
  if (!housecoat) {
    if (r.bottom === "skirt") {
      const sk = (p: V3): V3 => [p[0] * 0.17 * ca * (1 + 0.3 * barriga), p[1] * 0.125 * (1 + 0.5 * barriga) * (p[1] < 0 ? 1.15 : 1), p[2]];
      g.put(tube([0, 0, 0.62 * alto], [0, 0, 0.4 * alto], 1.0, 1.22, 10, { rings: [0.5], shape: sk, open: [true, false] }), pant, B.hips);
    } else {
      const cad = (p: V3): V3 => [p[0] * 0.165 * ca * (1 + 0.3 * barriga), p[1] * 0.12 * (1 + 0.5 * barriga), p[2]];
      g.put(tube([0, 0, 0.5 * alto], [0, 0, 0.6 * alto], 1.0, 1.04, 10, { shape: cad, open: [false, true] }), pant, B.hips);
    }
  }
  if (r.top === "tee") {
    // Camiseta: un cuello redondo del color del detalle.
    g.put(tube([0, 0, hz + 0.004], [0, 0, hz + 0.026], 0.07, 0.064, 10, { open: [true, false] }), top2, B.chest);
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
      const jacket = (p: V3): V3 => [p[0] * 0.205 * ca, p[1] * 0.15 * (p[1] < 0 ? 1.2 : 1.0), p[2]];
      const t = clip(tube([0, 0, 0.5 * alto], [0, 0, hz + 0.025], 1.0, 0.92, 12, { shape: jacket }), [sx * 0.045, 0, 0], [-sx, 0, 0]);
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
    // La bata de boatiné: solapa, cinturón (algo más ancho que la bata) y los puntos cosidos.
    for (const sx of [-1, 1]) g.put(box([sx * 0.055, -0.137, hz - 0.1], [0.05, 0.03, 0.22], 0.008), top2, B.chest);
    const belt = (p: V3): V3 => [p[0] * 0.192 * ca * (1 + barriga * 0.75), p[1] * 0.13 * (1 + barriga * 0.75) * (p[1] < 0 ? 1.22 : 1.0), p[2]];
    g.put(tube([0, 0, 0.7 * alto], [0, 0, 0.74 * alto], 1.0, 1.0, 10, { shape: belt, wide: LP_ROUND.wide._cinturon }), top2, B.spine);
    const dots: [number, number][] = [[-0.09, 0.85], [0.09, 0.85], [-0.11, 0.58], [0.0, 0.58], [0.11, 0.58], [-0.06, 0.48], [0.06, 0.48]];
    for (const [x, z] of dots) {
      const y = -0.152 * (1 + 0.6 * barriga) * Math.sqrt(Math.max(0.1, 1 - (x / 0.24) ** 2));
      g.put(sphere([x, y, z * alto], [0.013, 0.008, 0.013], 6, 4), top2, bz(z * alto));
    }
  }

  // --- brazos (en pose T) y piernas; las bocas de los tubos que entran en otra pieza, abiertas
  const shortSleeves = r.top === "tee" || r.top === "polo";
  for (const [side, sx] of [["left", 1], ["right", -1]] as const) {
    const S = J[`${side}UpperArm`]!, E = J[`${side}LowerArm`]!, W = J[`${side}Hand`]!;
    const up = B[`${side}UpperArm` as LpBoneName], fore = B[`${side}LowerArm` as LpBoneName], hand = B[`${side}Hand` as LpBoneName];
    const manga = top;
    // El hombro y el codo, bolas de junta con la sección de los tubos que entran en ellas.
    let sh = null as Mouth | null, up1 = null as Mouth | null, fo0 = null as Mouth | null;
    if (shortSleeves) {
      const med = lerp(S, E, 0.55);
      g.put(tube(S, med, 0.062, 0.066, 9, { open: [true, false], ends: (a) => (sh = a) }), manga, up);
      g.put(tube(med, E, 0.046, 0.042, 8, { open: [true, true], ends: (_a, b) => (up1 = b) }), piel, up);
      g.put(tube(E, W, 0.043, 0.033, 8, { open: [true, false], ends: (a) => (fo0 = a) }), piel, fore);
      g.put(joint(E, 0.046 * beveledBall(8, 6), fo0!, up1!), piel, fore);
    } else {
      g.put(tube(S, E, 0.06, 0.052, 8, { open: [true, true], ends: (a, b) => ((sh = a), (up1 = b)) }), manga, up);
      // La manga acaba dentro del puño (si llegara a la muñeca, su boca asomaría por el canto del puño).
      g.put(tube(E, lerp(E, W, 0.92), 0.051, 0.051 - 0.005 * 0.92, 8, { open: [true, true], ends: (a) => (fo0 = a) }), manga, fore);
      g.put(joint(E, 0.056 * beveledBall(8, 6), fo0!, up1!), manga, fore);
      // El puño, algo más ancho que la manga (lp2_redondear.ANCHAS).
      g.put(tube(lerp(E, W, 0.84), W, 0.051, 0.051, 8, { wide: LP_ROUND.wide["_puno."] }), suit ? suela : top2, fore);
    }
    // El hombro: solo entra el brazo; hacia el cuerpo, la bola entera.
    g.put(joint(S, 0.063 * ball("_hombro.")[1], sh!), manga, up);
    // La mano: palma hacia abajo, cuatro dedos hacia fuera y el pulgar hacia delante.
    g.put(box(add(W, [sx * 0.042, 0, -0.002]), [0.075, 0.072, 0.036], 0.012), piel, hand);
    (["Index", "Middle", "Ring", "Little"] as const).forEach((f, i) => {
      const y = -0.027 + 0.018 * i;
      const k = J[`${side}${f}Proximal`]!;
      g.put(tube(k, add(W, [sx * (0.118 - 0.006 * Math.abs(i - 1.4)), y * 1.05, -0.014]), 0.0105, 0.008, 6, { open: [true, false] }), piel, B[`${side}${f}Proximal` as LpBoneName]);
    });
    g.put(tube(J[`${side}ThumbMetacarpal`]!, add(W, [sx * 0.068, -0.056, -0.026]), 0.0135, 0.009, 6, { open: [true, false] }), piel, B[`${side}ThumbMetacarpal` as LpBoneName]);

    const T0 = J[`${side}UpperLeg`]!, K = J[`${side}LowerLeg`]!, A = J[`${side}Foot`]!;
    const thigh = B[`${side}UpperLeg` as LpBoneName], shin = B[`${side}LowerLeg` as LpBoneName], foot = B[`${side}Foot` as LpBoneName];
    // Con bata o falda, las piernas van con medias (o piel); con pantalón corto, del muslo para abajo.
    const bare = housecoat || r.bottom === "skirt";
    const legUp = bare ? legs : pant;
    const legDown = bare || r.bottom === "shorts" ? legs : pant;
    // El muslo, cerrado en la rodilla (la bola apenas lo cubre al doblarla); la pierna, cerrada en el
    // tobillo (asoma por los lados del zapato).
    let th1 = null as Mouth | null, sh0 = null as Mouth | null;
    g.put(tube(add(T0, [0, 0, 0.02]), K, 0.078, 0.062, 8, { open: [true, false], ends: (_a, b) => (th1 = b) }), legUp, thigh);
    g.put(tube(K, A, 0.06, housecoat ? 0.05 : 0.056, 8, { open: [true, false], ends: (a) => (sh0 = a) }), legDown, shin);
    g.put(joint(K, 0.061 * beveledBall(8, 6), sh0!, th1!), legDown, shin);
    g.put(box([sx * 0.097, -0.035, 0.048], [0.1, 0.2, 0.07], 0.02), zap, foot, true);
    g.put(box([sx * 0.097, -0.037, 0.011], [0.108, 0.212, 0.022], 0.006), suela, foot);
  }

  const toVrm = (p: V3): V3 => [p[0], p[2], -p[1]];
  const joints = LP_BONES.map(([n]) => toVrm(J[n]!));
  let height = 0;
  for (const m of [g.matte, g.gloss]) for (let i = 1; i < m.pos.length; i += 3) height = Math.max(height, m.pos[i]!);
  return { joints, matte: g.matte, gloss: g.gloss, eyes, mouth, tris: g.tris, top: big(surf[0]![0]!)[2], chin: big(surf[hG]![0]!)[2], height };
}

/** Las formas sueltas, para las pruebas (test/lowpoly.mts). */
export const _shapes = { sphere, tube, box, torus, clip, roundedHull, bevelOf };
