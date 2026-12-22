/**
 * Prueba de las fundas de «El Bloque» sin navegador (fundas/lowpoly/): las formas cerradas y hacia fuera,
 * cada personaje de la serie y muchos al azar (sin NaN, dentro del presupuesto de avatar, lisos, con todos
 * los huesos de VRM en pose T y cada vértice con un hueso que existe), que los personajes sean los del
 * pipeline (reparto.json), que el redondeo sea el del vídeo (sus números, en reparto.json: la cabeza más
 * grande y la cara pegada a ella), que las caras sean las del vídeo (sus tablas, en reparto.json: las
 * que no se traen, en LEFT_FACES con su porqué), que la receta se limpie de cualquier cosa, que el pelo
 * con física del mundo no les ponga cadenas (sus piezas son rígidas) y la boca al hablar en el chat
 * (people/mouth.ts).
 *
 *   npm run test:lowpoly -w @xenxo/web
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { ASSET_BUDGETS } from "@xenxo/assets";
import { buildLp, LP_BONES, LP_ROUND, _shapes, type V3 } from "../src/fundas/lowpoly/build.ts";
import { cleanLp, LP_BODY, LP_BOTTOMS, LP_EARRINGS, LP_FACES, LP_GLASSES, LP_HAIRS, LP_PRESETS, LP_TOPS, lpCode, lpFromCode, randomLp, type LpRecipe } from "../src/fundas/lowpoly/recipe.ts";
import { decodeLp, LP_BOTTOM_CODES, LP_CODE_RE, LP_EARRING_CODES, LP_FACE_CODES, LP_GLASSES_CODES, LP_HAIR_CODES, LP_TOP_CODES } from "@xenxo/protocol";
import { lpObjects } from "../src/fundas/lowpoly/three.ts";
import { _tables } from "../src/fundas/lowpoly/faces.ts";
import { addSprings } from "../src/world/springs.ts";
import { mouthAt, mouthsOf } from "../src/world/people/mouth.ts";
import { planSay, seedOf } from "../src/world/people/talk.ts";

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};

// Volumen con signo de unos polígonos: hacia fuera, positivo.
const vol = (ps: V3[][]) => {
  let v = 0;
  for (const p of ps)
    for (let i = 1; i + 1 < p.length; i++) {
      const [a, b, c] = [p[0]!, p[i]!, p[i + 1]!];
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  return v;
};

console.log("Las formas (cerradas y hacia fuera)");
{
  const s = vol(_shapes.sphere([0.3, 0.1, 1], [0.2, 0.1, 0.3], 12, 9));
  check(s > 0 && s < (4 / 3) * Math.PI * 0.2 * 0.1 * 0.3, `esfera: ${s.toFixed(5)} (algo menos que la lisa)`);
  check(vol(_shapes.tube([0, 0, 0], [0.3, 0.1, 0.5], 0.05, 0.03, 8)) > 0, "tubo inclinado");
  check(vol(_shapes.tube([0, 0, 0], [0, 0, 0.5], 0.05, 0.05, 10, [0.3, 0.6])) > 0, "tubo vertical con anillos");
  check(vol(_shapes.tube([0.2, 0, 1.4], [-0.2, 0, 1.4], 0.04, 0.04, 9)) > 0, "tubo horizontal (los brazos)");
  // Redondeada (la caja de dentro más una esfera): algo menos que la caja entera y dentro de sus medidas.
  const plain = _shapes.box([1, 2, 3], [0.1, 0.2, 0.3]);
  const inside = plain.every((p) => p.every((v) => Math.abs(v[0] - 1) <= 0.05 + 1e-9 && Math.abs(v[1] - 2) <= 0.1 + 1e-9 && Math.abs(v[2] - 3) <= 0.15 + 1e-9));
  // Con el radio del bisel (aquí, media caja de grosor: 5 cm), lo que da una caja de dentro más una esfera.
  const R = Math.min(_shapes.bevelOf([0.1, 0.2, 0.3]).w, 0.0499), [a, bb, c] = [0.1 - 2 * R, 0.2 - 2 * R, 0.3 - 2 * R];
  const smooth = a * bb * c + 2 * R * (a * bb + bb * c + c * a) + Math.PI * R * R * (a + bb + c) + (4 / 3) * Math.PI * R ** 3;
  check(Math.abs(vol(plain) / smooth - 1) < 0.04 && inside, `caja redondeada: ${vol(plain).toFixed(5)} (la lisa, ${smooth.toFixed(5)}; y dentro de sus medidas)`);
  const bev = vol(_shapes.box([1, 2, 3], [0.1, 0.2, 0.3], 0.02));
  check(bev > 0.005 && bev < 0.006, `caja con los cantos cortados y redondeada: ${bev.toFixed(5)}`);
  // El bisel del vídeo: el 45 % de la medida mediana (con su mínimo) y los tramos según ella.
  const b1 = _shapes.bevelOf([0.01, 0.02, 0.5]), b4 = _shapes.bevelOf([0.3, 0.37, 0.6]);
  check(b1.segs === 1 && Math.abs(b1.w - 0.009) < 1e-12 && b4.segs === 4 && _shapes.bevelOf([0, 0.001, 0]).w === LP_ROUND.minWidth, "el bisel: ancho y tramos como en lp2_redondear.py");
  check(vol(_shapes.torus([0, 0, 0], "y", 0.05, 0.006, 16, 5)) > 0 && vol(_shapes.torus([0, 0, 0], "x", 0.03, 0.005, 10, 4)) > 0, "aros (gafas y pendientes)");
  const half = _shapes.clip(_shapes.tube([0, 0, 0], [0, 0, 1], 0.2, 0.2, 12), [0.045, 0, 0], [-1, 0, 0]);
  check(half.length > 0 && half.every((p) => p.every((v) => v[0] >= 0.045 - 1e-9)), "recortar por un plano (la americana abierta)");
}

const budget = ASSET_BUDGETS.avatar;
const recipes: { id: string; r: LpRecipe }[] = [...LP_PRESETS.map((p) => ({ id: p.id, r: p.recipe }))];
// Al azar, pero siempre los mismos: así un fallo se puede repetir.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
for (let i = 0; i < 40; i++) recipes.push({ id: `azar ${i}`, r: randomLp(rnd) });
// Y cada opción al menos una vez (el peinado, la ropa, las gafas…).
for (const hair of ["spiky", "slick", "bun", "curlers", "buzz", "bald", "bob", "ponytail"] as const) recipes.push({ id: `pelo ${hair}`, r: { ...LP_PRESETS[0]!.recipe, hair } });
for (const top of ["tee", "polo", "suit", "cardigan", "housecoat"] as const)
  for (const bottom of ["pants", "shorts", "skirt"] as const) recipes.push({ id: `${top}+${bottom}`, r: { ...LP_PRESETS[0]!.recipe, top, bottom } });

console.log(`\nLos personajes (${recipes.length}: los de la serie, al azar y cada opción)`);
let worst = { tris: 0, id: "" };
let bad: string[] = [];
const extremes: { id: string; h: number }[] = [];
for (const { id, r } of recipes) {
  const b = buildLp(cleanLp(r));
  if (b.tris > worst.tris) worst = { tris: b.tris, id };
  const nums = [...b.matte.pos, ...b.gloss.pos, ...b.matte.col, ...b.gloss.col, ...b.eyes.pos, ...b.mouth.pos, ...b.eyes.uv, ...b.mouth.uv];
  if (nums.some((x) => !Number.isFinite(x))) bad.push(`${id}: NaN`);
  if ([...b.matte.bone, ...b.gloss.bone].some((i) => !Number.isInteger(i) || i < 0 || i >= LP_BONES.length)) bad.push(`${id}: hueso que no existe`);
  if ([...b.eyes.uv, ...b.mouth.uv].some((u) => u < -1e-6 || u > 1 + 1e-6)) bad.push(`${id}: la cara se sale de su casilla`);
  // Lisas: una normal por vértice, de largo 1.
  for (const [n, m] of [["matte", b.matte], ["gloss", b.gloss], ["eyes", b.eyes], ["mouth", b.mouth]] as const) {
    if (m.nrm.length !== m.pos.length) bad.push(`${id}: ${n} sin una normal por vértice`);
    for (let i = 0; i < m.nrm.length; i += 3) if (Math.abs(Math.hypot(m.nrm[i]!, m.nrm[i + 1]!, m.nrm[i + 2]!) - 1) > 1e-3) bad.push(`${id}: normal de ${n} que no mide 1`);
  }
  if (b.matte.pos.length / 3 + b.gloss.pos.length / 3 > budget.maxVertices) bad.push(`${id}: demasiados vértices`);
  for (const [n, m] of [["matte", b.matte], ["gloss", b.gloss], ["eyes", b.eyes], ["mouth", b.mouth]] as const)
    if (m.index.length % 3 || m.index.some((i) => !Number.isInteger(i) || i < 0 || i >= m.pos.length / 3)) bad.push(`${id}: índices de ${n} fuera de la malla`);
  // Pose T: brazos en horizontal (hombro, codo y muñeca a la misma altura), el izquierdo hacia +X.
  const J = Object.fromEntries(LP_BONES.map(([n], i) => [n, b.joints[i]!])) as Record<string, V3>;
  for (const side of ["left", "right"]) {
    const ys = ["UpperArm", "LowerArm", "Hand"].map((k) => J[`${side}${k}`]![1]);
    if (Math.max(...ys) - Math.min(...ys) > 1e-6) bad.push(`${id}: el brazo ${side} no está en horizontal`);
  }
  if (!(J.leftUpperArm![0] > 0 && J.rightUpperArm![0] < 0)) bad.push(`${id}: lados cambiados`);
  if (!(J.head![1] > J.neck![1] && J.neck![1] > J.chest![1] && J.chest![1] > J.spine![1] && J.spine![1] > J.hips![1] && J.hips![1] > J.leftLowerLeg![1] && J.leftLowerLeg![1] > J.leftFoot![1]))
    bad.push(`${id}: huesos fuera de orden`);
  extremes.push({ id, h: b.height });
}
check(!bad.length, bad.length ? `problemas: ${[...new Set(bad)].slice(0, 6).join("; ")}` : "sin NaN, lisos, con sus huesos, en pose T y la cara dentro de su casilla");
// Lisas y redondas pesan más que las facetadas (unos 3000): como los de serie ligeros, la mitad del presupuesto como mucho.
check(worst.tris < budget.maxTriangles / 2, `triángulos: como mucho ${worst.tris} (${worst.id}), menos de la mitad de los ${budget.maxTriangles} de un avatar`);
const hs = extremes.map((e) => e.h);
check(Math.min(...hs) > 1.35 && Math.max(...hs) < 1.95, `alturas de ${Math.min(...hs).toFixed(2)} a ${Math.max(...hs).toFixed(2)} m`);

console.log("\nLos de la serie: los del pipeline (reparto.json)");
{
  const reparto = JSON.parse(readFileSync(new URL("../src/fundas/lowpoly/reparto.json", import.meta.url), "utf8")) as { cast: Record<string, { pelo: string; piel: string; camisa: string }> };
  check(LP_PRESETS.map((p) => p.id).join() === Object.keys(reparto.cast).join(), `los mismos, en el mismo orden: ${LP_PRESETS.map((p) => p.id).join(", ")}`);
  const cun = LP_PRESETS.find((p) => p.id === "cunado")!.recipe;
  check(cun.top === "polo" && cun.hair === "spiky" && cun.glasses === "onhead" && cun.goatee && cun.colors.top === reparto.cast.cunado!.camisa, "el Cuñado: polo, pelo de punta, gafas en la cabeza, perilla y su camisa");
  const est = LP_PRESETS.find((p) => p.id === "estafador")!.recipe;
  check(est.top === "suit" && est.glasses === "sun" && est.mustache && est.hair === "slick", "el Estafador: traje, gafas de sol, bigote y engominado");
  check(LP_PRESETS.find((p) => p.id === "paqui")!.recipe.top === "housecoat" && LP_PRESETS.find((p) => p.id === "abuela")!.recipe.earrings === "pearls", "Paqui con su bata y la Abuela con sus perlas");
}

console.log("\nEl redondeo: el del vídeo (lp2_redondear.py → reparto.json)");
{
  const v = (JSON.parse(readFileSync(new URL("../src/fundas/lowpoly/reparto.json", import.meta.url), "utf8")) as { redondeo: Record<string, unknown> }).redondeo;
  const diff = Object.keys(v).filter((k) => !same((LP_ROUND as Record<string, unknown>)[k], v[k]));
  check(!diff.length, diff.length ? `números distintos de los del vídeo (cámbialos en LP_ROUND de build.ts, como allí): ${diff.join(", ")}` : `los mismos números: bisel del ${LP_ROUND.fraction * 100} %, ${Object.keys(LP_ROUND.balls).length} bolas, cabeza ×${LP_ROUND.head}`);
  const extra = Object.keys(LP_ROUND).filter((k) => !(k in v));
  check(!extra.length, extra.length ? `LP_ROUND con números que el vídeo ya no tiene: ${extra.join(", ")}` : "y ninguno de más");
  // La cabeza (de su hueso a lo alto), un 18 % más grande que la bola del vídeo.
  for (const p of LP_PRESETS) {
    const b = buildLp(p.recipe);
    const head = b.joints[LP_BONES.findIndex(([n]) => n === "head")]!;
    const want = LP_ROUND.head * (0.17 + 0.18 * LP_ROUND.balls._cabeza![1]);
    if (Math.abs(b.top - head[1] - want) > 0.002) check(false, `${p.id}: la cabeza mide ${(b.top - head[1]).toFixed(3)} m desde su hueso (debería ${want.toFixed(3)})`);
  }
  // La cara, pegada a la cabeza nueva y por fuera (el molde, con la cabeza ya más grande): cada punto de
  // las dos capas, a 2,5–3,7 mm de la piel de la cabeza que tiene debajo.
  const lin = (hex: string) => [0, 1, 2].map((i) => {
    const s = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const off: number[][] = [[], []];
  for (const p of LP_PRESETS) {
    const b = buildLp(p.recipe);
    const skin = lin(p.recipe.skin);
    const hi = LP_BONES.findIndex(([n]) => n === "head");
    const H: number[][] = [];
    for (let i = 0; i < b.matte.bone.length; i++)
      if (b.matte.bone[i] === hi && [0, 1, 2].every((k) => Math.abs(b.matte.col[i * 3 + k]! - skin[k]!) < 1e-6)) H.push([b.matte.pos[i * 3]!, b.matte.pos[i * 3 + 1]!, b.matte.pos[i * 3 + 2]!]);
    for (const [li, l] of [b.eyes, b.mouth].entries())
      for (let i = 0; i < l.pos.length; i += 3) {
        const L = [l.pos[i]!, l.pos[i + 1]!, l.pos[i + 2]!], n = [l.nrm[i]!, l.nrm[i + 1]!, l.nrm[i + 2]!];
        let best = H[0]!, bd = Infinity;
        for (const h of H) {
          const d = Math.hypot(h[0]! - L[0]!, h[1]! - L[1]!, h[2]! - L[2]!);
          if (d < bd) (bd = d), (best = h);
        }
        off[li]!.push((L[0]! - best[0]!) * n[0]! + (L[1]! - best[1]!) * n[1]! + (L[2]! - best[2]!) * n[2]!);
      }
  }
  // Los ojos, en el molde (2,5 mm por fuera, y luego la cabeza ×1,18); la boca, 0,7 mm más afuera.
  const mm = (x: number) => (x * 1000).toFixed(2);
  const [eyes, mouth] = off.map((o) => [Math.min(...o), Math.max(...o)] as const) as [readonly [number, number], readonly [number, number]];
  const ok = (r: readonly [number, number], want: number) => r[0] > want - 1e-4 && r[1] < want + 1e-4;
  check(
    ok(eyes, LP_ROUND.mould * LP_ROUND.head) && ok(mouth, (LP_ROUND.mould + 0.0007) * LP_ROUND.head),
    `la cara, pegada a la cabeza: los ojos a ${mm(eyes[0])}–${mm(eyes[1])} mm por fuera y la boca a ${mm(mouth[0])}–${mm(mouth[1])} (el molde del vídeo, 2,5 mm, con la cabeza ×${LP_ROUND.head})`,
  );
}

/**
 * Las caras del vídeo (lp2_caras.OJOS) que no se traen, con su porqué. Las de siempre que se eligen son
 * nueve (y las expresiones de VRM salen de ellas); estas son de un momento, para actuar en una escena.
 * Una cara nueva del vídeo se trae a faces.ts (si se va a poder elegir o hace falta para una expresión)
 * o se apunta aquí y en tools/lowpoly/README.md.
 */
