/**
 * Post-proceso para equipos con gráfica de sobra: resplandor de neones (bloom),
 * oclusión ambiental (N8AO), tono ACES y antialias SMAA.
 * Este módulo se descarga aparte: Quest, móviles y PCs modestos nunca lo cargan.
 * En VR no se monta (los efectos de pantalla completa no son compatibles con WebXR).
 */
import { useEffect, useMemo, useRef, type ReactElement, type RefObject } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, N8AO, SMAA, ToneMapping } from "@react-three/postprocessing";
import { ToneMappingMode, type EffectComposer as Composer, type Pass } from "postprocessing";
import { holdUpscaler, upscalerFor } from "./fsr";
import { graphics, type Ambience, type Features } from "./graphics";
import { drawn, myTurn } from "./pace";
import { drawWorld } from "./passes";

/**
 * `enabled`: dibuja (mientras se prepara un lugar recién llegado no se dibuja nada: World.tsx).
 * `fixed`: el modo cine, a tamaño de vídeo: sin reescalar.
 */
export default function Effects({ features, ambience, enabled = true, fixed = false }: { features: Features; ambience: Ambience; enabled?: boolean; fixed?: boolean }) {
  const night = ambience === "night";
  const composer = useRef<Composer | null>(null);
  const effects = [
    features.ao && <N8AO key="ao" ref={plainAO} halfRes aoRadius={1.6} distanceFalloff={1} intensity={night ? 1.5 : 2.4} />,
    features.bloom && (
      <Bloom
        key="bloom"
        mipmapBlur
        luminanceThreshold={1}
        luminanceSmoothing={0.15}
        intensity={night ? 0.8 : 0.45}
        radius={0.6}
      />
    ),
    <ToneMapping key="tone" mode={ToneMappingMode.ACES_FILMIC} />,
    !features.antialias && <SMAA key="smaa" />,
  ].filter(Boolean) as ReactElement[];

  return (
    <>
      {/* No dibuja él (`enabled={false}`): lo hace ComposerRender, que puede llevar la escena a una
          esquina del canvas para que FSR 1 la reescale. */}
      <EffectComposer ref={composer} enabled={false} multisampling={features.antialias ? 4 : 0} enableNormalPass={false}>
        {effects}
      </EffectComposer>
      <ComposerRender composer={composer} enabled={enabled} fixed={fixed} />
    </>
  );
}

/**
 * N8AO vuelve a dibujar todo lo transparente, dos veces por imagen (y recorre la escena entera otras cuatro), para
 * que la oclusión no toque lo que hay por delante de un rincón. En una ciudad llena de neones era un tercio de
 * lo que costaba cada imagen, y sin ello no se nota: fuera.
 */
function plainAO(pass: { autoDetectTransparency: boolean; configuration: { transparencyAware: boolean } } | null) {
  if (!pass) return;
  pass.autoDetectTransparency = false;
  pass.configuration.transparencyAware = false;
}

/** Lo que miden ahora los búferes y las pasadas del post-proceso. */
interface Sized {
  w: number;
  h: number;
  passes: Pass[];
}

/**
 * Dibuja el post-proceso entero (lo que hacía el propio EffectComposer). Con la escena por debajo de
 * la resolución del canvas (world/fsr.ts), todo el post-proceso va a ese tamaño (sus búferes y sus
 * pasadas), su última pasada pinta la esquina del canvas y FSR 1 la reescala al canvas entero: ya
 * con el tono y el antialias puestos, como pide (EASU, sobre la imagen como se ve).
 */
function ComposerRender({ composer, enabled, fixed }: { composer: RefObject<Composer | null>; enabled: boolean; fixed: boolean }) {
  const gl = useThree((s) => s.gl);
  const up = useMemo(() => upscalerFor(gl), [gl]);
  const sized = useRef<Sized>({ w: -1, h: -1, passes: [] });
  const full = useMemo(() => new THREE.Vector2(), []);
  useEffect(holdUpscaler, []);
  useFrame(({ gl, scene, camera }, delta) => {
    const c = composer.current;
    if (!enabled || !c || !myTurn(gl, scene, camera)) return;
    const mode = gl.xr.isPresenting ? null : graphics.upscale;
    const on = !!mode && up.begin(gl, fixed ? 1 : graphics.sceneScale(gl.getPixelRatio()));
    if (on) fit(c, up.size.x, up.size.y, sized.current);
    else fit(c, gl.getDrawingBufferSize(full).x, full.y, sized.current);
    const autoClear = gl.autoClear;
    gl.autoClear = true;
    try {
      drawWorld(gl, scene, camera, () => c.render(delta));
    } catch (e) {
      up.cancel(gl);
      throw e;
    } finally {
      gl.autoClear = autoClear;
    }
    // Si la copia del lienzo falla en este equipo, desde la próxima imagen se dibuja entero.
    if (on && mode && !up.end(gl, mode)) graphics.upscaleBroken = true;
    drawn(gl);
  }, 1);
  return null;
}

/**
 * Los búferes y las pasadas del post-proceso a `w` × `h` píxeles, si no lo están ya: lo de
 * EffectComposer.setSize sin tocar el canvas. Las pasadas nuevas (al cambiar los efectos) llegan con el
 * tamaño del canvas: también se ajustan. Solo cuando cambia algo (N8AO, por ejemplo, empieza de cero).
 */
function fit(c: Composer, w: number, h: number, s: Sized) {
  const passes = c.passes;
  let same = s.w === w && s.h === h && s.passes.length === passes.length;
  for (let i = 0; same && i < passes.length; i++) same = s.passes[i] === passes[i];
  if (same) return;
  c.inputBuffer.setSize(w, h);
  c.outputBuffer.setSize(w, h);
  (c as unknown as { depthRenderTarget: THREE.WebGLRenderTarget | null }).depthRenderTarget?.setSize(w, h);
  for (const p of passes) p.setSize(w, h);
  s.w = w;
  s.h = h;
  s.passes = passes.slice();
}
