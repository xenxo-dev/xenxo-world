/**
 * Lo que sueltan los coches: humo (de las ruedas al derrapar y del motor tocado), chispas (chapa
 * contra el suelo o una pared), cristales (al romperse una luna o un faro) y marcas de las ruedas en
 * el suelo. Aquí solo los datos (sin Three.js ni React: se prueba en Node): quien emite (vehicle/
 * drive.ts para el coche propio, Avatars.tsx para los de los demás) los apunta y CarFx.tsx los mueve
 * y los dibuja. Todo en listas hechas de antemano que se van pisando (las más viejas dejan sitio a las
 * nuevas): sin objetos nuevos por frame. Cuántas a la vez, `FEATURES.carFx` y `FEATURES.skids`.
 */

/** Lo más que caben (lo que se usa lo dice FEATURES). */
export const MAX_PARTICLES = 384;
export const MAX_SKIDS = 1024;

/** Qué es cada partícula. */
export const SMOKE = 0, SPARK = 1, SHARD = 2;
type Kind = typeof SMOKE | typeof SPARK | typeof SHARD;

/** Las partículas: cada una en su hueco de estas listas (`life` 0: libre). */
export const parts = {
  /** Cuántos huecos se usan (FEATURES.carFx; 0: nada). */
  cap: 0,
  head: 0,
  kind: new Uint8Array(MAX_PARTICLES),
  p: new Float32Array(MAX_PARTICLES * 3),
  v: new Float32Array(MAX_PARTICLES * 3),
  age: new Float32Array(MAX_PARTICLES),
  life: new Float32Array(MAX_PARTICLES),
  /** Tamaño al salir y al acabar (m). */
  s0: new Float32Array(MAX_PARTICLES),
  s1: new Float32Array(MAX_PARTICLES),
  /** Color (lineal) y opacidad de partida. */
  c: new Float32Array(MAX_PARTICLES * 4),
  /** La altura del suelo bajo donde salió (los cristales rebotan en él). */
  floor: new Float32Array(MAX_PARTICLES),
};

let seed = 1234567;
/** Azar barato y sin objetos (las partículas no tienen que ser iguales en todos los clientes). */
export const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const spread = (k: number) => (rnd() * 2 - 1) * k;

function slot(): number {
  const P = parts;
  if (P.cap <= 0) return -1;
  const i = P.head;
  P.head = (P.head + 1) % P.cap;
  return i;
}

function put(kind: Kind, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, floor: number) {
  const i = slot();
  if (i < 0) return;
  const P = parts;
  P.kind[i] = kind;
  P.p[i * 3] = x;
  P.p[i * 3 + 1] = y;
  P.p[i * 3 + 2] = z;
  P.v[i * 3] = vx;
  P.v[i * 3 + 1] = vy;
  P.v[i * 3 + 2] = vz;
  P.age[i] = 0;
  P.life[i] = life;
  P.s0[i] = s0;
  P.s1[i] = s1;
  P.c[i * 4] = r;
  P.c[i * 4 + 1] = g;
  P.c[i * 4 + 2] = b;
  P.c[i * 4 + 3] = a;
  P.floor[i] = floor;
}

/**
 * Humo: `shade` de 0 (blanco) a 1 (negro), `k` cuánto (0–1, tamaño y opacidad). (vx, vy, vz): lo que
 * lleva al salir (el viento del coche se lo lleva).
 */
export function smoke(x: number, y: number, z: number, vx: number, vy: number, vz: number, shade: number, k: number) {
  // Colores lineales: blanco roto a casi negro.
  const c = 0.75 * (1 - shade) * (1 - shade) + 0.012;
  put(SMOKE, x + spread(0.12), y + spread(0.05), z + spread(0.12), vx * 0.35 + spread(0.6), vy + 0.5 + rnd() * 0.6, vz * 0.35 + spread(0.6), 1.2 + rnd() * 1.1 + k, 0.22 + 0.15 * k, 0.8 + 1.1 * k + rnd() * 0.4, c, c, c * 1.02, (0.2 + 0.3 * k) * (1 - 0.25 * shade), y);
}

/** Chispas: `n` de ellas, hacia (vx, vy, vz) y abiertas. */
export function sparks(x: number, y: number, z: number, vx: number, vy: number, vz: number, n: number) {
  for (let i = 0; i < n; i++) {
    const hot = rnd();
    put(SPARK, x, y, z, vx * (0.4 + rnd() * 0.5) + spread(2.2), vy + 1 + rnd() * 2.5, vz * (0.4 + rnd() * 0.5) + spread(2.2), 0.25 + rnd() * 0.35, 0.035, 0.015, 3.2, 1.4 + hot * 0.9, 0.25 + hot * 0.3, 1, y - 0.6);
  }
}

/** Cristales que saltan: `n` trocitos desde (x, y, z), con lo que lleva el coche. */
export function shards(x: number, y: number, z: number, vx: number, vy: number, vz: number, n: number, floor: number) {
  for (let i = 0; i < n; i++) {
    put(SHARD, x + spread(0.15), y + spread(0.1), z + spread(0.15), vx * 0.6 + spread(2.5), vy + 1.5 + rnd() * 2, vz * 0.6 + spread(2.5), 1.2 + rnd() * 0.8, 0.03 + rnd() * 0.02, 0.025, 0.85, 0.95, 1.1, 0.95, floor);
  }
}