const LEFT_FACES: Record<string, string> = {
  rabia: "de un momento; como cara de siempre ya está «enfado»",
  boquiabierto: "de un momento; como cara de siempre ya está «sorpresa»",
  suplica: "de un momento (suplicar, con los ojos brillantes)",
  esceptica: "casi igual que «duda», que sí está",
  malvada: "de un momento (el malo de la escena)",
  verguenza: "de un momento (con colorete)",
  agotado: "de un momento (con ojeras)",
};

/** Igual en todo, sin mirar el orden de las claves (los números, como números: 1.0 es 1). */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

console.log("\nLas caras: las del vídeo (lp2_caras.py → reparto.json)");
{
  type Tablas = { TINTA: number[]; BLANCO: number[]; OJOS: Record<string, unknown>; BOCA: Record<string, string>; HUMOR: Record<string, string>; MIRADA: Record<string, number[]> };
  const v = (JSON.parse(readFileSync(new URL("../src/fundas/lowpoly/reparto.json", import.meta.url), "utf8")) as { caras: Tablas }).caras;
  const t = _tables;
  const rgb = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
  check(same(rgb(t.TINTA), v.TINTA.slice(0, 3)) && same(rgb(t.BLANCO), v.BLANCO.slice(0, 3)), `la tinta y el blanco: ${t.TINTA} y ${t.BLANCO}`);
  check(same(t.MIRADA, v.MIRADA), "hacia dónde miran");
  const mine = Object.keys(t.OJOS);
  const eyes = mine.filter((k) => !same(t.OJOS[k], v.OJOS[k]));
  check(!eyes.length, eyes.length ? `ojos distintos de los del vídeo: ${eyes.join(", ")}` : `los ojos de ${mine.length} caras, como en el vídeo`);
  const bocas = mine.filter((k) => t.BOCA[k] !== v.BOCA[k] || (t.HUMOR[k] ?? "n") !== (v.HUMOR[k] ?? "n"));
  check(!bocas.length, bocas.length ? `la boca (callada o al hablar) distinta de la del vídeo: ${bocas.join(", ")}` : "y sus bocas, calladas y al hablar");
  const draw = mine.filter((k) => !t.QUIET.includes(t.BOCA[k] ?? "linea"));
  check(!draw.length, draw.length ? `bocas que faces.ts no sabe dibujar: ${draw.map((k) => `${k} → ${t.BOCA[k]}`).join(", ")}` : "todas sus bocas se saben dibujar");
  const faces = Object.values(t.FACE).filter((f) => !(f in t.OJOS));
  check(!faces.length, faces.length ? `caras que se eligen sin sus ojos: ${faces.join(", ")}` : "las nueve que se eligen tienen sus ojos");
  const nuevas = Object.keys(v.OJOS).filter((k) => !(k in t.OJOS) && !(k in LEFT_FACES));
  check(!nuevas.length, nuevas.length ? `caras nuevas en el vídeo (tráelas a faces.ts o apúntalas en LEFT_FACES con su porqué): ${nuevas.join(", ")}` : `las que no se traen, con su porqué: ${Object.keys(LEFT_FACES).join(", ")}`);
  const viejas = Object.keys(LEFT_FACES).filter((k) => !(k in v.OJOS));
  check(!viejas.length, viejas.length ? `LEFT_FACES con caras que ya no están en el vídeo: ${viejas.join(", ")}` : "y ninguna de esas ha desaparecido del vídeo");
}

