/**
 * טעינת קובץ כתובות למסד הנתונים.
 *   npm run seed                       -> data/holon_buildings.geojson
 *   npm run seed -- path/to/file.csv   -> קובץ אחר
 *   npm run seed -- file.geojson --replace
 */
import path from "node:path";
import { prisma } from "./db.js";
import { seedFromFile, DEFAULT_DATA_FILE } from "./seedCore.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const mode = args.includes("--replace") ? "replace" : "merge";

seedFromFile(file ? path.resolve(file) : DEFAULT_DATA_FILE, mode)
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
