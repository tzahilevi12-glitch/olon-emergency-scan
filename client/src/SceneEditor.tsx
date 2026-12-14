import { useMemo, useState } from "react";
import type { Building } from "./types";
import { RADII } from "./types";
import { SearchBar } from "./SearchBar";
import { addressLabel, distanceM, normalizeHe } from "./geo";

export interface SceneDraft {
  sceneId?: string; // עריכה של זירה קיימת
  lat: number | null;
  lng: number | null;
  address: string;
  name: string;
  radius: number | null;
  streets: string[];
}

interface Props {
  draft: SceneDraft;
  buildings: Building[];
  /** לחיפוש כתובת המוקד – כולל נקודות "מרכז רחוב" */
  searchBuildings?: Building[];
  inSectorCount: number;
  picking: boolean;
  onChange(d: SceneDraft): void;
  onTogglePick(): void;
  onSubmit(): Promise<void>;
  onCancel(): void;
}

/** פתיחה / עריכה של זירת נפילה: מוקד + גזרת סריקה (רדיוס / רחובות / שילוב) */
export function SceneEditor({ draft, buildings, searchBuildings, inSectorCount, picking, onChange, onTogglePick, onSubmit, onCancel }: Props) {
  const [busy, setBusy] = useState(false);
  const [streetQ, setStreetQ] = useState("");
  const [customR, setCustomR] = useState(() =>
    draft.radius && !(RADII as readonly number[]).includes(draft.radius) ? String(draft.radius) : ""
  );
  const set = (patch: Partial<SceneDraft>) => onChange({ ...draft, ...patch });
  const editing = !!draft.sceneId;

  // כל הרחובות + מרחק הבניין הקרוב ביותר למוקד
  const streets = useMemo(() => {
    const m = new Map<string, { street: string; count: number; minD: number; norm: string }>();
    for (const b of buildings) {
      if (!b.street) continue;
      const e = m.get(b.street) ?? { street: b.street, count: 0, minD: Infinity, norm: normalizeHe(b.street) };
      e.count++;
      if (draft.lat !== null && draft.lng !== null) e.minD = Math.min(e.minD, distanceM(draft.lat, draft.lng, b.lat, b.lng));
      m.set(b.street, e);
    }
    return [...m.values()];
  }, [buildings, draft.lat, draft.lng]);

  const streetOptions = useMemo(() => {
    const q = normalizeHe(streetQ);
    const list = q
      ? streets.filter((s) => s.norm.includes(q)).sort((a, b) => a.street.localeCompare(b.street, "he"))
      : streets.filter((s) => s.minD <= 500).sort((a, b) => a.minD - b.minD);
    return list.slice(0, 14);
  }, [streets, streetQ]);

  const toggleStreet = (st: string) =>
    set({ streets: draft.streets.includes(st) ? draft.streets.filter((x) => x !== st) : [...draft.streets, st] });

  const valid = draft.lat !== null && (!!draft.radius || draft.streets.length > 0);
  const radiusMode = draft.radius === null ? "none" : (RADII as readonly number[]).includes(draft.radius) ? String(draft.radius) : "custom";

  return (
    <div className="sheet editor" role="dialog">
      <div className="sheet-handle" onClick={onCancel} />
      <div className="sheet-head">
        <h3>{editing ? "✏️ עריכת זירת נפילה" : "💥 הוספת זירת נפילה חדשה"}</h3>
        <button className="icon-btn" onClick={onCancel} aria-label="סגור">
          ✕
        </button>
      </div>
      <div className="sheet-body">
        {/* 1. מוקד הנפילה */}
        <section>
          <b>1. כתובת / נקודת הנפילה</b>
          <div className="editor-search">
            <SearchBar
              buildings={searchBuildings ?? buildings}
              placeholder="חיפוש כתובת בחולון (למשל סוקולוב 45)"
              onSelect={(b) =>
                set({
                  lat: b.lat, lng: b.lng, address: addressLabel(b),
                  name: draft.name && editing ? draft.name : `נפילה – ${addressLabel(b)}`,
                })
              }
            />
          </div>
          <button className={`btn ${picking ? "btn-primary" : "btn-ghost"}`} onClick={onTogglePick}>
            {picking ? "👆 לחץ על המפה לסימון נקודת הנפילה…" : "📍 בחירת נקודה במפה"}
          </button>
          {draft.lat !== null ? (
            <div className="picked">💥 {draft.address || "נקודה במפה"} </div>
          ) : (
            <div className="muted small">טרם נבחרה נקודת נפילה</div>
          )}
          <label>
            כתובת לתצוגה
            <input value={draft.address} onChange={(e) => set({ address: e.target.value })} placeholder="סוקולוב 45" />
          </label>
        </section>

        {/* 2. גזרת סריקה */}
        <section>
          <b>2. גזרת סריקה – לפי רדיוס</b>
          <div className="seg wrap-seg">
            <button className={radiusMode === "none" ? "on" : ""} onClick={() => set({ radius: null })}>
              ללא
            </button>
            {RADII.map((r) => (
              <button key={r} className={radiusMode === String(r) ? "on" : ""} onClick={() => set({ radius: r })}>
                {r} מ'
              </button>
            ))}
            <button className={radiusMode === "custom" ? "on" : ""} onClick={() => set({ radius: Number(customR) || 150 })}>
              אחר
            </button>
          </div>
          {radiusMode === "custom" && (
            <label>
              רדיוס חופשי (מטרים)
              <input
                type="number"
                inputMode="numeric"
                min={20}
                max={2000}
                value={customR || String(draft.radius ?? "")}
                onChange={(e) => {
                  setCustomR(e.target.value);
                  const n = Math.round(Number(e.target.value));
                  if (n >= 20 && n <= 2000) set({ radius: n });
                }}
              />
            </label>
          )}
        </section>

        <section>
          <b>וגם / או – לפי רחובות</b>
          {draft.streets.length > 0 && (
            <div className="chips">
              {draft.streets.map((st) => (
                <button key={st} className="chip on" onClick={() => toggleStreet(st)}>
                  {st} ✕
                </button>
              ))}
            </div>
          )}
          <input className="note-input" placeholder="חיפוש רחוב להוספה…" value={streetQ} onChange={(e) => setStreetQ(e.target.value)} />
          <div className="street-pick">
            {!streetQ && <div className="small muted">רחובות סמוכים למוקד:</div>}
            {streetOptions.map((s) => (
              <label key={s.street} className="check-row">
                <input type="checkbox" checked={draft.streets.includes(s.street)} onChange={() => toggleStreet(s.street)} />
                <span>{s.street}</span>
                <small>
                  {s.count} מבנים{Number.isFinite(s.minD) ? ` · ${Math.round(s.minD)} מ'` : ""}
                </small>
              </label>
            ))}
            {streetOptions.length === 0 && <div className="small muted">{streetQ ? "לא נמצא רחוב" : "בחר נקודת נפילה כדי לראות רחובות סמוכים"}</div>}
          </div>
        </section>

        <label>
          שם הזירה
          <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="נפילה – סוקולוב 45" />
        </label>

        <div className={`sector-count ${valid ? "" : "warn"}`}>
          {valid ? `📋 ${inSectorCount} מבנים ייכנסו לרשימת הסריקה` : "יש לבחור נקודת נפילה ולהגדיר רדיוס או רחובות"}
        </div>

        <button
          className="btn btn-danger btn-lg"
          disabled={!valid || busy}
          onClick={async () => {
            setBusy(true);
            await onSubmit().finally(() => setBusy(false));
          }}
        >
          {editing ? "שמירת שינויים" : "💥 פתיחת זירת הנפילה"}
        </button>
      </div>
    </div>
  );
}
