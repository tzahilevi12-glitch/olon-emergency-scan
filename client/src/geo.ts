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
export function addressLabel(b: Building): string {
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
