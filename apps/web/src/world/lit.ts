/**
 * Lo que se le añade a la luz de todos los materiales de Three.js que la llevan (los de los modelos, las
 * piezas y los personajes): las sombras del sol, el resplandor de la calle de noche y el suelo mojado que
 * refleja. Sin React ni escena.
 *
 * Va dentro de sus shaders (`patchLit`, una vez, antes de que se compile ninguno) y **es el mismo código
 * en todos los niveles y lugares**: lo que cambia son números (`lit`), así que encenderlo, apagarlo o
 * cambiar de lugar no recompila nada (world/warm.ts). Todos los materiales comparten los mismos números:
 * `cloneUniforms` de Three.js copia por referencia lo que no es un objeto suyo ni un Array, y por eso son
 * Float32Array y, los mapas, un objeto con `length` (no un Array). Se llaman `x…` y no `u…`: los shaders de
 * cada cosa ponen los suyos encima (el tráfico del nexo ya tenía un `uFloor`) y dos iguales no compilan.
 *
 * Solo vale mientras se dibuja el mundo (`litOn`, que llaman World.tsx y Effects.tsx): el retrato, el
 * configurador de fundas o el estudio de gestos usan los mismos shaders en otra escena y con otra
 * gráfica, y ahí no hay ni sol ni charcos.
 *
 * **Las sombras del sol** (Sunlight.tsx las dibuja). El mapa no se hace desde el sol, sino sobre el suelo:
 * de cada punto del suelo guarda la altura de lo más alto que tapa su rayo de sol. Es lo mismo (todo
 * lo que está en un rayo cae en el mismo punto), pero sus píxeles van alineados con las calles y todos
 * miden lo mismo: los bordes de los edificios salen rectos, y el margen contra las falsas sombras se da
 * en metros de altura. Son dos:
 *  - el **quieto**: el lugar entero (la ciudad), hecho una vez al llegar. Leerlo cuesta lo que una textura:
 *    lo llevan también los móviles y las gafas que pueden;
 *  - el **cercano** (`Features.shadows`, solo escritorio): lo de alrededor de la cámara, en cada imagen, con
 *    lo que se mueve.
 */
import * as THREE from "three";
import { PLACES } from "@xenxo/protocol";
import districts from "../../../realtime/src/districts.json";
import nexo from "../../../realtime/src/nexo-layout.json";
import { UNACES_GLSL } from "./display";
import { gradeOn } from "./film";

/** Capas de Three.js en las que está lo que da sombra (la cámara del mundo no las mira: solo sus mapas). */
export const SUN_STILL = 10;
export const SUN_MOVING = 11;

/** `o` da sombra (o no): en la capa de lo que no se mueve o en la de lo que sí. */
export function castSun(o: THREE.Object3D, cast: boolean, moving = false) {
  o.layers.disable(SUN_STILL);
  o.layers.disable(SUN_MOVING);
  if (cast) o.layers.enable(moving ? SUN_MOVING : SUN_STILL);
}

let changes = 0;
/** Ha cambiado algo quieto de lo que da sombra (un modelo que acaba de llegar): el mapa del lugar se rehará. */
export function sunDirty() {
  changes++;
}
/** Cuántas veces ha cambiado. */
export const sunChanges = () => changes;

/** Lo que no se dibuja en el reflejo del suelo (Mirror.tsx): el propio suelo, la lluvia… */
export const notMirrored = new Set<THREE.Object3D>();
/** `o` no sale en el reflejo del suelo. Devuelve cómo dejarlo. */
export function offMirror(o: THREE.Object3D): () => void {
  notMirrored.add(o);
  return () => void notMirrored.delete(o);
}

/** Entre qué alturas se guardan los mapas del sol (m): de los cimientos a lo alto de La Trastorre. */
export const SUN_LOW = -4;
export const SUN_HIGH = 252;

/** Hasta qué altura llega siempre el mapa quieto en un distrito (m): sus azoteas. */
const ROOFS = 40;
/** Más arriba (La Trastorre), lo que mide el suyo (m): solo lo de alrededor, y así con el mismo detalle o más. */
const TOWER_M = 140;
/** Lo que puede bajar y subir alguien sin que haya que rehacerlo, desde lo alto a lo que llega (m). */
const DOWN = 50, UP = 4;
/**
 * El cuadrado del suelo de cada lugar que cubre el mapa quieto: su esquina y lo que mide. Lo que está a una
 * altura da en el mapa donde da su rayo de sol en el suelo, más allá cuanto más alto: en un distrito cabe entero,
 * con sus azoteas; y para quien ha subido más (`lift`, de `sunLift`), lo que hay alrededor de (`x`, `z`) a esa altura.
 */
