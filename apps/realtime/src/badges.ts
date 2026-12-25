/**
 * Insignias de las actividades del sistema. Se ganan en los distritos (búsquedas, carreras y el
 * tablero) y se guardan en el Directory. Nunca las dice el cliente: el Worker las comprueba con lo
 * que guarda cada distrito (activityOf) antes de darlas.
 */

export interface Badge {
  id: string;
  /** Distrito donde se gana (su chunk sale de districts.ts); `xenxo`: en cualquiera (`ACROSS`). */
  district: string;
  rule:
    | { kind: "hunt"; key: string }
    | { kind: "race"; key: string; under_ms?: number }
    | { kind: "points"; key: string; total: number }
    /** Lo más alto que ha subido una torre (`climb@1`), en metros y en un día. */
    | { kind: "height"; key: string; metres: number }
    /** Primeros pasos: algo encontrado y una carrera terminada, en los distritos que sea. */
    | { kind: "first" };
  /** En castellano e inglés y, si lo tiene, en portugués (si no, la web lo enseña en inglés). */
  name: { es: string; en: string; pt?: string };
  desc: { es: string; en: string; pt?: string };
  color: string;
}

/** El «distrito» de las insignias que se ganan en cualquiera. */
export const ACROSS = "xenxo";

export const BADGES: Badge[] = [
  {
    id: "primeros_pasos",
    district: ACROSS,
    rule: { kind: "first" },
    name: { es: "Primeros pasos", en: "First Steps", pt: "Primeiros passos" },
    desc: { es: "Cruzó una puerta del nexo, encontró algo escondido y terminó una carrera.", en: "Went through a nexus gate, found something hidden and finished a race.", pt: "Atravessou uma porta do nexo, encontrou algo escondido e terminou uma corrida." },
    color: "#a26bff",
  },
  {
    id: "cero_rastro",
    district: "cero",
    rule: { kind: "hunt", key: "system:rastro" },
    name: { es: "Rastro de datos", en: "Data Trail", pt: "Rastro de dados" },
    desc: { es: "Encontró los 12 registros de Xen en Distrito Cero.", en: "Found Xen's 12 logs in District Zero.", pt: "Encontrou os 12 registros de Xen no Distrito Zero." },
    color: "#ff4fd8",
  },
  {
    id: "arcade_monedas",
    district: "arcade",
    rule: { kind: "hunt", key: "system:monedas" },
    name: { es: "Cazamonedas", en: "Coin Hunter", pt: "Caça-moedas" },
    desc: { es: "Recogió las 50 monedas de Arcade.", en: "Collected all 50 coins in Arcade.", pt: "Pegou as 50 moedas do Arcade." },
    color: "#ffd54f",
  },
  {
    id: "arcade_circuito",
    district: "arcade",
    rule: { kind: "race", key: "system:circuito" },
    name: { es: "Circuito Neón", en: "Neon Circuit", pt: "Circuito Neon" },
    desc: { es: "Terminó el Circuito Neón.", en: "Finished the Neon Circuit.", pt: "Terminou o Circuito Neon." },
    color: "#4fa3ff",
  },
  {
    id: "arcade_piloto",
    district: "arcade",
    rule: { kind: "race", key: "system:circuito", under_ms: 80_000 },
    name: { es: "Piloto de neón", en: "Neon Racer", pt: "Piloto de neon" },
    desc: { es: "Hizo el Circuito Neón en menos de 1:20.", en: "Ran the Neon Circuit in under 1:20.", pt: "Fez o Circuito Neon em menos de 1:20." },
    color: "#36d9ff",
  },
  {
    id: "arcade_gp",
    district: "arcade",
    rule: { kind: "race", key: "system:gp" },
    name: { es: "Gran Premio Neón", en: "Neon Grand Prix", pt: "Grande Prêmio Neon" },
    desc: { es: "Terminó una carrera del Gran Premio Neón, con su looping y su salto.", en: "Finished a Neon Grand Prix race, loop and jump included.", pt: "Terminou uma corrida do Grande Prêmio Neon, com o looping e o salto." },
    color: "#ff4fd8",
  },
  {
    id: "arcade_as",
    district: "arcade",
    // (1:12: hay que ir a fondo, sin frenar y pisando las placas de turbo. Frenando en las curvas,
    // con el teclado, salen 1:19; un trazado perfecto frenando, 1:12 justo: ver test/race.mts.)
    rule: { kind: "race", key: "system:gp", under_ms: 72_000 },
    name: { es: "As del volante", en: "Ace Driver", pt: "Ás do volante" },
    desc: { es: "Hizo las dos vueltas del Gran Premio Neón en menos de 1:12.", en: "Drove both laps of the Neon Grand Prix in under 1:12.", pt: "Fez as duas voltas do Grande Prêmio Neon em menos de 1:12." },
    color: "#ffd54f",
  },
  {
    id: "arcade_vertigo",
    district: "arcade",
    rule: { kind: "race", key: "system:vertigo" },
    name: { es: "Circuito Vértigo", en: "Vertigo Circuit", pt: "Circuito Vertigem" },
    desc: { es: "Terminó una carrera del Circuito Vértigo, la pista del cielo.", en: "Finished a race on the Vertigo Circuit, the track in the sky.", pt: "Terminou uma corrida do Circuito Vertigem, a pista do céu." },
    color: "#36d9ff",
  },
  {
    id: "arcade_sinred",
    district: "arcade",
    // (1:20: una carrera limpia y con ritmo. Con el teclado, frenando donde toca y sin caerse, 1:19;
    // cada caída cuesta unos seis segundos: ver test/vertigo.mts.)
    rule: { kind: "race", key: "system:vertigo", under_ms: 80_000 },
    name: { es: "Sin red", en: "No Net", pt: "Sem rede" },
    desc: { es: "Hizo las tres vueltas del Circuito Vértigo en menos de 1:20.", en: "Drove all three laps of the Vertigo Circuit in under 1:20.", pt: "Fez as três voltas do Circuito Vertigem em menos de 1:20." },
    color: "#ff4f6d",
  },
  {
    id: "pixel_sprites",
    district: "pixel",
    rule: { kind: "hunt", key: "system:sprites" },
    name: { es: "Buscasprites", en: "Sprite Seeker", pt: "Caça-sprites" },
    desc: { es: "Encontró los 16 sprites de Píxel.", en: "Found all 16 sprites in Pixel.", pt: "Encontrou os 16 sprites de Pixel." },
    color: "#6dff8a",
  },
  {
    id: "pixel_tablero",
    district: "pixel",
    rule: { kind: "points", key: "system:tablero", total: 10 },
    name: { es: "Pies rápidos", en: "Quick Feet", pt: "Pés rápidos" },
    desc: { es: "Sumó 10 puntos en la plaza tablero.", en: "Scored 10 points on the tile plaza.", pt: "Somou 10 pontos na praça tabuleiro." },
    color: "#a26bff",
  },
  {
    id: "vertical_pilla",
    district: "vertical",
    rule: { kind: "points", key: "system:pilla", total: 1 },
    name: { es: "Inalcanzable", en: "Untouchable", pt: "Inalcançável" },
    desc: { es: "Ganó una ronda de pilla-pilla por las azoteas de Vertical.", en: "Won a round of tag across the rooftops of Vertical.", pt: "Ganhou uma rodada de pega-pega pelos telhados de Vertical." },
    color: "#ff4f8b",
  },
  {
    id: "cero_infeccion",
    district: "cero",
    rule: { kind: "points", key: "system:infeccion", total: 1 },
    name: { es: "Paciente Cero", en: "Patient Zero", pt: "Paciente Zero" },
    desc: { es: "Ganó una ronda de Infección en Distrito Cero: aguantó hasta el final o fue quien más contagió.", en: "Won a round of Infection in District Zero: lasted to the end or infected the most.", pt: "Ganhou uma rodada de Infecção no Distrito Zero: aguentou até o fim ou foi quem mais contagiou." },
    color: "#6dff8a",
  },
  {
    id: "vertical_azoteas",
    district: "vertical",
    rule: { kind: "race", key: "system:azoteas" },
    name: { es: "Por los tejados", en: "Rooftop Runner", pt: "Pelos telhados" },
    desc: { es: "Terminó la Ruta de las Azoteas de Vertical.", en: "Finished the Rooftop Run in Vertical.", pt: "Terminou a Rota dos Telhados de Vertical." },
    color: "#ff7a45",
  },
  {
    id: "vertical_banderines",
    district: "vertical",
    rule: { kind: "hunt", key: "system:banderines" },
    name: { es: "Cazabanderines", en: "Pennant Hunter", pt: "Caça-bandeirinhas" },
    desc: { es: "Encontró los 8 banderines de Vertical.", en: "Found all 8 pennants in Vertical.", pt: "Encontrou as 8 bandeirinhas de Vertical." },
    color: "#ffb347",
  },
  {
    id: "vertical_aguja",
    district: "vertical",
    rule: { kind: "race", key: "system:nivel5" },
    name: { es: "La Aguja", en: "The Needle", pt: "A Agulha" },
    desc: { es: "Subió la Aguja, el nivel 5 de Vertical.", en: "Climbed the Needle, level 5 in Vertical.", pt: "Subiu a Agulha, o nível 5 de Vertical." },
    color: "#ff5a7a",
  },
  {
    id: "vertical_salto",
    district: "vertical",
    rule: { kind: "race", key: "system:nivel6" },
    name: { es: "Salto de fe", en: "Leap of Faith", pt: "Salto de fé" },
    desc: { es: "Terminó Salto de fe, el nivel 6 de Vertical.", en: "Finished Leap of Faith, level 6 in Vertical.", pt: "Terminou Salto de fé, o nível 6 de Vertical." },
    color: "#c45aff",
  },
  {
    id: "vertical_trastos",
    district: "vertical",
    rule: { kind: "height", key: "system:trastorre", metres: 80 },
    name: { es: "Entre trastos", en: "Junk Climber", pt: "Entre tralhas" },
    desc: { es: "Pasó de los 80 metros de La Trastorre, en Vertical, sin montacargas.", en: "Climbed past 80 metres on The Junkspire, in Vertical, without the hoist.", pt: "Passou dos 80 metros d'A Trastorre, em Vertical, sem elevador." },
    color: "#ffc83d",
  },
  {
    id: "vertical_trastorre",
    district: "vertical",
    rule: { kind: "race", key: "system:trastorre" },
    name: { es: "La Trastorre", en: "The Junkspire", pt: "A Trastorre" },
    desc: { es: "Subió los 200 metros de La Trastorre y se sentó arriba del todo.", en: "Climbed all 200 metres of The Junkspire and took a seat at the top.", pt: "Subiu os 200 metros d'A Trastorre e se sentou lá no topo." },
    color: "#ff8a3d",
  },
  {
    id: "vertical_sinvertigo",
    district: "vertical",
    // (6:00: sin caídas grandes. Un robot que no falla la sube en dos minutos y medio: test/climb.mts.)
    rule: { kind: "race", key: "system:trastorre", under_ms: 360_000 },
    name: { es: "Sin vértigo", en: "No Vertigo", pt: "Sem vertigem" },
    desc: { es: "Subió La Trastorre en menos de 6 minutos.", en: "Climbed The Junkspire in under 6 minutes.", pt: "Subiu A Trastorre em menos de 6 minutos." },
    color: "#ff3d81",
  },
  {
    id: "vertical_retos",
    district: "vertical",
    rule: { kind: "hunt", key: "system:retos" },
    name: { es: "Tryhard", en: "Tryhard", pt: "Tryhard" },
    desc: { es: "Encontró los 6 retos escondidos de Vertical.", en: "Found the 6 hidden challenges in Vertical.", pt: "Encontrou os 6 desafios escondidos de Vertical." },
    color: "#ff9f1a",
  },
];

