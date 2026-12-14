import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { parseAddressFile } from "./addressParser.js";
import { importBuildings } from "./buildings.js";

export const DEFAULT_DATA_FILE = path.resolve(process.cwd(), "data/holon_buildings.geojson");
/** רחובות שהיו חסרים (לפי רשימת העירייה 2026) – כתובות ונקודות מרכז רחוב מ-OSM */
export const EXTRA_STREETS_FILE = path.resolve(process.cwd(), "data/holon_streets_extra.geojson");

export async function seedFromFile(file = DEFAULT_DATA_FILE, mode: "merge" | "replace" = "merge") {
  const text = await readFile(file, "utf8");
  const { list, format } = parseAddressFile(text, "auto", "osm");
  const res = await importBuildings(list, mode);
  console.log(
    `[seed] ${path.basename(file)} (${format}): ${res.imported} מבנים, ${res.withAddress} עם כתובת מלאה. סה"כ במסד: ${res.total}`
  );
  return res;
}

/** בהפעלת השרת – אם טבלת הבניינים ריקה, טוען אוטומטית את קובץ ברירת המחדל */
export async function autoSeedIfEmpty() {
  const count = await prisma.building.count();
  if (count > 0) return;
  try {
    await access(DEFAULT_DATA_FILE);
  } catch {
    console.warn("[seed] קובץ הכתובות לא נמצא:", DEFAULT_DATA_FILE);
    return;
  }
  console.log("[seed] מסד הנתונים ריק – טוען כתובות חולון...");
  await seedFromFile();
}

/**
 * בהפעלת השרת – מוסיף למסד רחובות / כתובות מקובץ ההשלמה שעדיין לא קיימים בו.
 * מוסיף רק מזהים חדשים: לא מוחק ולא דורס בניינים או כתובות קיימים.
 */
export async function ensureExtraStreets(file = EXTRA_STREETS_FILE) {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return;
  }
  const { list } = parseAddressFile(text, "geojson", "streets2026");
  if (!list.length) return;
  const have = new Set(
    (await prisma.building.findMany({ where: { id: { in: list.map((b) => b.id) } }, select: { id: true } })).map((b) => b.id)
  );
  const fresh = list.filter((b) => !have.has(b.id));
  if (!fresh.length) return;
  const res = await importBuildings(fresh, "merge");
  console.log(`[seed] ${path.basename(file)}: נוספו ${fresh.length} כתובות / נקודות רחוב חדשות. סה"כ במסד: ${res.total}`);
}
