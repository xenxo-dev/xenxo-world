/**
 * Prueba de la luz del mundo, sin navegador: los mapas de las sombras del sol (world/lit.ts), el color de cada
 * lugar (world/film.ts) y que nada de esto se cuele fuera del mundo.
 *
 *   npm run test:light -w @xenxo/web
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { PLACES } from "@xenxo/protocol";
import climbs from "../../realtime/src/district-climbs.json";
import districts from "../../realtime/src/districts.json";
import nexo from "../../realtime/src/nexo-layout.json";
import { SUN } from "../src/world/city-air.ts";
import { FILMS, film, filmOf, gradeOf, PLAIN, setGrade } from "../src/world/film.ts";
import { patchFog } from "../src/world/display.ts";
import { FEATURES, TIERS } from "../src/world/graphics.ts";
import { lit, litOn, patchLit, setBeams, setFloor, setStreet, setSunDir, setSunMap, sunLeft, sunLift, sunOffsets, sunProjection, sunSpot, sunSquare, SUN_HIGH, SUN_LOW } from "../src/world/lit.ts";

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};
/** Todo el código de la web (la prueba corre empaquetada, en node_modules/.cache/xenxo). */
const src = fileURLToPath(new URL("../../../src/", import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));
/** Azar que sale siempre igual. */
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

setSunDir(SUN);
const [kx, kz] = lit.xSunK.value as unknown as [number, number];

console.log("Los añadidos a Three.js");
{
  // Antes de que se compile nada; con otra versión de Three.js, `patchLit` avisa si no encuentra dónde.
  patchFog();
  patchLit();
  const libs = ["standard", "physical", "lambert", "phong"] as const;
  const has = (id: (typeof libs)[number], ...parts: string[]) => parts.every((p) => THREE.ShaderLib[id].fragmentShader.includes(p));
  check(libs.every((id) => has(id, "directLight.color *= xenxoSun(", "irradiance += xenxoStreet(", "outgoingLight = xenxoGround(", "xenxoBeams( xenxoW )")), "los cuatro materiales con luz llevan las sombras, la luz de la calle, el suelo mojado y los haces");
  check(libs.every((id) => Object.keys(lit).every((k) => (THREE.ShaderLib[id].uniforms as Record<string, unknown>)[k] === (lit as Record<string, unknown>)[k])), "con los mismos números para todos (cambiarlos no recompila nada)");
  const copy = THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms) as unknown as typeof lit;
  check(copy.xSunAt.value === lit.xSunAt.value && copy.xSunMap.value === lit.xSunMap.value && copy.xFloorMap.value === lit.xFloorMap.value, "también tras la copia que hace Three.js de ellos en cada material");
  check(THREE.ShaderChunk.fog_fragment.includes("xenxoFilm(") && THREE.ShaderChunk.colorspace_fragment.includes("xenxoFilm("), "y el color del lugar, al final de todos los shaders");
  // Las farolas: una vez en el shader (sin `#pragma unroll_loop`, que Three.js copia por cada luz), y solo las que llegan.
  check(
    libs.every((id) => {
      const f = THREE.ShaderLib[id].fragmentShader, at = f.indexOf("i < NUM_POINT_LIGHTS");
      return at > 0 && at === f.lastIndexOf("i < NUM_POINT_LIGHTS") && !/unroll_loop_start\s*for \( int $/.test(f.slice(0, f.lastIndexOf("i = 0", at))) && f.slice(at, at + 400).includes("dot( xLampTo, xLampTo ) < xLampReach * xLampReach");
    }),
    "las farolas del lugar, en un bucle de verdad y solo las que llegan a cada punto",
  );
  // Comparar alturas (sampler2DShadow) solo se puede al pintar: en un shader de vértices, Direct3D no compila y
  // Chrome, en Windows, pierde la gráfica entera (pasó el 28/12/2026: el mundo en blanco). La otra mitad de la
  // prueba, con Direct3D de verdad, es tools/perf/d3d.mjs.
  const vertex = files(src).flatMap((f) => (readFileSync(f, "utf8").match(/`[^`]*gl_Position[^`]*`/g) ?? []).map((code) => ({ f, code })));
  const wrong = vertex.filter((v) => /sampler2DShadow/.test(v.code)).map((v) => v.f.slice(src.length));
  check(vertex.length > 20 && !wrong.length, `ningún shader de vértices compara alturas: Direct3D no puede (${vertex.length} mirados${wrong.length ? `; mal: ${wrong.join(", ")}` : ""})`);
}

