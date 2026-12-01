/**
 * El daño del coche, a la vista (damage.ts): la chapa se hunde en cada zona con su arruga, las lunas
 * se agrietan y los faros y pilotos rotos se apagan. Todo en el shader de los materiales del coche
 * (un parche con onBeforeCompile), sin tocar la geometría: abollarse no cuesta nada a la CPU y un
 * coche sin daño apenas paga una comparación por vértice.
 *
 * Cada coche tiene sus materiales (`CarLook` lleva lo que cambia con su daño, compartido por todos
 * ellos) y cada malla, su paso a ejes del coche (`uToCar`: el modelo va cuantizado y con su escala en
 * el nodo; las puertas, además, giran en su bisagra). El shader es el mismo desde que el coche entra
 * en la escena (world/warm.ts: lo que va dentro de un shader no cambia después de compilarlo); lo que
 * cambia con el daño son solo uniformes.
 */
import * as THREE from "three";
import { BROKE, DENT_MAX, ZONE_COUNT, ZONES, type Damage } from "./damage";

/** Lo de un coche que cambia con su daño (lo comparten todos sus materiales). */
export interface CarLook {
  dent: { value: Float32Array };
  dented: { value: number };
  broken: { value: number };
  /** El `rev` del daño que ya se ha puesto. */
  rev: number;
}

export function createCarLook(): CarLook {
  return { dent: { value: new Float32Array(ZONE_COUNT) }, dented: { value: 0 }, broken: { value: 0 }, rev: -1 };
}

/** Pone el daño `d` en `look` (solo si ha cambiado). */
export function lookFrom(look: CarLook, d: Damage | null) {
  const rev = d ? d.rev : -2;
  if (look.rev === rev) return;
  look.rev = rev;
  let any = 0;
  for (let i = 0; i < ZONE_COUNT; i++) {
    const v = d ? (d.dent[i]! / DENT_MAX) * ZONES[i]!.depth : 0;
    look.dent.value[i] = v;
    if (v > 0) any = 1;
  }
  look.dented.value = any;
  look.broken.value = d ? d.broken : 0;
}

/** Qué es cada material: lunas, luces o lo demás (chapa, interior…). */
type Role = "body" | "glass" | "lamp";
const roleOf = (name: string): Role => (/^Glass/i.test(name) ? "glass" : /light/i.test(name) ? "lamp" : "body");

const f = (v: number) => v.toFixed(4);
const ZONE_GLSL = `const vec4 XZ[${ZONE_COUNT}] = vec4[${ZONE_COUNT}](${ZONES.map((z) => `vec4(${f(z.x)}, ${f(z.y)}, ${f(z.z)}, ${f(z.r)})`).join(", ")});
const vec3 XD[${ZONE_COUNT}] = vec3[${ZONE_COUNT}](${ZONES.map((z) => `vec3(${f(z.dx)}, ${f(z.dy)}, ${f(z.dz)})`).join(", ")});`;

const VERTEX_HEAD = /* glsl */ `
uniform float uDent[${ZONE_COUNT}];
uniform float uDented;
uniform mat4 uToCar;
uniform mat3 uFromCar;
#ifdef XENXO_CARP
varying vec3 vCarP;
varying vec3 vCarN;
#endif
${ZONE_GLSL}
vec3 xenxoD = vec3(0.0);
// La abolladura en un punto: hacia dentro de cada zona, con caída suave y pliegues en anillo
// alrededor del golpe (más marcados en el centro: la chapa se arruga, no se hincha en bultos); la
// normal se tuerce con ella (así se ve con la luz). xenxoD queda en ejes de la malla.
void xenxoDent(vec3 pos, inout vec3 nrm) {
  xenxoD = vec3(0.0);
  if (uDented < 0.5) return;
  vec3 p = (uToCar * vec4(pos, 1.0)).xyz;
  vec3 n = normalize(mat3(uToCar) * nrm);
  vec3 d = vec3(0.0);
  vec3 g = vec3(0.0);
  const vec3 k1 = vec3(5.3, 3.1, 4.7);
  const float FOLD = 17.0;
  for (int i = 0; i < ${ZONE_COUNT}; i++) {
    float depth = uDent[i];
    if (depth <= 0.0) continue;
    vec4 z = XZ[i];
    vec3 v = p - z.xyz;
    float rr = z.w * z.w;
    float q = dot(v, v) / rr;
    if (q >= 1.0) continue;
    float fall = (1.0 - q) * (1.0 - q);
    float dist = sqrt(q * rr) + 1e-4;
    float wob = dot(p, k1) + float(i) * 1.3;
    float ph = dist * FOLD + 0.7 * sin(wob);
    float ring = sin(ph);
    // m = depth * fall * (0.8 + 0.28 * ring * fall)
    float m = depth * fall * (0.8 + 0.28 * ring * fall);
    vec3 dir = XD[i];
    d += dir * m;
    vec3 gf = -4.0 * (1.0 - q) * v / rr;
    vec3 gr = cos(ph) * (FOLD * v / dist + 0.7 * cos(wob) * k1);
    g += dot(dir, n) * depth * ((0.8 + 0.56 * ring * fall) * gf + 0.28 * fall * fall * gr);
  }
  nrm = normalize(uFromCar * normalize(n - g));
  xenxoD = uFromCar * d;
}
`;

