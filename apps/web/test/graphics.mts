/**
 * Prueba de lo que decide los gráficos, sin navegador: cuándo se baja un nivel porque el equipo no
 * aguanta (world/perf.ts) y qué se dibuja en cada equipo (world/graphics.ts).
 *
 *   npm run test:graphics -w @xenxo/web
 *
 * Lo de cada equipo se prueba en un proceso aparte por equipo (la detección se hace una vez).
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};

const DEVICE = process.env.XENXO_TEST_DEVICE;

if (!DEVICE) {
  {
    const THREE = await import("three");
    const { addText, cullTexts, isText, MIN_PX } = await import("../src/world/far-texts.ts");
    const scene = new THREE.Scene();
    const put = (z: number, fontSize: number, scale = 1) => {
      const t = Object.assign(new THREE.Object3D(), { fontSize });
      const g = new THREE.Group();
      g.position.z = z;
      g.scale.setScalar(scale);
      scene.add(g.add(t));
      addText(t);
      return t;
    };
    // Con 1080 píxeles de alto y 70° de ángulo, un metro a un metro ocupa 771: una letra de 0,48 m se lee hasta los 82 m.
    const px = 1080 / 2 / Math.tan((35 * Math.PI) / 180), reach = (0.48 * px) / MIN_PX;
    const near = put(reach * 0.9, 0.48), far = put(reach * 1.1, 0.48), big = put(reach * 1.9, 0.48, 2), gone = put(5, 0.2);
    scene.updateMatrixWorld();
    const seen = (t: InstanceType<typeof THREE.Object3D>) => t.layers.isEnabled(0);
    gone.layers.disable(0);
    gone.removeFromParent();
    cullTexts(0, 0, 0, px, 1000);
    check(seen(near) && !seen(far) && seen(big), `textos: el que no se lee no se dibuja (una letra de 48 cm, hasta ${reach.toFixed(0)} m), según lo que mide de verdad`);
    check(seen(gone) && !isText(gone) && isText(near), "el que sale de la escena se olvida y queda como estaba");
    cullTexts(0, 0, reach * 0.5, px, 1050);
    const early = seen(far);
    cullTexts(0, 0, reach * 0.5, px, 1300);
    check(!early && seen(far), "y al acercarse, vuelve (se repasa unas pocas veces por segundo)");
  }
  console.log("Que la gráfica no se quede atrás");
  {
    const { Pace, AHEAD, FULL } = await import("../src/world/pace.ts");
    type Mark = { at: number };
    /**
     * `secs` segundos en una pantalla de `hz`, con una gráfica que tarda `ms` en cada imagen (de una en una) y cuya
     * marca se ve `late` ms después de acabarla. Como en Chrome con Direct3D: cuando se le juntan 16, se para hasta
     * acabarlas todas.
     */
    const play = ({ hz, ms, late = 1, secs = 6, paced = true, dead = false }: { hz: number; ms: number; late?: number; secs?: number; paced?: boolean; dead?: boolean }) => {
      let now = 0, free = 0, most = 0, worst = 0, before = 0;
      const ends: number[] = [];
      const gl = {
        SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, UNSIGNALED: 3,
        fenceSync: () => ({ at: dead ? Infinity : free + late }) as Mark,
        getSyncParameter: (s: Mark) => (s.at <= now ? 4 : 3),
        deleteSync() {},
        flush() {},
      } as unknown as Parameters<InstanceType<typeof Pace>["ready"]>[0];
      const p = new Pace();
      const half = secs * 500;
      let images = 0;
      while (now < secs * 1000) {
        const waiting = ends.filter((e) => e > now).length;
        if (now > half) most = Math.max(most, waiting);
        if (waiting >= 16) now = free;
        if (!paced || p.ready(gl, now)) {
          free = Math.max(free, now) + ms;
          ends.push(free);
          p.sent(gl, now);
          if (now > half) {
            images++;
            worst = Math.max(worst, now - before);
          }
          before = now;
        }
        now += 1000 / hz;
      }
      return { fps: (images * 1000) / half, most, worst };
    };
    const was = play({ hz: 133, ms: 9.15, paced: false, secs: 12 }), is = play({ hz: 133, ms: 9.15, secs: 12 });
    check(was.worst > 100 && is.worst < 25 && is.most <= AHEAD, `a 133 Hz con 9 ms por imagen: sin parones (el rato más largo, de ${was.worst.toFixed(0)} a ${is.worst.toFixed(0)} ms) y nunca más de ${AHEAD} por acabar`);
    check(is.fps > (1000 / 9.15) * 0.95, `y a lo que da la gráfica (${is.fps.toFixed(0)} de ${(1000 / 9.15).toFixed(0)} por segundo)`);
    const slow = play({ hz: 60, ms: 50, secs: 12 });
    check(slow.fps > 19 && slow.worst < 70 && slow.most <= AHEAD, `con una gráfica muy justa (50 ms por imagen), seguidas y a lo que da (${slow.fps.toFixed(0)} por segundo)`);
    const easy = play({ hz: 133, ms: 5 }), tardy = play({ hz: 60, ms: 9, late: 45 });
    check(Math.round(easy.fps) === 133 && Math.round(tardy.fps) === 60, "si la gráfica llega, se dibujan todas (también donde las marcas se ven tarde)");
    const dead = play({ hz: 60, ms: 5, dead: true, secs: 12 });
    check(Math.round(dead.fps) === 60 && FULL > AHEAD, "y si las marcas no llegan nunca, a los pocos segundos se deja de contar");
  }
  const { FpsWatch, slowBelow, lowerDpr, MIN_DPR, MIN_UPSCALED_DPR, LateDecline, LATE_STRIKES } = await import("../src/world/perf.ts");
  type Watch = InstanceType<typeof FpsWatch>;
  /** `secs` segundos a `fps`. Devuelve cuántas veces ha pedido bajar y el reloj al acabar. */
  const run = (w: Watch, t: number, secs: number, fps: number, busy = false): [number, number] => {
    let asked = 0;
    const end = t + secs * 1000;
    for (; t < end; t += 1000 / fps) if (w.frame(t, busy)) asked++;
    return [asked, t];
  };

  console.log("Qué luces son de verdad");
  {
    const { placeOwned } = await import("../src/world/nearby.ts");
    check(placeOwned("system") && placeOwned("dst_abc123"), "las del lugar (el sistema o la ficha de un distrito): son siempre las mismas mientras se está en él");
    check(!placeOwned("prj_abc123") && !placeOwned("usr_abc123") && !placeOwned(""), "las de la gente (parcelas, zona de pruebas), no: cambiarían cuántas hay y, con ello, todos los shaders del lugar");
  }

  console.log("Cuándo se baja un nivel");
  {
    // Lo que fallaba: tras unos segundos yendo bien, el vigilante de antes dejaba de mirar para siempre.
    const w = new FpsWatch();
    let [a, t] = run(w, 0, 600, 60);
    check(a === 0, "diez minutos a 60 no bajan nada");
    const t0 = t;
    let when = -1;
    for (; t < t0 + 30_000 && when < 0; t += 1000 / 28) if (w.frame(t, false)) when = t - t0;
    check(when > 4000 && when < 9000, `y si después cae a 28 (un distrito pesado), baja a los ${(when / 1000).toFixed(1)} s`);
    [a, t] = run(w, t, 5, 28);
    check(a === 0, "tras bajar deja unos segundos para que el nivel nuevo se asiente");
    [a, t] = run(w, t, 10, 28);
    check(a === 1, "y si sigue sin llegar, baja otro");
  }
  {
    const w = new FpsWatch();
    let [a, t] = run(w, 0, 25, 6, true);
    check(a === 0, "mientras el lugar carga (a 6 por segundo durante 25 s) no baja");
    [a, t] = run(w, t, 60, 60);
    check(a === 0, "y al acabar de cargar, yendo bien, tampoco");
  }
  {
    // Tirones sueltos: un frame de 700 ms cada cinco segundos (un shader, el recolector de basura).
    const w = new FpsWatch();
    let t = 0, asked = 0;
    for (let k = 0; k < 24; k++) {
      const [a, t2] = run(w, t, 4.3, 60);
      asked += a;
      t = t2 + 700;
      if (w.frame(t, false)) asked++;
    }
    check(asked === 0, "los tirones sueltos no son un equipo que no aguanta");
  }
  {
    // La pestaña escondida un minuto y, al volver, todo bien.
    const w = new FpsWatch();
    let [a, t] = run(w, 0, 20, 60);
    t += 60_000;
    const [b] = run(w, t, 20, 60);
    check(a + b === 0, "volver de tener la pestaña escondida no cuenta");
  }
  {
    const cases: [string, number, number, boolean][] = [
      ["pantalla de 60 Hz a 50", 60, 50, false],
      ["pantalla de 60 Hz a 40", 60, 40, true],
      ["pantalla de 144 Hz a 100", 144, 100, false],
      ["pantalla de 144 Hz a 50", 144, 50, true],
      ["gafas a 72 Hz que se quedan en la mitad (36)", 72, 36, true],
      ["gafas a 90 Hz que se quedan en la mitad (45)", 90, 45, true],
      ["gafas a 90 Hz que van a 72", 90, 72, false],
    ];
    for (const [name, hz, fps, down] of cases) {
      const w = new FpsWatch();
      const [, t] = run(w, 0, 20, hz);
      const [a] = run(w, t, 12, fps);
      check(a > 0 === down, `${name}: ${down ? "baja" : "se queda"}`);
    }
    check(slowBelow(60) === 45 && slowBelow(72) === 50 && slowBelow(90) === 50 && slowBelow(120) === 60, "lo que pide cada pantalla");
  }
  {
    // Un equipo que nunca llega: no sabe cuánto da la pantalla, pero 30 es poco en todas.
    const w = new FpsWatch();
    const [a] = run(w, 0, 20, 30);
    check(a >= 1, "un equipo que va a 30 desde el principio baja");
  }

  console.log("Qué se hace cuando no aguanta");
  {
    // Bajar de nivel rehace la escena entera (con el mundo a la vista, un salto de toda la imagen):
    // antes, menos resolución, que no recompila nada.
    const steps = (base: number) => {
      const out: number[] = [];
      for (let d = base, n: number | null; (n = lowerDpr(base, d)) !== null; d = n) out.push(n);
      return out;
    };
    const one = steps(1), hi = steps(1.5), two = steps(2);
    check(one.length === 3 && one.every((d, i) => d < (i ? one[i - 1]! : 1)), `con resolución 1, tres escalones hacia abajo (${one.join(", ")})`);
    check([...one, ...hi, ...two].every((d) => d >= MIN_DPR), `nunca por debajo de ${MIN_DPR} (${hi.join(", ")} · ${two.join(", ")})`);
    check(lowerDpr(1, MIN_DPR) === null && lowerDpr(0.75, 0.6) === null, "con la mínima no queda más que bajar de nivel");
    check(lowerDpr(1.5, 1) === 0.9, "si ya va por debajo de un escalón, sigue desde donde está");
  }

  {
    // Y el nivel, al cruzar la próxima puerta (el viaje esconde el cambio)...
    const late = new LateDecline();
    check(!late.pending && !late.slow() && late.pending, "con la resolución mínima y sin llegar, la bajada espera a una puerta");
    check(late.travel() && !late.pending && !late.travel(), "y al cruzarla se hace (una vez)");
    // ...o ya, si no cruza ninguna y sigue sin llegar un buen rato.
    let now = -1;
    for (let k = 0; k <= LATE_STRIKES && now < 0; k++) if (late.slow()) now = k;
    check(now === LATE_STRIKES, `sin cruzar ninguna, a la ${LATE_STRIKES + 1}.ª vez que sigue sin llegar (unos ${LATE_STRIKES * 12} s después)`);
    late.slow();
    late.clear();
    check(!late.pending, "si el nivel lo cambia la persona, ya no espera nada");
  }

  console.log("Reescalar con FSR 1");
  {
    // Con la escena reescalada (world/fsr.ts) se baja un escalón más: la mitad de cada lado.
    const steps = (base: number) => {
      const out: number[] = [];
      for (let d = base, n: number | null; (n = lowerDpr(base, d, true)) !== null; d = n) out.push(n);
      return out;
    };
    const one = steps(1), hi = steps(1.5), two = steps(2);
    check(one.length === 4 && one[3] === 0.5, `con resolución 1, cuatro escalones, hasta la mitad (${one.join(", ")})`);
    check(two.at(-1) === 1 && hi.at(-1) === 0.75, `en pantallas densas, también hasta la mitad (${hi.join(", ")} · ${two.join(", ")})`);
    check([...one, ...hi, ...two].every((d) => d >= MIN_UPSCALED_DPR), `nunca por debajo de ${MIN_UPSCALED_DPR}`);
    check(lowerDpr(1, MIN_DPR) === null && lowerDpr(1, MIN_DPR, true) === 0.5, "donde sin reescalar ya no queda nada, con FSR 1 aún queda un escalón");
  }
  {
    const THREE = await import("three");
    const { scaledSize, viewportUnits, easuCon, rcasCon, holdUpscaler, upscalerReady } = await import("../src/world/fsr.ts");
    // La esquina en la que se dibuja la escena tiene que medir justo lo que dice FSR: Three.js pasa el
    // viewport a píxeles redondeando (setViewport) o truncando (setRenderTarget(null)).
    let bad = 0;
    for (const dpr of [0.5, 0.6, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.25, 2.625, 3, 3.5])
      for (let px = 1; px <= 4096; px += 7) {
        const v = viewportUnits(px, dpr) * dpr;
        if (Math.round(v) !== px || Math.floor(v) !== px) bad++;
      }
    check(bad === 0, "la esquina mide justo lo pedido, redondee o trunque Three.js, con cualquier resolución");
    const s = { x: 0, y: 0 };
    scaledSize(1920, 1080, 0.5, s);
    const half = s.x === 960 && s.y === 540;
    scaledSize(3, 5, 0.1, s);
    const tiny = s.x === 1 && s.y === 1;
    scaledSize(1081, 2259, 0.85, s);
    check(half && tiny && s.x === 919 && s.y === 1920, "la esquina: su parte de cada lado, al menos un píxel y nunca más que el canvas");
    // FsrEasuCon: el centro de cada píxel de la salida cae en su sitio de la entrada (centro a centro).
    const con = easuCon(960, 540, 1920, 1080, new THREE.Vector4());
    const at = (ip: number) => ip * con.x + con.z;
    check(Math.abs(at(0) - -0.25) < 1e-9 && Math.abs(at(1919) - 959.25) < 1e-9 && Math.abs(((1919 + 0.5) * 0.5 - 0.5) - at(1919)) < 1e-9, "EASU: de cada píxel del canvas, su sitio en la escena (como FsrEasuCon)");
    check(Math.abs(rcasCon(0.25) - 0.8409) < 1e-3 && rcasCon(0) === 1, "RCAS: lo que afina, como FsrRcasCon");
    const none = upscalerReady();
    const a = holdUpscaler(), b = holdUpscaler();
    a();
    a();
    const one = upscalerReady();
    b();
    check(!none && one && !upscalerReady(), "con quien reescale montado (aunque vaya a un frame por segundo) baja la escena; sin nadie, el canvas, como antes");
  }

  for (const device of ["phone", "quest", "desktop"]) {
    const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, XENXO_TEST_DEVICE: device }, encoding: "utf8" });
    process.stdout.write(out);
    fails += (out.match(/✗/g) ?? []).length;
  }
  console.log(fails ? `\n${fails} fallo(s)` : "\ngráficos: todo bien");
  process.exit(fails ? 1 : 0);
} else {
  /* --- Un equipo de mentira: lo justo que mira detectGpu() --- */
  const UA = {
    phone: "Mozilla/5.0 (Linux; Android 14; SM-A556B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
    quest: "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/36.0 Chrome/130.0.0.0 VR Safari/537.36",
    desktop: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  }[DEVICE]!;
  const RENDERER = { phone: "Mali-G68 MC4", quest: "Adreno (TM) 740", desktop: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)" }[DEVICE]!;
  const g = globalThis as Record<string, unknown>;
  Object.defineProperty(g, "navigator", { value: { userAgent: UA, deviceMemory: 8, hardwareConcurrency: 8 }, configurable: true });
  g.matchMedia = (q: string) => ({ matches: DEVICE === "phone" && q.includes("coarse") });
  g.document = {
    createElement: () => ({
      getContext: () => ({ getExtension: (n: string) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 1 } : null), getParameter: () => RENDERER }),
    }),
  };
  const { FEATURES, graphics, detectGpu, TIERS } = await import("../src/world/graphics.ts");

  const gpu = detectGpu();
  console.log(`Qué se dibuja: ${DEVICE} (${gpu.tier}, ${gpu.reason})`);
  const first = graphics.features;
  check(graphics.features === first && graphics.features === graphics.features, "leer lo que se dibuja da siempre el mismo objeto (si no, la escena entera se rehacía)");
  if (DEVICE === "desktop") {
    check(first === FEATURES[gpu.tier], "un escritorio lleva la tabla tal cual");
    check(TIERS.every((t, i) => i === 0 || FEATURES[t].crowd >= FEATURES[TIERS[i - 1]!].crowd) && FEATURES.low.crowd >= 4, "a más nivel, a más gente se dibuja a cada frame");
    check(!graphics.canvasAA, "el canvas va sin MSAA (el suavizado lo pone el post-proceso)");
    graphics.setXrCapable(true);
    check(graphics.canvasAA, "salvo que el equipo pueda entrar en VR: dentro de las gafas es el único suavizado");
    check(TIERS.every((t) => FEATURES[t].upscale === (t === "low" ? "easu" : "fsr")) && graphics.upscale === "fsr", "FSR 1 entero (EASU y RCAS) en todos los niveles; en el ligero, solo EASU (una pasada)");
    // La resolución: automática (la baja el monitor) o la de Ajustes.
    check(graphics.scalePref === "auto" && graphics.renderScale === 1, "de entrada, la escena entera");
    graphics.autoScale = 0.6;
    check(graphics.renderScale === 0.6, "en automático, la que pone el monitor");
    graphics.setScalePref("75");
    check(graphics.renderScale === 0.75 && graphics.autoScale === 1, "con una fija, esa (y lo del monitor se olvida)");
    graphics.setScalePref("100");
    check(graphics.renderScale === 1, "al 100 %, entera");
    graphics.setScalePref("auto");
    graphics.autoScale = 0.72;
    graphics.setPref("high");
    check(graphics.autoScale === 1, "elegir el nivel también la deja entera");
    graphics.setPref("auto");
    graphics.setScalePref("50");
    graphics.upscaleBroken = true;
    check(graphics.upscale === null && graphics.renderScale === 1, "si el reescalado falla en el equipo, la escena va entera (y lo que baja es el canvas)");
    graphics.upscaleBroken = false;
    // El aspecto píxel: el mismo camino que el reescalado, con su pasada, y píxeles del mismo tamaño en pantalla.
    graphics.setLook("pixel");
    check(graphics.upscale === "pixel" && graphics.sceneScale(1) === 1 / 3 && graphics.sceneScale(2) === 1 / 6 && graphics.sceneScale(2.625) === 1 / 8, "aspecto píxel: la escena a píxeles enteros de unos 3 px de CSS, con la resolución que tenga el canvas");
    check(graphics.renderScale === 0.5, "sin olvidar la resolución elegida, para cuando se quite");
    graphics.upscaleBroken = true;
    check(graphics.upscale === null && graphics.sceneScale(1) === 1, "sin copia del lienzo no hay píxeles: la escena entera");
    graphics.upscaleBroken = false;
    graphics.setLook("normal");
    check(graphics.upscale === "fsr" && graphics.sceneScale(1) === 0.5, "y con el normal vuelve lo de antes");
    graphics.setLook("pixel");
    graphics.setXR(true);
    const xr = graphics.features;
    check(xr.antialias && !xr.post && !xr.bloom && xr.rain === 0, "en VR: MSAA, sin post-proceso y sin gotas");
    check(xr.shadows === 0 && !xr.sunSoft && xr.haze === 0 && xr.mirror === 0, "y de la luz del lugar, solo las sombras de su mapa, con una muestra: ni el lugar dibujado dos veces ni haces");
    check(xr.upscale === null && graphics.upscale === null && graphics.renderScale === 1, "en VR no se reescala (lo hace el visor), aunque en Ajustes ponga 50 %");
    check(graphics.sceneScale(1) === 1, "ni se ve en píxeles");
    check(graphics.features === xr, "y el mismo objeto cada vez");
    check(TIERS.indexOf(graphics.tier) <= TIERS.indexOf("medium"), "en VR, como mucho el nivel medio");
    graphics.setXR(false);
    check(graphics.features === first && graphics.renderScale === 0.5 && graphics.upscale === "pixel", "al salir de la VR vuelve lo de antes");
    graphics.setLook("normal");
    graphics.setScalePref("auto");
    // Si no llega, lo primero que se quita es el reflejo del suelo (World.tsx, FpsGuard); y elegir el nivel lo devuelve.
    graphics.mirrorOff = true;
    check(graphics.features === first, "quitar el reflejo del suelo no rehace nada (los charcos siguen, sin imagen)");
    graphics.setPref("auto");
    check(!graphics.mirrorOff, "y vuelve al elegir el nivel");
    // Bajar de nivel no cambia el tamaño del canvas: se vaciaría con la escena a la vista.
    check(graphics.canvasDpr(first) === first.dpr, "el canvas, con la resolución del nivel");
    const before = graphics.tier;
    graphics.decline(1.25);
    check(TIERS.indexOf(graphics.tier) === TIERS.indexOf(before) - 1 && graphics.canvasDpr(graphics.features) === 1.25 && graphics.dprRetry, "al bajar de nivel el canvas se queda con la que tenía (y luego se prueba la del nivel nuevo)");
    graphics.setPref("auto");
    check(graphics.features === first && graphics.canvasDpr(first) === first.dpr && !graphics.dprRetry, "elegir el nivel lo deja todo como al principio");
  } else {
    check(gpu.portable, "es un equipo de los que van sin efectos de pantalla completa");
    check(graphics.canvasAA, "el canvas va con MSAA en todos los niveles (no se recrea al bajar de nivel)");
    for (const tier of TIERS) {
      graphics.setPref(tier);
      const f = graphics.features;
      check(f === graphics.features && f.antialias && !f.post && !f.bloom && !f.pointLights && f.lightPools, `«${tier}»: MSAA, sin post-proceso ni luces puntuales, y el mismo objeto cada vez`);
      check(f.sunMap <= 2048 && (DEVICE === "quest" || f.sunMap > 0) && f.shadows === 0 && f.haze <= 5 && !f.mirrorAll, `«${tier}»: sombras del sol, las del mapa del lugar (${f.sunMap}); nada de mapas en cada imagen`);
      check(f.upscale === (tier === "low" ? "easu" : "fsr"), `«${tier}»: reescala con ${f.upscale === "easu" ? "EASU (una pasada)" : "FSR 1 entero"}`);
    }
    graphics.setPref("auto");
    check(graphics.features === first, "y de vuelta en automático, el objeto de antes");
    check(first.crowd >= 3 && first.crowd <= 6, `entre mucha gente, a cada frame solo las ${first.crowd} personas más cercanas`);
    if (DEVICE === "quest") {
      graphics.setXR(true);
      const xr = graphics.features;
      check(xr === graphics.features && xr.rain === 0 && xr.clipFps === 0 && xr.dpr[1] === 1 && xr.upscale === null, "dentro de las gafas: sin gotas, sin grabar, a resolución nativa y sin reescalar, y el mismo objeto cada vez");
      check(xr.sunMap === 2048 && !xr.sunSoft && xr.haze === 0 && xr.mirror === 0, "con las sombras del sol del lugar (una muestra), sin haces y con los charcos sin imagen");
      graphics.setXR(false);
    }
  }
  process.exit(0);
}
