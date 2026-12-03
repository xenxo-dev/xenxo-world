#!/usr/bin/env node
// FSR 1 (apps/web/src/world/fsr.ts) con una gráfica de verdad: sobre imágenes conocidas, que un color
// plano salga igual, que EASU no deje halos (RCAS afina, un poco), que una diagonal salga más nítida
// que con el bilineal de antes, que una estrella sola sobre negro no dé NaN y que funcione también con
// el canvas con MSAA de los móviles (la copia del lienzo). Las pruebas de CI (test:graphics) no tienen
// gráfica: esto es lo que mira los shaders.
//
//   npm run dev:web
//   node tools/perf/fsr.mjs                 (Chromium, por software: sin tarjeta gráfica)
//   node tools/perf/fsr.mjs --webkit        (también WebKit, el motor de Safari: npx playwright install webkit)
//
// Opciones: --url (http://localhost:5173) · --webkit. Acaba con código 1 si algo falla.
//
// Hace falta Playwright con su Chromium (como tools/perf/waits.mjs): el del proyecto o
// PLAYWRIGHT_PATH=/ruta/a/node_modules/.
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const opt = (name, def) => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${def}`).split("=").slice(1).join("=");
const base = opt("url", "http://localhost:5173").replace(/\/+$/, "");

let pw;
try {
  pw = createRequire(process.env.PLAYWRIGHT_PATH ?? import.meta.url)("playwright");
} catch {
  console.error("no encuentro Playwright: instálalo (npm i -D playwright && npx playwright install chromium) o pon PLAYWRIGHT_PATH");
  process.exit(2);
}

let fails = 0;
const check = (ok, what) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};

const engines = [["Chromium", () => pw.chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] })]];
if (args.includes("--webkit")) engines.push(["WebKit", () => pw.webkit.launch()]);

for (const [engine, launch] of engines) {
  const browser = await launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (/WebGLProgram|ERROR:|INVALID/.test(m.text())) errors.push(m.text());
  });
  // Cualquier página de la web sirve: lo que hace falta es Vite (que sirve el módulo de prueba).
  await page.goto(`${base}/legal/privacidad.html`);
  await page.evaluate(() => import("/src/world/fsr-check.ts"));
  for (const msaa of [false, true]) {
    console.log(`\n${engine} · canvas ${msaa ? "con" : "sin"} MSAA`);
    const run = (kind, W, H, scale, mode) => page.evaluate((a) => globalThis.__xenxoFsrCheck(...a), [kind, W, H, scale, mode, msaa]);
    const px = (r, W, x, y) => r.out.slice((y * W + x) * 4, (y * W + x) * 4 + 4);
    const W = 160, H = 90;
    if (msaa) {
      const s = await run("flat", 8, 8, 1, "fsr");
      check(s.samples > 1, `el canvas tiene MSAA (${s.samples} muestras)`);
    }
    for (const mode of ["easu", "fsr"]) {
      let worst = 0, ok = true;
      for (const scale of [0.75, 0.6, 0.5]) {
        const flat = await run("flat", W, H, scale, mode);
        ok &&= flat.began && flat.ended && flat.err === 0;
        for (let i = 0; i < flat.out.length; i += 4)
          worst = Math.max(worst, Math.abs(flat.out[i] - 77), Math.abs(flat.out[i + 1] - 153), Math.abs(flat.out[i + 2] - 230), 255 - flat.out[i + 3]);
      }
      check(ok && worst <= 1, `${mode}: un color plano sale igual al 75, 60 y 50 % (diferencia máxima ${worst})`);
      const diag = await run("diag", W, H, 0.5, mode);
      const diagB = await run("diag", W, H, 0.5, "bilinear");
      const greys = (r) => {
        let n = 0;
        for (let i = 0; i < r.out.length; i += 4) if (r.out[i] > 40 && r.out[i] < 215) n++;
        return n;
      };
      let lo = 255, hi = 0;
      for (let i = 0; i < diag.out.length; i += 4) (lo = Math.min(lo, diag.out[i])), (hi = Math.max(hi, diag.out[i]));
      const room = mode === "easu" ? 1 : 10;
      check(greys(diag) < greys(diagB), `${mode}: una diagonal sale más nítida que estirada (${greys(diag)} píxeles grises; bilineal, ${greys(diagB)})`);
      check(lo >= 20 - room && hi <= 235 + room, `${mode}: ${mode === "easu" ? "sin halos" : "RCAS afina sin pasarse"} (de 20…235 a ${lo}…${hi})`);
      const star = await run("star", W, H, 0.5, mode);
      let lit = 0, peak = 0;
      for (let i = 0; i < star.out.length; i += 4) (lit += star.out[i] > 0 ? 1 : 0), (peak = Math.max(peak, star.out[i]));
      check(lit > 0 && lit < 40 && peak > 60, `${mode}: una estrella sola sobre negro (${lit} píxeles, el más claro ${peak}): sin NaN`);
      const ramp = await run("ramp", W, H, 0.5, mode);
      let down = 0;
      for (let x = 1; x < W; x++) if (px(ramp, W, x, 45)[0] + 1 < px(ramp, W, x - 1, 45)[0]) down++;
      const noise = await run("noise", W, H, 0.5, mode);
      let opaque = true;
      for (let i = 3; i < noise.out.length; i += 4) opaque &&= noise.out[i] === 255;
      check(down === 0 && opaque && noise.err === 0, `${mode}: una rampa sigue subiendo y el ruido sale opaco y sin errores`);
    }
    // El aspecto píxel: cada píxel de la escena, un cuadrado de 4 × 4 sin suavizar, con 16 niveles por
    // canal y su tramado (un color plano sale tramado entre dos niveles, con la misma media).
    {
      const PW = 160, PH = 96, levels = Array.from({ length: 16 }, (_, i) => Math.round((i / 15) * 255));
      const noise = await run("noise", PW, PH, 0.25, "pixel");
      let square = noise.began && noise.ended && noise.err === 0;
      for (let by = 0; by < PH / 4 && square; by++)
        for (let bx = 0; bx < PW / 4 && square; bx++) {
          const first = px(noise, PW, bx * 4, by * 4).join();
          for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) square &&= px(noise, PW, bx * 4 + x, by * 4 + y).join() === first;
        }
      let few = true, opaque = true;
      for (let i = 0; i < noise.out.length; i += 4) {
        for (let c = 0; c < 3; c++) few &&= levels.some((l) => Math.abs(l - noise.out[i + c]) <= 1);
        opaque &&= noise.out[i + 3] === 255;
      }
      check(square && few && opaque, "píxel: cuadrados de 4 × 4 sin suavizar, opacos y con 16 niveles por canal");
      const flat = await run("flat", PW, PH, 0.25, "pixel");
      const mean = [0, 1, 2].map((c) => {
        let n = 0;
        for (let i = c; i < flat.out.length; i += 4) n += flat.out[i];
        return n / (flat.out.length / 4);
      });
      check(Math.abs(mean[0] - 77) <= 3 && Math.abs(mean[1] - 153) <= 3 && Math.abs(mean[2] - 230) <= 3, `píxel: un color plano, tramado, con su misma media (${mean.map((m) => m.toFixed(0)).join(", ")} para 77, 153, 230)`);
    }
    const tiny = await run("flat", 3, 5, 0.34, "fsr");
    const same = await run("flat", 100, 100, 1, "fsr");
    check(tiny.began && tiny.err === 0 && tiny.out[0] === 77 && !same.began, `un canvas de 3 × 5 al 34 % (esquina de ${tiny.size.join(" × ")}) y, a escala 1, nada`);
  }
  if (errors.length) check(false, `errores de la página: ${[...new Set(errors)].slice(0, 3).join(" | ").slice(0, 300)}`);
  await browser.close();
}
console.log(fails ? `\n${fails} fallo(s)` : "\nFSR: todo bien");
process.exit(fails ? 1 : 0);
