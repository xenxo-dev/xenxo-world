/**
 * Prepara los trastos de La Trastorre (tools/forge/trastorre.py) desde los modelos de Poly Haven (CC0):
 *
 *   python3 tools/models/trastos/fetch.py <carpeta>          (los baja; fuera del repo)
 *   node tools/models/trastos/prepare.mjs --src <carpeta>
 *
 * - Lo que está quieto de cada escenario va junto en un modelo con un solo atlas de color (la oclusión del
 *   propio modelo, ya multiplicada): dos llamadas de dibujo por escenario. Tres niveles: detallado, ligero
 *   y de lejos (mesh@1.near).
 * - Lo que se mueve, cada cosa en su modelo.
 * - El segundo canal UV va en metros: el cliente pone ahí el grano (material `xenxo-trastos`), porque a
 *   treinta veces su tamaño una textura de 512 se ve borrosa de cerca.
 *
 * Sale en tools/models/library/trastos_* y trasto_*, que empaqueta tools/forge/pack.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { CATALOG } from "./catalog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const SRC = resolve(arg("--src", join(here, "descargas")));
const OUT = resolve(arg("--out", join(root, "tools", "models", "library")));
const ONLY = arg("--only", "");

const planFile = join(SRC, "plan.json");
execFileSync("python3", ["trastorre.py", "--plan", planFile], { cwd: join(root, "tools", "forge"), stdio: "inherit" });
const plan = JSON.parse(readFileSync(planFile, "utf8"));
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

/** Lado del atlas de cada nivel, su calidad y el margen de cada casilla. */
const LEVELS = [
  { atlas: 2048, quality: 80, file: "model.glb" },
  { atlas: 2048, quality: 62, file: "light.glb" },
  { atlas: 512, quality: 70, file: "far.glb" },
];
const PAD = 8; // px del atlas grande

/* --- Leer un modelo: sus triángulos por material, en los ejes de trastos.py --- */

const mul = (m, x, y, z, w) => [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w];

/** Un trasto: por material, { name, image, ao, factor, pos, nor, uv, idx } con la base en y = 0 y centrado. */
const loaded = new Map();
async function load(name) {
  if (loaded.has(name)) return loaded.get(name);
  const spec = CATALOG[name];
  const size = plan.sizes[name];
  const lay = spec?.lay ?? size?.lay;
  if (!spec) throw new Error(`sin modelo: ${name}`);
  const dir = join(SRC, spec.id);
  const doc = await io.read(join(dir, readdirSync(dir).find((f) => f.endsWith(".gltf"))));
  const parts = new Map();
  let k = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    if ((spec.part !== undefined && k++ !== spec.part) || (spec.node && !spec.node.test(node.getName()))) continue;
    const m = spec.raw ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      const mn = mat.getName();
      if ((spec.only && !spec.only.test(mn)) || (spec.drop && spec.drop.test(mn))) continue;
      let p = parts.get(mn);
      if (!p) {
        const base = mat.getBaseColorTexture();
        const orm = mat.getMetallicRoughnessTexture() ?? mat.getOcclusionTexture();
        parts.set(mn, (p = { name: `${spec.id}/${mn}`, image: base?.getImage() ?? null, ao: orm && /arm/.test(orm.getURI() + orm.getName()) ? orm.getImage() : null, factor: mat.getBaseColorFactor(), pos: [], nor: [], uv: [], idx: [] }));
      }
      const P = prim.getAttribute("POSITION"), N = prim.getAttribute("NORMAL"), T = prim.getAttribute("TEXCOORD_0"), I = prim.getIndices();
      const off = p.pos.length / 3;
      const v = [], n = [], t = [];
      for (let i = 0; i < P.getCount(); i++) {
        P.getElement(i, v);
        N.getElement(i, n);
        T ? T.getElement(i, t) : (t[0] = t[1] = 0);
        const q = mul(m, v[0], v[1], v[2], 1);
        const r = mul(m, n[0], n[1], n[2], 0);
        const l = Math.hypot(...r) || 1;
        p.pos.push(q[0], q[1], q[2]);
        p.nor.push(r[0] / l, r[1] / l, r[2] / l);
        // Alguno se pasa de 1 (repite): dentro de su casilla.
        p.uv.push(t[0] - Math.floor(t[0] - 1e-6), t[1] - Math.floor(t[1] - 1e-6));
      }
      if (I) for (let i = 0; i < I.getCount(); i++) p.idx.push(off + I.getScalar(i));
      else for (let i = 0; i < P.getCount(); i++) p.idx.push(off + i);
    }
  }
  const list = [...parts.values()];
  if (!list.length) throw new Error(`${name}: ningún material de ${spec.id} vale`);
  // Centrado, con la base en el suelo; tumbado ("back"), lo de delante arriba y lo de arriba atrás ("front": al revés).
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of list) {
    for (let i = 0; i < p.pos.length; i += 3) {
      if (lay) {
        const k = lay === "back" ? 1 : -1;
        for (const v of [p.pos, p.nor]) [v[i + 1], v[i + 2]] = [v[i + 2] * k, -v[i + 1] * k];
      }
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p.pos[i + a]);
        hi[a] = Math.max(hi[a], p.pos[i + a]);
      }
    }
  }
  const dim = hi.map((v, i) => v - lo[i]);
  if (size) {
    const want = [size.w, size.h, size.d];
    dim.forEach((v, i) => {
      if (Math.abs(v - want[i]) > 0.02 * Math.max(...want) + 0.004) console.warn(`${name}: mide ${dim.map((x) => x.toFixed(3))} y trastos.py dice ${want.map((x) => x.toFixed(3))}`);
    });
  }
  const c = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  for (const p of list) for (let i = 0; i < p.pos.length; i++) p.pos[i] -= c[i % 3];
  const out = { name, spec, dim, parts: list.map(weld) };
  loaded.set(name, out);
  return out;
}