export function sunSquare(place: string, lift = ROOFS, x = 0, z = 0): { x: number; z: number; size: number } {
  if (place === PLACES.plaza) return { x: -32, z: -32, size: 128 };
  if (place === PLACES.nexo) return { x: nexo.bounds[0]!, z: nexo.bounds[0]!, size: nexo.bounds[1]! - nexo.bounds[0]! };
  const kx = lit.xSunK.value[0]!, kz = lit.xSunK.value[1]!;
  if (lift > ROOFS) {
    const y = lift - (DOWN - UP) / 2;
    return { x: x - y * kx - TOWER_M / 2, z: z - y * kz - TOWER_M / 2, size: TOWER_M };
  }
  const [a, b] = districts.bounds as [number, number];
  const dx = (ROOFS + UP) * kx, dz = (ROOFS + UP) * kz;
  // Unos metros más por cada lado: en su borde, las sombras se van.
  return { x: Math.min(a, a - dx) - 6, z: Math.min(a, a - dz) - 6, size: b - a + Math.max(Math.abs(dx), Math.abs(dz)) + 10 };
}
/**
 * Hasta qué altura tiene que llegar para quien está a `y` m, si ahora llega a `now`: de 40 en 40 (solo se pasa de
 * los primeros en La Trastorre), y con holgura al bajar: rehacerlo es dibujar el lugar entero.
 */
export function sunLift(y: number, now: number): number {
  now = Math.max(ROOFS, now);
  return y < now + UP && (now === ROOFS || y > now - DOWN) ? now : Math.max(ROOFS, Math.ceil(y / ROOFS) * ROOFS);
}
/** ¿Se ha alejado de (`x`, `z`) lo bastante para rehacer el de la torre? */
export const sunLeft = (lift: number, x: number, z: number, atX: number, atZ: number) => lift > ROOFS && Math.max(Math.abs(x - atX), Math.abs(z - atZ)) > 30;

/** Un par de mapas que se comparte por referencia (ver arriba). */
interface Pair {
  length: 2;
  0: THREE.Texture;
  1: THREE.Texture;
}

/**
 * Los mapas cuando no hay ninguno. Tienen que ser de verdad (aunque no se lean): un shader que compara
 * alturas y encuentra otra cosa en su sitio no se dibuja. Cada gráfica sube el suyo la primera vez.
 */
const noSun = new THREE.DepthTexture(1, 1, THREE.UnsignedShortType);
noSun.compareFunction = THREE.LessEqualCompare;
noSun.needsUpdate = true;
const noFloor = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
noFloor.needsUpdate = true;

/** Cuántas salas bajo techo caben en `xDry` (Distrito Cero tiene seis). */
export const DRY_MAX = 6;

/** Los números de todos los materiales con luz. Se cambian aquí y ya. */
export const lit = {
  /** Los mapas del sol: [quieto, cercano]. */
  xSunMap: { value: { length: 2, 0: noSun, 1: noSun } as Pair },
  /** De cada mapa: la esquina del suelo que cubre (x, z), 1 ÷ lo que mide y cuánto se nota (0 = no hay). */
  xSunAt: { value: new Float32Array(8) },
  /** Lo que se corre el sol por cada metro de altura (x, z), la altura más baja y 1 ÷ el alto. */
  xSunK: { value: new Float32Array([0, 0, SUN_LOW, 1 / (SUN_HIGH - SUN_LOW)]) },
  /** Margen de cada mapa contra las falsas sombras: hacia fuera de la pared y hacia arriba (m; `sunOffsets`). */
  xSunOff: { value: new Float32Array(4) },
  /** Radio del borde de cada mapa (parte de lo que mide el mapa; 0 = una sola muestra). */
  xSunSoft: { value: new Float32Array(2) },
  /** Lo que se ve en el suelo (Mirror.tsx): la escena del revés. */
  xFloorMap: { value: { length: 1, 0: noFloor } as { length: 1; 0: THREE.Texture } },
  /** De un punto del mundo a su sitio en esa imagen. */
  xFloorAt: { value: new Float32Array(16) },
  /** El suelo que refleja: cuánto (0 = nada), a qué altura está, hasta cuál llega y hasta qué distancia se ve (m). */
  xFloor: { value: new Float32Array([0, 0.05, 0.16, 70]) },
  /** Lo que refleja un charco si no hay imagen (rgb) y qué imagen hay: 0 = ninguna, 1 = lineal, 2 = como se ve (sRGB). */
  xFloorTone: { value: new Float32Array(4) },
  /** Cuánto de mojado está (los charcos), cuánto llueve, el reloj y cuánto brilla en seco. */
  xWet: { value: new Float32Array(4) },
  /** Lo que está bajo techo (x, z, x, z), que no se moja ni brilla. */
  xDry: { value: new Float32Array(DRY_MAX * 4) },
  /** El sol en el aire: su color por lo que se ve (rgb) y cuántas veces se mira el rayo (0 = nada). */
  xBeam: { value: new Float32Array(4) },
  /** Hacia dónde está el sol y cuánto polvo hay (por metro). */
  xBeamAt: { value: new Float32Array(4) },
  /** La luz de la calle, de noche (film.ts): sus dos colores, 1 ÷ la altura a la que se apaga y cuánta. */
  xStreet: { value: new Float32Array(8) },
};

