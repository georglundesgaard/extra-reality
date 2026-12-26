import { BATTLE_CONTACT_RADIUS, foreignForceHexes, hexDistance } from "./danger";
import type { Meta, TickEvent } from "./net";

/**
 * Who of MINE is fighting, read off the latest tick report's battle events (issue #179).
 *
 * Pure derivation, no DOM and no PixiJS, so both consumers — the panel's "in battle" rows and
 * the map's battle indicators — share one notion of "engaged" and it is testable as data.
 */

export type ForceKind = "army" | "garrison";

/** Map key for an engaged force. Ids are per-kind (army 7 and garrison 7 can both exist), so the
 *  kind has to ride along or the two would light each other up. */
export const engagementKey = (kind: ForceKind, forceId: number): string => `${kind}:${forceId}`;

/**
 * `engagementKey` → losses taken last tick, summed across that force's battle events in the
 * viewing empire's report entry. Empty on a null report, an unknown empire, or malformed events —
 * same never-throw rule as the tick story.
 */
export function myEngagements(e: TickEvent | null, myEmpireId: number | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (e === null || myEmpireId === undefined) return out;
  const raw = e.perEmpire[String(myEmpireId)] as Record<string, unknown> | undefined;
  const events: unknown[] = Array.isArray(raw?.events) ? raw.events : [];

  for (const ev of events) {
    if (typeof ev !== "object" || ev === null) continue;
    const o = ev as Record<string, unknown>;
    if (o.type !== "battle" || typeof o.forceId !== "number") continue;
    // Same defaulting as the tick story: any kind that is not "garrison" is an army. A missing
    // lossTaken still counts as engaged — engagement is the load-bearing fact, the number is
    // decoration, and a malformed field must not hide a battle that is happening.
    const kind: ForceKind = o.kind === "garrison" ? "garrison" : "army";
    const loss = typeof o.lossTaken === "number" ? o.lossTaken : 0;
    const key = engagementKey(kind, o.forceId);
    out.set(key, (out.get(key) ?? 0) + loss);
  }
  return out;
}

/** The hexes an engaged own force currently stands on, deduped — where the map draws its battle
 *  indicators. A force the report names but `meta` no longer has is gone, not engaged. */
export function battleHexes(meta: Meta | null, engagements: Map<string, number>): number[] {
  if (meta === null) return [];
  const hexes = new Set<number>();
  for (const army of meta.me?.armies ?? []) {
    if (engagements.has(engagementKey("army", army.id))) hexes.add(army.hex);
  }
  for (const garrison of meta.me?.garrisons ?? []) {
    if (engagements.has(engagementKey("garrison", garrison.id))) hexes.add(garrison.hex);
  }
  return [...hexes];
}

/**
 * Whether a fight AT `hex` is still running — i.e. whether any foreign force still stands within
 * [BATTLE_CONTACT_RADIUS] of it (issue #520).
 *
 * [myEngagements] is read off LAST tick's report, which is the right source for "what happened to
 * this force" and no source at all for "is it still happening". At the tick a battle ended in a
 * kill, the drawer's row read "in battle" while the same tick's Log read "…destroyed…  The area
 * lies open" (playtest #517 obs 2). `meta.forces` is the live half of that answer, and no wire
 * change is needed to read it.
 *
 * The radius, not the hex: fights happen within [BATTLE_CONTACT_RADIUS], which is why danger.ts
 * flags stands that far from a foe. Like danger.ts, this does NOT model the sim's trespass
 * condition (#315's ruling), so it over-reports contact — and that is the safe direction here: it
 * keeps saying "in battle" a tick longer rather than announcing an all-clear over a fight that is
 * still on.
 */
export function stillEngagedAt(meta: Meta | null, hex: number): boolean {
  if (meta === null) return false;
  for (const foe of foreignForceHexes(meta)) {
    if (hexDistance(hex, foe, meta.width) <= BATTLE_CONTACT_RADIUS) return true;
  }
  return false;
}
