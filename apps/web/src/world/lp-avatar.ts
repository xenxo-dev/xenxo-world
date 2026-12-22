/**
 * Fundas de «El Bloque» que llegan como código (`Peer.avatar_lp`, o la propia de quien entra sin cuenta):
 * cada cliente la monta en el navegador con el mismo código del configurador (`fundas/lowpoly/` y
 * `exportLp`) y la dibuja como cualquier VRM, desde una URL de blob. Así un invitado lleva su
 * personaje sin subir nada y todos lo ven igual. Una por código, guardada mientras dure la página
 * (pesan unos 100 KB y se repiten: los personajes de la serie los lleva mucha gente).
 */
import { useEffect, useState } from "react";

const urls = new Map<string, Promise<string>>();

/** La URL (de blob) del VRM de una funda de «El Bloque»; se monta la primera vez que se pide. */
export function lpAvatarUrl(code: string): Promise<string> {
  let p = urls.get(code);
  if (!p) {
    p = (async () => {
      const [{ lpFromCode }, { exportLp }] = await Promise.all([import("../fundas/lowpoly/recipe"), import("../fundas/export-vrm")]);
      const recipe = lpFromCode(code);
      if (!recipe) throw new Error("funda de «El Bloque» no válida");
      const file = await exportLp(recipe);
      return URL.createObjectURL(new Blob([file.bytes.slice().buffer], { type: "model/gltf-binary" }));
    })();
    // Si falla, que la próxima vez se vuelva a intentar.
    p.catch(() => urls.delete(code));
    urls.set(code, p);
  }
  return p;
}

/** La URL de una funda de «El Bloque» (`null` mientras se monta, o sin código). */
export function useLpUrl(code: string | null | undefined): string | null {
  const [url, setUrl] = useState<{ code: string; url: string } | null>(null);
  useEffect(() => {
    if (!code) return;
    let alive = true;
    lpAvatarUrl(code)
      .then((u) => alive && setUrl({ code, url: u }))
      .catch((e) => console.warn("[xenxo] no se pudo montar la funda de «El Bloque»", e));
    return () => {
      alive = false;
    };
  }, [code]);
  return code && url?.code === code ? url.url : null;
}
