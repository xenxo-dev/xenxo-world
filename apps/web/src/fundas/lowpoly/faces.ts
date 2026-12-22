/**
 * Las caras de las fundas de «El Bloque»: los ojos (con cejas) y la boca dibujados como en el vídeo
 * (`video_pipeline/shorts/lp2_caras.py`, que los pinta con PIL), aquí con el lienzo del navegador.
 * Nada de imágenes de fuera: todo sale de estos números.
 *
 * Cada funda lleva dos hojas (1024 × 1024, 3 × 3 casillas; cada casilla es el cuadro entero de la
 * cara): la de los ojos y la de la boca. La plantilla de la cara (build.ts) mira la primera casilla;
 * las expresiones de VRM (parpadear, las vocales al hablar y las emociones) mueven su textura a otra
 * (`textureTransformBinds`, todas binarias: o una casilla u otra, nunca a medias).
 */
import type { LpFace } from "./recipe";

/** Los ojos de cada expresión del vídeo (lp2_caras.OJOS): apertura, párpados, ceja, pupila… */
interface Eyes {
  abre?: number;
  arriba?: number | [number, number];
  abajo?: number | [number, number];
  ceja?: number | [number, number];
  giro?: number | [number, number];
  pupila?: number;
  inclina?: number;
  brillo?: number;
  arco?: number;
  colorete?: number;
  ojeras?: number;
}
const OJOS: Record<string, Eyes> = {
  neutra: { abre: 1.0, arriba: 0.12, abajo: 0.0, ceja: 0.0, giro: 0, pupila: 1.0 },
  feliz: { abre: 1.0, arriba: 0.0, abajo: 0.3, ceja: 0.02, giro: -8, pupila: 1.1 },
  risa: { arco: 1, ceja: 0.03, giro: -6 },
  orgullo: { arco: -1, ceja: 0.035, giro: -4 },
  enfado: { abre: 1.0, arriba: 0.26, abajo: 0.12, ceja: -0.035, giro: 24, pupila: 0.85, inclina: 16 },
  sorpresa: { abre: 1.2, arriba: 0.0, abajo: 0.0, ceja: 0.055, giro: -5, pupila: 0.72 },
  preocupada: { abre: 1.0, arriba: 0.1, abajo: 0.0, ceja: 0.02, giro: -22, pupila: 0.85, inclina: -10 },
  duda: { abre: 1.0, arriba: [0.36, 0.06], abajo: 0.05, ceja: [-0.015, 0.055], giro: [8, -10], pupila: 0.95 },
  harta: { abre: 1.0, arriba: 0.52, abajo: 0.05, ceja: -0.004, giro: 2, pupila: 0.95 },
  picara: { abre: 1.0, arriba: [0.22, 0.4], abajo: 0.22, ceja: [0.05, -0.012], giro: [-8, 12], pupila: 1.0 },
};
/** La boca de cada expresión cuando calla, y el humor de la boca cuando habla (lp2_caras.BOCA y HUMOR). */
const BOCA: Record<string, string> = {
  neutra: "linea", feliz: "sonrisa", risa: "abierta", orgullo: "media", enfado: "triste", sorpresa: "o",
  preocupada: "zigzag", duda: "torcida", harta: "linea", picara: "media",
};
const HUMOR: Record<string, "n" | "f" | "e"> = { feliz: "f", risa: "f", orgullo: "f", picara: "f", enfado: "e", harta: "e", preocupada: "e" };
/** Las caras que se eligen, en el vocabulario del vídeo. */
const FACE: Record<LpFace, string> = {
  neutral: "neutra", happy: "feliz", cheeky: "picara", proud: "orgullo", angry: "enfado",
  surprised: "sorpresa", doubt: "duda", fedup: "harta", worried: "preocupada",
};

/** Las casillas de cada hoja (columna, fila) y lo que hay en cada una. */
export const SHEET = 1024;
export const GRID = 3;
export const EYE_CELLS = { base: 0, blink: 1, happy: 2, angry: 3, sad: 4, surprised: 5, relaxed: 6 } as const;
export const MOUTH_CELLS = { base: 0, aa: 1, ih: 2, ou: 3, ee: 4, oh: 5, happy: 6, angry: 7, sad: 8 } as const;
/** Cuánto hay que mover la textura (en UV) para ver la casilla n en vez de la primera. */
export function cellOffset(n: number): [number, number] {
  const k = 1 / GRID;
  return [(n % GRID) * k, -Math.floor(n / GRID) * k];
}

