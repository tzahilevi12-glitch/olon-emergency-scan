import { useMemo } from "react";
import type { Building, Scene, StatusRow } from "./types";
import { distanceM, sectorMembers } from "./geo";
import { statusKey } from "./store";

export interface Member {
  b: Building;
  d: number;
  ext?: boolean; // הרחבת שטח – נוסף ע"י כוח בשטח מחוץ לגזרה המקורית
}

export interface Ops {
  scenes: Scene[]; // פתוחות, מהחדשה לישנה
  members: Map<string, Member[]>; // לפי זירה
  buildingScenes: Map<string, string[]>; // בניין -> זירות שהוא בגזרתן
  statusById: Map<string, StatusRow>; // הסטטוס העדכני של הבניין מבין הזירות
  sectorIds: Set<string>;
  extIds: Set<string>; // מבנים שנוספו כהרחבת שטח
  hot: Scene[]; // זירות ללא כוח
}

export function useOps(buildings: Building[], scenesMap: Map<string, Scene>, statuses: Map<string, StatusRow>): Ops {
  const scenes = useMemo(
    () => [...scenesMap.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [scenesMap]
  );
  // חישוב גזרות – תלוי רק בהגדרת הגזרה (לא בסטטוסים)
  const sectorKey = scenes.map((s) => `${s.id}:${s.centerLat}:${s.centerLng}:${s.radius}:${s.streets.join("|")}:${(s.extraBuildingIds ?? []).join("|")}`).join(";");
  const { members, buildingScenes, sectorIds, extIds } = useMemo(() => {
    const members = new Map<string, Member[]>();
    const buildingScenes = new Map<string, string[]>();
    const extIds = new Set<string>();
    const byId = new Map(buildings.map((b) => [b.id, b]));
    for (const s of scenes) {
      const list: Member[] = sectorMembers(buildings, s).map(({ b, d }) => ({ b, d }));
      if (s.extraBuildingIds?.length) {
        const have = new Set(list.map((m) => m.b.id));
        for (const id of s.extraBuildingIds) {
          const b = byId.get(id);
          if (!b || have.has(id)) continue;
          list.push({ b, d: distanceM(s.centerLat, s.centerLng, b.lat, b.lng), ext: true });
          extIds.add(id);
        }
      }
      members.set(s.id, list);
      for (const { b } of list) (buildingScenes.get(b.id) ?? buildingScenes.set(b.id, []).get(b.id)!).push(s.id);
    }
    return { members, buildingScenes, sectorIds: new Set(buildingScenes.keys()), extIds };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildings, sectorKey]);

  const statusById = useMemo(() => {
    const m = new Map<string, StatusRow>();
    for (const r of statuses.values()) {
      if (!r.status || !scenesMap.has(r.sceneId)) continue;
      const cur = m.get(r.buildingId);
      if (!cur || r.updatedAt > cur.updatedAt || (r.pending && !cur.pending)) m.set(r.buildingId, r);
    }
    return m;
  }, [statuses, scenesMap]);

  const hot = useMemo(() => scenes.filter((s) => s.forceStatus === "NONE"), [scenes]);
  return { scenes, members, buildingScenes, statusById, sectorIds, extIds, hot };
}

/** סטטוס בניין בהקשר של זירה מסוימת */
export const sceneStatus = (statuses: Map<string, StatusRow>, sceneId: string, buildingId: string) =>
  statuses.get(statusKey(sceneId, buildingId));

export interface Stats {
  total: number;
  pending: number;
  scanning: number;
  clear: number;
  damage: number;
  scanned: number;
  pct: number;
}

export function computeStats(list: Member[], statusOf: (id: string) => StatusRow | undefined): Stats {
  let clear = 0, scanning = 0, damage = 0;
  const seen = new Set<string>();
  for (const { b } of list) {
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    const s = statusOf(b.id)?.status;
    if (s === "CLEAR") clear++;
    else if (s === "SCANNING") scanning++;
    else if (s === "DAMAGE") damage++;
  }
  const total = seen.size;
  const scanned = clear + damage;
  return { total, pending: total - clear - damage, scanning, clear, damage, scanned, pct: total ? Math.round((scanned / total) * 100) : 0 };
}

/** איחוד חברי גזרות (ללא כפילויות) */
export function unionMembers(ops: Ops, sceneIds?: string[]): Member[] {
  const ids = sceneIds ?? ops.scenes.map((s) => s.id);
  const seen = new Map<string, Member>();
  for (const id of ids) for (const m of ops.members.get(id) ?? []) if (!seen.has(m.b.id)) seen.set(m.b.id, m);
  return [...seen.values()];
}

/** התקדמות לפי רחוב */
export function streetProgress(list: Member[], statusOf: (id: string) => StatusRow | undefined) {
  const map = new Map<string, Member[]>();
  for (const m of list) {
    const k = m.b.street ?? "מבנים ללא כתובת";
    (map.get(k) ?? map.set(k, []).get(k)!).push(m);
  }
  return [...map.entries()]
    .map(([street, items]) => ({ street, items, stats: computeStats(items, statusOf) }))
    .sort((a, b) =>
      a.street === "מבנים ללא כתובת" ? 1 : b.street === "מבנים ללא כתובת" ? -1 : a.street.localeCompare(b.street, "he")
    );
}