/** Junta los vértices iguales (posición, normal y UV): sin esto no se simplifica. */
function weld(p) {
  const seen = new Map();
  const pos = [], nor = [], uv = [], remap = new Uint32Array(p.pos.length / 3);
  for (let i = 0; i < remap.length; i++) {
    const key = `${p.pos.slice(i * 3, i * 3 + 3).map((v) => Math.round(v * 2e4))}|${p.nor.slice(i * 3, i * 3 + 3).map((v) => Math.round(v * 40))}|${p.uv.slice(i * 2, i * 2 + 2).map((v) => Math.round(v * 4096))}`;
    let j = seen.get(key);
    if (j === undefined) {
      seen.set(key, (j = pos.length / 3));
      pos.push(...p.pos.slice(i * 3, i * 3 + 3));
      nor.push(...p.nor.slice(i * 3, i * 3 + 3));
      uv.push(...p.uv.slice(i * 2, i * 2 + 2));
    }
    remap[i] = j;
  }
  const idx = [];
  for (let i = 0; i < p.idx.length; i += 3) {
    const [a, b, c] = [remap[p.idx[i]], remap[p.idx[i + 1]], remap[p.idx[i + 2]]];
    if (a !== b && b !== c && a !== c) idx.push(a, b, c);
  }
  return { ...p, pos: Float32Array.from(pos), nor: Float32Array.from(nor), uv: Float32Array.from(uv), idx: Uint32Array.from(idx) };
}

/** Un modelo con los triángulos de su nivel (repartidos entre sus materiales según lo que tenga cada uno). */
const cut = new Map();
function atLevel(t, level) {
  const key = `${t.name}|${level}`;
  if (cut.has(key)) return cut.get(key);
  const total = t.parts.reduce((s, p) => s + p.idx.length / 3, 0);
  const want = t.spec.tris[level];
  const out = t.parts.map((p) => {
    const target = Math.max(8, Math.round((want * p.idx.length) / 3 / total)) * 3;
    if (target >= p.idx.length) return p;
    const attr = new Float32Array((p.pos.length / 3) * 5);
    for (let i = 0; i < p.pos.length / 3; i++) attr.set([p.nor[i * 3], p.nor[i * 3 + 1], p.nor[i * 3 + 2], p.uv[i * 2], p.uv[i * 2 + 1]], i * 5);
    const w = [0.35, 0.25, 0.1][level];
    let [idx, err] = MeshoptSimplifier.simplifyWithAttributes(p.idx, p.pos, 3, attr, 5, [w, w, w, w, w], null, target, [0.012, 0.04, 0.12][level], level ? ["Prune"] : []);
    // De lejos, si no baja lo bastante (piezas sueltas), a lo bruto.
    if (level === 2 && idx.length > target * 2) [idx, err] = MeshoptSimplifier.simplifySloppy(p.idx, p.pos, 3, null, target, 0.2);
    if (args.includes("-v")) console.log(`  ${t.name.padEnd(14)} ${level} ${p.idx.length / 3} → ${idx.length / 3} (se pedían ${target / 3}; error ${err.toFixed(4)})`);
    return { ...p, idx };
  });
  cut.set(key, out);
  return out;
}

