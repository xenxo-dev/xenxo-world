/**
 * El acabado de cada lugar, como en una película: su color, la luz de sus calles de noche y lo que brilla su
 * suelo. Todo en una tabla (`FILMS`), por lugar y por ambiente: así cada distrito tiene su aire sin tocar un
 * modelo, y retocarlo es cambiar un número.
 *
 * **El color** (`Grade`) es un etalonaje de los de siempre: un tinte para las sombras y otro para las luces
 * (sombras verdes y luces cálidas, por ejemplo), algo de contraste en S, la saturación y un negro que no llega
 * a serlo. Se le pasa a lo que ya es «como se ve» (sRGB, tras el mapeo de tonos), al final de cada camino:
 *  - sin post-proceso (móviles, gafas), al final del shader de cada material (display.ts lo pone en los
 *    trozos de Three.js por los que pasan todos);
 *  - con post-proceso, en su última pasada, que es la que sale a la pantalla: es el mismo trozo.
 * La misma cuenta en los dos: el mismo sitio tiene que dar los mismos colores en «Ligero» y en «Alto». Las
 * capas transparentes no llevan el negro levantado (`lift`): se sumaría una vez por capa.
 *
 * Los números viajan como los de lit.ts (Float32Array, por referencia): cambiar de lugar no recompila nada.
 */
import * as THREE from "three";
import type { Ambience } from "./graphics";

type RGB = readonly [number, number, number];

/** Un etalonaje: por cuánto se multiplican las sombras y las luces, el contraste (0–1), la saturación (1 = igual) y el negro. */
export interface Grade {
  shadows: RGB;
  lights: RGB;
  contrast: number;
  saturation: number;
  lift: RGB;
}

export interface Film {
  day: Grade;
  night: Grade;
  /**
   * La luz de la calle, de noche: la que sube por los muros desde los neones y las farolas. Dos colores que se
   * alternan por zonas (como si cada una tuviera su rótulo) y a qué altura se apaga (m).
   */
  street: { a: RGB; b: RGB; height: number };
  /** Lo que brilla el suelo seco de noche (0 = mate, 1 = como un espejo): lit.ts, Mirror.tsx. */
  gloss: number;
}

const NEUTRAL: Grade = { shadows: [0.97, 1, 1.05], lights: [1.03, 1, 0.96], contrast: 0.16, saturation: 1.03, lift: [0.004, 0.006, 0.012] };
const NEUTRAL_NIGHT: Grade = { shadows: [0.94, 0.98, 1.1], lights: [1.02, 1, 1], contrast: 0.14, saturation: 1.05, lift: [0.01, 0.012, 0.026] };

