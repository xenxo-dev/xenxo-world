/**
 * Exporta una funda a VRM 1.0 en el navegador: la escena con esqueleto en pose T (three.ts) pasa por
 * el GLTFExporter de Three.js y se le añade `VRMC_vrm` (huesos humanoides y metadatos). Las texturas
 * van en WebP. La receta viaja dentro del archivo (`extras` de la raíz, «xenxo:funda») para volver a
 * editarla: no hace falta guardar nada aparte.
 */
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { kitData, buildSkinned } from "./three";
import { RECIPE_KEY, type Recipe } from "./recipe";
import type { LpRecipe } from "./lowpoly/recipe";
import { lpObjects, disposeLp } from "./lowpoly/three";
import { cellOffset, EYE_CELLS, MOUTH_CELLS } from "./lowpoly/faces";

export interface FundaFile {
  bytes: Uint8Array;
  tris: number;
}

/**
 * Sin datos de la persona dentro del archivo (se sirve por su huella a quien lo pida): ni su nombre ni
 * el de la funda; solo la receta.
 */
export async function exportFunda(r: Recipe): Promise<FundaFile> {
  const { kit } = await kitData();
  const { root, bones, tris } = await buildSkinned(r);
  // WebP si el navegador sabe hacerlo (Safari no): si no, JPEG o PNG (con transparencia).
  const webp = canWebp();
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m) return;
    for (const t of [m.map, m.emissiveMap, m.metalnessMap, m.roughnessMap]) {
      if (t) t.userData.mimeType = webp ? "image/webp" : t === m.map && m.alphaTest > 0 ? "image/png" : "image/jpeg";
    }
  });
  const exporter = new GLTFExporter();
  exporter.register((writer) => ({
    afterParse() {
      const w = writer as unknown as { nodeMap: Map<THREE.Object3D, number>; extensionsUsed: Record<string, boolean>; json: Record<string, unknown> };
      const humanBones: Record<string, { node: number }> = {};
      kit.rig.bones.forEach((b, i) => {
        const vrm = kit.humanoid[b.name];
        const node = w.nodeMap.get(bones[i]!);
        if (vrm && node !== undefined) humanBones[vrm] = { node };
      });
      w.extensionsUsed["VRMC_vrm"] = true;
      const json = w.json as { extensions?: Record<string, unknown>; extras?: Record<string, unknown> };
      json.extensions = {
        ...(json.extensions ?? {}),
        VRMC_vrm: {
          specVersion: "1.0",
          meta: metaOf("Hecha en el configurador de fundas de xenxo.io con recursos CC0 de MakeHuman"),
          humanoid: { humanBones },
        },
      };
      json.extras = { ...(json.extras ?? {}), [RECIPE_KEY]: r };
    },
  }));
  const out = (await exporter.parseAsync(root, { binary: true, onlyVisible: true, maxTextureSize: 1024 })) as ArrayBuffer;
  // Liberar lo que se ha creado para exportar.
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh) m.geometry.dispose();
  });
  return { bytes: new Uint8Array(out), tris };
}

/** Lo que dice el VRM de quién lo ha hecho y qué se puede hacer con él (igual en los dos estilos). */
function metaOf(copyright: string) {
  return {
    name: "Funda de xenxo",
    version: "1",
    authors: ["xenxo.io"],
    copyrightInformation: copyright,
    licenseUrl: "https://vrm.dev/licenses/1.0/",
    avatarPermission: "onlyAuthor",
    allowExcessivelyViolentUsage: false,
    allowExcessivelySexualUsage: false,
    commercialUsage: "personalNonProfit",
    allowPoliticalOrReligiousUsage: false,
    allowAntisocialOrHateUsage: false,
    creditNotation: "unnecessary",
    allowRedistribution: false,
    modification: "prohibited",
  };
}