console.log("\nEl código (lo que lleva en su sesión quien entra sin cuenta: HELLO.avatar_lp)");
{
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  check(
    same(LP_FACES, LP_FACE_CODES) && same(LP_HAIRS, LP_HAIR_CODES) && same(LP_TOPS, LP_TOP_CODES) && same(LP_BOTTOMS, LP_BOTTOM_CODES) && same(LP_GLASSES, LP_GLASSES_CODES) && same(LP_EARRINGS, LP_EARRING_CODES),
    "lo que se elige en el configurador es lo que sabe decir el código (protocolo)",
  );
  // Lo que falta del cuerpo es 0: igual que lo que manda el código.
  const norm = (r: LpRecipe) => JSON.stringify({ ...r, body: Object.fromEntries(LP_BODY.map((k) => [k, r.body[k] ?? 0])) });
  const all = [...LP_PRESETS.map((p) => p.recipe), ...recipes.map((x) => x.r)];
  const bad = all.filter((r) => {
    const c = lpCode(r);
    const back = lpFromCode(c);
    return !LP_CODE_RE.test(c) || !back || norm(back) !== norm(cleanLp(r));
  });
  check(!bad.length, bad.length ? `${bad.length} recetas no vuelven igual del código` : `ida y vuelta de ${all.length} recetas, cada una en ${lpCode(all[0]!).length} caracteres`);
  // A mano, para no depender del propio código: 36 bytes en base64url.
  const b64 = (b: number[]) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let s = "";
    for (let i = 0; i < b.length; i += 3) {
      const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
      s += A[(n >> 18) & 63]! + A[(n >> 12) & 63]! + A[(n >> 6) & 63]! + A[n & 63]!;
    }
    return `lp1.${s}`;
  };
  const ok = Array.from({ length: 36 }, () => 0);
  const withByte = (i: number, v: number) => b64(ok.map((x, j) => (j === i ? v : x)));
  check(!!decodeLp(b64(ok)), "el código más pequeño (todo a cero) es una receta");
  check(
    !decodeLp(withByte(0, 201)) && !decodeLp(withByte(8, LP_FACE_CODES.length)) && !decodeLp(withByte(9, LP_HAIR_CODES.length)) && !decodeLp(withByte(13, 4)) && !decodeLp("lp1.abc") && !decodeLp("lp2." + "A".repeat(48)),
    "uno con un valor que no existe, corto o de otra versión, no",
  );
}