console.log("Los mapas del sol");
{
  const m = new THREE.Matrix4(), p = new THREE.Vector3();
  let far = 0, same = 0, order = 0;
  for (let i = 0; i < 400; i++) {
    const size = 64 + rnd() * 300, x = rnd() * 200 - 100, z = rnd() * 200 - 100;
    sunProjection(x, z, size, m);
    p.set(rnd() * 200 - 60, rnd() * 180, rnd() * 200 - 60);
    const spot = sunSpot(p, x, z, size);
    const c = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(m);
    far = Math.max(far, Math.abs((c.x / c.w + 1) / 2 - spot[0]), Math.abs((c.y / c.w + 1) / 2 - spot[1]), Math.abs((c.z / c.w + 1) / 2 - spot[2]));
    // Más arriba por el mismo rayo de sol: el mismo sitio del mapa, y más cerca (tapa a lo de abajo).
    const up = sunSpot(p.clone().addScaledVector(SUN, 9), x, z, size);
    same = Math.max(same, Math.abs(up[0] - spot[0]), Math.abs(up[1] - spot[1]));
    if (!(up[2] < spot[2])) order++;
  }
  check(far < 1e-5, "la cámara que los dibuja y el shader que los lee ponen cada punto en el mismo sitio");
  check(same < 1e-5 && order === 0, "todo lo que está en un rayo de sol cae en el mismo sitio, y manda lo más alto");
  const low = sunSpot(new THREE.Vector3(0, SUN_LOW, 0), 0, 0, 10)[2], high = sunSpot(new THREE.Vector3(0, SUN_HIGH, 0), 0, 0, 10)[2];
  const top = Math.max(...Object.values(climbs).flat().filter((c): c is { height: number } => typeof c === "object").map((c) => c.height));
  check(Math.abs(low - 1) < 1e-9 && Math.abs(high) < 1e-9 && SUN_HIGH > top + 20, `de los cimientos a lo alto de La Trastorre (${top} m) caben`);
}

console.log("Sin rayas en las paredes ni sombras despegadas");
{
  /**
   * Una pared al sol no puede darse sombra a sí misma: se busca un punto suyo como el shader (separado, con sus
   * cuatro muestras y los cuatro texeles de cada una) en un mapa que solo la tiene a ella.
   */
  const striped = (size: number, width: number, soft: number, n: THREE.Vector3) => {
    const [out, up] = sunOffsets(size, width, soft), texel = size / width, r = soft * size;
    const nk = n.x * kx + n.y + n.z * kz;
    const taps = soft > 0 ? [[-0.75, -0.25], [0.25, -0.75], [0.75, 0.25], [-0.25, 0.75]] : [[0, 0]];
    let bad = 0;
    for (let i = 0; i < 300; i++) {
      // Un punto de la pared (la que pasa por el origen) a una altura cualquiera, y dónde se busca.
      const t = rnd() * 40 - 20, y = rnd() * 40;
      const flat = Math.hypot(n.x, n.z);
      const px = (-n.z / flat) * t - (n.x / (flat * flat)) * n.y * y, pz = (n.x / flat) * t - (n.z / (flat * flat)) * n.y * y;
      const sx = px + n.x * out, sy = y + up, sz = pz + n.z * out;
      const gx = sx - sy * kx, gz = sz - sy * kz;
      for (const [ax, az] of taps as [number, number][]) {
        const u = (gx + ax * r) / texel - 0.5, v = (gz + az * r) / texel - 0.5;
        for (const [ox, oz] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          // La altura de la pared en el rayo de sol del centro de ese texel (y el escalón de los 16 bits).
          const cx = (Math.floor(u) + ox + 0.5) * texel, cz = (Math.floor(v) + oz + 0.5) * texel;
          const wall = -(n.x * cx + n.z * cz) / nk;
          if (wall > sy + 0.004 && wall - sy > 0.004 * 2) bad++;
        }
      }
    }
    return bad;
  };
  const maps: [string, number, number, number][] = [];
  for (const [name, place, lift] of [["la plaza", PLACES.plaza, 40], ["el nexo", PLACES.nexo, 40], ["un distrito", "d_x", 40], ["La Trastorre", "d_x", 120]] as const)
    for (const width of [1024, 2048, 4096]) maps.push([`${name} a ${width}`, sunSquare(place, lift).size, width, width === 1024 ? 0 : 1.7 / width]);
  maps.push(["alrededor de la cámara", 64, 2048, 1.7 / 2048]);
  let walls = 0, worst = "";
  for (const [name, size, width, soft] of maps)
    for (let a = 0; a < 360; a += 15)
      for (const lean of [0, 0.35, 0.7]) {
        const n = new THREE.Vector3(Math.cos((a * Math.PI) / 180) * Math.cos(lean), Math.sin(lean), Math.sin((a * Math.PI) / 180) * Math.cos(lean));
        // Las que casi no miran al sol apenas tienen luz que quitarles.
        if (n.dot(SUN) < 0.12) continue;
        const bad = striped(size, width, soft, n);
        walls++;
        if (bad) worst ||= `${name}, mirando a ${a}° (${bad})`;
      }
  check(!worst, `ninguna de ${walls} paredes y tejados al sol se da sombra a sí misma${worst ? `: ${worst}` : ""}`);
  const lift = (tier: "low" | "medium" | "high") => sunOffsets(256, FEATURES[tier].sunMap, FEATURES[tier].sunSoft ? 1.7 / FEATURES[tier].sunMap : 0)[1];
  check(lift("medium") < 0.13 && lift("high") < 0.075, `en el suelo da sombra hasta lo bajo: desde ${Math.round(lift("medium") * 100)} cm en un móvil y ${Math.round(lift("high") * 100)} en un ordenador`);
}

