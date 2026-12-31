/**
 * El suelo que refleja (lo que hace con ello cada material, en lit.ts): la escena vista del revés, desde
 * debajo del suelo, se dibuja en una imagen y el suelo la enseña: limpia en los charcos, borrosa y
 * estirada en el asfalto mojado, y apenas en el seco.
 *
 * Es dibujar el lugar otra vez, así que:
 *  - solo cuando se nota: donde llueve (Weather.tsx dice cuánto de mojado está) y, de noche, en las calles
 *    con neones; nunca desde muy arriba;
 *  - a menos resolución (`Features.mirror`) y sin lo que no se vería (`notMirrored`);
 *  - solo lo grande y lo que brilla (`leave`): los edificios, los neones, la ciudad del fondo, el cielo y uno
 *    mismo; en los niveles altos (`Features.mirrorAll`), también lo mediano y la gente. Nunca los textos ni lo
 *    menudo. En una calle son unas decenas de dibujos, no cientos (con todo, en un PC de verdad, un tercio de
 *    lo que cuesta la imagen). Las luces, siempre todas: con una menos, cada shader sería otro;
 *  - y si el equipo no llega, es lo primero que se quita (`graphics.mirrorOff`: World.tsx → FpsGuard), sin
 *    recompilar nada.
 * Sin imagen (el nivel ligero, las gafas, o quitado), los charcos siguen: reflejan el tono del cielo.
 *
 * Con post-proceso la imagen es un búfer lineal, como el de la escena. Sin él se dibuja en una esquina del
 * propio canvas y se copia, igual que el reescalado (fsr.ts) y por lo mismo: pintar en otro búfer es otra
 * variante de cada shader, y habría que compilarlos todos dos veces.
 */
import { useEffect, useMemo } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import lives from "../../../realtime/src/district-interiors.json";
import districts from "../../../realtime/src/districts.json";
import { usePlace, world } from "../net/world-store";
import { filmOf, gradeOn } from "./film";
import { viewportUnits } from "./fsr";
import { isText } from "./far-texts";
import { graphics, type Ambience, type Features } from "./graphics";
import { DRY_MAX, lit, litOn, notMirrored, setFloor, sunChanges } from "./lit";
import { addPass } from "./passes";
import { rainLevel, rainy, wetness } from "./Weather";

const IDS = new Map((districts.districts as { id: string; chunk: string }[]).map((d) => [d.chunk, d.id]));
const ROOMS = (lives as unknown as { districts: Record<string, { rooms: { rect: number[] }[] }> }).districts;

/** Lo que mide lo más pequeño que sale (el radio de su esfera, m; el segundo, en los niveles altos), y cada cuánto se repasa la escena (ms). */
const BIG = 1.6;
const MEDIUM = 0.95;
const LOOK_AGAIN_MS = 2000;
/** El cielo que refleja un charco sin imagen, de día y de noche (luz de la escena, antes del mapeo de tonos). */
const SKY_TONE = { day: [0.42, 0.5, 0.6], night: [0.03, 0.035, 0.07] } as const;

const _plane = new THREE.Plane();
const _clip = new THREE.Vector4();
const _q = new THREE.Vector4();
const _at = new THREE.Vector3();
const _to = new THREE.Vector3();
const _up = new THREE.Vector3();
const _rot = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** La cámara reflejada en el suelo (a la altura `y`), y cómo va de un punto del mundo a su imagen (`toImage`). */
export function mirrorCamera(camera: THREE.Camera, y: number, out: THREE.PerspectiveCamera, toImage: Float32Array) {
  _at.setFromMatrixPosition(camera.matrixWorld);
  _rot.extractRotation(camera.matrixWorld);
  _to.set(0, 0, -1).applyMatrix4(_rot);
  _up.set(0, 1, 0).applyMatrix4(_rot);
  out.position.set(_at.x, 2 * y - _at.y, _at.z);
  _to.y = -_to.y;
  out.up.set(-_up.x, _up.y, -_up.z);
  out.lookAt(_to.add(out.position));
  out.far = (camera as THREE.PerspectiveCamera).far;
  out.updateMatrixWorld();
  out.projectionMatrix.copy(camera.projectionMatrix);
  _m.copy(BIAS).multiply(out.projectionMatrix).multiply(out.matrixWorldInverse).toArray(toImage);
  // Lo que queda por debajo del suelo no se dibuja: el plano de cerca de la cámara es el suelo (Lengyel).
  _plane.setFromNormalAndCoplanarPoint(UP, _at.set(0, y, 0)).applyMatrix4(out.matrixWorldInverse);
  _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
  const e = out.projectionMatrix.elements;
  _q.x = (Math.sign(_clip.x) + e[8]!) / e[0]!;
  _q.y = (Math.sign(_clip.y) + e[9]!) / e[5]!;
  _q.z = -1;
  _q.w = (1 + e[10]!) / e[14]!;
  _clip.multiplyScalar(2 / _clip.dot(_q));
  e[2] = _clip.x;
  e[6] = _clip.y;
  e[10] = _clip.z + 1;
  e[14] = _clip.w;
}