/**
 * Una funda low-poly (fundas/lowpoly/) a VRM 1.0: los huesos ya se llaman como en VRM y la cara lleva
 * sus expresiones: parpadear, las vocales al hablar (aa, ih, ou, ee, oh) y las emociones, cada una
 * moviendo la textura de los ojos o de la boca a su casilla (`textureTransformBinds`, binarias: nunca
 * se ven dos casillas a medias). Las emociones tapan el parpadeo y la boca mientras duran.
 */
export async function exportLp(r: LpRecipe): Promise<FundaFile> {
  const o = lpObjects(r);
  const webp = canWebp();
  for (const m of [o.eyes, o.mouth]) if (m?.map) m.map.userData.mimeType = webp ? "image/webp" : "image/png";
  const exporter = new GLTFExporter();
  exporter.register((writer) => ({
    afterParse() {
      const w = writer as unknown as { nodeMap: Map<THREE.Object3D, number>; extensionsUsed: Record<string, boolean>; json: Record<string, unknown> };
      const humanBones: Record<string, { node: number }> = {};
      for (const bone of o.bones) {
        const node = w.nodeMap.get(bone);
        if (node !== undefined) humanBones[bone.name] = { node };
      }
      const json = w.json as { extensions?: Record<string, unknown>; extras?: Record<string, unknown>; materials?: { name?: string }[] };
      const mat = (name: string) => json.materials?.findIndex((m) => m.name === name) ?? -1;
      const eyes = mat("lp_eyes"), mouth = mat("lp_mouth");
      const bind = (material: number, cell: number) => ({ material, scale: [1, 1], offset: cellOffset(cell) });
      const expr = (binds: { material: number; scale: number[]; offset: [number, number] }[], emotion = false) => ({
        isBinary: true,
        textureTransformBinds: binds.filter((b) => b.material >= 0),
        ...(emotion ? { overrideBlink: "block", overrideMouth: "block" } : {}),
      });
      w.extensionsUsed["VRMC_vrm"] = true;
      json.extensions = {
        ...(json.extensions ?? {}),
        VRMC_vrm: {
          specVersion: "1.0",
          meta: metaOf("Hecha en el configurador de fundas de xenxo.io, con el estilo low-poly de «El Bloque» (diseño propio de xenxo)"),
          humanoid: { humanBones },
          expressions: {
            preset: {
              blink: expr([bind(eyes, EYE_CELLS.blink)]),
              aa: expr([bind(mouth, MOUTH_CELLS.aa)]),
              ih: expr([bind(mouth, MOUTH_CELLS.ih)]),
              ou: expr([bind(mouth, MOUTH_CELLS.ou)]),
              ee: expr([bind(mouth, MOUTH_CELLS.ee)]),
              oh: expr([bind(mouth, MOUTH_CELLS.oh)]),
              happy: expr([bind(eyes, EYE_CELLS.happy), bind(mouth, MOUTH_CELLS.happy)], true),
              angry: expr([bind(eyes, EYE_CELLS.angry), bind(mouth, MOUTH_CELLS.angry)], true),
              sad: expr([bind(eyes, EYE_CELLS.sad), bind(mouth, MOUTH_CELLS.sad)], true),
              surprised: expr([bind(eyes, EYE_CELLS.surprised), bind(mouth, MOUTH_CELLS.oh)], true),
              relaxed: expr([bind(eyes, EYE_CELLS.relaxed)], true),
            },
          },
        },
      };
      json.extras = { ...(json.extras ?? {}), [RECIPE_KEY]: r };
    },
  }));
  try {
    const out = (await exporter.parseAsync(o.root, { binary: true, onlyVisible: true, maxTextureSize: 1024 })) as ArrayBuffer;
    return { bytes: new Uint8Array(out), tris: o.build.tris };
  } finally {
    disposeLp(o.root);
  }
}

let webpOk: boolean | null = null;
function canWebp(): boolean {
  if (webpOk === null) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    webpOk = c.toDataURL("image/webp").startsWith("data:image/webp");
  }
  return webpOk;
}
