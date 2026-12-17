import { useEffect, useState } from "react";
import type { Building, HistoryEvent, Profile, Scene, Status, StatusRow } from "./types";
import { STATUS_META } from "./types";
import { addressLabel, distanceM, fmtDist, fmtTime, timeAgo } from "./geo";
import { fetchHistory } from "./api";

interface Props {
  building: Building;
  profile: Profile;
  scenes: Scene[]; // הזירות שהבניין בגזרתן
  status: StatusRow | undefined;
  onClose(): void;
  onSetStatus(status: Status | null, extra?: { tags?: string[]; note?: string }): Promise<boolean>;
  onOpenSceneHere?(b: Building): void;
  myPos?: { lat: number; lng: number } | null; // מיקום המשתמש – להצגת המרחק
  initialFall?: boolean; // פתיחה ישירה במצב "נפילה ודאית" (מרשימת הסריקה)
  isExt?: boolean; // המבנה נוסף לגזרה כהרחבת שטח
  extendTarget?: Scene | null; // כוח בשטח: זירה שאליה יצורף דיווח מחוץ לגזרה
}

export const reporterLine = (s: { unit: string | null; team: string; reporter: string; partner: string | null }) =>
  s.team === "מפקד"
    ? `מפקד ${s.reporter}`
    : `${s.unit ? s.unit + " · " : ""}ציוות ${s.team} · ${s.reporter}${s.partner ? ", " + s.partner : ""}`;