/** Lo que un distrito guarda de una cuenta (ChunkRoom.activityOf), lo justo para las reglas. */
export interface ActivityOf {
  collected: { set_key: string }[];
  hunts_completed: { set_key: string }[];
  best_times: { race_key: string; ms: number }[];
  daily_points: { board_key: string; points: number }[];
}

/** Insignias que cumple una cuenta en un distrito, según lo que guarda ese distrito. */
export function earnedIn(district: string, a: ActivityOf): string[] {
  const out: string[] = [];
  for (const b of BADGES) {
    if (b.district !== district) continue;
    const r = b.rule;
    if (r.kind === "hunt" && a.hunts_completed.some((h) => h.set_key === r.key)) out.push(b.id);
    if (r.kind === "race" && a.best_times.some((t) => t.race_key === r.key && (r.under_ms === undefined || t.ms < r.under_ms))) out.push(b.id);
    if (r.kind === "height" && a.daily_points.some((p) => p.board_key === r.key && p.points >= r.metres)) out.push(b.id);
    if (r.kind === "points" && a.daily_points.filter((p) => p.board_key === r.key).reduce((s, p) => s + p.points, 0) >= r.total) out.push(b.id);
  }
  return out;
}

/**
 * Las que se ganan en cualquier distrito (`ACROSS`), con lo que guarda cada uno: `all` es lo de
 * todos los distritos que se han podido preguntar.
 */
export function earnedAcross(all: ActivityOf[]): string[] {
  const found = all.some((a) => a.collected.length > 0);
  const raced = all.some((a) => a.best_times.length > 0);
  return BADGES.filter((b) => b.district === ACROSS && b.rule.kind === "first" && found && raced).map((b) => b.id);
}

/** Ficha pública de una insignia (para el carné y el panel). */
export function badgeInfo(id: string, earned_at: number) {
  const b = BADGES.find((x) => x.id === id);
  return b ? { id, name: b.name, desc: b.desc, color: b.color, district: b.district, earned_at } : null;
}
