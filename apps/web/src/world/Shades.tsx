/**
 * La sombra de cada persona en el suelo: sin ella la gente parece flotar.
 *
 *  - Al sol, en los equipos sin el mapa cercano (lit.ts: móviles y gafas), una silueta (piernas, tronco y cabeza)
 *    tendida hacia donde no da el sol, más borrosa cuanto más lejos de los pies. Si la persona está a la
 *    sombra de un edificio, no: lo dice el mapa quieto, siempre en el mismo punto (su pecho). Se lee al
 *    pintar y **no en los vértices**: Direct3D no compara alturas ahí y Chrome, en Windows, perdía la gráfica
 *    entera (el mundo en blanco).
 *  - Siempre, también de noche, la mancha que deja el cuerpo justo debajo.
 *
 * Una sola malla instanciada (dos triángulos por persona) para quien juega, los demás y la gente de la
 * ciudad: los `MAX` más cercanos. Nada nuevo por imagen.
 */
import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { SUN } from "./city-air";
import { crowd, groundHeight, others } from "./collision";
import { lit, offMirror } from "./lit";
import { self } from "./self";

const MAX = 24;
/** Más lejos, no se nota (m). */
const FAR = 45;

const VS = /* glsl */ `
  attribute vec4 aAt;
  uniform vec4 xSunAt[2];
  uniform vec4 xSunK;
  uniform vec4 uDay;
  varying vec2 vP;
  varying vec3 vChest;
  varying float vUp;
  varying float vFar;
  void main() {
    // x, a los lados; z, a lo largo de la sombra (0 en los pies).
    vP = vec2(position.x * 0.62, position.z * 1.25 + 0.75);
    vec2 along = uDay.xy, side = vec2(along.y, -along.x);
    vec3 w = vec3(aAt.x, aAt.y + 0.02, aAt.z);
    w.xz += side * vP.x + along * vP.y;
    vUp = aAt.w;
    // ¿Le da el sol? A la altura del pecho y algo hacia él, para no medir su propia ropa: su sitio en el mapa.
    vec3 c = vec3(aAt.x, aAt.y + 1.1, aAt.z);
    vec2 uv = (c.xz - c.y * xSunK.xy - xSunAt[0].xy) * xSunAt[0].z;
    vChest = vec3(uv.x, 1.0 - uv.y, 1.0 - (c.y + 0.2 - xSunK.z) * xSunK.w);
    vec4 mv = viewMatrix * vec4(w, 1.0);
    vFar = 1.0 - smoothstep(${(FAR * 0.6).toFixed(1)}, ${FAR.toFixed(1)}, -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;

const FS = /* glsl */ `
  uniform highp sampler2DShadow xSunMap[2];
  uniform vec4 xSunAt[2];
  uniform vec4 uDay;
  varying vec2 vP;
  varying vec3 vChest;
  varying float vUp;
  varying float vFar;
  // Distancia a un segmento a lo largo de la sombra (de a a b), con su grosor.
  float limb(vec2 p, float x, float a, float b, float r) { return length(vec2(p.x - x, p.y - clamp(p.y, a, b))) - r; }
  void main() {
    // La mancha de debajo: más floja cuanto más alto está el cuerpo.
    float low = exp(-dot(vP / vec2(0.27, 0.24), vP / vec2(0.27, 0.24)) * 1.3) * uDay.w / (1.0 + vUp * 4.0);
    float a = low;
    float sun = uDay.z * xSunAt[0].w;
    if (sun > 0.0) {
      vec3 at = vChest;
      if (at.x > 0.0 && at.x < 1.0 && at.y > 0.0 && at.y < 1.0) sun *= texture(xSunMap[0], at);
      vec2 p = vec2(abs(vP.x), vP.y);
      float k = ${(Math.hypot(SUN.x, SUN.z) / SUN.y).toFixed(4)};
      float d = min(limb(p, 0.085, 0.02, 0.8 * k, 0.065), limb(p, 0.07, 0.86 * k, 1.34 * k, 0.12));
      d = min(d, limb(p, 0.23, 0.82 * k, 1.36 * k, 0.05));
      d = min(d, length(vec2(p.x, p.y - 1.6 * k)) - 0.115);
      float soft = 0.025 + 0.05 * max(vP.y, 0.0);
      // En el aire, la silueta se separa de los pies: se borra.
      a = max(a, (1.0 - smoothstep(-soft, soft, d)) * 0.5 * sun / (1.0 + vUp * vUp * 6.0));
    }
    a *= vFar;
    if (a < 0.004) discard;
    gl_FragColor = vec4(0.012, 0.014, 0.028, a);
    #include <colorspace_fragment>
  }
`;

const _at = { x: 0, y: 0, z: 0 };

/** `flat`: sin el mapa cercano, la silueta al sol la pone esto. */
export function Shades({ day, flat }: { day: boolean; flat: boolean }) {
  const { mesh, at, mat } = useMemo(() => {
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    geo.index = quad.index;
    geo.setAttribute("position", quad.getAttribute("position"));
    const at = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    at.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aAt", at);
    geo.instanceCount = 0;
    const flatAt = Math.hypot(SUN.x, SUN.z);
    const mat = new THREE.ShaderMaterial({
      uniforms: { xSunMap: lit.xSunMap, xSunAt: lit.xSunAt, xSunK: lit.xSunK, uDay: { value: new THREE.Vector4(-SUN.x / flatAt, -SUN.z / flatAt, 0, 0.4) } },
      vertexShader: VS,
      fragmentShader: FS,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    return { mesh, at, mat };
  }, []);
  useEffect(() => offMirror(mesh), [mesh]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mat.dispose();
    },
    [mesh, mat],
  );
  useEffect(() => {
    const u = mat.uniforms.uDay!.value as THREE.Vector4;
    u.z = day && flat ? 1 : 0;
    u.w = day ? 0.34 : 0.42;
  }, [day, flat, mat]);

  useFrame(({ camera }) => {
    const a = at.array as Float32Array;
    let n = 0;
    const put = (x: number, y: number, z: number, up: number) => {
      const dx = x - camera.position.x, dz = z - camera.position.z;
      if (n >= MAX || dx * dx + dz * dz > FAR * FAR) return;
      a[n * 4] = x;
      a[n * 4 + 1] = y;
      a[n * 4 + 2] = z;
      a[n * 4 + 3] = up;
      n++;
    };
    if (!self.driving) {
      const floor = groundHeight(self.x, self.z, 0.12, self.y + 0.3);
      put(self.x, floor, self.z, Math.max(0, self.y - floor));
    }
    for (let i = 0; i < others.count; i++) put(others.pos[i * 3]!, others.pos[i * 3 + 1]!, others.pos[i * 3 + 2]!, 0);
    for (let k = 0; k < crowd.count; k++) {
      crowd.at(k, _at);
      put(_at.x, _at.y, _at.z, 0);
    }
    (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = n;
    mesh.visible = n > 0;
    at.needsUpdate = true;
  });
  return <primitive object={mesh} />;
}
