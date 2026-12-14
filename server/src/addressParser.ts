/**
 * פענוח קבצי כתובות (GeoJSON / CSV) לרשימת בניינים אחידה.
 * משמש גם את סקריפט ה-Seed וגם את ממשק הייבוא.
 */

export interface BuildingInput {
  id: string;
  street: string | null;
  houseNumber: string | null;
  houseNum: number | null;
  lat: number;
  lng: number;
  name: string | null;
  levels: number | null;
  nearLabel: string | null;
  source: string;
}

const clean = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim().replace(/\s+/g, " ");
  return s.length ? s : null;
};

export const parseHouseNum = (hn: string | null): number | null => {
  if (!hn) return null;
  const m = hn.match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
};

type Pos = [number, number];

function centroid(geom: any): Pos | null {
  if (!geom || !geom.type) return null;
  const pts: Pos[] = [];
  const collect = (c: any) => {
    if (typeof c?.[0] === "number" && typeof c?.[1] === "number") pts.push([c[0], c[1]]);
    else if (Array.isArray(c)) c.forEach(collect);
  };
  switch (geom.type) {
    case "Point":
      return [geom.coordinates[0], geom.coordinates[1]];
    case "MultiPolygon":
      collect(geom.coordinates?.[0]?.[0]);
      break;
    case "Polygon":
      collect(geom.coordinates?.[0]);
      break;
    case "GeometryCollection":
      for (const g of geom.geometries ?? []) {
        const c = centroid(g);
        if (c) return c;
      }
      return null;
    default:
      collect(geom.coordinates);
  }
  if (!pts.length) return null;
  // טבעת סגורה – לא לספור את הנקודה האחרונה פעמיים
  if (pts.length > 2) {
    const [f, l] = [pts[0], pts[pts.length - 1]];
    if (f[0] === l[0] && f[1] === l[1]) pts.pop();
  }
  const s = pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
  return [s[0] / pts.length, s[1] / pts.length];
}

const validLatLng = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

export function parseGeoJSON(text: string, source = "geojson"): BuildingInput[] {
  const data = JSON.parse(text);
  const features: any[] =
    data?.type === "FeatureCollection" ? data.features : data?.type === "Feature" ? [data] : [];
  if (!Array.isArray(features)) throw new Error("קובץ GeoJSON לא תקין");
  const out: BuildingInput[] = [];
  features.forEach((f, i) => {
    const p = f?.properties ?? {};
    const street = clean(p["addr:street:he"]) ?? clean(p["addr:street"]) ?? clean(p["street"]);
    const houseNumber = clean(p["addr:housenumber"]) ?? clean(p["housenumber"]);
    const isBuilding = p.building !== undefined && p.building !== "no";
    const isStreetCenter = p.street_center === true && !!street; // נקודת מרכז רחוב (לחיפוש בלבד)
    if (!isBuilding && !houseNumber && !isStreetCenter) return; // נקודות שאינן מבנה וללא כתובת – לא רלוונטי
    const c = centroid(f.geometry);
    if (!c) return;
    const [lng, lat] = c;
    if (!validLatLng(lat, lng)) return;
    const levels = parseInt(String(p["building:levels"] ?? ""), 10);
    out.push({
      id: String(f.id ?? p["@id"] ?? p.id ?? `${source}-${i}`),
      street,
      houseNumber,
      houseNum: parseHouseNum(houseNumber),
      lat,
      lng,
      name: clean(p["name:he"]) ?? clean(p["name"]),
      levels: Number.isFinite(levels) ? levels : null,
      nearLabel: null,
      source: p["source"] === "streets2026" || p["source"] === "holon-gis" ? p["source"] : source,
    });
  });
  return dedupe(out);
}

