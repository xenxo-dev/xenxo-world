/**
 * Prueba de las fundas low-poly sin navegador (fundas/lowpoly/): las formas cerradas y hacia fuera,
 * cada personaje de la serie y muchos al azar (sin NaN, dentro del presupuesto de avatar, con todos los
 * huesos de VRM en pose T y cada vértice con un hueso que existe), que los personajes sean los del
 * pipeline (reparto.json), que la receta se limpie de cualquier cosa, que el pelo con física del mundo
 * no les ponga cadenas (sus piezas son rígidas) y la boca al hablar en el chat (people/mouth.ts).
 *
 *   npm run test:lowpoly -w @xenxo/web
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { ASSET_BUDGETS } from "@xenxo/assets";
import { buildLp, LP_BONES, _shapes, type V3 } from "../src/fundas/lowpoly/build.ts";
import { cleanLp, LP_PRESETS, randomLp, type LpRecipe } from "../src/fundas/lowpoly/recipe.ts";
import { lpObjects } from "../src/fundas/lowpoly/three.ts";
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
  check(Math.abs(vol(_shapes.box([1, 2, 3], [0.1, 0.2, 0.3])) - 0.006) < 1e-9, "caja");
  const bev = vol(_shapes.box([1, 2, 3], [0.1, 0.2, 0.3], 0.02));
  check(bev > 0.005 && bev < 0.006, `caja biselada: ${bev.toFixed(5)}`);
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
check(!bad.length, bad.length ? `problemas: ${bad.slice(0, 6).join("; ")}` : "sin NaN, con sus huesos, en pose T y la cara dentro de su casilla");
check(worst.tris < budget.maxTriangles / 4, `triángulos: como mucho ${worst.tris} (${worst.id}), muy por debajo de los ${budget.maxTriangles} de un avatar`);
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

console.log(fails ? `\n${fails} fallo(s)` : "\nTodo bien: las fundas low-poly se montan, caben y hablan.");
process.exit(fails ? 1 : 0);