console.log("\nLa receta");
{
  const junk = cleanLp({ style: "lp", body: { height: 99, nose: Number.NaN }, skin: "rojo", hair: "afro" as never, colors: { top: "#ABCDEF" } as never } as never);
  check(junk.body.height === 1 && junk.body.nose === undefined && /^#[0-9a-f]{6}$/.test(junk.skin) && junk.hair !== ("afro" as never) && junk.colors.top === "#abcdef", "lo que llega mal se arregla (y los colores, en minúsculas)");
  const all = recipes.every(({ r }) => JSON.stringify(cleanLp(cleanLp(r))) === JSON.stringify(cleanLp(r)));
  check(all, "limpiar dos veces da lo mismo");
}

console.log("\nCon el mundo: piezas rígidas, sin cadenas de pelo");
{
  for (const p of LP_PRESETS) {
    const o = lpObjects(p.recipe, false);
    const head = o.bones.find((b) => b.name === "head")!, hips = o.bones.find((b) => b.name === "hips")!;
    const s = addSprings(o.root, { head, hips, neck: o.bones.find((b) => b.name === "neck"), chest: o.bones.find((b) => b.name === "chest"), leftLowerLeg: o.bones.find((b) => b.name === "leftLowerLeg") });
    const chains = s ? s.hair : 0;
    check(chains === 0, `${p.id}: ${s ? `${s.hair} cadenas de pelo${s.cloth ? ", con vaivén" : ""}` : "nada que mover"}`);
    // Todos los pesos de una pieza, con un solo hueso.
    const w = o.meshes.every((m) => {
      const a = m.geometry.getAttribute("skinWeight") as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) if (a.getX(i) !== 1 || a.getY(i) !== 0) return false;
      return true;
    });
    if (!w) check(false, `${p.id}: pesos de más de un hueso`);
  }
}

