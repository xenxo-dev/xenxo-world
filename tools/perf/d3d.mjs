#!/usr/bin/env node
// ¿Aguanta el mundo en Windows? Lo abre en un Chrome con Direct3D 11 (el compilador de shaders de verdad,
// d3dcompiler_47, sobre la gráfica por software de Windows, WARP) y dice si el navegador pierde la gráfica,
// qué shaders fallan y cuánto tarda en compilarlos.
//
//   node tools/perf/d3d.mjs "/ night low" "/d/cero night ultra" "/d/vertical/patio day medium touch"
//
// Cada caso: adónde se entra, de día o de noche (day|night), el nivel y, si se quiere, `touch` (como un
// móvil o un portátil táctil: sin post-proceso). Acaba con código 1 si en alguno se pierde la gráfica, falla un
// shader o el mundo no llega a verse. Va en CI (.github/workflows/ci.yml): la gráfica por software de los
// servidores de Linux no es Direct3D y se traga shaders que en Windows dejan el mundo en blanco.
//
// Hace falta Windows, Playwright y Chrome; y la web compilada (5173) y el servidor (8787) locales en marcha.
// Las fotos de cada caso, en `OUT` (d3d-out). `ANGLE=d3d11`, con la tarjeta gráfica del equipo.
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, copyFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { chromium } = createRequire(process.env.PLAYWRIGHT_PATH ?? import.meta.url)("playwright");

const out = process.env.OUT ?? "d3d-out";
mkdirSync(out, { recursive: true });
const angle = process.env.ANGLE ?? "d3d11-warp";
const base = process.env.URL_BASE ?? "http://localhost:5173";
const cases = process.argv.slice(2);
let bad = 0;