const TINTA = "rgb(26,18,24)";
/**
 * Las rayas, algo más gruesas que en el vídeo: allí la cara llena la pantalla; aquí se ve a unos metros
 * y, con las mipmaps, una raya fina se queda en gris.
 */
const INK = 1.3;
const BLANCO = "rgb(250,250,252)";
const MIRADA: Record<string, [number, number]> = { c: [0, 0], i: [-1, 0], d: [1, 0], a: [0, -0.9], b: [0, 0.9] };

type Ctx = CanvasRenderingContext2D;
const par = (v: number | [number, number] | undefined, j: number) => (Array.isArray(v) ? v[j]! : (v ?? 0));
const rad = (deg: number) => (deg * Math.PI) / 180;

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Un arco de PIL (`ImageDraw.arc`): el borde de la elipse de la caja, de `a0` a `a1` grados, con el grosor hacia dentro. */
function arc(c: Ctx, x0: number, y0: number, x1: number, y1: number, a0: number, a1: number, color: string, width: number) {
  c.beginPath();
  c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(0.5, (x1 - x0) / 2 - width / 2), Math.max(0.5, (y1 - y0) / 2 - width / 2), 0, rad(a0), rad(a1));
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "butt";
  c.stroke();
}
function ellipse(c: Ctx, x0: number, y0: number, x1: number, y1: number) {
  c.beginPath();
  c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
}
function line(c: Ctx, pts: [number, number][], color: string, width: number, round = false) {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "butt";
  c.lineJoin = round ? "round" : "miter";
  c.stroke();
}
/** Gira lo que se dibuje dentro `deg` grados como PIL (`Image.rotate`: positivo, al contrario que las agujas). */
function rotated(c: Ctx, cx: number, cy: number, deg: number, draw: () => void) {
  c.save();
  c.translate(cx, cy);
  c.rotate(-rad(deg));
  c.translate(-cx, -cy);
  draw();
  c.restore();
}

/** Una ceja gruesa, más ancha por dentro; giro > 0: baja hacia la nariz (lp2_caras._ceja). */
function brow(c: Ctx, cx: number, cy: number, ancho: number, grueso: number, giro: number, sg: number) {
  const a = ancho / 2, g = grueso / 2;
  const dentro = -sg;
  rotated(c, cx, cy, giro * sg, () => {
    c.beginPath();
    const pts: [number, number][] = [
      [cx + dentro * a, cy - g], [cx + dentro * a, cy + g * 1.1], [cx, cy + g * 0.6], [cx - dentro * a, cy + g * 0.95],
      [cx - dentro * a * 1.02, cy + g * 0.2], [cx, cy - g * 1.15],
    ];
    pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.fillStyle = TINTA;
    c.fill();
    ellipse(c, cx + dentro * a - g, cy - g, cx + dentro * a + g, cy + g * 1.1);
    c.fill();
  });
}