const _scale = new THREE.Vector3();
/**
 * Apunta en `out` lo que no sale en el reflejo: lo más pequeño que `big` (el radio de su esfera), los textos, las
 * líneas y, sin `people`, la gente. Lo que diga `userData.mirror` (uno mismo) sale entero. Es una lista de lo que
 * se quita, y no de lo que sale, por las luces: una que llegue entre un repaso y otro está también en el reflejo.
 */
function leave(o: THREE.Object3D, whole: boolean, big: number, people: boolean, out: THREE.Object3D[]) {
  const mine = whole || o.userData.mirror === true;
  const m = o as THREE.Mesh & THREE.InstancedMesh & THREE.SkinnedMesh & THREE.Line & THREE.Points & THREE.Sprite;
  if (m.isMesh || m.isLine || m.isPoints || m.isSprite) {
    let shown = mine;
    if (!m.isMesh || isText(o)) shown = false;
    else if (!mine && m.isSkinnedMesh) shown = people;
    else if (!mine) {
      const g = m.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      shown = m.frustumCulled === false || m.isInstancedMesh || (g.boundingSphere?.radius ?? 0) * _scale.setFromMatrixScale(o.matrixWorld).x > big;
    }
    if (!shown) out.push(o);
  }
  for (const c of o.children) leave(c, mine, big, people, out);
}