console.log("\nLa boca al hablar");
{
  check(mouthsOf("hola").join() === "oh,ih,aa", `«hola» → ${mouthsOf("hola").join(" ")}`);
  check(mouthsOf("mamá").join() === "m,aa,m,aa", `«mamá» → ${mouthsOf("mamá").join(" ")}`);
  check(mouthsOf("¡qué!").join() === "ou,ee", `«¡qué!» → ${mouthsOf("¡qué!").join(" ")}`);
  check(mouthsOf("123").join() === "ee", "lo que no se lee abre la boca igual");
  const plan = planSay("Hola, ¿qué tal estáis?", seedOf("m1"));
  const w0 = plan.words[0]!;
  check(mouthAt(plan.words, w0.s - 0.05) === null, "antes de hablar, callada");
  check(mouthAt(plan.words, w0.s + 0.001) === w0.m[0], "al empezar la primera palabra, su primera boca");
  check(mouthAt(plan.words, plan.t1 + 0.2) === null, "al acabar, callada");
  const twice = planSay("Hola, ¿qué tal estáis?", seedOf("m1"));
  check(JSON.stringify(twice.words) === JSON.stringify(plan.words), "la misma en todos los clientes (del texto y la id)");
}

console.log(fails ? `\n${fails} fallo(s)` : "\nTodo bien: las fundas de «El Bloque» se montan, caben y hablan.");
process.exit(fails ? 1 : 0);
