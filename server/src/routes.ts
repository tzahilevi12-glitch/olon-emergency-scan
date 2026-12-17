import { Router, type Request, type Response, type NextFunction } from "express";
import express from "express";
import { ScanStatus } from "@prisma/client";
import { prisma } from "./db.js";
import { getBuildingsPayload, importBuildings } from "./buildings.js";
import { distanceM, parseAddressFile } from "./addressParser.js";
import { addSseClient, broadcast, broadcastTo, disconnectCommanders, disconnectStaleField } from "./sync.js";
import {
  AuthError, CODE_RE, authOf, checkCommanderPin, checkRate, clearAttempts, failAttempt, getShiftConfig, issueToken, normalizeCode,
  randomCode, requireAuth, safeEqual, setCommanderPin, setShiftCode, superAdminKey, usingDefaultPin,
} from "./auth.js";
import { fmtDuration, isStreetCenterId, recomputeCompletion } from "./sector.js";

export const api = Router();

export const RADII = [100, 200, 300, 500] as const;
export const DAMAGE_TAGS = ["הדף / זכוכיות", "רסיסים", "פגיעה במבנה", "לכודים / נפגעים", "דליפת גז / חשמל"];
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

function requireActor(body: any, role?: "commander" | "field"): Actor {
  const a = body?.actor ?? {};
  const name = str(a.name, 80);
  if (!name) throw new HttpError(400, "חסר שם מדווח – יש להתחבר מחדש");
  if (a.role === "commander") {
    if (role === "field") throw new HttpError(403, "פעולה זו מיועדת לכוחות בשטח");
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
  res.json({ ok: true });
}));

/* ---------- כניסה ובקרת גישה (ציבורי – כל השאר חסום) ---------- */

const rateKey = (req: Request, kind: string) => `${kind}:${req.ip ?? "?"}`;
const authFail = (e: unknown, res: Response) => {
  if (e instanceof AuthError) return res.status(e.status).json({ error: e.message, reason: e.reason });
  throw e;
};

/** כניסת מפקד: שם + קוד מאסטר (COMMANDER_PIN) */
api.post("/auth/commander", h(async (req, res) => {
  const key = rateKey(req, "cmd");
  try {
    checkRate(key);
  } catch (e) {
    return authFail(e, res);
  }
  const name = str(req.body?.name, 80);
  const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
  if (!name) throw new HttpError(400, "יש להזין שם מפקד");
  if (!(await checkCommanderPin(pin))) {
    failAttempt(key);
    return res.status(401).json({ error: "קוד מאסטר שגוי", reason: "bad_pin" });
  }
  clearAttempts(key);
  const { token, info } = await issueToken({ role: "commander", name });
  res.json({ token, role: info.role, exp: info.exp, defaultPin: await usingDefaultPin() });
}));

/** כניסת כוח בשטח: קוד המשמרת הפעיל */
api.post("/auth/field", h(async (req, res) => {
  const key = rateKey(req, "field");
  try {
    checkRate(key);
  } catch (e) {
    return authFail(e, res);
  }
  const code = typeof req.body?.code === "string" ? normalizeCode(req.body.code) : "";
  const cfg = await getShiftConfig();
  if (!code || !safeEqual(code, cfg.code)) {
    failAttempt(key);
    return res.status(401).json({ error: "קוד משמרת שגוי — פנה למפקד הגזרה", reason: "bad_code" });
  }
  clearAttempts(key);
  const { token, info } = await issueToken({ role: "field", name: str(req.body?.name, 80) ?? undefined });
  res.json({ token, role: info.role, exp: info.exp });
}));

/**
 * איפוס חירום – מנהל-על בלבד (SUPER_ADMIN_KEY). מאפס את קוד הכניסה למפקדים ו/או את קוד המשמרת,
 * נכנס לתוקף מיד ומנתק את החיבורים שנכנסו עם הקודים הקודמים.
 */
