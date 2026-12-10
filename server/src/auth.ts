import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "./db.js";

/**
 * בקרת גישה לפי משמרות:
 *  - מפקד נכנס עם שם + קוד מאסטר (COMMANDER_PIN, ברירת מחדל 1234)
 *  - כוח בשטח נכנס עם קוד המשמרת הפעיל שהמפקד קבע
 *  - השרת מנפיק אסימון חתום (HMAC). אסימון של כוח שטח תקף רק לגרסת הקוד שבה נוצר –
 *    החלפת קוד משמרת פוסלת מיד את כל המכשירים שנכנסו עם הקוד הקודם.
 */

export type AuthRole = "commander" | "field";
export interface AuthInfo {
  role: AuthRole;
  ver: number; // גרסת קוד המשמרת (כוחות בשטח)
  ph?: string; // טביעת קוד המאסטר (מפקד) – החלפת COMMANDER_PIN פוסלת אסימוני מפקד
  name?: string;
  exp: number; // ms
}

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // יממה – גם בלי החלפת קוד
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // ללא 0/O/1/I/L לבלבול
export const CODE_RE = /^[\p{L}\p{N}]{4,12}$/u;

export class AuthError extends Error {
  constructor(public status: number, message: string, public reason: string) {
    super(message);
  }
}

export const commanderPin = () => process.env.COMMANDER_PIN?.trim() || "1234";
export const usingDefaultPin = () => !process.env.COMMANDER_PIN?.trim();
const pinPrint = () => crypto.createHash("sha256").update("pin:" + commanderPin()).digest("hex").slice(0, 16);

export const normalizeCode = (c: string) => c.trim().toUpperCase();

export function randomCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/* ---------- הגדרת המשמרת (שורה יחידה, במטמון) ---------- */
interface ShiftCache {
  code: string;
  ver: number;
  secret: string;
  updatedAt: Date;
  updatedBy: string | null;
}
let cache: ShiftCache | null = null;

export async function getShiftConfig(): Promise<ShiftCache> {
  if (cache) return cache;
  let c = await prisma.shiftConfig.findUnique({ where: { id: "global" } });
  if (!c)
    c = await prisma.shiftConfig.upsert({
      where: { id: "global" },
      create: { id: "global", activeShiftCode: randomCode(), codeVersion: 1, secret: crypto.randomBytes(32).toString("hex") },
      update: {},
    });
  cache = { code: c.activeShiftCode, ver: c.codeVersion, secret: c.secret, updatedAt: c.updatedAt, updatedBy: c.updatedBy };
  return cache;
}

export async function setShiftCode(code: string, by: string): Promise<ShiftCache> {
  const cur = await getShiftConfig();
  const c = await prisma.shiftConfig.update({
    where: { id: "global" },
    data: { activeShiftCode: code, codeVersion: cur.ver + 1, updatedBy: by },
  });
  cache = { code: c.activeShiftCode, ver: c.codeVersion, secret: c.secret, updatedAt: c.updatedAt, updatedBy: c.updatedBy };
  return cache;
}

/* ---------- אסימונים ---------- */
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (data: string, secret: string) => crypto.createHmac("sha256", secret).update(data).digest("base64url");

export async function issueToken(info: Omit<AuthInfo, "exp" | "ver" | "ph">): Promise<{ token: string; info: AuthInfo }> {
  const cfg = await getShiftConfig();
  const full: AuthInfo = {
    ...info,
    ver: cfg.ver,
    ...(info.role === "commander" ? { ph: pinPrint() } : {}),
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const body = b64(JSON.stringify(full));
  return { token: `${body}.${sign(body, cfg.secret)}`, info: full };
}

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export async function verifyToken(token: string | undefined | null): Promise<AuthInfo> {
  if (!token) throw new AuthError(401, "נדרשת כניסה למערכת", "missing");
  const cfg = await getShiftConfig();
  const [body, sig] = token.split(".");
  if (!body || !sig || !safeEqual(sig, sign(body, cfg.secret))) throw new AuthError(401, "נדרשת כניסה למערכת", "invalid");
  let info: AuthInfo;
  try {
    info = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new AuthError(401, "נדרשת כניסה למערכת", "invalid");
  }
  if (!info.exp || info.exp < Date.now()) throw new AuthError(401, "תוקף הכניסה פג – נדרשת כניסה מחדש", "expired");
  if (info.role === "field" && info.ver !== cfg.ver)
    throw new AuthError(401, "קוד המשמרת הוחלף — נדרשת כניסה מחדש", "code_changed");
  if (info.role === "commander" && info.ph !== pinPrint())
    throw new AuthError(401, "קוד המאסטר עודכן — נדרשת כניסה מחדש", "pin_changed");
  if (info.role !== "commander" && info.role !== "field") throw new AuthError(401, "נדרשת כניסה למערכת", "invalid");
  return info;
}

export function tokenFrom(req: Request): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7).trim();
  // EventSource אינו יכול לשלוח כותרות – האסימון מגיע בפרמטר
  const q = req.query.token;
  return typeof q === "string" ? q : null;
}

/** חוסם כל בקשה בלי אסימון תקף (401). כוח בשטח אינו יכול להתחזות למפקד (403). */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  verifyToken(tokenFrom(req))
    .then((info) => {
      const claimed = (req.body as any)?.actor?.role;
      if (info.role === "field" && claimed === "commander")
        return res.status(403).json({ error: "פעולה זו מותרת למפקד הכוח בלבד" });
      res.locals.auth = info;
      next();
    })
    .catch((e) => {
      if (e instanceof AuthError) return res.status(e.status).json({ error: e.message, reason: e.reason });
      next(e);
    });
}

export const authOf = (res: Response) => res.locals.auth as AuthInfo;

/* ---------- הגבלת ניסיונות כניסה (נגד ניחוש קודים) ---------- */
const attempts = new Map<string, { n: number; until: number }>();
const MAX_FAILS = 20; // טלפונים סלולריים חולקים לעיתים אותה כתובת IP
const WINDOW_MS = 10 * 60 * 1000;

export function checkRate(key: string) {
  const a = attempts.get(key);
  if (a && a.until > Date.now() && a.n >= MAX_FAILS)
    throw new AuthError(429, "יותר מדי ניסיונות כניסה שגויים – נסה שוב בעוד כמה דקות", "rate");
}
export function failAttempt(key: string) {
  const a = attempts.get(key);
  if (!a || a.until < Date.now()) attempts.set(key, { n: 1, until: Date.now() + WINDOW_MS });
  else a.n++;
}
export const clearAttempts = (key: string) => attempts.delete(key);
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
}, WINDOW_MS).unref();
