import { Router, type Request, type Response, type NextFunction } from "express";
import express from "express";
import { ScanStatus } from "@prisma/client";
import { prisma } from "./db.js";
import { getBuildingsPayload, importBuildings } from "./buildings.js";
import { parseAddressFile } from "./addressParser.js";
import { addSseClient, broadcast, sseClientCount } from "./sync.js";

export const api = Router();

export const RADII = [100, 250, 500] as const;
export const DAMAGE_TAGS = ["הדף / זכוכיות", "רסיסים", "פגיעה במבנה", "לכודים / נפגעים", "דליפת גז / חשמל"];
/** סטטוס "בסריקה" נחשב תפוס לצוות אחר רק אם עודכן בטווח הזמן הזה */
const SCANNING_LOCK_MS = 20 * 60 * 1000;

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: object) {
    super(message);
  }
}

const str = (v: unknown, max = 200): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s.length ? s : null;
};

function requireUser(body: any) {
  const reporter = str(body?.reporter, 80);
  const team = str(body?.team, 40);
  if (!reporter || !team) throw new HttpError(400, "חסר שם מדווח או מספר צוות");
  return { reporter, team };
}

api.get("/health", h(async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true, time: new Date().toISOString(), clients: sseClientCount() });
}));

api.get("/config", (_req, res) => {
  res.json({ radii: RADII, damageTags: DAMAGE_TAGS, importProtected: !!process.env.ADMIN_TOKEN });
});

/* ---------- בניינים ---------- */

api.get("/buildings", h(async (req, res) => {
  const p = await getBuildingsPayload();
  res.set("ETag", p.etag);
  res.set("Cache-Control", "no-cache");
  if (req.headers["if-none-match"] === p.etag) return res.status(304).end();
  res.type("application/json").send(p.body);
}));

api.post(
  "/import",
  express.text({ type: "*/*", limit: "60mb" }),
  h(async (req, res) => {
    const token = process.env.ADMIN_TOKEN;
    if (token && req.headers["x-admin-token"] !== token) throw new HttpError(401, "קוד מנהל שגוי");
    const mode = req.query.mode === "replace" ? "replace" : "merge";
    const format = req.query.format === "csv" ? "csv" : req.query.format === "geojson" ? "geojson" : "auto";
    const text = typeof req.body === "string" ? req.body : "";
    if (!text.trim()) throw new HttpError(400, "הקובץ ריק");
    let parsed;
    try {
      parsed = parseAddressFile(text, format, str(req.query.source, 40) ?? undefined);
    } catch (e: any) {
      throw new HttpError(400, `שגיאה בקריאת הקובץ: ${e.message}`);
    }
    const result = await importBuildings(parsed.list, mode);
    broadcast("buildings", { total: result.total });
    res.json({ ...result, format: parsed.format, mode });
  })
);

/* ---------- זירות ---------- */

const sceneSelect = {
  id: true, name: true, centerLat: true, centerLng: true, radius: true,
  createdBy: true, team: true, createdAt: true, updatedAt: true, closedAt: true,
} as const;

api.get("/scenes", h(async (req, res) => {
  const all = req.query.all === "1";
  const scenes = await prisma.scene.findMany({
    where: all ? {} : { closedAt: null },
    orderBy: { createdAt: "desc" },
    take: all ? 200 : undefined,
    select: sceneSelect,
  });
  res.json(scenes);
}));

api.post("/scenes", h(async (req, res) => {
  const { reporter, team } = requireUser(req.body);
  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  const radius = Number(req.body?.radius);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, "מיקום לא תקין");
  if (!RADII.includes(radius as any)) throw new HttpError(400, "רדיוס לא תקין");
  const name = str(req.body?.name, 120) ?? `זירה ${new Date().toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" })}`;
  const scene = await prisma.scene.create({
    data: { name, centerLat: lat, centerLng: lng, radius, createdBy: reporter, team },
    select: sceneSelect,
  });
  broadcast("change", { sceneId: scene.id });
  res.status(201).json(scene);
}));

api.patch("/scenes/:id", h(async (req, res) => {
  requireUser(req.body);
  const data: any = {};
  if (req.body?.radius !== undefined) {
    const r = Number(req.body.radius);
    if (!RADII.includes(r as any)) throw new HttpError(400, "רדיוס לא תקין");
    data.radius = r;
  }
  if (req.body?.name !== undefined) {
    const n = str(req.body.name, 120);
    if (!n) throw new HttpError(400, "שם זירה ריק");
    data.name = n;
  }
  if (req.body?.lat !== undefined && req.body?.lng !== undefined) {
    const lat = Number(req.body.lat), lng = Number(req.body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, "מיקום לא תקין");
    data.centerLat = lat;
    data.centerLng = lng;
  }
  if (req.body?.closed !== undefined) data.closedAt = req.body.closed ? new Date() : null;
  const scene = await prisma.scene.update({ where: { id: String(req.params.id) }, data, select: sceneSelect });
  broadcast("change", { sceneId: scene.id });
  res.json(scene);
}));

/* ---------- סנכרון ---------- */