/** Mueve las partículas `dt` segundos (lo hace CarFx.tsx en cada frame). */
export function stepParts(dt: number) {
  const P = parts;
  for (let i = 0; i < P.cap; i++) {
    if (P.life[i]! <= 0) continue;
    const age = (P.age[i]! += dt);
    if (age >= P.life[i]!) {
      P.life[i] = 0;
      continue;
    }
    const kind = P.kind[i]!;
    const o = i * 3;
    // Humo: se frena y sube; chispas y cristales: caen.
    const drag = kind === SMOKE ? 1.6 : kind === SPARK ? 0.7 : 0.4;
    const grav = kind === SMOKE ? -0.35 : 9.8;
    const f = Math.exp(-drag * dt);
    P.v[o] = P.v[o]! * f;
    P.v[o + 1] = P.v[o + 1]! * f - grav * dt;
    P.v[o + 2] = P.v[o + 2]! * f;
    P.p[o] = P.p[o]! + P.v[o]! * dt;
    P.p[o + 1] = P.p[o + 1]! + P.v[o + 1]! * dt;
    P.p[o + 2] = P.p[o + 2]! + P.v[o + 2]! * dt;
    // Los cristales rebotan en el suelo (las chispas se apagan antes de llegar).
    if (kind === SHARD && P.p[o + 1]! < P.floor[i]! + 0.01) {
      P.p[o + 1] = P.floor[i]! + 0.01;
      P.v[o] = P.v[o]! * 0.55;
      P.v[o + 1] = Math.abs(P.v[o + 1]!) * 0.3;
      P.v[o + 2] = P.v[o + 2]! * 0.55;
    }
  }
}

/* --- Marcas de las ruedas --- */

/**
 * Cada tramo de marca: un cuadrilátero en el suelo (4 esquinas: el borde de atrás y el de delante de
 * la rueda), cuándo se hizo y su intensidad. Se van pisando (las más viejas, primero).
 */
export const skids = {
  cap: 0,
  head: 0,
  /** Cuántos tramos se han escrito en total (CarFx.tsx sube solo los nuevos). */
  written: 0,
  quad: new Float32Array(MAX_SKIDS * 12),
  born: new Float32Array(MAX_SKIDS),
  alpha: new Float32Array(MAX_SKIDS),
};

/** Por dónde va cada rueda que marca (una por clave: «yo:2», «<sesión>:0»…). */
interface Track {
  x: number;
  y: number;
  z: number;
  /** Medio ancho de la marca hacia su lado (x, z) en el último punto. */
  lx: number;
  lz: number;
  t: number;
  on: boolean;
}
const tracks = new Map<string, Track>();
/** Ancho de la marca (m), lo más que se avanza entre dos tramos y lo poco que no merece un tramo nuevo. */
const SKID_W = 0.24;
const SKID_GAP = 1.8;
const SKID_STEP = 0.14;

/**
 * La rueda `key` pisa en (x, y, z) con su eje hacia (ax, az) (a lo ancho de la rueda) y derrapa `k`
 * (0–1). `now`: segundos. Sin derrapar (k pequeño) la marca se corta.
 */
export function skidAt(key: string, x: number, y: number, z: number, ax: number, az: number, k: number, now: number) {
  let tr = tracks.get(key);
  if (!tr) tracks.set(key, (tr = { x, y, z, lx: 0, lz: 0, t: now, on: false }));
  if (skids.cap <= 0 || k < 0.08) {
    tr.on = false;
    return;
  }
  const al = Math.hypot(ax, az) || 1;
  const lx = (ax / al) * SKID_W * 0.5, lz = (az / al) * SKID_W * 0.5;
  const d = Math.hypot(x - tr.x, z - tr.z);
  if (tr.on && now - tr.t < 0.3 && d < SKID_GAP) {
    if (d < SKID_STEP) return;
    const S = skids;
    const i = S.head;
    S.head = (S.head + 1) % S.cap;
    S.written++;
    const q = S.quad, o = i * 12, lift = 0.015;
    q[o] = tr.x - tr.lx;
    q[o + 1] = tr.y + lift;
    q[o + 2] = tr.z - tr.lz;
    q[o + 3] = tr.x + tr.lx;
    q[o + 4] = tr.y + lift;
    q[o + 5] = tr.z + tr.lz;
    q[o + 6] = x + lx;
    q[o + 7] = y + lift;
    q[o + 8] = z + lz;
    q[o + 9] = x - lx;
    q[o + 10] = y + lift;
    q[o + 11] = z - lz;
    S.born[i] = now;
    // Las de un derrape de verdad, bien negras (en el suelo oscuro de las ciudades, si no, no se ven).
    S.alpha[i] = Math.pow(Math.min(1, k), 0.7) * 0.85;
  }
  tr.x = x;
  tr.y = y;
  tr.z = z;
  tr.lx = lx;
  tr.lz = lz;
  tr.t = now;
  tr.on = true;
}

/** Se ha ido alguien: sus marcas a medias, fuera. */
export function forgetTracks(prefix: string) {
  for (const k of tracks.keys()) if (k.startsWith(prefix)) tracks.delete(k);
}

/** Todo de vuelta a cero (al cambiar de lugar). */
export function clearCarFx() {
  parts.life.fill(0);
  parts.head = 0;
  skids.alpha.fill(0);
  skids.head = 0;
  skids.written++;
  tracks.clear();
}
