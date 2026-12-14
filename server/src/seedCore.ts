import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { Prisma } from "@prisma/client";
import { computeNearLabels, parseAddressFile, parseHouseNum, type BuildingInput } from "./addressParser.js";
import { importBuildings, invalidateBuildingsCache } from "./buildings.js";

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
  // נקודות "מרכז רחוב" שהוסרו מהקובץ (הרחוב קיבל מספרי בתים אמיתיים) – נמחקות גם מהמסד
  const centerIds = list.filter((b) => b.id.startsWith("street-center/")).map((b) => b.id);
  const gone = await prisma.building.deleteMany({
    where: { id: { startsWith: "street-center/", notIn: centerIds }, statuses: { none: {} }, events: { none: {} } },
  });
  if (gone.count) {
    invalidateBuildingsCache();
    console.log(`[seed] הוסרו ${gone.count} נקודות "מרכז רחוב" של רחובות שקיבלו מספרי בתים`);
  }
  const have = new Set(
    (await prisma.building.findMany({ where: { id: { in: list.map((b) => b.id) } }, select: { id: true } })).map((b) => b.id)
  );
  const fresh = list.filter((b) => !have.has(b.id));
  if (!fresh.length) return;
  const res = await importBuildings(fresh, "merge");
  console.log(`[seed] ${path.basename(file)}: נוספו ${fresh.length} כתובות / נקודות רחוב חדשות. סה"כ במסד: ${res.total}`);
}

/** שיוך כתובות מ-GIS העירייה למבנים קיימים שאין להם כתובת (לא דורס כתובת קיימת) */
export const ADDRESS_ENRICH_FILE = path.resolve(process.cwd(), "data/holon_address_enrich.json");

export async function applyAddressEnrichment(file = ADDRESS_ENRICH_FILE) {
  let items: { id: string; street: string; houseNumber: string }[];
  try {
    items = JSON.parse(await readFile(file, "utf8")).items ?? [];
  } catch {
    return;
  }
  if (!items.length) return;
  let updated = 0;
  for (let i = 0; i < items.length; i += 1000) {
    const values = items
      .slice(i, i + 1000)
      .map((e) => Prisma.sql`(${e.id}, ${e.street}, ${e.houseNumber}, ${parseHouseNum(e.houseNumber)}::int)`);
    updated += await prisma.$executeRaw`
      UPDATE "Building" AS b SET "street" = v.street, "houseNumber" = v.hn, "houseNum" = v.num, "nearLabel" = NULL, "updatedAt" = NOW()
      FROM (VALUES ${Prisma.join(values)}) AS v(id, street, hn, num)
      WHERE b."id" = v.id AND b."street" IS NULL AND b."houseNumber" IS NULL`;
  }
  if (!updated) return;
  // רענון "סמוך ל..." למבנים שעדיין ללא כתובת
  const all = await prisma.building.findMany({
    select: { id: true, street: true, houseNumber: true, houseNum: true, lat: true, lng: true, name: true, levels: true, nearLabel: true, source: true },
  });
  const list: BuildingInput[] = all.filter((b) => !b.id.startsWith("street-center/"));
  const before = new Map(list.map((b) => [b.id, b.nearLabel]));
  computeNearLabels(list);
  const changed = list.filter((b) => !(b.street && b.houseNumber) && b.nearLabel !== before.get(b.id));
  for (let i = 0; i < changed.length; i += 1000) {
    const values = changed.slice(i, i + 1000).map((b) => Prisma.sql`(${b.id}, ${b.nearLabel})`);
    await prisma.$executeRaw`
      UPDATE "Building" AS b SET "nearLabel" = v.nl FROM (VALUES ${Prisma.join(values)}) AS v(id, nl) WHERE b."id" = v.id`;
  }
  invalidateBuildingsCache();
  console.log(`[seed] ${path.basename(file)}: שויכו ${updated} כתובות למבנים קיימים ללא כתובת`);
}