/** Lo del mundo, mientras no se dibuja: cuánto se nota cada cosa y sus mapas. */
const kept = { beam: 0, street: 0, sun: new Float32Array(2), maps: [null, null] as [THREE.Texture | null, THREE.Texture | null], floor: 0, seen: null as THREE.Texture | null, shown: false };
let on = false;

function apply() {
  const at = lit.xSunAt.value, maps = lit.xSunMap.value;
  at[3] = on ? kept.sun[0]! : 0;
  at[7] = on ? kept.sun[1]! : 0;
  maps[0] = (on && kept.maps[0]) || noSun;
  maps[1] = (on && kept.maps[1]) || noSun;
  lit.xBeam.value[3] = on && kept.sun[0]! > 0 ? kept.beam : 0;
  lit.xStreet.value[7] = on ? kept.street : 0;
  lit.xFloor.value[0] = on ? kept.floor : 0;
  lit.xFloorMap.value[0] = (on && kept.seen) || noFloor;
  lit.xFloorTone.value[3] = !on || !kept.seen ? 0 : kept.shown ? 2 : 1;
}

/**
 * Empieza (o acaba) de dibujarse el mundo: fuera de ahí, los mismos shaders pintan otras escenas (el
 * retrato, el configurador) y estas sombras no son suyas.
 */
export function litOn(active: boolean) {
  if (active === on) return;
  on = active;
  apply();
  gradeOn(on);
}

/**
 * Cuánto se separa de su superficie el punto que se busca en un mapa (m): hacia fuera, en horizontal, y hacia
 * arriba. Lo justo para lo que mide lo que se lee de él (su texel y el radio de su borde): con menos, las paredes
 * al sol salen a rayas; con más, la sombra se despega de lo que la da. En el suelo solo cuenta lo de arriba: por
 * eso lo bajo también la da.
 */
export function sunOffsets(size: number, width: number, soft: number): [number, number] {
  const reach = size / width + 0.75 * soft * size;
  return [1.45 * reach, 0.4 * reach + 0.01];
}

/** El mapa del sol quieto (0) o el cercano (1): cuál es, qué cuadrado del suelo cubre y cuánto se nota (0 = no se usa). */
export function setSunMap(which: 0 | 1, map: THREE.Texture | null, x: number, z: number, size: number, strength: number, soft: number) {
  lit.xSunAt.value.set([x, z, 1 / size], which * 4);
  lit.xSunSoft.value[which] = soft;
  if (map) lit.xSunOff.value.set(sunOffsets(size, (map.image as { width: number }).width, soft), which * 2);
  kept.maps[which] = map;
  kept.sun[which] = map ? strength : 0;
  apply();
}

/**
 * Lo que refleja el suelo: su imagen (null: solo los charcos, con el tono `tone`), cuánto (0 = nada) y si la
 * imagen está ya como se ve (la copia de una esquina del canvas) o es lineal (un búfer del post-proceso).
 */
export function setFloor(seen: THREE.Texture | null, strength: number, tone: readonly number[], shown = false) {
  kept.seen = seen;
  kept.floor = strength;
  kept.shown = shown;
  lit.xFloorTone.value.set([tone[0]!, tone[1]!, tone[2]!]);
  apply();
}