console.log("Lo que cubre el del lugar");
{
  const inside = (q: { x: number; z: number; size: number }, x: number, y: number, z: number) => {
    const [u, v] = sunSpot(new THREE.Vector3(x, y, z), q.x, q.z, q.size);
    return Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) < 0.485;
  };
  const plaza = sunSquare(PLACES.plaza), hub = sunSquare(PLACES.nexo), d = sunSquare("d_x");
  const [a, b] = districts.bounds as [number, number];
  const ring = nexo.community.ring + nexo.community.width / 2;
  check(inside(plaza, 0, 0, 0) && inside(plaza, 64, 0, 64), "la plaza");
  check(inside(hub, 32 - ring, 0, 32) && inside(hub, 32 + ring, 0, 32) && inside(hub, 32, 0, 32 - ring) && inside(hub, 32, 0, 32 + ring), "el nexo, con el aro de los distritos de la comunidad");
  check(inside(d, a + 6, 0, a + 6) && inside(d, b - 6, 0, b - 6) && inside(d, a + 6, 38, a + 6) && d.size < (b - a) * 1.2, "un distrito entero, con sus azoteas");
  // Subiendo la torre, siempre cabe donde se está; y no se rehace a cada salto.
  let lost = 0, again = 0, now = sunLift(0, 0);
  const base = now;
  let at: [number, number] = [0, 0];
  const tower = (climbs as unknown as { vertical: { p: number[]; radius: number }[] }).vertical[0]!;
  const go = (y: number) => {
    const next = sunLift(y, now);
    // Se sube dando vueltas a la torre: el mapa se centra en donde se está cuando toca rehacerlo.
    const px = tower.p[0]! + Math.cos(y) * tower.radius, pz = tower.p[2]! + Math.sin(y) * tower.radius;
    if (next !== now || sunLeft(next, px, pz, at[0], at[1])) again++, (at = [px, pz]);
    now = next;
    const q = sunSquare("d_x", now, at[0], at[1]);
    const around = now > base ? 15 : 0;
    for (const sx of [-around, around]) for (const sz of [-around, around]) if (!inside(q, px + sx, y, pz + sz)) lost++;
  };
  for (let y = 0; y <= 200; y += 0.5) go(y + Math.sin(y * 3) * 1.5);
  const climbed = again;
  for (let y = 200; y >= 0; y -= 0.5) go(y + Math.sin(y * 3) * 1.5);
  check(lost === 0, "en lo alto de La Trastorre también hay sombras");
  check(climbed <= 14 && now === base, `rehaciéndolo ${climbed} veces en toda la subida, y abajo vuelve al de siempre`);
}

