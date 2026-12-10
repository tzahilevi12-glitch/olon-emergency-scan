import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { parseAddressFile } from "./addressParser.js";
import { importBuildings } from "./buildings.js";

export const DEFAULT_DATA_FILE = path.resolve(process.cwd(), "data/holon_buildings.geojson");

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