export const FILMS: Record<string, Film> = {
  // La plaza: luz de Mediterráneo, sombras azules.
  plaza: {
    day: { shadows: [0.94, 0.99, 1.08], lights: [1.05, 1.01, 0.93], contrast: 0.18, saturation: 1.06, lift: [0.004, 0.006, 0.014] },
    night: { shadows: [0.93, 0.97, 1.12], lights: [1.06, 1, 0.92], contrast: 0.12, saturation: 1.05, lift: [0.01, 0.011, 0.026] },
    street: { a: [0.55, 0.33, 0.16], b: [0.2, 0.26, 0.5], height: 6 },
    gloss: 0.3,
  },
  nexo: {
    day: { shadows: [0.95, 0.99, 1.07], lights: [1.03, 1, 0.97], contrast: 0.14, saturation: 1.04, lift: [0.004, 0.006, 0.012] },
    night: { shadows: [0.95, 0.95, 1.12], lights: [1.02, 0.99, 1.02], contrast: 0.16, saturation: 1.06, lift: [0.01, 0.01, 0.028] },
    street: { a: [0.1, 0.22, 0.5], b: [0.34, 0.12, 0.42], height: 5 },
    gloss: 0.8,
  },
  // Azul y magenta de recreativa.
  arcade: {
    day: { shadows: [0.92, 0.99, 1.09], lights: [1.05, 1, 0.94], contrast: 0.22, saturation: 1.06, lift: [0.004, 0.006, 0.014] },
    night: { shadows: [0.92, 0.96, 1.16], lights: [1.04, 0.99, 1.02], contrast: 0.18, saturation: 1.08, lift: [0.01, 0.012, 0.03] },
    street: { a: [0.12, 0.34, 0.85], b: [0.75, 0.14, 0.55], height: 8 },
    gloss: 0.9,
  },
  // Sombras verdes, como el cine de noche con lluvia.
  cero: {
    day: { shadows: [0.92, 1.01, 1.06], lights: [1.01, 1.01, 0.97], contrast: 0.2, saturation: 0.9, lift: [0.006, 0.01, 0.015] },
    night: { shadows: [0.84, 1.02, 1.12], lights: [1.05, 0.98, 1], contrast: 0.2, saturation: 1.06, lift: [0.007, 0.015, 0.026] },
    street: { a: [0.1, 0.5, 0.62], b: [0.62, 0.12, 0.5], height: 9 },
    gloss: 0.8,
  },
  pixel: {
    day: { shadows: [0.98, 0.97, 1.08], lights: [1.03, 1, 0.98], contrast: 0.16, saturation: 1.1, lift: [0.006, 0.004, 0.014] },
    night: { shadows: [0.98, 0.94, 1.14], lights: [1.03, 0.99, 1.02], contrast: 0.14, saturation: 1.1, lift: [0.014, 0.009, 0.03] },
    street: { a: [0.62, 0.16, 0.6], b: [0.16, 0.3, 0.72], height: 8 },
    gloss: 0.8,
  },
  // Naranja de sodio y acero.
  taller: {
    day: { shadows: [0.94, 1, 1.05], lights: [1.07, 1.01, 0.9], contrast: 0.22, saturation: 0.98, lift: [0.006, 0.007, 0.01] },
    night: { shadows: [0.93, 0.98, 1.1], lights: [1.1, 1, 0.86], contrast: 0.18, saturation: 1.02, lift: [0.012, 0.011, 0.02] },
    street: { a: [0.85, 0.42, 0.12], b: [0.2, 0.28, 0.44], height: 7 },
    gloss: 0.45,
  },
  // Verde azulado y naranja: óxido al sol.
  vertical: {
    day: { shadows: [0.9, 1.01, 1.07], lights: [1.08, 1.01, 0.89], contrast: 0.22, saturation: 1.04, lift: [0.004, 0.008, 0.012] },
    night: { shadows: [0.92, 0.97, 1.13], lights: [1.09, 1, 0.88], contrast: 0.16, saturation: 1.04, lift: [0.011, 0.012, 0.027] },
    street: { a: [0.8, 0.36, 0.14], b: [0.3, 0.2, 0.52], height: 7 },
    gloss: 0.45,
  },
  agora: {
    day: { shadows: [0.95, 1, 1.05], lights: [1.07, 1.02, 0.9], contrast: 0.18, saturation: 1.06, lift: [0.006, 0.006, 0.01] },
    night: { shadows: [0.93, 0.99, 1.1], lights: [1.09, 1.01, 0.88], contrast: 0.14, saturation: 1.04, lift: [0.011, 0.012, 0.022] },
    street: { a: [0.7, 0.42, 0.18], b: [0.16, 0.42, 0.24], height: 5 },
    gloss: 0.3,
  },
  frontera: {
    day: { shadows: [0.95, 0.99, 1.07], lights: [1.1, 1.01, 0.85], contrast: 0.22, saturation: 1.02, lift: [0.008, 0.006, 0.008] },
    night: { shadows: [0.92, 0.98, 1.13], lights: [1.06, 1, 0.92], contrast: 0.16, saturation: 1, lift: [0.01, 0.012, 0.024] },
    street: { a: [0.24, 0.34, 0.56], b: [0.6, 0.36, 0.16], height: 6 },
    gloss: 0.35,
  },
};

/** El de un lugar sin el suyo (los distritos de la comunidad sin tema). */
export const PLAIN: Film = { day: NEUTRAL, night: NEUTRAL_NIGHT, street: { a: [0.3, 0.34, 0.55], b: [0.5, 0.3, 0.42], height: 7 }, gloss: 0.5 };

export const filmOf = (id: string | undefined): Film => (id && FILMS[id]) || PLAIN;

/** Los números del etalonaje para todos los shaders: sombras y contraste, luces y saturación, negro y si hay (0 = no). */
export const film = { uFilm: { value: new Float32Array(12) } };
let wanted = 0;

