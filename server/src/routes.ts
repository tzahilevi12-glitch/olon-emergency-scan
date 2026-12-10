import { Router, type Request, type Response, type NextFunction } from "express";
import express from "express";
import { AgencyStatus, ScanStatus } from "@prisma/client";
import { prisma } from "./db.js";
import { getBuildingsPayload, importBuildings } from "./buildings.js";
import { parseAddressFile } from "./addressParser.js";
import { addSseClient, broadcast, sseClientCount } from "./sync.js";
import { fmtDuration, recomputeCompletion } from "./sector.js";

export const api = Router();

export const RADII = [100, 200, 300, 500] as const;
export const DAMAGE_TAGS = ["הדף / זכוכיות", "רסיסים", "פגיעה במבנה", "לכודים / נפגעים", "דליפת גז / חשמל"];
export const AGENCIES = { eod: "חבלן", mda: "מד\"א", fire: "כב\"ה", city: "עירייה" } as const;
type AgencyKey = keyof typeof AGENCIES;
const AGENCY_STATUS_LABEL: Record<AgencyStatus, string> = { NOT_CALLED: "לא זומן", EN_ROUTE: "זומן – בדרך", ON_SCENE: "במקום" };
/** סטטוס "בסריקה" נחשב תפוס לצוות אחר רק אם עודכן בטווח הזמן הזה */
const SCANNING_LOCK_MS = 20 * 60 * 1000;
const MIN_RADIUS = 20;
const MAX_RADIUS = 2000;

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

/** זהות המדווח: מפקד כוח או צוות שטח */
interface Actor {
  role: "commander" | "field";
  name: string;
  partner: string | null;
  team: string;
  unit: string | null;
  label: string;
}

function requireActor(body: any, role?: "commander"): Actor {
  const a = body?.actor ?? {};
  const name = str(a.name, 80);
  if (!name) throw new HttpError(400, "חסר שם מדווח – יש להתחבר מחדש");
  if (a.role === "commander") {
    return { role: "commander", name, partner: null, team: "מפקד", unit: null, label: `מפקד ${name}` };
  }
  if (role === "commander") throw new HttpError(403, "פעולה זו מותרת למפקד הכוח בלבד");
  const partner = str(a.partner, 80);
  const team = str(a.team, 40);
  const unit = str(a.unit, 40);
  if (!partner || !team || !unit) throw new HttpError(400, "פרטי הצוות חסרים – יש להתחבר מחדש");
  return { role: "field", name, partner, team, unit, label: `${unit} · ציוות ${team} (${name}, ${partner})` };
}

function parseSector(body: any, partial = false) {
  const out: { radius?: number | null; streets?: string[] } = {};
  if (body?.radius !== undefined) {
    if (body.radius === null || body.radius === 0 || body.radius === "") out.radius = null;
    else {
      const r = Math.round(Number(body.radius));
      if (!Number.isFinite(r) || r < MIN_RADIUS || r > MAX_RADIUS)
        throw new HttpError(400, `רדיוס חייב להיות בין ${MIN_RADIUS} ל-${MAX_RADIUS} מטר`);
      out.radius = r;
    }
  }
  if (body?.streets !== undefined) {
    if (!Array.isArray(body.streets)) throw new HttpError(400, "רשימת רחובות לא תקינה");
    out.streets = [...new Set(body.streets.map((x: unknown) => str(x, 80)).filter(Boolean) as string[])].slice(0, 60);
  }
  if (!partial && !out.radius && !(out.streets?.length))
    throw new HttpError(400, "יש להגדיר גזרת סריקה: רדיוס, רחובות או שניהם");
  return out;
}

async function logScene(sceneId: string, kind: string, text: string, actor: Actor) {
  await prisma.sceneEvent.create({ data: { sceneId, kind, text, actor: actor.label } });
}

api.get("/health", h(async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true, time: new Date().toISOString(), clients: sseClientCount() });
}));