/* --- Los dibujos de los cuadros y la valla (arte/), en su sitio --- */

/** Marco que tapa cada dibujo por los bordes (m), como en trastorre_forja.py, y, si la pared es más apaisada que él, por dónde se recorta (0: solo por abajo; 1: solo por arriba). */
const ART = { painting1: { file: "cuadro1.svg", rim: 0.4, back: 0.025, crop: 0.6 }, painting2: { file: "cuadro2.svg", rim: 0.4, back: 0.025, crop: 0.35 }, billboard: { file: "valla.svg", rim: 0.15, back: -0.025, crop: 0.5 } };
async function art(w) {
  const a = ART[w.look];
  const name = `arte/${w.look}`;
  if (!loaded.has(name)) {
    const svg = sharp(join(here, "arte", a.file));
    const { width, height } = await svg.metadata();
    const image = new Uint8Array(await svg.png().toBuffer());
    const [L, H, D] = w.size;
    const x = L / 2 - a.rim, y0 = a.rim, y1 = H - a.rim, z = D / 2 - a.back;
    const keep = Math.min(1, width / height / ((2 * x) / (y1 - y0))), v0 = (1 - keep) * a.crop, v1 = v0 + keep;
    const part = { name, image, ao: null, factor: [1, 1, 1, 1], pos: Float32Array.from([-x, y0, z, x, y0, z, x, y1, z, -x, y1, z]), nor: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: Float32Array.from([0, v1, 1, v1, 1, v0, 0, v0]), idx: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
    loaded.set(name, { name, spec: { tris: [2, 2, 2] }, dim: [L, H, D], parts: [part] });
  }
  return { model: name, scale: 1, yaw: w.yaw, x: w.x - AX, y: w.y, z: w.z - AZ };
}

/* --- El atlas --- */

/** Reparte el atlas (en casillas de 256, 512 o 1024 de 2048) entre los materiales, los más vistos con más sitio. */
function layout(items) {
  const units = new Map(items.map((it) => [it.key, 1]));
  let left = 64 - items.length;
  if (left < 0) throw new Error("demasiados materiales para un atlas");
  const by = [...items].sort((a, b) => b.weight - a.weight);
  for (const [from, to] of [[1, 4], [4, 16]]) for (const it of by) if (units.get(it.key) === from && left >= to - from) {
    units.set(it.key, to);
    left -= to - from;
  }
  // De mayor a menor en orden Z: encajan sin huecos.
  const out = new Map();
  let at = 0;
  for (const it of [...by].sort((a, b) => units.get(b.key) - units.get(a.key))) {
    const u = units.get(it.key);
    let x = 0, y = 0;
    for (let b = 0; b < 3; b++) {
      x |= ((at >> (2 * b)) & 1) << b;
      y |= ((at >> (2 * b + 1)) & 1) << b;
    }
    out.set(it.key, { x: x / 8, y: y / 8, s: Math.sqrt(u) / 8 });
    at += u;
  }
  return out;
}

/** Tapa trozos de una imagen con otros de al lado (letras y logotipos): [x, y, ancho, alto, x de donde, y de donde] en 1024. */
async function patched(image, list) {
  const layers = [];
  for (const [x, y, w, h, sx, sy] of list) layers.push({ input: await sharp(image).extract({ left: sx, top: sy, width: w, height: h }).png().toBuffer(), left: x, top: y });
  return sharp(image).composite(layers).png().toBuffer();
}

/** La imagen de un material en su casilla: color por su oclusión y su tinte, con los bordes estirados. */
async function tile(p, spec, px, pad) {
  const inner = px - pad * 2;
  const source = p.image && spec.patch ? await patched(p.image, spec.patch) : p.image;
  const color = source
    ? await sharp(source).resize(inner, inner, { fit: "fill", kernel: "lanczos3" }).removeAlpha().toColourspace("srgb").raw().toBuffer()
    : Buffer.alloc(inner * inner * 3, 200);
  const ao = p.ao ? await sharp(p.ao).resize(inner, inner, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true }) : null;
  const k = p.factor;
  for (let i = 0; i < inner * inner; i++) {
    if (spec.paint) {
      // Lo pintado (saturado y rojizo), a su color nuevo con la misma luz; el metal y los arañazos, igual.
      const [r, g, b] = [color[i * 3], color[i * 3 + 1], color[i * 3 + 2]];
      const sat = (r - Math.min(g, b)) / Math.max(1, r);
      const m = Math.min(1, Math.max(0, (sat - 0.3) / 0.25));
      for (let c = 0; c < 3; c++) color[i * 3 + c] = Math.min(255, color[i * 3 + c] * (1 - m) + spec.paint[c] * Math.min(1.12, r / 140) * m);
    }
    const o = ao ? 0.35 + 0.65 * (ao.data[i * ao.info.channels] / 255) : 1;
    // La oclusión, sobre la luz (no sobre el valor sRGB): un exponente aproximado.
    const g = Math.pow(o, 0.6);
    for (let c = 0; c < 3; c++) {
      let v = color[i * 3 + c] * g;
      if (k[c] !== 1) v = 255 * Math.pow(Math.min(1, Math.pow(v / 255, 2.2) * k[c]), 1 / 2.2);
      color[i * 3 + c] = Math.min(255, Math.round(v));
    }
  }
  return sharp(color, { raw: { width: inner, height: inner, channels: 3 } }).extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "copy" }).png().toBuffer();
}