/** ¿Se está dibujando la imagen de lo que refleja el suelo? (Es lo primero que se quita si el equipo no llega.) */
export const floorSeen = () => kept.seen !== null;

/**
 * El sol en el aire (los haces entre edificios): su color, cuánto polvo hay (por metro) y cuántas veces se
 * mira cada rayo (0 = sin haces). Salen del mapa quieto: sin él, no hay.
 */
export function setBeams(color: readonly number[], dust: number, steps: number) {
  lit.xBeam.value.set([color[0]!, color[1]!, color[2]!]);
  lit.xBeamAt.value[3] = dust;
  kept.beam = steps;
  apply();
}

/** La luz de la calle, de noche (0 = de día, nada). */
export function setStreet(a: readonly number[], b: readonly number[], height: number, amount: number) {
  lit.xStreet.value.set([a[0]!, a[1]!, a[2]!, 1 / height, b[0]!, b[1]!, b[2]!]);
  kept.street = amount;
  apply();
}

/** Hacia dónde está el sol: de ahí, cuánto se corre su rayo por cada metro de altura. */
export function setSunDir(dir: THREE.Vector3) {
  const k = lit.xSunK.value;
  k[0] = dir.x / dir.y;
  k[1] = dir.z / dir.y;
  lit.xBeamAt.value.set([dir.x, dir.y, dir.z]);
}

/**
 * La cámara que dibuja un mapa del sol: la del cuadrado del suelo que empieza en (x, z) y mide `size`. Sin
 * giro ni sitio: todo va en la proyección (x y z sobre el suelo a lo largo del rayo; la profundidad, la
 * altura al revés: lo más alto, lo más cerca). La v va al revés para que las caras de delante sigan
 * siendo las de delante.
 */
export function sunProjection(x: number, z: number, size: number, out: THREE.Matrix4): THREE.Matrix4 {
  const [kx, kz, low, inv] = lit.xSunK.value as unknown as [number, number, number, number];
  const s = 2 / size;
  // prettier-ignore
  return out.set(
    s, -kx * s, 0, -x * s - 1,
    0, kz * s, -s, z * s + 1,
    0, -2 * inv, 0, 1 + 2 * low * inv,
    0, 0, 0, 1,
  );
}

/** Dónde queda en el mapa (u, v y profundidad, de 0 a 1) un punto del mundo: lo mismo que el shader (para la prueba). */
export function sunSpot(p: THREE.Vector3, x: number, z: number, size: number): [number, number, number] {
  const [kx, kz, low, inv] = lit.xSunK.value as unknown as [number, number, number, number];
  return [(p.x - p.y * kx - x) / size, 1 - (p.z - p.y * kz - z) / size, 1 - (p.y - low) * inv];
}

/* ------------------------------------------------------------------ */
/* GLSL                                                                 */
/* ------------------------------------------------------------------ */

