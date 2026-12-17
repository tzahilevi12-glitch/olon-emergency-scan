import { prisma } from "./db.js";
import { distanceM } from "./addressParser.js";

/** נקודות "מרכז רחוב" (רחובות ללא מספרי בתים ממופים) – מופיעות בחיפוש בלבד */
export const isStreetCenterId = (id: string) => id.startsWith("street-center/");

/** מטמון גיאוגרפי מינימלי של המבנים – לחישוב גזרות בצד השרת */
type Geo = { id: string; street: string | null; lat: number; lng: number };
let geo: Geo[] | null = null;

export const invalidateSectorCache = () => {
  geo = null;
};

async function getGeo(): Promise<Geo[]> {
  if (!geo) geo = await prisma.building.findMany({ select: { id: true, street: true, lat: true, lng: true } });
  return geo;
}

/** מזהי המבנים בגזרת הזירה: רדיוס ∪ רחובות */
export async function sectorBuildingIds(s: { centerLat: number; centerLng: number; radius: number | null; streets: string[]; extraBuildingIds?: string[] }) {
  const list = await getGeo();
  const streets = new Set(s.streets);
  const r = s.radius ?? 0;
  const out: string[] = [];
  for (const b of list) {
    if (isStreetCenterId(b.id)) continue; // נקודת מרכז רחוב – לחיפוש בלבד, לא מבנה לסריקה
    if (b.street && streets.has(b.street)) out.push(b.id);
    else if (r > 0 && Math.abs(b.lat - s.centerLat) < 0.03 && distanceM(s.centerLat, s.centerLng, b.lat, b.lng) <= r) out.push(b.id);
  }
  // הרחבת שטח – מבנים שנוספו ע"י כוחות בשטח
  if (s.extraBuildingIds?.length) {
    const have = new Set(out);
    for (const id of s.extraBuildingIds) if (!have.has(id)) out.push(id);
  }
  return out;
}

export const fmtDuration = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
};

/**
 * בודק אם סריקת הזירה הושלמה (כל המבנים בגזרה ירוקים/אדומים, או אישור חבלן)
 * ונועל / משחרר את completedAt בהתאם. מחזיר רשימת אירועים ליומן.
 */
export async function recomputeCompletion(sceneIds: string[]) {
  const logs: { sceneId: string; text: string }[] = [];
  for (const id of sceneIds) {
    const s = await prisma.scene.findUnique({
      where: { id },
      select: { id: true, centerLat: true, centerLng: true, radius: true, streets: true, extraBuildingIds: true, createdAt: true, completedAt: true, clearedAt: true, closedAt: true },
    });
    if (!s || s.closedAt) continue;
    let done = !!s.clearedAt;
    if (!done) {
      const ids = await sectorBuildingIds(s);
      if (ids.length) {
        const scanned = await prisma.buildingStatus.count({
          where: { sceneId: id, buildingId: { in: ids }, status: { in: ["CLEAR", "DAMAGE"] } },
        });
        done = scanned >= ids.length;
      }
    }
    if (done && !s.completedAt) {
      const now = new Date();
      await prisma.scene.update({ where: { id }, data: { completedAt: now } });
      logs.push({ sceneId: id, text: `סריקת הזירה הושלמה – סה"כ זמן טיפול וסריקה ${fmtDuration(now.getTime() - s.createdAt.getTime())}` });
    } else if (!done && s.completedAt) {
      await prisma.scene.update({ where: { id }, data: { completedAt: null } });
      logs.push({ sceneId: id, text: "הזירה אינה סרוקה במלואה – שעון הטיפול חודש" });
    }
  }
  return logs;
}
