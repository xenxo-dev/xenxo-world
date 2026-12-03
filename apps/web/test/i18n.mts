/**
 * Los textos de la interfaz (src/i18n.ts): el castellano y el inglés, completos y con las mismas
 * claves; el portugués (de Brasil), sin claves de más y con los mismos huecos ({name}…) que el
 * castellano. Lo que le falta al portugués sale en inglés: aquí solo se cuenta, no falla.
 *
 * Lee el archivo como texto (i18n.ts mira el navegador al cargarse).
 */
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/i18n.ts", import.meta.url), "utf8");

function dict(start: string, end: string): Map<string, string> {
  const a = src.indexOf(start);
  if (a < 0) throw new Error(`no encuentro «${start}» en i18n.ts`);
  const body = src.slice(src.indexOf("{", a) + 1, src.indexOf(end, a));
  const out = new Map<string, string>();
  const re = /^\s*("(?:[^"\\]|\\.)*"):\s*("(?:[^"\\]|\\.)*"),?\s*$/gm;
  for (let m = re.exec(body); m; m = re.exec(body)) out.set(JSON.parse(m[1]!) as string, JSON.parse(m[2]!) as string);
  return out;
}

const es = dict("const es = {", "} as const;");
const en = dict("const en: Record<Key, string> = {", "\n};");
const pt = dict("const pt: Partial<Record<Key, string>> = {", "\n};");

let failed = 0;
function check(ok: boolean, why: string) {
  if (ok) return;
  failed++;
  console.log(`✗ ${why}`);
}

const holes = (s: string) => [...s.matchAll(/\{[a-zA-Z_]+\}/g)].map((m) => m[0]).sort().join(" ");

check(es.size > 1000, `el castellano tiene ${es.size} textos: ¿se ha leído bien?`);
for (const k of es.keys()) check(en.has(k), `al inglés le falta «${k}»`);
for (const k of en.keys()) check(es.has(k), `«${k}» está en inglés y no en castellano`);
for (const [k, v] of en) if (es.has(k)) check(holes(v) === holes(es.get(k)!), `«${k}»: el inglés no tiene los mismos huecos (${holes(v)} / ${holes(es.get(k)!)})`);
for (const [k, v] of pt) {
  check(es.has(k), `«${k}» está en portugués y no en castellano`);
  if (es.has(k)) check(holes(v) === holes(es.get(k)!), `«${k}»: el portugués no tiene los mismos huecos (${holes(v)} / ${holes(es.get(k)!)})`);
  check(v.trim().length > 0, `«${k}»: el portugués está vacío`);
}

const missing = [...es.keys()].filter((k) => !pt.has(k));
if (missing.length) {
  console.log(`Al portugués le faltan ${missing.length} textos (salen en inglés):`);
  for (const k of missing.slice(0, 40)) console.log(`  ${k}: ${es.get(k)}`);
  if (missing.length > 40) console.log(`  … y ${missing.length - 40} más`);
}

if (failed) {
  console.log(`\n${failed} problema(s).`);
  process.exit(1);
}
console.log(`Todo bien: ${es.size} textos en castellano e inglés, ${pt.size} en portugués.`);