/** Los ojos de una expresión (o "cierra", el parpadeo) en una casilla de lado L (lp2_caras.ojos). */
function drawEyes(c: Ctx, expr: string, L: number, mirada = "c") {
  const cierra = expr === "cierra";
  const e = cierra ? OJOS.neutra! : (OJOS[expr] ?? OJOS.neutra!);
  const cy = 0.452 * L;
  const layer = newCanvas(L, L);
  const o = layer.getContext("2d")!;
  [-1, 1].forEach((sg, j) => {
    const cx = (0.5 + sg * 0.168) * L;
    const abre = e.abre ?? 1;
    let rx = 0.083 * L;
    const ry = 0.102 * L * abre;
    if (abre > 1.1) rx *= 1.08;
    if (cierra || e.arco) {
      const w = 0.02 * L * INK;
      if (cierra) arc(c, cx - rx, cy - ry * 0.45, cx + rx, cy + ry * 0.55, 15, 165, TINTA, w);
      else if (e.arco! > 0) arc(c, cx - rx, cy - ry * 0.35, cx + rx, cy + ry * 1.0, 195, 345, TINTA, w * 1.15);
      else arc(c, cx - rx, cy - ry * 0.75, cx + rx, cy + ry * 0.45, 20, 160, TINTA, w * 1.15);
    } else {
      const incl = (e.inclina ?? 0) * sg;
      o.clearRect(0, 0, L, L);
      const borde = 0.0095 * L * INK;
      ellipse(o, cx - rx - borde, cy - ry - borde, cx + rx + borde, cy + ry + borde);
      o.fillStyle = TINTA;
      o.fill();
      ellipse(o, cx - rx, cy - ry, cx + rx, cy + ry);
      o.fillStyle = BLANCO;
      o.fill();
      // La pupila, hacia donde mira, recortada al blanco del ojo.
      const [mx, my] = MIRADA[mirada] ?? [0, 0];
      const rp = 0.047 * L * (e.pupila ?? 1);
      const px = cx + mx * (rx - rp * 0.72) * 0.9 - (mx ? 0 : sg * 0.008 * L);
      const py = cy + my * (ry - rp) * 0.8;
      o.save();
      ellipse(o, cx - rx, cy - ry, cx + rx, cy + ry);
      o.clip();
      ellipse(o, px - rp, py - rp * 1.12, px + rp, py + rp * 1.12);
      o.fillStyle = "rgb(34,20,22)";
      o.fill();
      const b = rp * 0.36 * Math.sqrt(e.brillo ?? 1);
      ellipse(o, px - rp * 0.42 - b, py - rp * 0.5 - b, px - rp * 0.42 + b, py - rp * 0.5 + b);
      o.fillStyle = "#fff";
      o.fill();
      if ((e.brillo ?? 1) > 1.2) {
        ellipse(o, px + rp * 0.25, py + rp * 0.3, px + rp * 0.62, py + rp * 0.67);
        o.fillStyle = "rgba(255,255,255,0.92)";
        o.fill();
      }
      o.restore();
      // Los párpados: se recorta el ojo por arriba y por abajo (girado con el ojo) y se pone la raya.
      const ar = par(e.arriba, j), ab = par(e.abajo, j);
      const yAr = cy - ry + 2 * ry * ar, yAb = cy + ry - 2 * ry * ab;
      rotated(o, cx, cy, incl, () => {
        o.globalCompositeOperation = "destination-out";
        o.fillStyle = "#000";
        if (ar > 0) o.fillRect(cx - 2 * rx, cy - 3 * ry, 4 * rx, yAr - (cy - 3 * ry));
        if (ab > 0) o.fillRect(cx - 2 * rx, yAb, 4 * rx, cy + 3 * ry - yAb);
        o.globalCompositeOperation = "source-over";
        for (const [yy, val, gr] of [[yAr, ar, 0.02], [yAb, ab, 0.011]] as const) {
          if (val <= 0) continue;
          const u = Math.min(0.999, Math.abs(yy - cy) / ry);
          const ax = rx * Math.sqrt(1 - u * u) + borde * 1.3;
          const lw = gr * L * INK;
          line(o, [[cx - ax, yy], [cx + ax, yy]], TINTA, lw);
          for (const x of [cx - ax, cx + ax]) {
            ellipse(o, x - lw / 2, yy - lw / 2, x + lw / 2, yy + lw / 2);
            o.fillStyle = TINTA;
            o.fill();
          }
        }
      });
      c.drawImage(layer, 0, 0);
      if (e.ojeras) arc(c, cx - rx * 0.9, cy + ry * 0.2, cx + rx * 0.9, cy + ry * 1.35, 30, 150, "rgba(90,50,80,0.78)", 0.011 * L);
    }
    const alto = par(e.ceja, j), giro = par(e.giro, j);
    const yCeja = cy - 0.102 * L * Math.max(1, e.abre ?? 1) - 0.046 * L - alto * L;
    brow(c, cx + sg * 0.004 * L, yCeja, 0.155 * L, 0.032 * L * INK, giro, sg);
    if (e.colorete) {
      ellipse(c, cx - 0.07 * L, cy + 0.115 * L, cx + 0.07 * L, cy + 0.175 * L);
      c.fillStyle = "rgba(235,70,80,0.5)";
      c.fill();
    }
  });
}