async function atlas(items, rects, side) {
  const pad = Math.max(1, Math.round((PAD * side) / 2048));
  const layers = [];
  for (const it of items) {
    const r = rects.get(it.key);
    layers.push({ input: await tile(it.part, it.spec, r.s * side, pad), left: r.x * side, top: r.y * side });
  }
  return { pad: pad / side, image: await sharp({ create: { width: side, height: side, channels: 3, background: "#777777" } }).composite(layers).png().toBuffer() };
}

/* --- Montar --- */

const rad = Math.PI / 180;

/** Añade una copia de un trasto a los montones (brillantes y mates). `at`: dónde y a qué escala. */
function place(bins, t, level, rects, pad, at) {
  const c = Math.cos(at.yaw * rad), s = Math.sin(at.yaw * rad), k = at.scale;
  for (const p of atLevel(t, level)) {
    const bin = bins[t.spec.metal ? 1 : 0];
    const r = rects.get(p.name);
    const inner = r.s - 2 * pad;
    const map = new Map();
    for (const i of p.idx) {
      let j = map.get(i);
      if (j === undefined) {
        map.set(i, (j = bin.pos.length / 3));
        const [x, y, z] = [p.pos[i * 3] * k, p.pos[i * 3 + 1] * k, p.pos[i * 3 + 2] * k];
        const [nx, ny, nz] = [p.nor[i * 3], p.nor[i * 3 + 1], p.nor[i * 3 + 2]];
        bin.pos.push(at.x + x * c + z * s, at.y + y, at.z - x * s + z * c);
        bin.nor.push(nx * c + nz * s, ny, -nx * s + nz * c);
        bin.uv.push(r.x + pad + p.uv[i * 2] * inner, r.y + pad + p.uv[i * 2 + 1] * inner);
        // El grano: en metros, proyectado por el eje al que más mira.
        const [ax, ay, az] = [Math.abs(nx), Math.abs(ny), Math.abs(nz)];
        const g = at.grain ?? 1;
        const [u, v] = ay >= ax && ay >= az ? [x, z] : ax >= az ? [z, y] : [x, y];
        bin.uv1.push(u * g, v * g);
      }
      bin.idx.push(j);
    }
  }
}

const bin = () => ({ pos: [], nor: [], uv: [], uv1: [], idx: [] });

async function write(folder, file, bins, image, quality) {
  const far = file === "far.glb";
  const doc = new Document();
  doc.createExtension(EXTTextureWebP).setRequired(true);
  const buf = doc.createBuffer();
  const tex = doc.createTexture("trastos").setImage(new Uint8Array(await sharp(image).webp({ quality, effort: 6 }).toBuffer())).setMimeType("image/webp");
  const scene = doc.createScene();
  const mesh = doc.createMesh("trastos");
  bins.forEach((b, i) => {
    if (!b.idx.length) return;
    const mat = doc.createMaterial(`xenxo-trastos${i ? "-metal" : ""}${far ? "-far" : ""}`).setBaseColorTexture(tex).setRoughnessFactor(i ? 0.42 : 0.8).setMetallicFactor(i ? 0.6 : 0);
    const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
    const n = b.pos.length / 3;
    const prim = doc.createPrimitive().setMaterial(mat).setIndices(acc("SCALAR", n > 65535 ? Uint32Array.from(b.idx) : Uint16Array.from(b.idx)))
      .setAttribute("POSITION", acc("VEC3", Float32Array.from(b.pos))).setAttribute("NORMAL", acc("VEC3", Float32Array.from(b.nor)))
      .setAttribute("TEXCOORD_0", acc("VEC2", Float32Array.from(b.uv)));
    if (!far) prim.setAttribute("TEXCOORD_1", acc("VEC2", Float32Array.from(b.uv1)));
    mesh.addPrimitive(prim);
  });
  scene.addChild(doc.createNode("trastos").setMesh(mesh));
  mkdirSync(folder, { recursive: true });
  const bytes = await io.writeBinary(doc);
  writeFileSync(join(folder, file), bytes);
  return { kb: Math.round(bytes.byteLength / 1024), tris: bins.reduce((s, b) => s + b.idx.length / 3, 0) };
}