/** Dentro de la página, antes que nada: apunta la gráfica, cuándo se pierde y lo que tarda cada programa. */
function watch() {
  const S = (globalThis.__d3d = { gpu: null, lost: null, links: [], splash: null, bad: [] });
  const label = (f) => ((f.match(/#define SHADER_TYPE (\w+)/) || [])[1] || "?") + " " + (((f.match(/#define SHADER_NAME ([^\n]*)/) || [])[1] || "").trim().slice(0, 40));
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = get.call(this, type, ...rest);
    if (!gl || type !== "webgl2" || gl.__seen) return gl;
    gl.__seen = true;
    const e = gl.getExtension("WEBGL_debug_renderer_info");
    S.gpu = gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    this.addEventListener("webglcontextlost", () => { if (this.isConnected) S.lost = Math.round(performance.now()); });
    const ext = gl.getExtension("KHR_parallel_shader_compile");
    const src = gl.shaderSource.bind(gl), att = gl.attachShader.bind(gl), link = gl.linkProgram.bind(gl);
    gl.shaderSource = (s, t) => { s.__t = t; return src(s, t); };
    gl.attachShader = (p, s) => { if (s.__t && !/gl_Position/.test(s.__t)) p.__f = s.__t; return att(p, s); };
    const open = [];
    gl.linkProgram = (p) => {
      const o = { p, name: label(p.__f || ""), n: (p.__f || "").length, at: Math.round(performance.now()), ms: null };
      S.links.push(o); open.push(o);
      return link(p);
    };
    const look = () => {
      if (ext && !gl.isContextLost()) for (let i = open.length - 1; i >= 0; i--) {
        const o = open[i];
        if (!gl.isProgram(o.p)) { open.splice(i, 1); continue; }
        if (gl.getProgramParameter(o.p, ext.COMPLETION_STATUS_KHR)) {
          o.ms = Math.round(performance.now()) - o.at;
          if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) S.bad.push(o.name + ": " + (gl.getProgramInfoLog(o.p) || "").slice(0, 900));
          open.splice(i, 1);
        }
      }
      setTimeout(look, 30);
    };
    look();
    return gl;
  };
}

/** Abre un caso. `true` si va bien; `null` si no ha llegado a verse sin que la gráfica tenga la culpa (se repite una vez). */
async function look(i, c) {
  const [place, ambience, quality, ...rest] = c.split(/\s+/);
  const touch = rest.includes("touch"), secs = Number(process.env.SECS ?? 120);
  const dir = mkdtempSync(join(tmpdir(), "xenxo-d3d-"));
  const t0 = Date.now();
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: process.env.CHANNEL ?? "chrome", headless: true, viewport: { width: 960, height: 540 }, locale: "es-ES", hasTouch: touch, isMobile: touch,
    ignoreDefaultArgs: ["--disable-breakpad", "--disable-component-update"],
    args: [`--use-angle=${angle}`, "--ignore-gpu-blocklist", "--disable-software-rasterizer", "--enable-logging=stderr", "--log-level=0", ...(process.env.CHROME_ARGS ?? "").split(/\s+/).filter(Boolean)],
  });
  await ctx.addInitScript(watch);
  await ctx.addInitScript(([q, a]) => {
    localStorage.setItem("xenxo:quality", JSON.stringify(q)); localStorage.setItem("xenxo:ambience", JSON.stringify(a));
    localStorage.setItem("xenxo:resolution", JSON.stringify("100"));
  }, [quality, ambience]);
  const page = ctx.pages()[0] ?? await ctx.newPage();
  const errs = [], warns = new Map();
  page.on("pageerror", (e) => errs.push("page: " + e.message.slice(0, 400)));
  page.on("console", (m) => {
    for (const w of m.text().match(/(?:warning|error) X\d+: [^\n]*/g) ?? []) warns.set(w, (warns.get(w) ?? 0) + 1);
    if (m.type() === "error" || /xenxo\]|shader|GL_INVALID/i.test(m.text())) errs.push(m.text().slice(0, 700));
  });
  let st = null, gone = null;
  try {
    await page.goto(base + place, { waitUntil: "load", timeout: 120000 });
    const end = Date.now() + secs * 1000;
    while (Date.now() < end) {
      await page.waitForTimeout(500);
      st = await page.evaluate(() => { const s = globalThis.__d3d; return { ...s, links: s.links.map(({ p, ...o }) => o), splash: !!document.querySelector("#splash"), now: Math.round(performance.now()) }; });
      if (st.lost) break;
      if (!st.splash && gone === null) { gone = st.now; }
      if (gone !== null && st.now - gone > 8000) break;
    }
    await page.screenshot({ path: join(out, `${i}-${place.replace(/\W+/g, "_")}-${ambience}-${quality}.jpg`), type: "jpeg", quality: 80, timeout: 60000 }).catch((e) => errs.push("foto: " + e.message.slice(0, 200)));
  } catch (e) { errs.push("prueba: " + e.message.slice(0, 400)); }
  const l = st?.links ?? [], ms = l.map((x) => x.ms).filter((x) => x !== null).sort((a, b) => b - a);
  console.log(`\n=== ${c} · ${st?.gpu}`);
  console.log(st?.lost ? `PIERDE LA GRÁFICA a los ${st.lost} ms` : st?.gpu ? "no pierde la gráfica" : "SIN GRÁFICA", `· pantalla de carga fuera: ${gone ?? "no"} ms · programas ${l.length}, sin acabar ${l.filter((x) => x.ms === null).length} · suma ${ms.reduce((a, b) => a + b, 0)} ms, el peor ${ms[0]} ms, mediana ${ms[ms.length >> 1]} ms`);
  for (const x of [...l].filter((x) => x.ms !== null).sort((a, b) => b.ms - a.ms).slice(0, 5)) console.log(`   ${x.ms ?? "sin acabar"} ms · desde ${x.at} · ${x.n} letras · ${x.name}`);
  if (st?.bad.length) console.log("shaders que no compilan:\n" + [...new Set(st.bad)].slice(0, 6).join("\n---\n"));
  if (warns.size) console.log("lo que dice el compilador de Direct3D:\n" + [...warns].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([w, n]) => `   ${n}× ${w.slice(0, 200)}`).join("\n"));
  if (errs.length) console.log("avisos:\n" + [...new Set(errs)].slice(0, 12).join("\n"));
  await ctx.close().catch(() => {});
  // Lo que deja Chrome si se cae el proceso de la gráfica.
  const walk = (d) => existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? walk(join(d, f.name)) : [join(d, f.name)]) : [];
  for (const f of walk(join(dir, "Crashpad")).filter((f) => f.endsWith(".dmp"))) { const to = join(out, `${i}-${f.split(/[\\/]/).pop()}`); copyFileSync(f, to); console.log("volcado: " + to); }
  console.log(`(${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  if (st?.lost || st?.bad.length) return false;
  return st?.gpu && gone !== null ? true : null;
}

for (const [i, c] of cases.entries()) {
  let ok = await look(i, c);
  if (ok === null) {
    console.log("no ha llegado a verse: otra vez");
    ok = await look(i, c);
  }
  if (!ok) bad++;
}
console.log(bad ? `\n${bad} de ${cases.length} casos MAL` : `\nLos ${cases.length} casos, bien`);
process.exit(bad ? 1 : 0);
