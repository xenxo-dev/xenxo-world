/**
 * Las pestañas del estilo de «El Bloque» del configurador de fundas (fundas/lowpoly/): el personaje de
 * partida (los de «El Bloque») y la piel, el cuerpo, la cara, el pelo y la ropa.
 */
import { hasKey, t, type Key } from "../i18n";
import {
  LP_BODY,
  LP_BOTTOMS,
  LP_CLOTH,
  LP_EARRINGS,
  LP_FACES,
  LP_GLASSES,
  LP_HAIR_COLORS,
  LP_HAIRS,
  LP_PRESETS,
  LP_SKINS,
  LP_TOPS,
  type LpColor,
  type LpRecipe,
} from "../fundas/lowpoly/recipe";
import { Chip, Section, Sliders, Swatches } from "./funda-ui";

export const LP_TABS = ["lpbase", "lpbody", "lpface", "lphair", "lpclothes"] as const;
export type LpTab = (typeof LP_TABS)[number];
export type LpSetter = (fn: (r: LpRecipe) => LpRecipe) => void;

/** El nombre de un personaje de la serie (uno que llegue nuevo del pipeline, con su id). */
function presetName(id: string): string {
  const key = `funda.lp.preset.${id}`;
  return hasKey(key) ? t(key as Key) : id.charAt(0).toUpperCase() + id.slice(1);
}

function Chips<T extends string>({ ids, value, onPick, label }: { ids: readonly T[]; value: T; onPick: (v: T) => void; label: (v: T) => string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {ids.map((id) => (
        <Chip key={id} on={value === id} onClick={() => onPick(id)}>
          {label(id)}
        </Chip>
      ))}
    </div>
  );
}

function Colors({ r, set, which, palette = LP_CLOTH, title }: { r: LpRecipe; set: LpSetter; which: LpColor; palette?: readonly string[]; title?: string }) {
  const pick = (c: string) => set((x) => ({ ...x, colors: { ...x.colors, [which]: c } }));
  const swatches = <Swatches colors={[...new Set(palette)].map((c) => ({ id: c, color: c }))} value={r.colors[which]} onPick={pick} custom={pick} />;
  if (!title) return swatches;
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-xs text-cal/60">{title}</p>
      {swatches}
    </div>
  );
}

export function LowPolyTab({ tab, r, set }: { tab: LpTab; r: LpRecipe; set: LpSetter }) {
  if (tab === "lpbase")
    return (
      <>
        <Section title={t("funda.lp.presets")} note={t("funda.lp.presetsNote")}>
          <div className="grid grid-cols-2 gap-2">
            {LP_PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => set(() => structuredClone(p.recipe))}
                className="rounded-xl border border-cal/10 bg-cal/5 px-3 py-2.5 text-left text-sm text-cal/85 hover:border-neon/50 hover:text-cal"
              >
                {presetName(p.id)}
              </button>
            ))}
          </div>
        </Section>
        <Section title={t("funda.skin")}>
          <Swatches colors={LP_SKINS.map((c) => ({ id: c, color: c }))} value={r.skin} onPick={(c) => set((x) => ({ ...x, skin: c }))} custom={(c) => set((x) => ({ ...x, skin: c }))} />
        </Section>
      </>
    );
  if (tab === "lpbody")
    return (
      <Section title={t("funda.build")}>
        <Sliders
          ids={LP_BODY}
          values={r.body as Record<string, number>}
          label={(id) => t(`funda.lp.body.${id}` as Key)}
          onChange={(id, v) => set((x) => ({ ...x, body: { ...x.body, [id]: v } }))}
        />
      </Section>
    );
  if (tab === "lpface")
    return (
      <>
        <Section title={t("funda.lp.face")} note={t("funda.lp.faceNote")}>
          <Chips ids={LP_FACES} value={r.face} onPick={(face) => set((x) => ({ ...x, face }))} label={(id) => t(`funda.lp.face.${id}` as Key)} />
        </Section>
        <Section title={t("funda.lp.glasses")}>
          <Chips ids={LP_GLASSES} value={r.glasses} onPick={(glasses) => set((x) => ({ ...x, glasses }))} label={(id) => t(`funda.lp.glasses.${id}` as Key)} />
        </Section>
        <Section title={t("funda.lp.facialHair")}>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={r.mustache} onClick={() => set((x) => ({ ...x, mustache: !x.mustache }))}>
              {t("funda.lp.mustache")}
            </Chip>
            <Chip on={r.goatee} onClick={() => set((x) => ({ ...x, goatee: !x.goatee }))}>
              {t("funda.lp.goatee")}
            </Chip>
          </div>
        </Section>
        <Section title={t("funda.lp.earrings")}>
          <Chips ids={LP_EARRINGS} value={r.earrings} onPick={(earrings) => set((x) => ({ ...x, earrings }))} label={(id) => t(`funda.lp.earrings.${id}` as Key)} />
        </Section>
      </>
    );
  if (tab === "lphair")
    return (
      <>
        <Section title={t("funda.lp.hair")}>
          <Chips ids={LP_HAIRS} value={r.hair} onPick={(hair) => set((x) => ({ ...x, hair }))} label={(id) => t(`funda.lp.hair.${id}` as Key)} />
        </Section>
        {r.hair !== "bald" && (
          <Section title={t("funda.hairColor")}>
            <Swatches colors={LP_HAIR_COLORS.map((c) => ({ id: c, color: c }))} value={r.hairColor} onPick={(c) => set((x) => ({ ...x, hairColor: c }))} custom={(c) => set((x) => ({ ...x, hairColor: c }))} />
          </Section>
        )}
      </>
    );
  const suit = r.top === "suit";
  const housecoat = r.top === "housecoat";
  return (
    <>
      <Section title={t("funda.lp.top")}>
        <Chips ids={LP_TOPS} value={r.top} onPick={(top) => set((x) => ({ ...x, top }))} label={(id) => t(`funda.lp.top.${id}` as Key)} />
        <Colors r={r} set={set} which="top" title={t("funda.lp.color.top")} />
        <Colors r={r} set={set} which="top2" title={t(suit ? "funda.lp.color.shirt" : "funda.lp.color.top2")} />
        {suit && <Colors r={r} set={set} which="tie" title={t("funda.lp.color.tie")} />}
      </Section>
      {!housecoat && (
        <Section title={t("funda.lp.bottom")}>
          <Chips ids={LP_BOTTOMS} value={r.bottom} onPick={(bottom) => set((x) => ({ ...x, bottom }))} label={(id) => t(`funda.lp.bottom.${id}` as Key)} />
          <Colors r={r} set={set} which="bottom" title={t("funda.lp.color.bottom")} />
        </Section>
      )}
      {(housecoat || r.bottom !== "pants") && (
        <Section title={t("funda.lp.color.legs")}>
          <Colors r={r} set={set} which="legs" palette={[r.skin, ...LP_SKINS.slice(0, 4), ...LP_CLOTH]} />
        </Section>
      )}
      <Section title={t("funda.lp.color.shoes")}>
        <Colors r={r} set={set} which="shoes" />
      </Section>
    </>
  );
}