const LABIOS = "rgb(92,18,34)";

/** Una boca: callada (linea, sonrisa…) o hablando (`A_n`, `O_f`…) (lp2_caras.boca). */
function drawMouth(c: Ctx, nombre: string, L: number) {
  const cx = 0.5 * L, cy = 0.69 * L;
  const g = 0.021 * L * INK;
  if (nombre.includes("_")) {
    const [letra, humor] = nombre.split("_") as [string, string];
    const sz = ({ A: [0.1, 0.088], E: [0.11, 0.054], I: [0.1, 0.034], O: [0.06, 0.072], U: [0.04, 0.046], M: [0.075, 0.0] } as Record<string, [number, number]>)[letra]!;
    const w = sz[0] * L, h = sz[1] * L;
    if (letra === "M") {
      if (humor === "f") arc(c, cx - w, cy - 0.07 * L, cx + w, cy + 0.022 * L, 25, 155, TINTA, g);
      else if (humor === "e") arc(c, cx - w, cy - 0.01 * L, cx + w, cy + 0.08 * L, 205, 335, TINTA, g);
      else line(c, [[cx - w * 0.8, cy], [cx + w * 0.8, cy]], TINTA, g);
      return;
    }
    const b = 0.011 * L * INK;
    const forma = (e: number) => {
      c.beginPath();
      if (letra === "O" || letra === "U") c.ellipse(cx, cy, w + e, h + e, 0, 0, Math.PI * 2);
      else if (humor === "f") {
        // Contenta: plana por arriba, redonda por abajo.
        const x0 = cx - w - e, x1 = cx + w + e, y0 = cy - h * 2.1 - e, y1 = cy + h * 1.35 + e;
        c.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
        c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, 0, Math.PI);
        c.closePath();
        c.roundRect(cx - w - e, cy - h * 0.55 - e, 2 * (w + e), h * 0.45 + 2 * e, b * 2);
      } else if (humor === "e") {
        // Enfadada: las comisuras abajo.
        const x0 = cx - w - e, x1 = cx + w + e, y0 = cy - h * 1.2 - e, y1 = cy + h * 2.2 + e;
        c.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
        c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, Math.PI, Math.PI * 2);
        c.closePath();
        c.roundRect(cx - w - e, cy + h * 0.2 - e, 2 * (w + e), h * 0.55 + 2 * e, b * 2);
      } else c.ellipse(cx, cy, w + e, h + e, 0, 0, Math.PI * 2);
    };
    forma(b);
    c.fillStyle = TINTA;
    c.fill();
    forma(0);
    c.fillStyle = LABIOS;
    c.fill();
    c.save();
    forma(0);
    c.clip();
    if (letra === "A" || letra === "O") {
      const x0 = cx - w, x1 = cx + w, y0 = cy - h, y1 = cy + h;
      ellipse(c, x0 + (x1 - x0) * 0.2, y0 + (y1 - y0) * 0.58, x1 - (x1 - x0) * 0.2, y1 + (y1 - y0) * 0.35);
      c.fillStyle = "rgb(222,78,92)";
      c.fill();
    }
    if (letra === "A" || letra === "E" || letra === "I") {
      const y0 = cy - h * (humor === "f" ? 0.55 : humor === "e" ? 1.2 : 1.0);
      c.fillStyle = BLANCO;
      c.fillRect(cx - w, y0 - b, 2 * w, b + h * (letra === "A" ? 0.5 : 0.85));
    }
    c.restore();
    return;
  }
  switch (nombre) {
    case "linea":
      line(c, [[cx - 0.065 * L, cy], [cx + 0.065 * L, cy]], TINTA, g);
      break;
    case "sonrisa":
      arc(c, cx - 0.1 * L, cy - 0.12 * L, cx + 0.1 * L, cy + 0.035 * L, 20, 160, TINTA, g);
      break;
    case "media":
      arc(c, cx - 0.09 * L, cy - 0.1 * L, cx + 0.12 * L, cy + 0.03 * L, 10, 120, TINTA, g);
      break;
    case "torcida":
      line(c, [[cx - 0.06 * L, cy + 0.014 * L], [cx + 0.065 * L, cy - 0.018 * L]], TINTA, g);
      break;
    case "triste":
      arc(c, cx - 0.08 * L, cy - 0.015 * L, cx + 0.08 * L, cy + 0.1 * L, 205, 335, TINTA, g);
      break;
    case "zigzag":
      line(c, Array.from({ length: 7 }, (_, i) => [cx + (-0.09 + 0.03 * i) * L, cy + (i % 2 ? 0.014 : -0.014) * L] as [number, number]), TINTA, g * 0.85, true);
      break;
    case "o":
      ellipse(c, cx - 0.035 * L, cy - 0.04 * L, cx + 0.035 * L, cy + 0.04 * L);
      c.fillStyle = LABIOS;
      c.fill();
      c.strokeStyle = TINTA;
      c.lineWidth = g * 0.7;
      c.stroke();
      break;
    case "abierta": {
      const x0 = cx - 0.115 * L, x1 = cx + 0.115 * L, y0 = cy - 0.04 * L, y1 = cy + 0.075 * L;
      // Media elipse hacia abajo (la pieslice de PIL sobre una caja el doble de alta).
      const pie = () => {
        c.beginPath();
        c.moveTo(cx, y0);
        c.ellipse(cx, y0, (x1 - x0) / 2, y1 - y0, 0, 0, Math.PI);
        c.closePath();
      };
      pie();
      c.fillStyle = LABIOS;
      c.fill();
      c.save();
      pie();
      c.clip();
      ellipse(c, x0 + (x1 - x0) * 0.2, y0 + (y1 - y0) * 0.58, x1 - (x1 - x0) * 0.2, y1 + (y1 - y0) * 0.35);
      c.fillStyle = "rgb(222,78,92)";
      c.fill();
      c.restore();
      pie();
      c.strokeStyle = TINTA;
      c.lineWidth = g * 0.7;
      c.stroke();
      c.fillStyle = BLANCO;
      c.fillRect(x0 + 0.02 * L, y0 + 0.012 * L, x1 - x0 - 0.04 * L, 0.024 * L);
      break;
    }
  }
}

