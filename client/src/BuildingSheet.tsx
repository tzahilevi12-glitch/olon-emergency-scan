import { useEffect, useState } from "react";
import type { Building, HistoryEvent, Profile, Scene, Status, StatusRow } from "./types";
import { DAMAGE_TAGS, STATUS_META } from "./types";
import { addressLabel, distanceM, fmtTime, navUrl, timeAgo } from "./geo";
import { fetchHistory } from "./api";

interface Props {
  building: Building;
  profile: Profile;
  scenes: Scene[]; // הזירות שהבניין בגזרתן
  status: StatusRow | undefined;
  onClose(): void;
  onSetStatus(status: Status | null, extra?: { tags?: string[]; note?: string }): Promise<boolean>;
  onOpenSceneHere?(b: Building): void;
}

export const reporterLine = (s: { unit: string | null; team: string; reporter: string; partner: string | null }) =>
  s.team === "מפקד"
    ? `מפקד ${s.reporter}`
    : `${s.unit ? s.unit + " · " : ""}ציוות ${s.team} · ${s.reporter}${s.partner ? ", " + s.partner : ""}`;

export function BuildingSheet({ building: b, profile, scenes, status, onClose, onSetStatus, onOpenSceneHere }: Props) {
  const [damageMode, setDamageMode] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const sceneIds = scenes.map((s) => s.id);

  useEffect(() => {
    setDamageMode(false);
    setTags(status?.status === "DAMAGE" ? status.tags : []);
    setNote("");
    setShowHistory(false);
    setHistory(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id]);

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
    if (ok && s !== "SCANNING") onClose();
    if (ok) setNote("");
  };

  return (
    <div className="sheet" role="dialog" aria-label={addressLabel(b)}>
      <div className="sheet-handle" onClick={onClose} />
      <div className="sheet-head">
        <div>
          <h3>{addressLabel(b)}</h3>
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

      {!scenes.length ? (
        <div className="sheet-body">
          <div className="alert warn-soft">המבנה אינו בגזרת סריקה של אף זירה פעילה.</div>
          {profile.role === "commander" && onOpenSceneHere && (
            <button className="btn btn-danger btn-lg" onClick={() => onOpenSceneHere(b)}>
              💥 פתיחת זירת נפילה בכתובת זו
            </button>
          )}
          <a className="btn btn-ghost" href={navUrl(b.lat, b.lng)} target="_blank" rel="noreferrer">
            🧭 ניווט (Waze)
          </a>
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

          {!damageMode ? (
            <>
              <div className="status-btns">
                <button disabled={busy} className={`sbtn sb-SCANNING ${cur === "SCANNING" ? "on" : ""}`} onClick={() => act("SCANNING")}>
                  🔵<span>בסריקה כעת</span>
                </button>
                <button disabled={busy} className={`sbtn sb-CLEAR ${cur === "CLEAR" ? "on" : ""}`} onClick={() => act("CLEAR")}>
                  🟢<span>נסרק – תקין</span>
                </button>
                <button disabled={busy} className={`sbtn sb-DAMAGE ${cur === "DAMAGE" ? "on" : ""}`} onClick={() => setDamageMode(true)}>
                  🔴<span>חריג / נזק</span>
                </button>
              </div>
              <input
                className="note-input"
                placeholder="הערה (לא חובה) – תצורף לדיווח"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <div className="row-btns">
                {cur && (
                  <button className="btn btn-ghost" disabled={busy} onClick={() => act(null, {})}>
                    ↩️ ביטול סטטוס (טעות)
                  </button>
                )}
                <button className="btn btn-ghost" onClick={() => setShowHistory((v) => !v)}>
                  🕓 היסטוריה
                </button>
                <a className="btn btn-ghost" href={navUrl(b.lat, b.lng)} target="_blank" rel="noreferrer">
                  🧭 ניווט
                </a>
              </div>
            </>
          ) : (
            <div className="damage-form">
              <b>סוג החריג (ניתן לבחור כמה):</b>
              <div className="chips">
                {DAMAGE_TAGS.map((t) => (
                  <button
                    key={t}
                    className={`chip ${tags.includes(t) ? "on" : ""}`}
                    onClick={() => setTags((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t]))}
                  >
                    {tags.includes(t) ? "✓ " : ""}
                    {t}
                  </button>
                ))}
              </div>
              <textarea
                placeholder="הערה חופשית (קומה, מספר נפגעים, פרטים נוספים)…"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
              />
              <div className="row-btns">
                <button className="btn btn-danger btn-lg grow" disabled={busy} onClick={() => act("DAMAGE", { tags, note: note.trim() || undefined })}>
                  🔴 שמירת חריג
                </button>
                <button className="btn btn-ghost" onClick={() => setDamageMode(false)}>
                  חזרה
                </button>
              </div>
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
