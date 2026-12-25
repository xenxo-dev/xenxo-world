/**
 * De dónde sale cada trasto de La Trastorre (tools/forge/trastos.py): su modelo de Poly Haven (CC0) y
 * cómo se prepara. `only`: qué materiales del modelo se usan (si trae varias piezas); `drop`: los que
 * sobran (los cristales: se ve el interior); `tris`: triángulos de cada nivel (detallado, ligero, de
 * lejos); `metal`: con brillo de metal; `paint`: el color al que
 * pasa lo que está pintado de rojo; `part`: solo esa pieza (o `node`, por su nombre; `raw`:
 * como está modelada, sin la postura en que viene); `lay`: tumbarlo; `patch`: letras que se tapan con el
 * trozo de al lado.
 */
const BOX = [420, 160, 36];
const FURN = [900, 340, 80];
const ORG = [2000, 640, 140];

export const CATALOG = {
  // El trastero
  suitcase_a: { id: "vintage_suitcase", only: /_01$/, tris: [1300, 420, 60] },
  suitcase_b: { id: "vintage_suitcase", only: /_02$/, tris: [1300, 420, 60] },
  cardboard_box: { id: "cardboard_box_01", tris: [620, 200, 36] },
  crate: { id: "wooden_crate_02", tris: [900, 320, 60], patch: [[18, 735, 132, 130, 18, 604], [250, 745, 125, 125, 250, 612]] },
  cement_bag: { id: "cement_bag", tris: [700, 260, 60] },
  tyre: { id: "old_tyre", tris: [1300, 480, 120] },
  barrel: { id: "Barrel_01", tris: [900, 340, 90] },
  daybed: { id: "vintage_day_bed", tris: [1500, 560, 140] },
  hutch: { id: "painted_wooden_cabinet_02", tris: [966, 460, 80] },
  table_blue: { id: "painted_wooden_table", tris: [600, 330, 80] },
  nightstand: { id: "painted_wooden_nightstand", tris: BOX },
  chair_blue: { id: "painted_wooden_chair_02", tris: FURN },
  bench: { id: "painted_wooden_bench", tris: [630, 340, 90] },
  cabinet_white: { id: "painted_wooden_cabinet", tris: [1100, 420, 70] },
  stool: { id: "painted_wooden_stool", tris: [676, 330, 90] },
  toolchest: { id: "metal_tool_chest", tris: [1700, 560, 90] },
  gnome: { id: "garden_gnome", tris: ORG },
  lifebuoy: { id: "lifebuoy", tris: [1100, 420, 100] },
  wet_sign: { id: "WetFloorSign_01", tris: [228, 160, 40] },
  // La cocina
  cutting_board: { id: "wooden_cutting_board", tris: [500, 200, 50] },
  spoon: { id: "wooden_spoon", tris: [1300, 480, 110] },
  microwave: { id: "vintage_microwave", tris: [1600, 560, 90] },
  stove: { id: "electric_stove", tris: [2000, 640, 110] },
  pan: { id: "brass_pan_01", tris: [1400, 520, 120], metal: true },
  pot: { id: "brass_pot_01", tris: [1400, 520, 120], metal: true },
  plate: { id: "carved_wooden_plate", tris: [1100, 420, 110] },
  cake: { id: "carrot_cake", tris: [2200, 700, 150] },
  kettle: { id: "vintage_electric_kettle", tris: [2200, 700, 150], metal: true },
  croissant: { id: "croissant", tris: [1600, 560, 130] },
  dining_table: { id: "dining_table", tris: [1000, 420, 90] },
  lemon: { id: "lemon", tris: [500, 220, 60] },
  // El salón
  sofa: { id: "sofa_03", drop: /fringe/, tris: [2400, 800, 160] },
  tv_wood: { id: "Television_01", tris: [1200, 460, 90] },
  tv_grey: { id: "television_02", tris: [1400, 500, 90] },
  boombox: { id: "boombox", tris: [2200, 740, 120] },
  bookshelf: { id: "wooden_bookshelf_worn", tris: [2000, 680, 130] },
  clock: { id: "vintage_grandfather_clock_01", drop: /glass/, tris: [2000, 680, 120] },
  coffee_table: { id: "modern_coffee_table_01", tris: [900, 340, 80] },
  ukulele: { id: "Ukulele_01", tris: [1900, 640, 130] },
  bust: { id: "marble_bust_01", tris: [2600, 860, 180] },
  lamp_desk: { id: "desk_lamp_arm_01", tris: [1500, 520, 120], metal: true },
  clock_wall: { id: "wall_clock", drop: /glass/, tris: [1100, 460, 110] },
  pillow: { id: "throw_pillows_01", part: 0, raw: true, tris: [900, 340, 80] },
  ottoman: { id: "Ottoman_01", tris: [1000, 380, 80] },
  round_table: { id: "round_wooden_table_01", tris: [1300, 480, 110] },
  commode: { id: "chinese_commode", tris: [1900, 680, 120] },
  // El cuarto de los juguetes
  duck: { id: "rubber_duck_toy", tris: [1800, 620, 150] },
  bat: { id: "baseball_bat", lay: "front", tris: [900, 360, 80] },
  cassette: { id: "cassette_player", tris: [1500, 520, 90] },
  dartboard: { id: "dartboard", tris: [900, 380, 90] },
  desk: { id: "SchoolDesk_01", tris: [1300, 480, 100] },
  chair_school: { id: "SchoolChair_01", tris: [1400, 500, 110] },
  elephant: { id: "carved_wooden_elephant", tris: [1700, 620, 150] },
  chess: { id: "chess_set", node: /^board/, tris: [700, 260, 40] },
  alarm: { id: "alarm_clock_01", drop: /glass/i, tris: [2000, 700, 130], metal: true },
  // La azotea
  aircon: { id: "exterior_aircon_unit", only: /unit_0[12]$/, tris: [1500, 520, 90] },
  propane: { id: "propane_tank", tris: [1300, 480, 110], patch: [[285, 505, 195, 100, 285, 390], [90, 670, 50, 55, 90, 600]], paint: [244, 122, 28] },
  utility: { id: "utility_box_01", tris: [900, 340, 70] },
  street_lamp: { id: "street_lamp_01", drop: /glass/, tris: [1800, 700, 160] },
  fan: { id: "ceiling_fan", tris: [2200, 760, 160] },
  monobloc: { id: "plastic_monobloc_chair_01", tris: [1500, 560, 120] },
  watering_can: { id: "watering_can_metal_01", tris: [900, 340, 60], metal: true },
  cat: { id: "concrete_cat_statue", tris: [1500, 520, 90] },
  // Los péndulos
  lamp: { id: "hanging_industrial_lamp", drop: /glass/, tris: [1500, 560, 130], metal: true },
  ball: { id: "football", part: 0, tris: [900, 360, 100] },
};
