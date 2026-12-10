import type { Response } from "express";

/** ערוץ Server-Sent Events – דוחף "יש שינוי" לכל המכשירים המחוברים. הלקוח מושך את השינויים מיד. */
const clients = new Set<Response>();

export function addSseClient(res: Response) {
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  clients.add(res);
  res.on("close", () => clients.delete(res));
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
