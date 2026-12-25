/**
 * Lo que suena en una torre (§9 undecies), sintetizado como lo demás (Web Audio, sin archivos) y por la
 * misma salida que el ambiente: los botes (un muelle, un cojín, un hornillo, un pato, el timbre del
 * despertador, el tostador o un cohete), lo que cruje y se cae, los agarrones y los rebotes, el cable de la
 * tirolina y el viento en los oídos, que crece con lo deprisa que vas o caes.
 */
import { ambient } from "../ambient-audio";
import type { BounceSound } from "./physics";

type Out = NonNullable<ReturnType<typeof ambient.output>>;

function noise(o: Out, t: number, type: BiquadFilterType, hz: number, q: number, gain: number, dur: number, to?: number, attack = 0.01) {
  const src = o.ctx.createBufferSource();
  src.buffer = o.noise;
  const f = o.ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(hz, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  f.Q.value = q;
  const g = o.ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + Math.min(attack, dur * 0.4));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(o.out);
  src.start(t, Math.random() * 3, dur + 0.05);
}

function tone(o: Out, t: number, type: OscillatorType, from: number, to: number, gain: number, dur: number, attack = 0.006) {
  const s = o.ctx.createOscillator();
  s.type = type;
  s.frequency.setValueAtTime(from, t);
  if (to !== from) s.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = o.ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(g).connect(o.out);
  s.start(t);
  s.stop(t + dur + 0.03);
  return s;
}

/** Un muelle: una nota que tiembla cada vez más deprisa y más flojo. */
function boing(o: Out, t: number, hz: number, gain: number, dur: number) {
  const s = tone(o, t, "triangle", hz, hz * 1.55, gain, dur);
  const v = o.ctx.createOscillator();
  v.frequency.setValueAtTime(9, t);
  v.frequency.linearRampToValueAtTime(26, t + dur);
  const d = o.ctx.createGain();
  d.gain.setValueAtTime(hz * 0.32, t);
  d.gain.exponentialRampToValueAtTime(1, t + dur);
  v.connect(d).connect(s.frequency);
  v.start(t);
  v.stop(t + dur + 0.03);
}

/** Un bote: a qué suena y con cuánta fuerza (m/s hacia arriba). */
export function bounceSound(kind: BounceSound | undefined, up: number) {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  const k = Math.min(1, 0.45 + up / 26);
  noise(o, t, "lowpass", 420, 0.7, 0.4 * k, 0.12);
  switch (kind) {
    case "soft":
      tone(o, t, "sine", 120, 58, 0.55 * k, 0.24);
      noise(o, t + 0.02, "bandpass", 700, 0.8, 0.16 * k, 0.3, 1500, 0.08);
      break;
    case "hot":
      noise(o, t, "highpass", 3800, 0.6, 0.3 * k, 0.55, 6500, 0.02);
      boing(o, t, 210, 0.16 * k, 0.4);
      break;
    case "squeak":
      tone(o, t, "square", 620, 1250, 0.075, 0.12);
      tone(o, t + 0.14, "square", 1180, 540, 0.065, 0.17);
      break;
    case "bell":
      for (let i = 0; i < 5; i++) tone(o, t + i * 0.055, "sine", i % 2 ? 1980 : 1760, i % 2 ? 1980 : 1760, 0.12, 0.34);
      tone(o, t, "sine", 3520, 3520, 0.05, 0.7);
      boing(o, t, 240, 0.14 * k, 0.45);
      break;
    case "toaster":
      noise(o, t, "bandpass", 2400, 3, 0.3 * k, 0.07);
      boing(o, t, 260, 0.2 * k, 0.45);
      tone(o, t + 0.06, "sine", 2093, 2093, 0.1, 0.8);
      break;
    case "rocket":
      noise(o, t, "lowpass", 500, 0.8, 0.8, 1.15, 1900, 0.03);
      tone(o, t, "sawtooth", 70, 160, 0.1, 0.9);
      tone(o, t + 0.05, "sine", 700, 2300, 0.05, 0.9, 0.1);
      break;
    default:
      boing(o, t, 165 + up * 6, 0.26 * k, 0.55);
  }
}

/** Algo empieza a ceder. */
export function creak() {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  for (let i = 0; i < 4; i++) noise(o, t + i * 0.07 + Math.random() * 0.02, "bandpass", 900 + Math.random() * 700, 9, 0.35, 0.05);
  tone(o, t, "sawtooth", 140, 190, 0.035, 0.32);
}

/** Se ha caído. */
export function crack() {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  noise(o, t, "bandpass", 1500, 1.2, 0.5, 0.09);
  tone(o, t, "sine", 150, 60, 0.4, 0.16);
  tone(o, t + 0.08, "sine", 620, 150, 0.05, 0.8, 0.04);
}