const FRAGMENT_HEAD = /* glsl */ `
uniform float uBroken;
varying vec3 vCarP;
varying vec3 vCarN;
bool xenxoBit(int b) { return (int(uBroken + 0.5) & b) != 0; }
float xenxoH(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
vec2 xenxoH2(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
// Lo que tapa de un píxel (que mide px, en m) una línea de w m a dist m: las grietas son más finas
// que un píxel visto de lejos, y así se apagan en vez de parpadear.
float xenxoLine(float dist, float w, float px) {
  float hi = min(dist + 0.5 * px, 0.5 * w);
  float lo = max(dist - 0.5 * px, -0.5 * w);
  return clamp((hi - lo) / px, 0.0, 1.0);
}
const float XTAU = 6.2831853;
const float XN = 11.0;
// El ángulo del radio s a r m del golpe (serpentea) y hasta dónde llega.
float xenxoRay(float s, float r, float seed) {
  float sm = mod(s, XN);
  return (s + 0.5 + 0.7 * (xenxoH(sm + seed) - 0.5)) * (XTAU / XN) + 0.07 * sin(r * 21.0 + sm * 3.1) + 0.025 * sin(r * 57.0 + sm);
}
float xenxoReach(float s, float R, float seed) { return R * (0.35 + 0.65 * xenxoH(mod(s, XN) * 7.31 + seed)); }
float xenxoSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
// Una luna laminada rota: la telaraña alrededor del golpe c (en el plano de q, en m). Radios finos que
// serpentean (los más largos llegan a R), anillos hechos de cuerdas entre un radio y el siguiente,
// que no siempre están, y el punto blanco donde dio.
float xenxoWeb(vec2 q, vec2 c, float R, float seed, float px) {
  vec2 d = q - c;
  float r = length(d);
  if (r > R) return 0.0;
  float a = atan(d.y, d.x) + 3.14159265;
  float i0 = floor(a / (XTAU / XN));
  float k = 0.0;
  float side = 0.0;
  for (int j = -1; j <= 1; j++) {
    float s = i0 + float(j);
    float da = a - xenxoRay(s, r, seed);
    da -= XTAU * floor(da / XTAU + 0.5);
    if (j == 0) side = da;
    float len = xenxoReach(s, R, seed);
    float w = mix(0.0042, 0.0016, clamp(r / len, 0.0, 1.0));
    k = max(k, xenxoLine(abs(da) * r, w, px) * smoothstep(len, len * 0.7, r));
  }
  float s1 = side < 0.0 ? i0 - 1.0 : i0;
  float s2 = s1 + 1.0;
  float l1 = xenxoReach(s1, R, seed);
  float l2 = xenxoReach(s2, R, seed);
  for (int j = 0; j < 4; j++) {
    float fj = float(j);
    if (xenxoH(mod(s1, XN) * 3.7 + fj * 1.9 + seed) < 0.18 + 0.12 * fj) continue;
    float base = R * (0.08 + 0.065 * fj + 0.0125 * fj * fj);
    float p1 = base * (0.85 + 0.3 * xenxoH(mod(s1, XN) * 5.3 + fj + seed));
    float p2 = base * (0.85 + 0.3 * xenxoH(mod(s2, XN) * 5.3 + fj + seed));
    if (p1 > l1 * 0.92 || p2 > l2 * 0.92) continue;
    float t1 = xenxoRay(s1, p1, seed) - 3.14159265;
    float t2 = xenxoRay(s2, p2, seed) - 3.14159265;
    k = max(k, xenxoLine(xenxoSeg(d, vec2(cos(t1), sin(t1)) * p1, vec2(cos(t2), sin(t2)) * p2), mix(0.0032, 0.0018, fj / 3.0), px));
  }
  k = max(k, smoothstep(0.032, 0.012, r) * 0.92);
  return max(k, 0.13 * smoothstep(R * 0.3, 0.0, r));
}
// Una luna templada rota (los costados): cuarteada entera en trocitos (celdas de Voronoi) de cell m.
float xenxoCraze(vec2 q, float cell, float px) {
  vec2 g = q / cell;
  vec2 i = floor(g), f = fract(g);
  float f1 = 8.0, f2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      float dd = length(o + 0.075 + 0.85 * xenxoH2(i + o) - f);
      if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) { f2 = dd; }
    }
  }
  return xenxoLine(0.5 * (f2 - f1) * cell, 0.0015, px);
}
`;