const PARS = /* glsl */ `
uniform highp sampler2DShadow xSunMap[ 2 ];
uniform vec4 xSunAt[ 2 ];
uniform vec4 xSunK;
uniform vec4 xSunOff;
uniform vec2 xSunSoft;
// Cuánto sol llega según un mapa: cuatro muestras (cada una, cuatro texeles) en rombo, o una.
float xenxoSunTaps( highp sampler2DShadow map, vec3 p, float r ) {
	float sun = texture( map, vec3( p.xy + vec2( -0.75, -0.25 ) * r, p.z ) );
	if ( r > 0.0 ) sun = ( sun + texture( map, vec3( p.xy + vec2( 0.25, -0.75 ) * r, p.z ) )
		+ texture( map, vec3( p.xy + vec2( 0.75, 0.25 ) * r, p.z ) )
		+ texture( map, vec3( p.xy + vec2( -0.25, 0.75 ) * r, p.z ) ) ) * 0.25;
	return sun;
}
// El sitio de un punto en un mapa (lit.ts, sunSpot).
vec3 xenxoSunSpot( vec3 w, vec4 at ) {
	vec2 uv = ( w.xz - w.y * xSunK.xy - at.xy ) * at.z;
	return vec3( uv.x, 1.0 - uv.y, 1.0 - ( w.y - xSunK.z ) * xSunK.w );
}
// Cuánto sol llega a un punto del mundo (w) de una superficie que mira hacia n: de 0 (a la sombra) a 1.
float xenxoSun( vec3 w, vec3 n ) {
	float sun = 1.0;
	if ( xSunAt[ 0 ].w > 0.0 ) {
		vec3 p = xenxoSunSpot( w + vec3( n.x * xSunOff.x, xSunOff.y, n.z * xSunOff.x ), xSunAt[ 0 ] );
		// Al acercarse al borde del mapa, sol.
		vec2 e = abs( p.xy - 0.5 );
		float inside = 1.0 - smoothstep( 0.485, 0.498, max( e.x, e.y ) );
		if ( inside > 0.0 && p.z > 0.0 ) sun = mix( 1.0, xenxoSunTaps( xSunMap[ 0 ], p, xSunSoft.x ), inside * xSunAt[ 0 ].w );
	}
	if ( xSunAt[ 1 ].w > 0.0 ) {
		vec3 p = xenxoSunSpot( w + vec3( n.x * xSunOff.z, xSunOff.w, n.z * xSunOff.z ), xSunAt[ 1 ] );
		vec2 e = abs( p.xy - 0.5 );
		float inside = 1.0 - smoothstep( 0.42, 0.49, max( e.x, e.y ) );
		if ( inside > 0.0 && p.z > 0.0 ) sun = mix( sun, xenxoSunTaps( xSunMap[ 1 ], p, xSunSoft.y ), inside * xSunAt[ 1 ].w );
	}
	return sun;
}

${UNACES_GLSL}
uniform vec4 xBeam;
uniform vec4 xBeamAt;
// El sol que se ve en el aire hasta un punto (w): se mira a trechos si a cada uno le da el sol (el mapa quieto) y se suma lo que el polvo devuelve hacia la cámara, más cuanto más de cara. rgb, la luz; a, lo que tapa.
vec4 xenxoBeams( vec3 w ) {
	vec3 ray = w - cameraPosition;
	float len = length( ray ), reach = min( len, 90.0 );
	ray /= max( len, 0.001 );
	int n = int( xBeam.w );
	// Cada píxel empieza en un sitio distinto del trecho: sin eso se verían los escalones.
	float at = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	float bright = 0.0;
	for ( int i = 0; i < 16; i ++ ) {
		if ( i >= n ) break;
		vec3 p = xenxoSunSpot( cameraPosition + ray * reach * ( float( i ) + at ) / xBeam.w, xSunAt[ 0 ] );
		bright += p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z < 0.0 ? 1.0 : texture( xSunMap[ 0 ], p );
	}
	float dust = 1.0 - exp( -reach * xBeamAt.w );
	float face = max( dot( ray, xBeamAt.xyz ), 0.0 );
	return vec4( xBeam.rgb * dust * ( bright / xBeam.w ) * ( 0.22 + 0.78 * face * face * face ), dust * 0.35 ) * xSunAt[ 0 ].w;
}

uniform sampler2D xFloorMap[ 1 ];
uniform mat4 xFloorAt;
uniform vec4 xFloor;
uniform vec4 xFloorTone;
uniform vec4 xWet;
uniform vec4 xDry[ ${DRY_MAX} ];
float xenxoHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float xenxoNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( xenxoHash( i ), xenxoHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( xenxoHash( i + vec2( 0.0, 1.0 ) ), xenxoHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
uniform vec4 xStreet[ 2 ];
// La luz que sube de la calle por los muros, de noche: por zonas, de un color o de otro.
vec3 xenxoStreet( vec3 w ) {
	float k = smoothstep( 0.36, 0.64, xenxoNoise( w.xz * 0.045 + 3.1 ) );
	return mix( xStreet[ 0 ].rgb, xStreet[ 1 ].rgb, k ) * xStreet[ 1 ].w * exp( -max( w.y, 0.0 ) * xStreet[ 0 ].w );
}
// Las ondas de las gotas: una por celda, cada una a su tiempo. Cuánto se inclina el agua (x, z).
vec2 xenxoDrops( vec2 p, float t ) {
	vec2 cell = floor( p ), sum = vec2( 0.0 );
	float r = xenxoHash( cell + 3.7 );
	float k = t * ( 0.9 + 0.5 * r ) + r * 7.0;
	float id = floor( k ), age = fract( k );
	vec2 at = 0.3 + 0.4 * vec2( xenxoHash( cell + id * 1.7 ), xenxoHash( cell.yx + id * 2.3 + 11.0 ) );
	vec2 v = fract( p ) - at;
	float d = length( v );
	float ring = d - age * 0.42;
	return v / max( d, 0.02 ) * sin( ring * 60.0 ) * exp( -ring * ring * 420.0 ) * ( 1.0 - age ) * smoothstep( 0.5, 0.34, d );
}
// El suelo: charcos y brillo. color, lo que ya tiene; w, dónde; n, hacia dónde mira; fine, con su relieve; eye, hacia la cámara.
vec3 xenxoGround( vec3 color, vec3 w, vec3 n, vec3 fine, vec3 eye, float dist ) {
	if ( n.y < 0.96 || w.y > xFloor.z || w.y < xFloor.y - 0.2 ) return color;
	float near = 1.0 - smoothstep( xFloor.w * 0.55, xFloor.w, dist );
	if ( near <= 0.0 ) return color;
	for ( int i = 0; i < ${DRY_MAX}; i ++ ) if ( w.x > xDry[ i ].x && w.z > xDry[ i ].y && w.x < xDry[ i ].z && w.z < xDry[ i ].w ) return color;
	float wet = xWet.x, puddle = 0.0;
	vec2 tilt = fine.xz * 0.10;
	if ( wet > 0.0 ) {
		// Donde el suelo está más bajo se junta el agua: con la lluvia, sube.
		float low = 0.62 * xenxoNoise( w.xz * 0.23 ) + 0.38 * xenxoNoise( w.xz * 0.81 + 17.0 );
		float level = mix( 0.99, 0.5, wet );
		puddle = smoothstep( level, level + 0.05, low );
		vec2 drops = xWet.y > 0.0 && dist < 26.0 ? ( xenxoDrops( w.xz * 1.6, xWet.z ) + xenxoDrops( w.xz * 2.3 + 5.3, xWet.z + 3.1 ) ) * xWet.y * 0.05 : vec2( 0.0 );
		vec2 swell = ( vec2( xenxoNoise( w.xz * 2.1 + xWet.z * 0.7 ), xenxoNoise( w.zx * 2.1 - xWet.z * 0.6 ) ) - 0.5 ) * 0.010;
		tilt = mix( tilt, drops + swell, puddle );
	}
	float gloss = mix( xWet.w, 1.0, max( puddle, wet * 0.45 ) );
	// Lo mojado absorbe más luz: el asfalto se oscurece.
	color *= 1.0 - 0.55 * wet * near * ( 0.45 + 0.55 * puddle );
	if ( gloss <= 0.0 ) return color;
	float fresnel = 0.04 + 0.96 * pow( 1.0 - clamp( eye.y, 0.0, 1.0 ), 5.0 );
	// Sin imagen: mirando hacia abajo, un charco devuelve el cielo; a lo lejos, los edificios de enfrente, que son mucho más oscuros.
	if ( xFloorTone.w < 0.5 ) return mix( color, xFloorTone.rgb * mix( 0.3, 1.0, smoothstep( 0.12, 0.6, eye.y ) ) + xenxoStreet( w ) * 0.12, clamp( xFloor.x * near * puddle * fresnel, 0.0, 1.0 ) );
	vec4 q = xFloorAt * vec4( w.x, xFloor.y, w.z, 1.0 );
	vec2 uv = q.xy / q.w + tilt * vec2( 1.0, 2.2 ) * ( 1.0 - 0.5 * smoothstep( 4.0, 40.0, dist ) );
	// Rugoso: el reflejo se estira a lo alto y se borra; en un charco, limpio.
	float rough = mix( mix( 1.0, 0.6, wet ), 0.0, puddle );
	vec3 seen;
	if ( rough > 0.02 ) {
		float lod = 3.2 * rough, step1 = 0.022 * rough;
		seen = textureLod( xFloorMap[ 0 ], uv, lod ).rgb * 0.28
			+ textureLod( xFloorMap[ 0 ], uv + vec2( 0.0, step1 ), lod ).rgb * 0.22
			+ textureLod( xFloorMap[ 0 ], uv - vec2( 0.0, step1 ), lod ).rgb * 0.22
			+ textureLod( xFloorMap[ 0 ], uv + vec2( 0.0, step1 * 2.3 ), lod + 0.7 ).rgb * 0.14
			+ textureLod( xFloorMap[ 0 ], uv - vec2( 0.0, step1 * 2.3 ), lod + 0.7 ).rgb * 0.14;
	} else seen = texture2D( xFloorMap[ 0 ], uv ).rgb;
	// La copia del canvas está ya como se ve: de vuelta a la luz que era.
	if ( xFloorTone.w > 1.5 ) seen = xenxoUnAces( pow( seen, vec3( 2.2 ) ) );
	float k = xFloor.x * near * gloss * mix( fresnel * 0.8 + 0.04, fresnel, puddle );
	return mix( color, seen, clamp( k, 0.0, 1.0 ) );
}
`;