api.get("/config", (_req, res) => {
  res.json({ radii: RADII, damageTags: DAMAGE_TAGS, agencies: AGENCIES, importProtected: !!process.env.ADMIN_TOKEN });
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

/* ---------- זירות / מוקדי נפילה ---------- */

const sceneSelect = {
  id: true, name: true, address: true, centerLat: true, centerLng: true, radius: true, streets: true,
  createdBy: true, team: true, createdAt: true, updatedAt: true, closedAt: true,
  forceStatus: true, forceUnit: true, forceTeam: true, forceMembers: true, forceBy: true, forceUpdatedAt: true,
  eod: true, mda: true, fire: true, city: true, clearedAt: true, clearedBy: true,
  forceArrivedAt: true, completedAt: true,
} as const;

async function completionCheck(ids: string[]) {
  for (const l of await recomputeCompletion(ids))
    await prisma.sceneEvent.create({ data: { sceneId: l.sceneId, kind: "timer", text: l.text, actor: "מערכת" } });
}

const statusSelect = {
  sceneId: true, buildingId: true, status: true, tags: true, note: true,
  reporter: true, partner: true, team: true, unit: true, updatedAt: true,
} as const;

async function getOpenScene(id: string) {
  const scene = await prisma.scene.findUnique({ where: { id }, select: { id: true, closedAt: true, name: true } });
  if (!scene) throw new HttpError(404, "הזירה לא נמצאה");
  if (scene.closedAt) throw new HttpError(409, "הזירה סגורה");
  return scene;
}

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
  const actor = requireActor(req.body, "commander");
  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, "מיקום נפילה לא תקין");
  const sector = parseSector(req.body);
  const address = str(req.body?.address, 120);
  const name = str(req.body?.name, 120) ?? (address ? `נפילה – ${address}` : "מוקד נפילה");
  const scene = await prisma.scene.create({
    data: {
      name, address, centerLat: lat, centerLng: lng,
      radius: sector.radius ?? null, streets: sector.streets ?? [],
      createdBy: actor.name, team: actor.team,
    },
    select: sceneSelect,
  });
  await logScene(scene.id, "open", `נפתח מוקד נפילה: ${name}`, actor);
  broadcast("change", { sceneId: scene.id });
  res.status(201).json(scene);
}));

api.patch("/scenes/:id", h(async (req, res) => {
  const actor = requireActor(req.body, "commander");
  const id = String(req.params.id);
  const data: any = {};
  Object.assign(data, parseSector(req.body, true));
  if (req.body?.name !== undefined) {
    const n = str(req.body.name, 120);
    if (!n) throw new HttpError(400, "שם זירה ריק");
    data.name = n;
  }
  if (req.body?.address !== undefined) data.address = str(req.body.address, 120);
  if (req.body?.lat !== undefined && req.body?.lng !== undefined) {
    const lat = Number(req.body.lat), lng = Number(req.body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, "מיקום לא תקין");
    data.centerLat = lat;
    data.centerLng = lng;
  }
  if (req.body?.closed !== undefined) data.closedAt = req.body.closed ? new Date() : null;
  const cur = await prisma.scene.findUnique({ where: { id }, select: { radius: true, streets: true } });
  if (!cur) throw new HttpError(404, "הזירה לא נמצאה");
  const radius = data.radius !== undefined ? data.radius : cur.radius;
  const streets = data.streets !== undefined ? data.streets : cur.streets;
  if (!radius && !streets.length) throw new HttpError(400, "יש להגדיר גזרת סריקה: רדיוס, רחובות או שניהם");
  await prisma.scene.update({ where: { id }, data });
  if (!req.body?.closed) await completionCheck([id]);
  const scene = await prisma.scene.findUniqueOrThrow({ where: { id }, select: sceneSelect });
  await logScene(id, req.body?.closed ? "close" : "edit", req.body?.closed ? "הזירה נסגרה" : "הגזרה / פרטי הזירה עודכנו", actor);
  broadcast("change", { sceneId: id });
  res.json(scene);
}));