/** Las dos hojas de una funda (los ojos y la boca), con su cara de siempre en la primera casilla. */
export function drawFaceSheets(face: LpFace): { eyes: HTMLCanvasElement; mouth: HTMLCanvasElement } {
  const base = FACE[face] ?? "neutra";
  const humor = HUMOR[base] ?? "n";
  const L = SHEET / GRID;
  const sheet = (cells: Record<string, number>, draw: (c: Ctx, name: string) => void) => {
    const cv = newCanvas(SHEET, SHEET);
    const c = cv.getContext("2d")!;
    for (const [name, n] of Object.entries(cells)) {
      c.save();
      c.translate((n % GRID) * L, Math.floor(n / GRID) * L);
      draw(c, name);
      c.restore();
    }
    return cv;
  };
  const eyesOf: Record<keyof typeof EYE_CELLS, string> = {
    base, blink: "cierra", happy: "feliz", angry: "enfado", sad: "preocupada", surprised: "sorpresa", relaxed: "orgullo",
  };
  const mouthOf: Record<keyof typeof MOUTH_CELLS, string> = {
    base: BOCA[base] ?? "linea", aa: `A_${humor}`, ih: `I_${humor}`, ou: `U_${humor}`, ee: `E_${humor}`, oh: `O_${humor}`,
    happy: "sonrisa", angry: "triste", sad: "zigzag",
  };
  return {
    eyes: sheet(EYE_CELLS, (c, n) => drawEyes(c, eyesOf[n as keyof typeof EYE_CELLS], L)),
    mouth: sheet(MOUTH_CELLS, (c, n) => drawMouth(c, mouthOf[n as keyof typeof MOUTH_CELLS], L)),
  };
}

/** Las bocas calladas que sabe dibujar `drawMouth`. */
const QUIET = ["linea", "sonrisa", "media", "torcida", "triste", "zigzag", "o", "abierta"];
/** Para la prueba (test:lowpoly): las tablas del vídeo que se usan aquí, para compararlas con las de reparto.json. */
export const _tables = { OJOS, BOCA, HUMOR, MIRADA, TINTA, BLANCO, FACE, QUIET };