/** Dónde está en el mundo lo que se pinta y hacia dónde mira (sin el mapa de normales). */
const WHERE = /* glsl */ `
	vec3 xenxoW = cameraPosition - vViewPosition * mat3( viewMatrix );
	vec3 xenxoN = nonPerturbedNormal * mat3( viewMatrix );
`;

/** El suelo mojado, con la luz ya hecha. */
const GROUND = /* glsl */ `
	if ( xFloor.x > 0.0 ) outgoingLight = xenxoGround( outgoingLight, xenxoW, xenxoN, normal * mat3( viewMatrix ), geometryViewDir * mat3( viewMatrix ), length( vViewPosition ) );
	if ( xBeam.w > 0.0 ) {
		vec4 xenxoB = xenxoBeams( xenxoW );
		outgoingLight = outgoingLight * ( 1.0 - xenxoB.a ) + xenxoB.rgb;
	}
`;

let patched = false;

/**
 * Añade todo esto a los materiales con luz de Three.js. Una vez, antes de que se compile ninguno. Los
 * materiales que retocan su shader (`onBeforeCompile`) siguen igual: sus `#include` están donde estaban.
 */
const ifLights = (kind: string) => `#if ( NUM_${kind}_LIGHTS > 0 ) && defined( RE_Direct )`;