/** כוח מטפל: שיוך ע"י מפקד / "הגעתי למוקד" ע"י צוות / ביטול */
api.post("/scenes/:id/force", h(async (req, res) => {
  const id = String(req.params.id);
  const action = req.body?.action;
  const actor = requireActor(req.body, action === "arrive" ? undefined : "commander");
  const before = await prisma.scene.findUnique({ where: { id }, select: { closedAt: true, createdAt: true, forceArrivedAt: true } });
  if (!before) throw new HttpError(404, "הזירה לא נמצאה");
  if (before.closedAt) throw new HttpError(409, "הזירה סגורה");
  let data: any;
  let text: string;
  if (action === "arrive") {
    if (actor.role === "field") {
      data = {
        forceStatus: "ARRIVED", forceUnit: actor.unit, forceTeam: actor.team,
        forceMembers: `${actor.name}, ${actor.partner}`,
      };
    } else {
      // מפקד מסמן שהכוח המשויך הגיע
      data = { forceStatus: "ARRIVED" };
    }
    text = actor.role === "field" ? `הכוח הגיע למוקד: ${actor.label}` : "המפקד סימן: הכוח הגיע למוקד";
  } else if (action === "assign") {
    const unit = str(req.body?.unit, 40);
    const team = str(req.body?.team, 40);
    const members = str(req.body?.members, 120);
    if (!unit && !team) throw new HttpError(400, "יש להזין מספר ניידת או מספר ציוות");
    const arrived = !!req.body?.arrived;
    data = { forceStatus: arrived ? "ARRIVED" : "ASSIGNED", forceUnit: unit, forceTeam: team, forceMembers: members };
    text = `${arrived ? "שויך כוח (במקום)" : "שוגר כוח"}: ${[unit, team && `ציוות ${team}`, members].filter(Boolean).join(" · ")}`;
  } else if (action === "clear") {
    data = { forceStatus: "NONE", forceUnit: null, forceTeam: null, forceMembers: null };
    text = "שיוך הכוח בוטל – הזירה ללא כוח";
  } else throw new HttpError(400, "פעולה לא תקינה");
  const now = new Date();
  if (data.forceStatus === "ARRIVED" && !before.forceArrivedAt) {
    data.forceArrivedAt = now;
    text += ` · כוח הגיע תוך ${fmtDuration(now.getTime() - before.createdAt.getTime())}`;
  }
  if (data.forceStatus === "NONE") data.forceArrivedAt = null;
  const scene = await prisma.scene.update({
    where: { id },
    data: { ...data, forceBy: actor.label, forceUpdatedAt: now },
    select: sceneSelect,
  });
  await logScene(id, "force", text, actor);
  broadcast("change", { sceneId: id });
  res.json(scene);
}));

/** זימון גורמים: חבלן / מד"א / כב"ה / עירייה */
api.post("/scenes/:id/agency", h(async (req, res) => {
  const id = String(req.params.id);
  const actor = requireActor(req.body);
  const agency = req.body?.agency as AgencyKey;
  const status = req.body?.status as AgencyStatus;
  if (!(agency in AGENCIES)) throw new HttpError(400, "גורם לא תקין");
  if (!Object.values(AgencyStatus).includes(status)) throw new HttpError(400, "סטטוס לא תקין");
  await getOpenScene(id);
  const scene = await prisma.scene.update({ where: { id }, data: { [agency]: status }, select: sceneSelect });
  await logScene(id, "agency", `${AGENCIES[agency]}: ${AGENCY_STATUS_LABEL[status]}`, actor);
  broadcast("change", { sceneId: id });
  res.json(scene);
}));

/** אישור חבלן – האזור נסרק לאחר נפילה, אין חשש */
api.post("/scenes/:id/clearance", h(async (req, res) => {
  const id = String(req.params.id);
  const actor = requireActor(req.body, "commander");
  await getOpenScene(id);
  const cleared = req.body?.cleared !== false;
  const scene = await prisma.scene.update({
    where: { id },
    data: cleared ? { clearedAt: new Date(), clearedBy: actor.name } : { clearedAt: null, clearedBy: null },
    select: { id: true },
  });
  await completionCheck([id]);
  const fresh = await prisma.scene.findUniqueOrThrow({ where: { id: scene.id }, select: sceneSelect });
  await logScene(id, "clearance", cleared ? "אישור חבלן: האזור נסרק לאחר נפילה, אין חשש" : "אישור החבלן בוטל", actor);
  broadcast("change", { sceneId: id });
  res.json(fresh);
}));