/** פענוח CSV פשוט (תומך במרכאות ובפסיק / נקודה-פסיק / טאב) */
export function parseCSVRows(text: string): string[][] {
  text = text.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].sort(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length
  )[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cur);
      cur = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
    } else cur += ch;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const HEADER_ALIASES: Record<string, string[]> = {
  id: ["id", "מזהה", "osm_id", "@id"],
  street: ["addr:street:he", "street", "רחוב", "שם רחוב", "addr:street", "street_name"],
  houseNumber: ["addr:housenumber", "housenumber", "house_number", "number", "מספר", "מספר בית", "בית"],
  lat: ["lat", "latitude", "y", "קו רוחב"],
  lng: ["lng", "lon", "long", "longitude", "x", "קו אורך"],
  name: ["name", "שם", "שם מבנה"],
  levels: ["levels", "building:levels", "קומות"],
};

export function parseCSV(text: string, source = "csv"): BuildingInput[] {
  const rows = parseCSVRows(text);
  if (rows.length < 2) throw new Error("קובץ CSV ריק");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (key: string) => {
    for (const alias of HEADER_ALIASES[key]) {
      const idx = header.indexOf(alias.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const ci = Object.fromEntries(Object.keys(HEADER_ALIASES).map((k) => [k, col(k)]));
  if (ci.lat < 0 || ci.lng < 0) throw new Error("בקובץ ה-CSV חייבות להיות עמודות lat ו-lng");
  if (ci.street < 0 || ci.houseNumber < 0)
    throw new Error("בקובץ ה-CSV חייבות להיות עמודות רחוב (street) ומספר בית (housenumber)");
  const out: BuildingInput[] = [];
  rows.slice(1).forEach((r, i) => {
    const get = (k: string) => (ci[k] >= 0 ? clean(r[ci[k]]) : null);
    const lat = parseFloat(get("lat") ?? "");
    const lng = parseFloat(get("lng") ?? "");
    if (!validLatLng(lat, lng)) return;
    const houseNumber = get("houseNumber");
    const levels = parseInt(get("levels") ?? "", 10);
    out.push({
      id: get("id") ?? `${source}-${i + 1}`,
      street: get("street"),
      houseNumber,
      houseNum: parseHouseNum(houseNumber),
      lat,
      lng,
      name: get("name"),
      levels: Number.isFinite(levels) ? levels : null,
      nearLabel: null,
      source,
    });
  });
  return dedupe(out);
}

function dedupe(list: BuildingInput[]): BuildingInput[] {
  const m = new Map<string, BuildingInput>();
  for (const b of list) m.set(b.id, b);
  return [...m.values()];
}

/** מרחק במטרים (Haversine) */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * לבניינים ללא כתובת – מחשב תווית "סמוך ל-<רחוב> <מספר>" לפי הכתובת הקרובה ביותר (עד maxM מטר),
 * כדי שצוות בשטח יוכל לזהות אותם.
 */
export function computeNearLabels(list: BuildingInput[], maxM = 80): void {
  const cell = 0.001; // ~100 מ'
  const key = (lat: number, lng: number) => `${Math.floor(lat / cell)}:${Math.floor(lng / cell)}`;
  const grid = new Map<string, BuildingInput[]>();
  for (const b of list) {
    if (!b.street || !b.houseNumber) continue;
    const k = key(b.lat, b.lng);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(b);
  }
  for (const b of list) {
    if (b.street && b.houseNumber) {
      b.nearLabel = null;
      continue;
    }
    const gy = Math.floor(b.lat / cell);
    const gx = Math.floor(b.lng / cell);
    let best: BuildingInput | null = null;
    let bestD = Infinity;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const c of grid.get(`${gy + dy}:${gx + dx}`) ?? []) {
          const d = distanceM(b.lat, b.lng, c.lat, c.lng);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
    b.nearLabel = best && bestD <= maxM ? `${best.street} ${best.houseNumber}` : null;
  }
}

export function parseAddressFile(text: string, format: "geojson" | "csv" | "auto", source?: string) {
  const fmt =
    format === "auto" ? (/^\s*[\[{]/.test(text.replace(/^﻿/, "")) ? "geojson" : "csv") : format;
  const list = fmt === "geojson" ? parseGeoJSON(text, source ?? "geojson") : parseCSV(text, source ?? "csv");
  return { format: fmt, list };
}