/**
 * Las farolas y los rótulos del lugar (`light@1`), en un bucle de verdad y solo las que llegan a cada punto. Three.js
 * escribe la cuenta entera una vez por luz: con las quince de la plaza de noche, cada shader era enorme (en un PC de
 * verdad, el controlador de la gráfica se paraba un cuarto de segundo con cada uno, dos veces por segundo, durante
 * medio minuto) y cada píxel las echaba todas, también las que no le llegan. Se ve exactamente igual.
 */
const LAMPS = `${ifLights("POINT")}

	for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {

		vec3 xLampTo = pointLights[ i ].position - geometryPosition;
		float xLampReach = pointLights[ i ].distance;

		if ( xLampReach <= 0.0 || dot( xLampTo, xLampTo ) < xLampReach * xLampReach ) {

			getPointLightInfo( pointLights[ i ], geometryPosition, directLight );
			RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

		}

	}

#endif

`;

export function patchLit() {
  if (patched) return;
  patched = true;
  let begin = THREE.ShaderChunk.lights_fragment_begin;
  // La luz del sol es la primera direccional de la escena (World.tsx → Lighting).
  const dir = "getDirectionalLightInfo( directionalLight, directLight );";
  if (!begin.includes(dir)) throw new Error("lit.ts: Three.js ha cambiado las luces");
  begin = begin.replace(
    dir,
    `${dir}

		#if ( UNROLLED_LOOP_INDEX == 0 )
		if ( directLight.visible ) directLight.color *= xenxoSun( xenxoW, xenxoN );
		#endif`,
  );
  const sky = "irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );";
  if (!begin.includes(sky)) throw new Error("lit.ts: Three.js ha cambiado las luces");
  begin = begin.replace(
    sky,
    `${sky}

			#if ( UNROLLED_LOOP_INDEX == 0 )
			if ( xStreet[ 1 ].w > 0.0 ) irradiance += xenxoStreet( xenxoW );
			#endif`,
  );
  const from = begin.indexOf(ifLights("POINT")), to = begin.indexOf(ifLights("SPOT"));
  if (from < 0 || to < from) throw new Error("lit.ts: Three.js ha cambiado las luces");
  begin = begin.slice(0, from) + LAMPS + begin.slice(to);
  for (const id of ["physical", "standard", "lambert", "phong"] as const) {
    const lib = THREE.ShaderLib[id];
    lib.fragmentShader = lib.fragmentShader
      .replace("#include <common>", `#include <common>\n${PARS}`)
      .replace("#include <lights_fragment_begin>", `${WHERE}\n${begin}`)
      .replace("#include <opaque_fragment>", `${GROUND}\n#include <opaque_fragment>`);
    Object.assign(lib.uniforms, lit);
  }
}