api.get("/scenes/:id/log", h(async (req, res) => {
  const events = await prisma.sceneEvent.findMany({
    where: { sceneId: String(req.params.id) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  res.json(events);
}));

/* ---------- צוותים ---------- */

api.post("/teams/heartbeat", h(async (req, res) => {
  const actor = requireActor(req.body);
  if (actor.role !== "field") return res.json({ ok: true });
  const id = `${actor.unit}|${actor.team}`;
  const data = { unit: actor.unit!, teamNo: actor.team, name: actor.name, partner: actor.partner!, lastSeenAt: new Date() };
  await prisma.team.upsert({ where: { id }, create: { id, ...data }, update: data });
  res.json({ ok: true });
}));

/* ---------- סנכרון ---------- */

/**
 * מחזיר את כל השינויים מאז `since` (מילישניות). since=0 => תמונה מלאה.
 * הלקוח קורא לזה כל 3 שניות + מיד כשמגיע אירוע SSE.
 */
api.get("/sync", h(async (req, res) => {
  const serverTime = Date.now();
  const sinceMs = Number(req.query.since) || 0;
  const since = new Date(Math.max(0, sinceMs - 5000));
  const full = sinceMs === 0;
  const teamsSince = new Date(Date.now() - 12 * 3600 * 1000);
  const [scenes, statuses, teams] = await Promise.all([
    prisma.scene.findMany({
      where: full ? { closedAt: null } : { updatedAt: { gte: since } },
      select: sceneSelect,
    }),
    prisma.buildingStatus.findMany({
      where: full
        ? { scene: { closedAt: null }, status: { not: null } }
        : { updatedAt: { gte: since } },
      select: statusSelect,
    }),
    prisma.team.findMany({
      where: full ? { lastSeenAt: { gte: teamsSince } } : { updatedAt: { gte: since } },
      orderBy: { lastSeenAt: "desc" },
    }),
  ]);
  res.json({ serverTime, full, scenes, statuses, teams });
}));

api.get("/events", (_req, res) => {
  addSseClient(res);
});

/* ---------- סטטוס בניין ---------- */

/**
 * עדכון סטטוס בניין. בניין יכול להשתייך לכמה גזרות (נפילות סמוכות) –
 * הסטטוס נכתב לכל הזירות הפתוחות שנשלחו ב-sceneIds.
 */
api.post("/buildings/:buildingId/status", h(async (req, res) => {
  const actor = requireActor(req.body);
  const buildingId = String(req.params.buildingId);
  const sceneIds: string[] = Array.isArray(req.body?.sceneIds)
    ? [...new Set(req.body.sceneIds.map(String))].slice(0, 20) as string[]
    : [];
  if (!sceneIds.length) throw new HttpError(400, "הבניין אינו בגזרת סריקה של זירה פתוחה");
  const raw = req.body?.status;
  const status: ScanStatus | null = raw === null || raw === "NONE" ? null : (raw as ScanStatus);
  if (status !== null && !Object.values(ScanStatus).includes(status)) throw new HttpError(400, "סטטוס לא תקין");
  const tags: string[] =
    status === ScanStatus.DAMAGE && Array.isArray(req.body?.tags)
      ? [...new Set(req.body.tags.map((t: unknown) => str(t, 60)).filter(Boolean) as string[])].slice(0, 20)
      : [];
  const note = status === null ? null : str(req.body?.note, 1000);
  const force = !!req.body?.force;

  const [scenes, building] = await Promise.all([
    prisma.scene.findMany({ where: { id: { in: sceneIds }, closedAt: null }, select: { id: true } }),
    prisma.building.findUnique({ where: { id: buildingId }, select: { id: true } }),
  ]);
  if (!building) throw new HttpError(404, "הבניין לא נמצא");
  if (!scenes.length) throw new HttpError(409, "הזירה נסגרה – לא ניתן לעדכן");
  const ids = scenes.map((s) => s.id);

  const rows = await prisma.$transaction(async (tx) => {
    const current = await tx.buildingStatus.findMany({ where: { buildingId, sceneId: { in: ids } } });
    const busy = current.find(
      (c) =>
        c.status === ScanStatus.SCANNING &&
        (c.team !== actor.team || c.unit !== actor.unit) &&
        Date.now() - c.updatedAt.getTime() < SCANNING_LOCK_MS
    );
    if (!force && status === ScanStatus.SCANNING && busy) {
      throw new HttpError(
        409,
        `הבניין כבר בסריקה ע"י ${busy.unit ? busy.unit + " · " : ""}ציוות ${busy.team} (${busy.reporter})`,
        { conflict: { team: busy.team, unit: busy.unit, reporter: busy.reporter, updatedAt: busy.updatedAt } }
      );
    }
    const now = new Date();
    const data = {
      status, tags, note, reporter: actor.name, partner: actor.partner, team: actor.team, unit: actor.unit, updatedAt: now,
    };
    const out = [];
    for (const sceneId of ids) {
      out.push(
        await tx.buildingStatus.upsert({
          where: { sceneId_buildingId: { sceneId, buildingId } },
          create: { sceneId, buildingId, ...data },
          update: data,
          select: statusSelect,
        })
      );
      await tx.statusEvent.create({
        data: { sceneId, buildingId, status, tags, note, reporter: actor.name, partner: actor.partner, team: actor.team, unit: actor.unit, createdAt: now },
      });
    }
    await tx.scene.updateMany({ where: { id: { in: ids } }, data: { updatedAt: now } });
    return out;
  });
  await completionCheck(ids);
  broadcast("change", { buildingId });
  res.json(rows);
}));

api.get("/buildings/:buildingId/history", h(async (req, res) => {
  const sceneIds = String(req.query.scenes ?? "").split(",").filter(Boolean);
  const events = await prisma.statusEvent.findMany({
    where: { buildingId: String(req.params.buildingId), ...(sceneIds.length ? { sceneId: { in: sceneIds } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 60,
    distinct: ["createdAt", "status"],
    select: {
      id: true, status: true, tags: true, note: true, reporter: true, partner: true, team: true, unit: true, createdAt: true,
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
