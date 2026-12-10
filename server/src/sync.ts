import type { Response } from "express";
import type { AuthInfo } from "./auth.js";

/** ערוץ Server-Sent Events – דוחף "יש שינוי" לכל המכשירים המחוברים. הלקוח מושך את השינויים מיד. */
const clients = new Set<Response>();
const meta = new Map<Response, AuthInfo>();

export function addSseClient(res: Response, auth: AuthInfo) {
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  clients.add(res);
  meta.set(res, auth);
  res.on("close", () => {
    clients.delete(res);
    meta.delete(res);
  });
}

/** אירוע לתפקיד מסוים בלבד (למשל עדכון קוד משמרת – למפקדים) */
export function broadcastTo(role: AuthInfo["role"], event: string, data: unknown) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    if (meta.get(c)?.role !== role) continue;
    try {
      c.write(msg);
    } catch {
      clients.delete(c);
    }
  }
}

/** קוד המשמרת הוחלף: מודיעים למכשירי השטח של הקוד הקודם וסוגרים את החיבור שלהם */
export function disconnectStaleField(currentVer: number) {
  let n = 0;
  for (const c of [...clients]) {
    const m = meta.get(c);
    if (m?.role !== "field" || m.ver === currentVer) continue;
    try {
      c.write(`event: auth\ndata: ${JSON.stringify({ reason: "code_changed" })}\n\n`);
      c.end();
    } catch {
      /* כבר נסגר */
    }
    clients.delete(c);
    meta.delete(c);
    n++;
  }
  return n;
}

/** קוד המפקדים אופס: ניתוק כל חיבורי המפקדים (יידרשו להיכנס עם הקוד החדש) */
export function disconnectCommanders() {
  let n = 0;
  for (const c of [...clients]) {
    if (meta.get(c)?.role !== "commander") continue;
    try {
      c.write(`event: auth\ndata: ${JSON.stringify({ reason: "pin_changed" })}\n\n`);
      c.end();
    } catch {
      /* כבר נסגר */
    }
    clients.delete(c);
    meta.delete(c);
    n++;
  }
  return n;
}

export function broadcast(event: string, data: unknown) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    try {
      c.write(msg);
    } catch {
      clients.delete(c);
    }
  }
}

// שמירת חיבור פתוח מול פרוקסי (Render)
setInterval(() => {
  for (const c of clients) {
    try {
      c.write(": ping\n\n");
    } catch {
      clients.delete(c);
    }
  }
}, 20000).unref();

export const sseClientCount = () => clients.size;