/**
 * מחזיר את כל השינויים מאז `since` (מילישניות). since=0 => תמונה מלאה.
 * הלקוח קורא לזה כל 3 שניות + מיד כשמגיע אירוע SSE.
 */
api.get("/sync", h(async (req, res) => {
  const serverTime = Date.now();
  const sinceMs = Number(req.query.since) || 0;
  // חפיפה קטנה כדי לא לפספס טרנזקציות שנכתבו במקביל
  const since = new Date(Math.max(0, sinceMs - 5000));
  const full = sinceMs === 0;
  const [scenes, statuses] = await Promise.all([
    prisma.scene.findMany({
      where: full ? { closedAt: null } : { updatedAt: { gte: since } },
      select: sceneSelect,
    }),
    prisma.buildingStatus.findMany({
      where: full
        ? { scene: { closedAt: null }, status: { not: null } }
        : { updatedAt: { gte: since } },
      select: {
        sceneId: true, buildingId: true, status: true, tags: true, note: true,
        reporter: true, team: true, updatedAt: true,
      },
    }),
  ]);
  res.json({ serverTime, full, scenes, statuses });
}));

api.get("/events", (req, res) => {
  addSseClient(res);
});

/* ---------- סטטוס בניין ---------- */

api.post("/scenes/:sceneId/buildings/:buildingId/status", h(async (req, res) => {
  const { reporter, team } = requireUser(req.body);
  const sceneId = String(req.params.sceneId);
  const buildingId = String(req.params.buildingId);
  const raw = req.body?.status;
  const status: ScanStatus | null = raw === null || raw === "NONE" ? null : (raw as ScanStatus);
  if (status !== null && !Object.values(ScanStatus).includes(status)) throw new HttpError(400, "סטטוס לא תקין");
  const tags: string[] =
    status === ScanStatus.DAMAGE && Array.isArray(req.body?.tags)
      ? [...new Set(req.body.tags.map((t: unknown) => str(t, 60)).filter(Boolean) as string[])].slice(0, 20)
      : [];
  const note = status === null ? null : str(req.body?.note, 1000);
  const force = !!req.body?.force;

  const [scene, building] = await Promise.all([
    prisma.scene.findUnique({ where: { id: sceneId }, select: { id: true, closedAt: true } }),
    prisma.building.findUnique({ where: { id: buildingId }, select: { id: true } }),
  ]);
  if (!scene) throw new HttpError(404, "הזירה לא נמצאה");
  if (scene.closedAt) throw new HttpError(409, "הזירה סגורה – לא ניתן לעדכן");
  if (!building) throw new HttpError(404, "הבניין לא נמצא");

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.buildingStatus.findUnique({
      where: { sceneId_buildingId: { sceneId, buildingId } },
    });
    // מניעת כפילויות: צוות אחר כבר סורק את הבניין
    if (
      !force &&
      status === ScanStatus.SCANNING &&
      current?.status === ScanStatus.SCANNING &&
      current.team !== team &&
      Date.now() - current.updatedAt.getTime() < SCANNING_LOCK_MS
    ) {
      throw new HttpError(409, `הבניין כבר בסריקה ע"י צוות ${current.team} (${current.reporter})`, {
        conflict: { team: current.team, reporter: current.reporter, updatedAt: current.updatedAt },
      });
    }
    const now = new Date();
    const data = { status, tags, note, reporter, team, updatedAt: now };
    const row = await tx.buildingStatus.upsert({
      where: { sceneId_buildingId: { sceneId, buildingId } },
      create: { sceneId, buildingId, ...data },
      update: data,
      select: {
        sceneId: true, buildingId: true, status: true, tags: true, note: true,
        reporter: true, team: true, updatedAt: true,
      },
    });
    await tx.statusEvent.create({ data: { sceneId, buildingId, status, tags, note, reporter, team, createdAt: now } });
    await tx.scene.update({ where: { id: sceneId }, data: { updatedAt: now } });
    return row;
  });
  broadcast("change", { sceneId, buildingId });
  res.json(result);
}));

api.get("/scenes/:sceneId/buildings/:buildingId/history", h(async (req, res) => {
  const events = await prisma.statusEvent.findMany({
    where: { sceneId: String(req.params.sceneId), buildingId: String(req.params.buildingId) },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, status: true, tags: true, note: true, reporter: true, team: true, createdAt: true },
  });
  res.json(events);
}));

/** יומן אירועים של הזירה כולה (לחמ"ל) */
api.get("/scenes/:sceneId/log", h(async (req, res) => {
  const events = await prisma.statusEvent.findMany({
    where: { sceneId: String(req.params.sceneId) },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true, buildingId: true, status: true, tags: true, note: true,
      reporter: true, team: true, createdAt: true,
    },
  });
  res.json(events);
}));

/* ---------- טיפול בשגיאות ---------- */

api.use((_req, res) => {
  res.status(404).json({ error: "נתיב API לא קיים" });
});

api.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err?.code === "P2025") return res.status(404).json({ error: "לא נמצא" });
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "הקובץ גדול מדי" });
  console.error(err);
  res.status(500).json({ error: "שגיאת שרת" });
});
