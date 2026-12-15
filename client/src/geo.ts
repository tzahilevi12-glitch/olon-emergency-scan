import type { Building } from "./types";

export const HOLON_CENTER: [number, number] = [32.0158, 34.7874];

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const hasAddress = (b: Building) => !!(b.street && b.houseNumber);

/** תווית כתובת קריאה לבניין */
/** נקודת "מרכז רחוב" – רחוב ללא מספרי בתים ממופים (לחיפוש ולפתיחת זירה בלבד) */
export const isStreetCenter = (b: Pick<Building, "id">) => b.id.startsWith("street-center/");

/**
 * מספר סידורי (#1, #2…) למבנים ללא מספר בית שבגזרות הסריקה – כדי שיהיה קל לזהות אותם במפה וברשימות.
 * הסדר יציב: לפי הכתובת הקרובה ואז ממערב למזרח / מצפון לדרום.
 */
let noAddrSerials = new Map<string, number>();
export function computeNoAddrSerials(buildings: Building[], sectorIds: Set<string>): Map<string, number> {
  const list = buildings.filter((b) => sectorIds.has(b.id) && !b.houseNumber && !isStreetCenter(b));
  list.sort(
    (a, c) => (a.nearLabel ?? "").localeCompare(c.nearLabel ?? "", "he") || c.lat - a.lat || a.lng - c.lng || a.id.localeCompare(c.id)
  );
  noAddrSerials = new Map(list.map((b, i) => [b.id, i + 1]));
  return noAddrSerials;
}
export const noAddrSerial = (b: Pick<Building, "id">) => noAddrSerials.get(b.id) ?? null;

export function addressLabel(b: Building): string {
  if (isStreetCenter(b)) return `${b.street} (מרכז הרחוב)`;
  if (!b.houseNumber && noAddrSerials.has(b.id)) {
    const n = noAddrSerials.get(b.id);
    if (b.street) return `#${n} · ${b.street} (ללא מספר)`;
    return b.nearLabel ? `#${n} · מבנה סמוך ל${b.nearLabel}` : `#${n} · מבנה ללא כתובת`;
  }
  if (b.street && b.houseNumber) return `${b.street} ${b.houseNumber}`;
  if (b.street) return `${b.street} (ללא מספר)`;
  if (b.nearLabel) return `מבנה סמוך ל${b.nearLabel}`;
  return "מבנה ללא כתובת";
}

/** נרמול טקסט עברי לחיפוש */
export function normalizeHe(s: string): string {
  return s
    .toLowerCase()
    .replace(/[״"׳'`\-–_.,]/g, "")
    .replace(/^\s*(רחוב|רח)\s+/, "")
    .replace(/\bשד\s/g, "שדרות ")
    .replace(/\s+/g, " ")
    .trim();
}

/** הבניין עם כתובת הקרוב ביותר לנקודה */
export function nearestAddressed(buildings: Building[], lat: number, lng: number, maxM = 150) {
  let best: Building | null = null;
  let bestD = Infinity;
  for (const b of buildings) {
    if (!hasAddress(b)) continue;
    if (Math.abs(b.lat - lat) > 0.003 || Math.abs(b.lng - lng) > 0.003) continue;
    const d = distanceM(lat, lng, b.lat, b.lng);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return best && bestD <= maxM ? { building: best, distance: bestD } : null;
}

export function buildingsInRadius(buildings: Building[], lat: number, lng: number, radius: number) {
  const dLat = radius / 111000 + 0.0005;
  const dLng = radius / (111000 * Math.cos((lat * Math.PI) / 180)) + 0.0005;
  const out: { b: Building; d: number }[] = [];
  for (const b of buildings) {
    if (Math.abs(b.lat - lat) > dLat || Math.abs(b.lng - lng) > dLng) continue;
    const d = distanceM(lat, lng, b.lat, b.lng);
    if (d <= radius) out.push({ b, d });
  }
  return out;
}

export const fmtTime = (iso: string | number | Date) =>
  new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });

export const fmtDateTime = (iso: string | number | Date) =>
  new Date(iso).toLocaleString("he-IL", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });

export function timeAgo(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "לפני רגע";
  const m = Math.round(s / 60);
  if (m < 60) return `לפני ${m} ד'`;
  const h = Math.floor(m / 60);
  return `לפני ${h} ש' ${m % 60 ? `ו-${m % 60} ד'` : ""}`.trim();
}

export const navUrl = (lat: number, lng: number) => `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
export const mapsUrl = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

/* ---------- גזרות סריקה ---------- */

export interface SectorDef {
  centerLat: number;
  centerLng: number;
  radius: number | null;
  streets: string[];
}

/** כל המבנים בגזרה: בתוך הרדיוס ∪ ברחובות שנבחרו */
export function sectorMembers(buildings: Building[], s: SectorDef) {
  const out: { b: Building; d: number; byRadius: boolean }[] = [];
  const streets = new Set(s.streets);
  const r = s.radius ?? 0;
  const dLat = r / 111000 + 0.0005;
  const dLng = r / (111000 * Math.cos((s.centerLat * Math.PI) / 180)) + 0.0005;
  for (const b of buildings) {
    const near = r > 0 && Math.abs(b.lat - s.centerLat) <= dLat && Math.abs(b.lng - s.centerLng) <= dLng;
    const d = near || (b.street && streets.has(b.street)) ? distanceM(s.centerLat, s.centerLng, b.lat, b.lng) : Infinity;
    const inRadius = near && d <= r;
    if (inRadius || (b.street && streets.has(b.street))) out.push({ b, d, byRadius: inRadius });
  }
  return out.sort((a, b) => a.d - b.d);
}

/** מעטפת קמורה (Monotone chain) – לציור גזרת רחובות על המפה */
export function convexHull(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

export const sortByAddress = (a: Building, b: Building) =>
  (a.street ?? "￿").localeCompare(b.street ?? "￿", "he") ||
  (a.houseNum ?? 1e9) - (b.houseNum ?? 1e9) ||
  (a.houseNumber ?? "").localeCompare(b.houseNumber ?? "", "he");

/** מרחק קריא: "120 מ'" / "1.4 ק"מ" */
export const fmtDist = (m: number) => (m < 1000 ? `${Math.round(m)} מ'` : `${(m / 1000).toFixed(1)} ק"מ`);
