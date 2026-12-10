import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db.js";
import { invalidateSectorCache } from "./sector.js";
import { BuildingInput, computeNearLabels } from "./addressParser.js";

/**
 * מטמון בזיכרון של כל הבניינים בעיר (כמה אלפי רשומות) – נשלח ללקוח בפורמט מקוצר.
 * פורמט שורה: [id, street, houseNumber, houseNum, lat, lng, name, nearLabel, levels]
 */
let cache: { etag: string; body: string; count: number } | null = null;

export async function getBuildingsPayload() {
  if (cache) return cache;
  const rows = await prisma.building.findMany({
    select: {
      id: true, street: true, houseNumber: true, houseNum: true,
      lat: true, lng: true, name: true, nearLabel: true, levels: true,
    },
  });
  const items = rows.map((b) => [
    b.id, b.street, b.houseNumber, b.houseNum,
    Math.round(b.lat * 1e7) / 1e7, Math.round(b.lng * 1e7) / 1e7,
    b.name, b.nearLabel, b.levels,
  ]);
  const body = JSON.stringify({ count: items.length, items });
  const etag = '"' + createHash("sha1").update(body).digest("hex").slice(0, 16) + '"';
  cache = { etag, body, count: items.length };
  return cache;
}

export const invalidateBuildingsCache = () => {
  cache = null;
  invalidateSectorCache();
};

/**
 * ייבוא / עדכון כתובות.
 * merge   – מוסיף ומעדכן לפי מזהה.
 * replace – בנוסף מוחק בניינים שאינם בקובץ החדש (למעט בניינים שכבר יש להם סטטוס בזירה).
 */
export async function importBuildings(list: BuildingInput[], mode: "merge" | "replace") {
  if (!list.length) throw new Error("לא נמצאו בניינים בקובץ");

  // לחישוב "סמוך ל..." משלבים גם את הבניינים הקיימים (במצב merge)
  if (mode === "merge") {
    const existing = await prisma.building.findMany({
      where: { street: { not: null }, houseNumber: { not: null } },
    });
    const incomingIds = new Set(list.map((b) => b.id));
    const ctx: BuildingInput[] = [
      ...list,
      ...existing
        .filter((e) => !incomingIds.has(e.id))
        .map((e) => ({ ...e, nearLabel: null })),
    ];
    computeNearLabels(ctx);
  } else {
    computeNearLabels(list);
  }

  const CHUNK = 1000;
  let upserted = 0;
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    const values = chunk.map(
      (b) =>
        Prisma.sql`(${b.id}, ${b.street}, ${b.houseNumber}, ${b.houseNum}, ${b.lat}, ${b.lng}, ${b.name}, ${b.levels}, ${b.nearLabel}, ${b.source}, NOW())`
    );
    upserted += await prisma.$executeRaw`
      INSERT INTO "Building" ("id","street","houseNumber","houseNum","lat","lng","name","levels","nearLabel","source","updatedAt")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("id") DO UPDATE SET
        "street" = EXCLUDED."street",
        "houseNumber" = EXCLUDED."houseNumber",
        "houseNum" = EXCLUDED."houseNum",
        "lat" = EXCLUDED."lat",
        "lng" = EXCLUDED."lng",
        "name" = EXCLUDED."name",
        "levels" = EXCLUDED."levels",
        "nearLabel" = EXCLUDED."nearLabel",
        "source" = EXCLUDED."source",
        "updatedAt" = NOW()`;
  }

  let deleted = 0;
  if (mode === "replace") {
    const ids = list.map((b) => b.id);
    const res = await prisma.building.deleteMany({
      where: { id: { notIn: ids }, statuses: { none: {} }, events: { none: {} } },
    });
    deleted = res.count;
  }
  invalidateBuildingsCache();
  const total = await prisma.building.count();
  const withAddress = list.filter((b) => b.street && b.houseNumber).length;
  return { imported: list.length, upserted, withAddress, deleted, total };
}