api.post("/admin/reset", h(async (req, res) => {
  const key = rateKey(req, "admin");
  try {
    checkRate(key, 5); // איפוס חירום – מגבלה מחמירה במיוחד
  } catch (e) {
    return authFail(e, res);
  }
  const given = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  if (!given || !safeEqual(given, superAdminKey())) {
    failAttempt(key);
    return res.status(403).json({ error: "סיסמת מנהל-על שגויה", reason: "bad_admin_key" });
  }
  clearAttempts(key);
  const pin = typeof req.body?.commanderPin === "string" ? req.body.commanderPin.trim() : "";
  const code = typeof req.body?.shiftCode === "string" ? normalizeCode(req.body.shiftCode) : "";
  if (!pin && !code) throw new HttpError(400, "יש להזין לפחות קוד אחד לאיפוס (קוד מפקדים ו/או קוד משמרת)");
  if (pin && !CODE_RE.test(pin)) throw new HttpError(400, "קוד מפקדים: 4–12 ספרות או אותיות, ללא רווחים וסימנים");
  if (code && !CODE_RE.test(code)) throw new HttpError(400, "קוד משמרת: 4–12 ספרות או אותיות, ללא רווחים וסימנים");

  let commandersDisconnected = 0;
  let fieldDisconnected = 0;
  if (pin) {
    await setCommanderPin(pin);
    commandersDisconnected = disconnectCommanders();
  }
  if (code) {
    const c = await setShiftCode(code, "מנהל מערכת (איפוס חירום)");
    fieldDisconnected = disconnectStaleField(c.ver);
    broadcastTo("commander", "shift-code", { version: c.ver });
  }
  const cfg = await getShiftConfig();
  console.warn(`[admin-reset] ${new Date().toISOString()} ip=${req.ip} pin=${pin ? "reset" : "-"} shiftCode=${code ? "reset" : "-"}`);
  res.json({
    ok: true,
    commanderPin: pin || null, // מוחזר רק אם אופס (הקוד נשמר מגובב ואינו ניתן לשליפה)
    shiftCode: cfg.code,
    shiftCodeChanged: !!code,
    commandersDisconnected,
    fieldDisconnected,
  });
}));

// מכאן והלאה: כל נקודת קצה דורשת אסימון תקף
api.use(requireAuth);

api.get("/auth/check", (_req, res) => {
  const a = authOf(res);
  res.json({ ok: true, role: a.role, exp: a.exp });
});

/* ---------- קוד משמרת (מפקד בלבד) ---------- */

const requireCommander = (res: Response) => {
  if (authOf(res).role !== "commander") throw new HttpError(403, "פעולה זו מותרת למפקד הכוח בלבד");
};

api.get("/shift-code", h(async (_req, res) => {
  requireCommander(res);
  const c = await getShiftConfig();
  res.json({ code: c.code, version: c.ver, updatedAt: c.updatedAt, updatedBy: c.updatedBy, defaultPin: await usingDefaultPin() });
}));