/** Pone el etalonaje de un lugar. */
export function setGrade(g: Grade) {
  film.uFilm.value.set([...g.shadows, g.contrast, ...g.lights, g.saturation, ...g.lift]);
  wanted = 1;
}
/** Se está dibujando el mundo (o no): fuera de él, los colores, tal cual (lit.ts → litOn). */
export function gradeOn(on: boolean) {
  film.uFilm.value[11] = on ? wanted : 0;
}

/** La cuenta del shader (`xenxoFilm`), aquí: para la prueba y para lo que se calcula fuera. `c`, en sRGB de 0 a 1. */
export function gradeOf(c: RGB, g: Grade, whole = true): [number, number, number] {
  const s = c.map((x) => Math.min(1, Math.max(0, x)));
  const curve = s.map((x) => x + (x * x * (3 - 2 * x) - x) * g.contrast);
  const l = 0.299 * curve[0]! + 0.587 * curve[1]! + 0.114 * curve[2]!;
  const k = l * l * (3 - 2 * l), t = Math.min(1, Math.max(0, (l - 0.7) / 0.3)), w = 0.7 * t * t * (3 - 2 * t);
  return curve.map((x, i) => {
    const tint = g.shadows[i]! + (g.lights[i]! - g.shadows[i]!) * k;
    const y = (l + (x - l) * g.saturation) * (tint + (1 - tint) * w);
    return Math.min(1, Math.max(0, whole ? y + g.lift[i]! * (1 - y) : y));
  }) as [number, number, number];
}

export const FILM_PARS = /* glsl */ `
uniform vec4 uFilm[ 3 ];
// El etalonaje del lugar (film.ts): c, como se ve (sRGB); whole, 1 si es la imagen y 0 si es una capa.
vec3 xenxoFilm( vec3 c, float whole ) {
	c = clamp( c, 0.0, 1.0 );
	c += ( c * c * ( 3.0 - 2.0 * c ) - c ) * uFilm[ 0 ].w;
	float l = dot( c, vec3( 0.299, 0.587, 0.114 ) );
	vec3 tint = mix( uFilm[ 0 ].rgb, uFilm[ 1 ].rgb, l * l * ( 3.0 - 2.0 * l ) );
	// Lo blanco se queda casi blanco: con el rojo y el verde al tope, una luz cálida lo pondría amarillo.
	c = ( l + ( c - l ) * uFilm[ 1 ].w ) * mix( tint, vec3( 1.0 ), 0.7 * smoothstep( 0.7, 1.0, l ) );
	c += uFilm[ 2 ].rgb * ( 1.0 - c ) * whole;
	return clamp( c, 0.0, 1.0 );
}
`;

/** Al final del todo, si se pinta para verse (hacia un búfer lineal, no: lo hará la última pasada). */
export const FILM_END = /* glsl */ `
	if ( uFilm[ 2 ].w > 0.0 && linearToOutputTexel( vec4( 0.5, 0.5, 0.5, 1.0 ) ).r > 0.6 ) {
		#if defined( OPAQUE ) || defined( XENXO_WHOLE )
			gl_FragColor.rgb = xenxoFilm( gl_FragColor.rgb, 1.0 );
		#else
			gl_FragColor.rgb = xenxoFilm( gl_FragColor.rgb, 0.0 );
		#endif
	}
`;

let patched = false;
/**
 * Los números del etalonaje, en todos los shaders de Three.js y en los propios (al compilarse). El trozo que lo
 * aplica lo pone display.ts (`patchFog`). Una vez, antes de que se compile ninguno.
 */
export function patchFilm() {
  if (patched) return;
  patched = true;
  THREE.ShaderChunk.colorspace_pars_fragment += FILM_PARS;
  for (const lib of Object.values(THREE.ShaderLib)) Object.assign(lib.uniforms, film);
  THREE.ShaderMaterial.prototype.onBeforeCompile = function (this: THREE.ShaderMaterial, shader) {
    Object.assign(shader.uniforms, film);
    // La última pasada del post-proceso es la imagen entera, aunque no sea «opaca» para Three.js.
    if (this.blending === THREE.NoBlending) shader.fragmentShader = `#define XENXO_WHOLE\n${shader.fragmentShader}`;
  };
}