/** Un modelo con varios trastos: `list`, sus copias. */
async function build(name, list, levels, what) {
  if (ONLY && !ONLY.split(",").some((o) => name.includes(o))) return;
  const items = new Map();
  for (const it of list) {
    const t = await load(it.model);
    const big = Math.max(...t.dim) * it.scale;
    for (const p of t.parts) {
      const w = big * Math.sqrt(p.idx.length / t.parts.reduce((s, q) => s + q.idx.length, 0));
      const had = items.get(p.name);
      if (had) had.weight = Math.max(had.weight, w) + 0.4;
      else items.set(p.name, { key: p.name, part: p, spec: t.spec, weight: w });
    }
  }
  const arr = [...items.values()];
  const rects = levels.solo ? new Map(arr.map((it) => [it.key, { x: 0, y: 0, s: 1 }])) : layout(arr);
  const folder = join(OUT, name);
  rmSync(folder, { recursive: true, force: true });
  const done = [];
  const made = new Map();
  for (let l = 0; l < levels.length; l++) {
    const L = levels[l];
    if (!made.has(L.atlas)) made.set(L.atlas, await atlas(arr, rects, L.atlas));
    const at = made.get(L.atlas);
    const bins = [bin(), bin()];
    for (const it of list) place(bins, await load(it.model), L.level ?? l, rects, at.pad, it);
    done.push(await write(folder, L.file, bins, at.image, L.quality));
  }
  writeFileSync(join(folder, "meta.json"), JSON.stringify({ name, platform: "Poly Haven", source: "https://polyhaven.com/models", license: "CC0", what, models: [...new Set(list.map((i) => CATALOG[i.model]?.id).filter(Boolean))].sort(), files: levels.map((l) => l.file), keep_origin: true }, null, 2) + "\n");
  console.log(name.padEnd(20), done.map((d) => `${d.tris} tri ${d.kb} KB`).join(" · "));
}

/* --- Los cinco escenarios --- */

const [AX, AZ] = plan.axis;
const FORGED = new Set(["toaster", "boxfan", "pencil", "antenna", "block", "drawer", "book", "domino", "wagon", "loco", "swing_seat", "tile", "bucket"]);
for (let n = 1; n <= 5; n++) {
  const y0 = plan.stage * (n - 1);
  const list = plan.pieces.filter((p) => p.stage === n && !FORGED.has(p.model)).map((p) => ({ model: p.model, scale: p.scale, yaw: p.yaw, x: p.x - AX, y: p.y - y0, z: p.z - AZ }));
  for (const w of plan.walls) if (w.stage === n && ART[w.look]) list.push({ ...(await art(w)), y: w.y - y0 });
  await build(`trastos_e${n}`, list, LEVELS, `La Trastorre: lo quieto del escenario ${n}`);
}

/* --- Lo que se mueve --- */

const SOLO = Object.assign([{ atlas: 512, quality: 82, file: "model.glb", level: 0 }, { atlas: 512, quality: 70, file: "light.glb", level: 1 }], { solo: true });
/** Cada cuerpo que se mueve, a escala 1 (la entidad lleva la suya) y con el origen donde dice trastorre.py. */
for (const name of new Set(plan.movers.map((m) => m.model))) {
  if (FORGED.has(name)) continue;
  const t = await load(name);
  const grain = plan.movers.find((m) => m.model === name).scale;
  // Los péndulos, desde el centro de su bulto (la lámpara lleva encima su cadena); lo demás, desde su base.
  await build(`trasto_${name}`, [{ model: name, scale: 1, yaw: 0, x: 0, y: name === "lamp" ? -0.25 : name === "ball" ? -t.dim[1] / 2 : 0, z: 0, grain }], SOLO, `La Trastorre: ${name}, que se mueve`);
}
if (!existsSync(join(OUT, "trastos_e1")) && !ONLY) throw new Error("no se ha escrito nada");