// Las lunas: la de delante y la de detrás casi tumbadas (el plano del suelo, xz) y las de los costados
// de pie (zy), que se distinguen por su normal (las de las puertas van en su propio modelo).
const GLASS_GLSL = /* glsl */ `
{
  float px = length(fwidth(vCarP)) * 0.7 + 1e-5;
  vec3 cn = normalize(vCarN);
  float crack = 0.0;
  if (abs(cn.x) > 0.55) {
    if (xenxoBit(vCarP.x > 0.0 ? ${BROKE.left} : ${BROKE.right})) {
      vec2 q = vCarP.zy;
      float hit = smoothstep(0.8, 0.0, length(q - vec2(0.1, 0.98)));
      crack = max(xenxoCraze(q, 0.032, px) * mix(0.5, 0.95, hit), 0.1 + 0.12 * hit);
    }
  } else if (vCarP.z > -0.1) {
    if (xenxoBit(${BROKE.front})) crack = xenxoWeb(vCarP.xz, vec2(0.16, 1.12), 0.62, 3.0, px);
  } else if (xenxoBit(${BROKE.rear})) crack = xenxoWeb(vCarP.xz, vec2(-0.12, -1.02), 0.55, 9.0, px);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.94), crack);
  diffuseColor.a = max(diffuseColor.a, crack * 0.9);
}
`;

// Faros (delante) y pilotos (detrás): apagados, más oscuros y con su telaraña.
const LAMP_GLSL = /* glsl */ `
{
  float px = length(fwidth(vCarP)) * 0.7 + 1e-5;
  bool front = vCarP.z > 0.5;
  bool left = vCarP.x > 0.0;
  if (xenxoBit(front ? (left ? ${BROKE.headL} : ${BROKE.headR}) : (left ? ${BROKE.tailL} : ${BROKE.tailR}))) {
    vec2 c = front ? vec2(left ? 0.6 : -0.6, 0.655) : vec2(left ? 0.45 : -0.45, 0.96);
    float crack = xenxoWeb(vCarP.xy, c, 0.3, front ? 21.0 : 33.0, px);
    totalEmissiveRadiance *= 0.03;
    diffuseColor.rgb = mix(diffuseColor.rgb * 0.3, vec3(0.75), crack * 0.8);
  }
}
`;

/**
 * El material `m` de una malla del coche, con el daño: una copia para este coche, con el paso de
 * esa malla a ejes del coche (`toCar`, que se puede cambiar después: `setToCar`).
 */
export function dentedMaterial(m: THREE.Material, look: CarLook, toCar: THREE.Matrix4): THREE.Material {
  const out = m.clone();
  const role = roleOf(m.name);
  const toCarU = { value: toCar.clone() };
  const fromCarU = { value: new THREE.Matrix3() };
  fromCarU.value.setFromMatrix4(toCar).invert();
  out.userData.xenxoToCar = toCarU;
  out.userData.xenxoFromCar = fromCarU;
  out.onBeforeCompile = (shader) => {
    shader.uniforms.uDent = look.dent;
    shader.uniforms.uDented = look.dented;
    shader.uniforms.uToCar = toCarU;
    shader.uniforms.uFromCar = fromCarU;
    const carp = role !== "body";
    let vs = shader.vertexShader.replace("#include <common>", `#include <common>\n${carp ? "#define XENXO_CARP\n" : ""}${VERTEX_HEAD}`);
    vs = vs.replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nxenxoDent(position, objectNormal);");
    vs = vs.replace("#include <begin_vertex>", `#include <begin_vertex>\ntransformed += xenxoD;\n${carp ? "vCarP = (uToCar * vec4(position, 1.0)).xyz;\nvCarN = mat3(uToCar) * objectNormal;" : ""}`);
    shader.vertexShader = vs;
    if (carp) {
      shader.uniforms.uBroken = look.broken;
      let fs = shader.fragmentShader.replace("#include <common>", `#include <common>\n${FRAGMENT_HEAD}`);
      fs = fs.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${role === "glass" ? GLASS_GLSL : LAMP_GLSL}`);
      shader.fragmentShader = fs;
    }
  };
  // Un programa por papel (y por lo demás que ya distinga Three.js): las copias de todos los coches lo comparten.
  out.customProgramCacheKey = () => `xenxo-car-${role}`;
  return out;
}

/** Cambia el paso a ejes del coche de un material de `dentedMaterial` (las puertas, al abrirse). */
export function setToCar(m: THREE.Material, toCar: THREE.Matrix4) {
  const t = m.userData.xenxoToCar as { value: THREE.Matrix4 } | undefined;
  const fr = m.userData.xenxoFromCar as { value: THREE.Matrix3 } | undefined;
  if (!t || !fr) return;
  t.value.copy(toCar);
  fr.value.setFromMatrix4(toCar).invert();
}
