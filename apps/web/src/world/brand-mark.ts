/**
 * La marca de las fotos y los clips («xenxo.io · Lugar», abajo a la derecha) va con la letra de la
 * marca, Unbounded, como el logo: es lo que se ve de xenxo cuando alguien comparte un clip. Es ancha
 * y de ojo grande, así que a 0,85 del tamaño ocupa lo que ocupaba con la letra de texto.
 */
export const MARK_FONT = '"Unbounded", system-ui, sans-serif';
export const MARK_SCALE = 0.85;

/**
 * Un lienzo dibuja con la letra del sistema si la de la marca aún no ha llegado, y la foto se copia
 * en el mismo frame (no puede esperar): se pide en cuanto se carga el mundo.
 */
export function loadMarkFont(): void {
  try {
    void document.fonts.load(`600 24px ${MARK_FONT}`).catch(() => undefined);
  } catch {
    /* sin FontFaceSet (pruebas en Node): nada que pedir */
  }
}