export function BuildingSheet({ building: b, profile, scenes, status, onClose, onSetStatus, onOpenSceneHere, myPos, initialFall, isExt, extendTarget }: Props) {
  const [fallMode, setFallMode] = useState(!!initialFall);
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const sceneIds = scenes.map((s) => s.id);

  useEffect(() => {
    setFallMode(!!initialFall);
    setNote("");
    setShowHistory(false);
    setHistory(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, initialFall]);

  useEffect(() => {
    if (!showHistory) return;
    let alive = true;
    fetchHistory(b.id, sceneIds).then((h) => alive && setHistory(h)).catch(() => alive && setHistory([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHistory, b.id, status?.updatedAt]);

  const cur = status?.status ?? null;
  const nearest = scenes
    .map((s) => ({ s, d: Math.round(distanceM(s.centerLat, s.centerLng, b.lat, b.lng)) }))
    .sort((a, c) => a.d - c.d)[0];

  const act = async (s: Status | null, extra?: { tags?: string[]; note?: string }) => {
    setBusy(true);
    const ok = await onSetStatus(s, extra ?? { note: note.trim() || undefined });
    setBusy(false);
    if (ok) onClose();
    if (ok) setNote("");
  };

  return (
    <div className="sheet" role="dialog" aria-label={addressLabel(b)}>
      <div className="sheet-handle" onClick={onClose} />
      <div className="sheet-head">
        <div>
          <h3 className="bs-addr">{addressLabel(b)}</h3>
          {isExt && <div className="ext-badge">➕ הרחבת שטח – דיווח כוח מחוץ לגזרה המקורית</div>}
          {scenes.length > 0 && (
            <div className={`bs-status-chip cs-${cur ?? "NONE"}`}>
              {STATUS_META[cur ?? "NONE"].emoji} {cur === "CLEAR" ? "✓ " : cur === "DAMAGE" ? "! " : ""}
              {STATUS_META[cur ?? "NONE"].label}
            </div>
          )}
          {myPos && <div className="bs-dist">📍 {fmtDist(distanceM(myPos.lat, myPos.lng, b.lat, b.lng))} ממך</div>}
          <div className="muted small">
            {b.name && <span>{b.name} · </span>}
            {b.levels ? <span>{b.levels} קומות · </span> : null}
            {nearest ? <span>{nearest.d} מ' ממוקד {nearest.s.address ?? nearest.s.name}</span> : <span>מחוץ לגזרות הסריקה</span>}
          </div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="סגור">
          ✕
        </button>
      </div>

      {!scenes.length && extendTarget ? (
        <div className="sheet-body">
          <div className="ext-note">
            <b>➕ הרחבת סריקה – כתובת מחוץ לגזרה</b>
            <div className="small">
              הדיווח יתווסף לזירה <b>{extendTarget.address ?? extendTarget.name}</b> (
              {fmtDist(distanceM(extendTarget.centerLat, extendTarget.centerLng, b.lat, b.lng))} מהמוקד) ויופיע מיד בחפ"ק כדיווח שטח.
            </div>
          </div>
          {!fallMode ? (
            <div className="two-btns">
              <button disabled={busy} className="big-btn big-clear" onClick={() => act("CLEAR", {})}>
                <span>🟢</span>נסרק - אין נפילה
              </button>
              <button disabled={busy} className="big-btn big-fall" onClick={() => setFallMode(true)}>
                <span>🔴</span>נפילה ודאית
              </button>
            </div>
          ) : (
            <div className="damage-form">
              <textarea
                placeholder="הערה קצרה (לא חובה) – קומה, נפגעים, פרטים…"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                autoFocus
              />
              <button className="big-btn big-fall" disabled={busy} onClick={() => act("DAMAGE", { note: note.trim() || undefined })}>
                <span>🔴</span>דווח נפילה ודאית
              </button>
              <button className="btn btn-ghost" onClick={() => setFallMode(false)}>
                חזרה
              </button>
            </div>
          )}
        </div>
      ) : !scenes.length ? (
        <div className="sheet-body">
          <div className="alert warn-soft">המבנה אינו בגזרת סריקה של אף זירה פעילה.</div>
          {profile.role === "commander" && onOpenSceneHere && (
            <button className="btn btn-danger btn-lg" onClick={() => onOpenSceneHere(b)}>
              💥 פתיחת זירת נפילה בכתובת זו
            </button>
          )}
        </div>
      ) : (
        <div className="sheet-body">
          <div className={`cur-status cs-${cur ?? "NONE"}`}>
            <span>{STATUS_META[cur ?? "NONE"].emoji}</span>
            <div>
              <b>{STATUS_META[cur ?? "NONE"].label}</b>
              {status && cur && (
                <div className="small">
                  {reporterLine(status)} · {fmtTime(status.updatedAt)} ({timeAgo(status.updatedAt)})
                  {status.pending && " · ⏳ שולח…"}
                </div>
              )}
              {status?.status === "DAMAGE" && status.tags.length > 0 && (
                <div className="tags-inline">{status.tags.map((t) => <span key={t}>{t}</span>)}</div>
              )}
              {cur && status?.note && <div className="small">📝 {status.note}</div>}
              {scenes.length > 1 && <div className="small muted">משותף ל-{scenes.length} גזרות: {scenes.map((s) => s.address ?? s.name).join(", ")}</div>}
            </div>
          </div>

          {!fallMode ? (
            <>
              <div className="two-btns">
                <button disabled={busy} className={`big-btn big-clear ${cur === "CLEAR" ? "on" : ""}`} onClick={() => act("CLEAR", {})}>
                  <span>🟢</span>נסרק - אין נפילה
                </button>
                <button disabled={busy} className={`big-btn big-fall ${cur === "DAMAGE" ? "on" : ""}`} onClick={() => setFallMode(true)}>
                  <span>🔴</span>נפילה ודאית
                </button>
              </div>
              <div className="row-btns small-actions">
                {cur && (
                  <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act(null, {})}>
                    ↩️ איפוס סימון
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => setShowHistory((v) => !v)}>
                  🕓 היסטוריה
                </button>
              </div>
            </>
          ) : (
            <div className="damage-form">
              <textarea
                placeholder="הערה קצרה (לא חובה) – קומה, נפגעים, פרטים…"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                autoFocus
              />
              <button className="big-btn big-fall" disabled={busy} onClick={() => act("DAMAGE", { note: note.trim() || undefined })}>
                <span>🔴</span>דווח נפילה ודאית
              </button>
              <button className="btn btn-ghost" onClick={() => setFallMode(false)}>
                חזרה
              </button>
            </div>
          )}

          {showHistory && (
            <div className="history">
              <b>היסטוריית עדכונים</b>
              {history === null ? (
                <div className="muted small">טוען…</div>
              ) : history.length === 0 ? (
                <div className="muted small">אין עדכונים לבניין זה</div>
              ) : (
                <ul>
                  {history.map((h) => (
                    <li key={h.id}>
                      <span>{h.status ? STATUS_META[h.status].emoji : "↩️"}</span>
                      <div>
                        <b>{h.status ? STATUS_META[h.status].short : "סטטוס בוטל"}</b> · {reporterLine(h)}
                        <div className="muted small">{new Date(h.createdAt).toLocaleString("he-IL")}</div>
                        {h.tags.length > 0 && <div className="small">{h.tags.join(" | ")}</div>}
                        {h.note && <div className="small">📝 {h.note}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