/** החלפת קוד משמרת: קוד שהוקלד, או קוד אקראי חדש. מכשירי השטח של הקוד הקודם מנותקים מיד */
api.post("/shift-code", h(async (req, res) => {
  requireCommander(res);
  const actor = requireActor(req.body, "commander");
  const typed = typeof req.body?.code === "string" && req.body.code.trim() ? normalizeCode(req.body.code) : null;
  if (typed && !CODE_RE.test(typed)) throw new HttpError(400, "קוד משמרת: 4–12 ספרות או אותיות, ללא רווחים וסימנים");
  const cur = await getShiftConfig();
  let code = typed ?? randomCode();
  while (!typed && code === cur.code) code = randomCode();
  const c = await setShiftCode(code, actor.name);
  const disconnected = disconnectStaleField(c.ver);
  broadcastTo("commander", "shift-code", { version: c.ver });
  res.json({ code: c.code, version: c.ver, updatedAt: c.updatedAt, updatedBy: c.updatedBy, disconnected, defaultPin: await usingDefaultPin() });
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

/* ---------- זירות / מוקדי נפילה ---------- */

const sceneSelect = {
  id: true, name: true, address: true, centerLat: true, centerLng: true, radius: true, streets: true, extraBuildingIds: true,
  createdBy: true, team: true, createdAt: true, updatedAt: true, closedAt: true,
  forceStatus: true, forceUnit: true, forceTeam: true, forceMembers: true, forceBy: true, forceUpdatedAt: true,
  clearedAt: true, clearedBy: true,
  forceArrivedAt: true, completedAt: true,
  isDrill: true, simDamage: true, simBuildingId: true,
} as const;

/* ---------- סימולציה / תרגיל ---------- */

const SIM_DAMAGE_LABEL = { LIGHT: "פגיעה קלה (רסיסים / זכוכיות)", MEDIUM: "פגיעה בינונית (חזית / גג)", SEVERE: "פגיעה קשה (הרס מבני / לכודים)" } as const;
type SimDamageKey = keyof typeof SIM_DAMAGE_LABEL;

const getSim = async () =>
  (await prisma.simState.findUnique({ where: { id: "global" } })) ?? { id: "global", active: false, startedAt: null, startedBy: null, updatedAt: new Date(0) };

/** המבנה הקרוב ביותר לנקודת הנפילה – "המבנה הפגוע" בהדמיה */
async function nearestBuildingId(lat: number, lng: number): Promise<string | null> {
  const k = Math.cos((lat * Math.PI) / 180);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Building"
    WHERE lat BETWEEN ${lat - 0.002} AND ${lat + 0.002} AND lng BETWEEN ${lng - 0.0025} AND ${lng + 0.0025}
    ORDER BY (lat - ${lat}) * (lat - ${lat}) + (lng - ${lng}) * (lng - ${lng}) * ${k * k}
    LIMIT 1`;
  return rows[0]?.id ?? null;
}

api.post("/sim", h(async (req, res) => {
  const actor = requireActor(req.body, "commander");
  const active = !!req.body?.active;
  const now = new Date();
  const sim = await prisma.simState.upsert({
    where: { id: "global" },
    create: { id: "global", active, startedAt: active ? now : null, startedBy: active ? actor.name : null },
    update: { active, startedAt: active ? now : null, startedBy: active ? actor.name : null },
  });
  let closed = 0;
  if (!active) {
    // סיום תרגיל – סגירת כל זירות התרגיל הפתוחות
    const drills = await prisma.scene.findMany({ where: { isDrill: true, closedAt: null }, select: { id: true } });
    for (const d of drills) {
      await prisma.scene.update({ where: { id: d.id }, data: { closedAt: now } });
      await logScene(d.id, "close", "התרגיל הסתיים – זירת התרגיל נסגרה", actor);
    }
    closed = drills.length;
  }
  broadcast("change", { sim: true });
  res.json({ sim, closed });
}));

api.post("/scenes/:id/sim-damage", h(async (req, res) => {
  const actor = requireActor(req.body, "commander");
  const id = String(req.params.id);
  const level = String(req.body?.level) as SimDamageKey;
  if (!(level in SIM_DAMAGE_LABEL)) throw new HttpError(400, "רמת נזק לא תקינה");
  const cur = await prisma.scene.findUnique({ where: { id }, select: { isDrill: true } });
  if (!cur) throw new HttpError(404, "הזירה לא נמצאה");
  if (!cur.isDrill) throw new HttpError(409, "הדמיית נזק זמינה רק בזירת תרגיל");
  const scene = await prisma.scene.update({ where: { id }, data: { simDamage: level }, select: sceneSelect });
  await logScene(id, "sim", `הדמיית נזק: ${SIM_DAMAGE_LABEL[level]}`, actor);
  broadcast("change", { sceneId: id });
  res.json(scene);
}));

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
  // במצב סימולציה כל נפילה חדשה היא זירת תרגיל
  const drill = (await getSim()).active;
  const scene = await prisma.scene.create({
    data: {
      name, address, centerLat: lat, centerLng: lng,
      radius: sector.radius ?? null, streets: sector.streets ?? [],
      createdBy: actor.name, team: actor.team,
      ...(drill ? { isDrill: true, simDamage: "MEDIUM" as const, simBuildingId: await nearestBuildingId(lat, lng) } : {}),
    },
    select: sceneSelect,
  });
  await logScene(scene.id, "open", `${drill ? "🧪 תרגיל – " : ""}נפתח מוקד נפילה: ${name}`, actor);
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

/* ---------- כוחות פעילים בשטח (משמרות) ---------- */

const unitSelect = {
  id: true, unit: true, teamNo: true, name: true, partner: true,
  startedAt: true, lastSeenAt: true, endedAt: true, endedBy: true, updatedAt: true,
} as const;

/** רישום / חידוש משמרת של צוות שטח. צוות שכבר פעיל (אותה ניידת + ציוות) – מתעדכן ולא משוכפל. */
async function startOrRefreshShift(actor: Actor) {
  const now = new Date();
  const data = { name: actor.name, partner: actor.partner!, lastSeenAt: now };
  const cur = await prisma.activeFieldUnit.findFirst({
    where: { unit: actor.unit!, teamNo: actor.team, endedAt: null },
    orderBy: { startedAt: "desc" },
  });
  if (cur) return prisma.activeFieldUnit.update({ where: { id: cur.id }, data, select: unitSelect });
  return prisma.activeFieldUnit.create({ data: { ...data, unit: actor.unit!, teamNo: actor.team }, select: unitSelect });
}

/** סיום משמרת: הסרה מהכוחות הפעילים + שחרור שיוך מזירות פתוחות (הזירה חוזרת להתריע) */
async function endShift(u: { id: string; unit: string; teamNo: string; name: string; partner: string }, actor: Actor) {
  const now = new Date();
  const by = actor.role === "commander" ? `חפ"ק – ${actor.name}` : `הצוות (${actor.name})`;
  await prisma.activeFieldUnit.update({ where: { id: u.id }, data: { endedAt: now, endedBy: by } });
  const scenes = await prisma.scene.findMany({
    where: { closedAt: null, forceUnit: u.unit, forceTeam: u.teamNo, forceStatus: { not: "NONE" } },
    select: { id: true },
  });
  for (const sc of scenes) {
    await prisma.scene.update({
      where: { id: sc.id },
      // forceArrivedAt נשמר – זמן ההגעה הראשון כבר תועד; הזירה מסומנת "ממתין לכוח מחליף"
      data: { forceStatus: "NONE", forceUnit: null, forceTeam: null, forceMembers: null, forceBy: by, forceUpdatedAt: now },
    });
    await logScene(sc.id, "force", `סיום משמרת: ${u.unit} · ציוות ${u.teamNo} (${u.name}, ${u.partner}) – השיוך הוסר, הזירה ממתינה לכוח מחליף`, actor);
  }
  return scenes.length;
}

api.post("/shifts/start", h(async (req, res) => {
  const actor = requireActor(req.body, "field");
  const u = await startOrRefreshShift(actor);
  broadcast("change", { unitId: u.id });
  res.json(u);
}));

/** דופק צוות שטח. אם המשמרת הסתיימה (למשל ע"י החפ"ק) – מחזיר ended */
api.post("/shifts/heartbeat", h(async (req, res) => {
  const actor = requireActor(req.body, "field");
  const shiftId = str(req.body?.shiftId, 40);
  if (shiftId) {
    const u = await prisma.activeFieldUnit.findUnique({ where: { id: shiftId } });
    if (!u || u.endedAt) return res.json({ ended: true, endedBy: u?.endedBy ?? null });
    const upd = await prisma.activeFieldUnit.update({
      where: { id: shiftId },
      data: { lastSeenAt: new Date(), name: actor.name, partner: actor.partner! },
      select: unitSelect,
    });
    return res.json({ ended: false, unit: upd });
  }
  // מכשיר ללא מזהה משמרת (גרסה קודמת / רישום שנכשל) – רושמים עכשיו
  const u = await startOrRefreshShift(actor);
  broadcast("change", { unitId: u.id });
  res.json({ ended: false, unit: u });
}));

api.post("/shifts/:id/end", h(async (req, res) => {
  const actor = requireActor(req.body);
  const u = await prisma.activeFieldUnit.findUnique({ where: { id: String(req.params.id) } });
  if (!u) throw new HttpError(404, "הכוח לא נמצא");
  if (actor.role === "field" && (actor.unit !== u.unit || actor.team !== u.teamNo))
    throw new HttpError(403, "ניתן לסיים רק את המשמרת של הצוות שלך");
  if (u.endedAt) return res.json({ ok: true, released: 0 });
  const released = await endShift(u, actor);
  broadcast("change", { unitId: u.id });
  res.json({ ok: true, released });
}));

/** חילוף משמרת מלא – הוצאת כל הכוחות (מפקד בלבד) */
api.post("/shifts/end-all", h(async (req, res) => {
  const actor = requireActor(req.body, "commander");
  const units = await prisma.activeFieldUnit.findMany({ where: { endedAt: null } });
  let released = 0;
  for (const u of units) released += await endShift(u, actor);
  broadcast("change", { all: true });
  res.json({ ok: true, ended: units.length, released });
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
  const [scenes, statuses, units, sim] = await Promise.all([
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
    // מלא: כל הכוחות הפעילים. דלתא: כל שינוי, כולל משמרות שהסתיימו (כדי שהלקוח יסיר אותן)
    prisma.activeFieldUnit.findMany({
      where: full ? { endedAt: null } : { updatedAt: { gte: since } },
      orderBy: { startedAt: "asc" },
      select: unitSelect,
    }),
    getSim(),
  ]);
  res.json({ serverTime, full, scenes, statuses, units, sim: { active: sim.active, startedAt: sim.startedAt, startedBy: sim.startedBy } });
}));

api.get("/events", (_req, res) => {
  addSseClient(res, authOf(res));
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
  const extend = !!req.body?.extend;
  if (!sceneIds.length && !extend) throw new HttpError(400, "הבניין אינו בגזרת סריקה של זירה פתוחה");
  const raw = req.body?.status;
  const status: ScanStatus | null = raw === null || raw === "NONE" ? null : (raw as ScanStatus);
  if (status !== null && !Object.values(ScanStatus).includes(status)) throw new HttpError(400, "סטטוס לא תקין");
  const tags: string[] =
    status === ScanStatus.DAMAGE && Array.isArray(req.body?.tags)
      ? [...new Set(req.body.tags.map((t: unknown) => str(t, 60)).filter(Boolean) as string[])].slice(0, 20)
      : [];
  const note = status === null ? null : str(req.body?.note, 1000);
  const force = !!req.body?.force;

  if (!sceneIds.length && status === null) throw new HttpError(400, "אין סימון לאפס");
  const [scenesFound, building] = await Promise.all([
    prisma.scene.findMany({ where: { id: { in: sceneIds }, closedAt: null }, select: { id: true } }),
    prisma.building.findUnique({ where: { id: buildingId }, select: { id: true, lat: true, lng: true, street: true, houseNumber: true } }),
  ]);
  if (!building || isStreetCenterId(buildingId)) throw new HttpError(404, "הבניין לא נמצא");
  let scenes = scenesFound;
  if (!sceneIds.length) {
    /* הרחבת שטח – דיווח כוח על כתובת מחוץ לגזרה: המבנה מצורף לזירה המבוקשת / הקרובה */
    const open = await prisma.scene.findMany({
      where: { closedAt: null },
      select: { id: true, name: true, address: true, centerLat: true, centerLng: true, extraBuildingIds: true },
    });
    if (!open.length) throw new HttpError(409, "אין זירת נפילה פתוחה – לא ניתן לדווח");
    const wanted = str(req.body?.extendSceneId, 60);
    const target =
      open.find((x) => x.id === wanted) ??
      open
        .map((x) => ({ x, d: distanceM(x.centerLat, x.centerLng, building.lat, building.lng) }))
        .sort((a, b) => a.d - b.d)[0].x;
    if (!target.extraBuildingIds.includes(buildingId)) {
      await prisma.scene.update({ where: { id: target.id }, data: { extraBuildingIds: { push: buildingId } } });
      const addr = building.street ? `${building.street}${building.houseNumber ? " " + building.houseNumber : ""}` : "מבנה ללא כתובת";
      const d = Math.round(distanceM(target.centerLat, target.centerLng, building.lat, building.lng));
      await logScene(target.id, "extension", `➕ הרחבת שטח: ${addr} (${d} מ' מהמוקד) נוספה לגזרה`, actor);
    }
    scenes = [{ id: target.id }];
  }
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