console.log("Fuera del mundo, nada");
{
  const map = new THREE.DepthTexture(2048, 2048);
  setSunMap(0, map, 0, 0, 256, 1, 0);
  setBeams([1, 1, 1], 0.01, 5);
  setFloor(new THREE.Texture(), 1, [0, 0, 0]);
  setGrade(FILMS.cero!.night);
  setStreet([1, 0, 0], [0, 0, 1], 8, 1.7);
  const off = () => lit.xSunAt.value[3] === 0 && lit.xSunMap.value[0] !== map && lit.xBeam.value[3] === 0 && lit.xFloor.value[0] === 0 && lit.xFloorTone.value[3] === 0 && lit.xStreet.value[7] === 0 && film.uFilm.value[11] === 0;
  check(off(), "sin estar dibujando el mundo (un retrato, el configurador) no hay sombras, reflejos, luz de la calle ni color de ningún lugar");
  litOn(true);
  check(lit.xSunAt.value[3] === 1 && lit.xSunMap.value[0] === map && lit.xBeam.value[3] === 5 && lit.xFloor.value[0] === 1 && lit.xFloorTone.value[3] === 1 && lit.xStreet.value[7]! > 1.69 && film.uFilm.value[11] === 1, "al dibujarlo, todo puesto");
  setSunMap(0, null, 0, 0, 1, 0, 0);
  check(lit.xSunAt.value[3] === 0 && lit.xBeam.value[3] === 0 && (lit.xSunMap.value[0] as THREE.DepthTexture).isDepthTexture, "sin mapa no hay sombras ni haces, y en su sitio queda uno de verdad (sin él, los materiales no se dibujaban)");
  litOn(false);
  check(off(), "y al acabar, otra vez nada");

  // Los nombres de lit.ts no pueden estar en otro shader: dos iguales no compilan (el tráfico del nexo tenía un `uFloor`).
  const names = [...Object.keys(lit), "uFilm"];
  const again = files(src).filter((f) => !/(lit|film)\.ts$|Shades\.tsx$/.test(f) && names.some((n) => new RegExp(`(uniform|varying|attribute)[^;]*\\b${n}\\b`).test(readFileSync(f, "utf8"))));
  check(again.length === 0 && Object.keys(lit).every((n) => /^x[A-Z]/.test(n)), `ningún otro shader usa los nombres de lit.ts${again.length ? `: ${again.join(", ")}` : ""}`);
}

console.log("El color de cada lugar");
{
  const ids = ["plaza", "nexo", ...(districts.districts as { id: string }[]).map((d) => d.id)];
  check(ids.every((id) => FILMS[id]) && filmOf("no-existe") === PLAIN && filmOf(undefined) === PLAIN, "cada lugar tiene el suyo, y lo que no, uno neutro");
  let black = 0, white = 1, order = 0, tint = 0, light = 0;
  for (const f of [...Object.values(FILMS), PLAIN])
    for (const g of [f.day, f.night]) {
      black = Math.max(black, ...gradeOf([0, 0, 0], g));
      white = Math.min(white, ...gradeOf([1, 1, 1], g));
      let last = -1;
      for (let i = 0; i <= 64; i++) {
        const c = gradeOf([i / 64, i / 64, i / 64], g), l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
        if (l < last) order++;
        last = l;
        tint = Math.max(tint, Math.max(...c) - Math.min(...c));
        light = Math.max(light, Math.abs(l - i / 64));
      }
    }
  check(black <= 0.03 && white >= 0.84, "lo negro sigue siendo negro y lo blanco, blanco");
  check(order === 0, "lo más claro sigue siendo lo más claro");
  check(tint < 0.15 && light < 0.09, `sin pasarse: un gris se tiñe como mucho un ${Math.round(tint * 100)} % y cambia de claridad un ${Math.round(light * 100)} %`);
  check(gradeOf([0.2, 0.2, 0.2], FILMS.cero!.night, false).every((x, i) => x < gradeOf([0.2, 0.2, 0.2], FILMS.cero!.night)[i]!), "las capas transparentes no levantan el negro (se sumaría una vez por capa)");
}

console.log("Qué lleva cada nivel");
{
  const up = (get: (t: (typeof TIERS)[number]) => number) => TIERS.every((t, i) => i === 0 || get(t) >= get(TIERS[i - 1]!));
  check(TIERS.every((t) => FEATURES[t].sunMap > 0), "las sombras del sol están en todos");
  check(up((t) => FEATURES[t].sunMap) && up((t) => FEATURES[t].shadows) && up((t) => FEATURES[t].haze) && up((t) => FEATURES[t].spots) && up((t) => FEATURES[t].mirror), "y nada baja al subir de nivel");
  check(FEATURES.low.mirror === 0 && FEATURES.low.haze === 0 && FEATURES.low.shadows === 0, "el ligero no dibuja el lugar dos veces ni mira cada rayo");
  check(TIERS.every((t) => FEATURES[t].haze <= 16), "ninguno pide más pasos de los que da el shader");
}

console.log(fails ? `\n${fails} fallo(s)` : "\nluz: todo bien");
process.exit(fails ? 1 : 0);