/** Un péndulo le ha dado: un golpe hueco. */
export function bonk() {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  tone(o, t, "sine", 190, 80, 0.8, 0.22);
  tone(o, t, "triangle", 520, 300, 0.16, 0.12);
  noise(o, t, "lowpass", 900, 0.8, 0.5, 0.08);
}

let lastTouch = 0;
/** Las manos o los pies en algo: agarrarse, trepar, rebotar en una pared, saltar una valla. */
export function touchSound(kind: "grab" | "kick" | "wall" | "slide") {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  if (t - lastTouch < 0.06) return;
  lastTouch = t;
  const p = 0.9 + Math.random() * 0.25;
  if (kind === "grab") {
    tone(o, t, "sine", 210 * p, 120 * p, 0.2, 0.07);
    noise(o, t, "bandpass", 1500 * p, 1.4, 0.16, 0.05);
  } else if (kind === "kick") {
    tone(o, t, "sine", 150 * p, 70 * p, 0.42, 0.11);
    noise(o, t, "bandpass", 850 * p, 1, 0.3, 0.07);
    noise(o, t + 0.03, "bandpass", 600, 1.1, 0.13, 0.2, 1700, 0.05);
  } else if (kind === "wall") {
    tone(o, t, "sine", 160 * p, 95 * p, 0.24, 0.07);
    noise(o, t, "bandpass", 1000 * p, 1.2, 0.17, 0.06);
  } else noise(o, t, "bandpass", 900 * p, 0.9, 0.2, 0.32, 500, 0.04);
}

/** Se ha llegado a un rellano (`n`, cuántos escenarios): un arpegio que sube con ellos. Arriba del todo, más largo. */
export function stageSound(n: number, top = false) {
  const o = ambient.output();
  if (!o) return;
  const t = o.ctx.currentTime;
  const base = 392 * Math.pow(2, Math.min(5, n) / 6);
  const notes = top ? [0, 4, 7, 12, 16, 19, 24] : [0, 4, 7, 12];
  notes.forEach((s, i) => {
    const hz = base * Math.pow(2, s / 12);
    tone(o, t + i * 0.085, "triangle", hz, hz, 0.15, top ? 0.9 : 0.4);
    tone(o, t + i * 0.085, "sine", hz * 2, hz * 2, 0.045, 0.3);
  });
}

/**
 * El aire en los oídos: un ruido en bucle que se abre con la velocidad (corriendo casi nada; en la
 * tirolina, en un ventilador o cayendo, mucho), y el cable zumbando. Uno solo, montado al llegar a la
 * torre y parado al irse; cada frame solo se mueven sus mandos.
 */
export class AirNoise {
  private o: Out | null = null;
  private src: AudioBufferSourceNode | null = null;
  private f: BiquadFilterNode | null = null;
  private g: GainNode | null = null;
  private hum: OscillatorNode | null = null;
  private hg: GainNode | null = null;
  private last = -1;

  /** `air` (0–1): cuánto sopla; `zip` (m/s): a cuánto va por el cable (0: en ninguno). */
  set(air: number, zip: number) {
    const o = ambient.output();
    if (!o) {
      this.stop();
      return;
    }
    if (this.o?.ctx !== o.ctx) this.stop();
    if (!this.src) {
      if (air < 0.02 && !zip) return;
      this.o = o;
      this.src = o.ctx.createBufferSource();
      this.src.buffer = o.noise;
      this.src.loop = true;
      this.f = o.ctx.createBiquadFilter();
      this.f.type = "bandpass";
      this.f.Q.value = 0.6;
      this.g = o.ctx.createGain();
      this.g.gain.value = 0;
      this.src.connect(this.f).connect(this.g).connect(o.out);
      this.src.start();
      this.hum = o.ctx.createOscillator();
      this.hum.type = "sawtooth";
      this.hg = o.ctx.createGain();
      this.hg.gain.value = 0;
      this.hum.connect(this.hg).connect(o.out);
      this.hum.start();
    }
    const t = o.ctx.currentTime;
    // Unas quince veces por segundo: más no se nota.
    if (t - this.last < 0.06) return;
    this.last = t;
    const a = Math.min(1, Math.max(0, air));
    this.g!.gain.setTargetAtTime(a * a * 0.85, t, 0.09);
    this.f!.frequency.setTargetAtTime(320 + a * 1250, t, 0.12);
    this.hg!.gain.setTargetAtTime(zip ? 0.035 : 0, t, 0.05);
    this.hum!.frequency.setTargetAtTime(70 + zip * 16, t, 0.08);
  }

  stop() {
    if (!this.src) return;
    try {
      this.src.stop();
      this.hum?.stop();
    } catch {
      // Ya estaba parado (el contexto de audio se cerró).
    }
    this.src.disconnect();
    this.g?.disconnect();
    this.hum?.disconnect();
    this.hg?.disconnect();
    this.src = this.hum = null;
    this.o = null;
  }
}