/** `theme`: de qué lugar es el acabado (film.ts). */
export function Mirror({ ambience, features, theme }: { ambience: Ambience; features: Features; theme: string | undefined }) {
  const place = usePlace();
  const gl = useThree((s) => s.gl);
  const id = IDS.get(place) ?? "";
  const { mirror: scale, mirrorAll: all, post } = features;
  const night = ambience === "night";
  const wets = rainy(place);
  const gloss = night ? filmOf(theme).gloss : 0;
  const on = gloss > 0 || wets;

  // La imagen: un búfer lineal (con post-proceso) o una copia de una esquina del canvas (sin él).
  const rt = useMemo(
    () =>
      on && scale > 0 && post
        ? new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter })
        : null,
    [on, scale, post],
  );
  useEffect(() => () => rt?.dispose(), [rt]);

  // Las salas: bajo techo no hay charcos.
  useEffect(() => {
    const dry = lit.xDry.value;
    dry.fill(0);
    (ROOMS[id]?.rooms ?? []).slice(0, DRY_MAX).forEach((r, i) => dry.set(r.rect, i * 4));
  }, [id]);

  useEffect(() => {
    if (!on) return;
    const cam = new THREE.PerspectiveCamera();
    const size = new THREE.Vector2(), css = new THREE.Vector2();
    const seen: THREE.Object3D[] = [];
    // Lo que no sale (`leave`), y en qué capas estaba cada cosa: mientras se dibuja el reflejo, en ninguna.
    const out: THREE.Object3D[] = [], masks: number[] = [];
    let copy: THREE.FramebufferTexture | null = null;
    let chosen = -1, version = -1, at = -1e9;
    let odd = false, have = false;
    /** Sin reflejo ahora mismo: al volver, se repasa la escena (y no se guarda lo que ya no esté en ella). */
    const rest = () => {
      have = false;
      out.length = 0;
      at = -1e9;
    };
    const off = addPass((gl, scene, camera) => {
      const y = lit.xFloor.value[1]!;
      const wet = wets ? wetness(Date.now(), ambience) : 0;
      const high = _at.setFromMatrixPosition(camera.matrixWorld).y - y;
      // Desde muy arriba (La Trastorre) o por debajo del suelo no se ve.
      if ((wet <= 0 && gloss <= 0) || high < 0.05 || high > lit.xFloor.value[3]!) {
        setFloor(null, 0, SKY_TONE[ambience]);
        rest();
        return;
      }
      const w = lit.xWet.value;
      w[0] = wet;
      w[1] = wets ? rainLevel(Date.now(), ambience) : 0;
      w[2] = (performance.now() / 1000) % 3600;
      w[3] = gloss;
      if (scale <= 0 || graphics.mirrorOff || gl.xr.isPresenting) {
        // Sin imagen: solo los charcos, con el tono del cielo.
        setFloor(null, wet > 0 ? 1 : 0, SKY_TONE[ambience]);
        rest();
        return;
      }
      // En los equipos justos, una de cada dos imágenes: la otra lee la de antes desde donde se hizo, y no
      // se nota (el suelo sabe a qué sitio de esa imagen le toca).
      odd = !odd;
      if (!all && odd && have) return;
      const now = performance.now();
      if (now - at > LOOK_AGAIN_MS || (chosen !== sunChanges() && now - at > 250) || version !== world.getEntitiesVersion()) {
        at = now;
        chosen = sunChanges();
        version = world.getEntitiesVersion();
        out.length = 0;
        leave(scene, false, all ? MEDIUM : BIG, all, out);
      }
      gl.getDrawingBufferSize(size);
      const W = Math.max(16, Math.round(size.x * scale)), H = Math.max(16, Math.round(size.y * scale));
      mirrorCamera(camera, y, cam, lit.xFloorAt.value);
      const prev = gl.getRenderTarget(), face = gl.getActiveCubeFace(), mip = gl.getActiveMipmapLevel();
      const autoClear = gl.autoClear;
      gl.autoClear = true;
      seen.length = 0;
      for (const o of notMirrored) {
        if (!o.visible) continue;
        o.visible = false;
        seen.push(o);
      }
      for (let i = 0; i < out.length; i++) {
        const l = out[i]!.layers;
        masks[i] = l.mask;
        l.mask = 0;
      }
      // Con las sombras del sol, pero sin suelo que refleje (sería dibujar en lo que se está leyendo) y sin
      // el color del lugar (se le pasa al final a la imagen entera).
      setFloor(null, 0, SKY_TONE[ambience]);
      litOn(true);
      gradeOn(false);
      try {
        if (rt) {
          if (rt.width !== W || rt.height !== H) rt.setSize(W, H);
          gl.setRenderTarget(rt);
          gl.render(scene, cam);
        } else {
          const dpr = gl.getPixelRatio();
          gl.setRenderTarget(null);
          gl.setViewport(0, 0, viewportUnits(W, dpr), viewportUnits(H, dpr));
          gl.render(scene, cam);
          const next = grab(gl, copy, W, H);
          if (!next) graphics.mirrorOff = true;
          else copy = next;
        }
      } finally {
        litOn(false);
        for (const o of seen) o.visible = true;
        for (let i = 0; i < out.length; i++) out[i]!.layers.mask = masks[i]!;
        gl.autoClear = autoClear;
        gl.setRenderTarget(prev, face, mip);
        if (!rt) {
          gl.getSize(css);
          gl.setViewport(0, 0, css.x, css.y);
        }
      }
      if (graphics.mirrorOff) return;
      setFloor(rt ? rt.texture : copy, 1, SKY_TONE[ambience], !rt);
      have = true;
    });
    return () => {
      off();
      setFloor(null, 0, SKY_TONE[ambience]);
      copy?.dispose();
    };
  }, [rt, gl, scale, all, ambience, wets, gloss, on]);

  return null;
}

/** ¿Deja este equipo copiar el lienzo a una textura con sus niveles? Se comprueba la primera vez de cada tamaño. */
const checked = new WeakSet<THREE.Texture>();

/**
 * La esquina del canvas (de `w` × `h` px), a una textura con sus niveles de detalle (el suelo rugoso lee los de
 * menos). Si el equipo no deja, null (como el reescalado: fsr.ts).
 */
function grab(gl: THREE.WebGLRenderer, t: THREE.FramebufferTexture | null, w: number, h: number): THREE.FramebufferTexture | null {
  if (!t || t.image.width !== w || t.image.height !== h) {
    t?.dispose();
    t = new THREE.FramebufferTexture(w, h);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
  }
  const ctx = gl.getContext() as WebGL2RenderingContext;
  const first = !checked.has(t);
  if (first) ctx.getError();
  gl.copyFramebufferToTexture(t);
  const handle = (gl.properties.get(t) as { __webglTexture?: WebGLTexture }).__webglTexture;
  if (handle) {
    gl.state.activeTexture(ctx.TEXTURE0);
    gl.state.bindTexture(ctx.TEXTURE_2D, handle);
    ctx.generateMipmap(ctx.TEXTURE_2D);
    gl.state.unbindTexture();
  }
  if (first) {
    checked.add(t);
    const err = ctx.getError();
    if (err !== ctx.NO_ERROR) {
      console.warn(`[xenxo] gráficos: este equipo no deja copiar el lienzo (error ${err}); sin reflejos en el suelo`);
      t.dispose();
      return null;
    }
  }
  return t;
}
