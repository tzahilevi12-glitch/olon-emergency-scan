import { useSyncExternalStore } from "react";
import type { Scene } from "./types";

/** שעון גלובלי אחד שמתקתק כל שנייה לכל הטיימרים בדף */
let now = Date.now();
const subs = new Set<() => void>();
setInterval(() => {
  now = Date.now();
  subs.forEach((f) => f());
}, 1000);

export const useNow = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => now
  );

/** MM:SS או HH:MM:SS */
export function fmtDur(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export interface SceneTimes {
  waiting: boolean; // שלב א' – ממתין לכוח
  arrivalMs: number; // זמן המתנה רץ / זמן הגעה נעול
  completed: boolean; // שלב ב' הסתיים
  totalMs: number; // זמן כולל רץ / נעול
}

export function sceneTimes(s: Scene, nowMs: number): SceneTimes {
  const start = new Date(s.createdAt).getTime();
  const arrived = s.forceArrivedAt ? new Date(s.forceArrivedAt).getTime() : null;
  const done = s.completedAt ? new Date(s.completedAt).getTime() : null;
  return {
    waiting: arrived === null,
    arrivalMs: (arrived ?? nowMs) - start,
    completed: done !== null,
    totalMs: (done ?? nowMs) - start,
  };
}

/** טקסטים לדוחות */
export function timesText(s: Scene, nowMs = Date.now()) {
  const t = sceneTimes(s, nowMs);
  return {
    arrival: t.waiting ? `⏱️ ממתין לכוח: ${fmtDur(t.arrivalMs)}` : `⏱️ כוח הגיע תוך ${fmtDur(t.arrivalMs)}`,
    total: t.completed ? `⏱️ סה"כ זמן טיפול וסריקה: ${fmtDur(t.totalMs)}` : `⏱️ זמן מאז הנפילה: ${fmtDur(t.totalMs)} (סריקה בתהליך)`,
  };
}

/** תצוגת הטיימרים של זירה */
export function SceneTimer({ scene, compact = false }: { scene: Scene; compact?: boolean }) {
  const n = useNow();
  const t = sceneTimes(scene, n);
  if (compact)
    return (
      <span className="timer-compact">
        <span className={`tm ${t.waiting ? "tm-wait" : "tm-ok"}`}>
          {t.waiting ? "ממתין לכוח " : "הגעה "}
          <b>{fmtDur(t.arrivalMs)}</b>
        </span>
        <span className={`tm ${t.completed ? "tm-done" : "tm-run"}`}>
          {t.completed ? "✓ סה\"כ " : "כולל "}
          <b>{fmtDur(t.totalMs)}</b>
        </span>
      </span>
    );
  return (
    <div className="timer-box">
      <div className={`timer-row ${t.waiting ? "tm-wait" : "tm-ok"}`}>
        <span>{t.waiting ? "🚨 ממתין לכוח" : "🚓 כוח הגיע תוך"}</span>
        <b className="clock">{fmtDur(t.arrivalMs)}</b>
      </div>
      <div className={`timer-row ${t.completed ? "tm-done" : "tm-run"}`}>
        <span>{t.completed ? "✅ סה\"כ זמן טיפול וסריקה" : "⏱️ זמן מאז הנפילה"}</span>
        <b className="clock">{fmtDur(t.totalMs)}</b>
      </div>
    </div>
  );
}

/** טיימר מינימלי לבר העליון במובייל: ממתין לכוח (אדום מהבהב) או זמן כולל */
export function MiniTimer({ scene }: { scene: Scene }) {
  const n = useNow();
  const t = sceneTimes(scene, n);
  return t.waiting ? (
    <span className="mini-timer mt-wait">🚨 <b>{fmtDur(t.arrivalMs)}</b></span>
  ) : (
    <span className={`mini-timer ${t.completed ? "mt-done" : "mt-run"}`}>{t.completed ? "✓" : "⏱️"} <b>{fmtDur(t.totalMs)}</b></span>
  );
}
