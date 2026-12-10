import { useMemo, useState } from "react";
import type { Building, StatusRow } from "./types";
import { addressLabel, fmtTime } from "./geo";
import { reporterLine } from "./BuildingSheet";

interface Props {
  inScene: { b: Building; d: number }[];
  statusOf(id: string): StatusRow | undefined;
  onClear(b: Building): void; // נסרק - אין נפילה
  onFall(b: Building): void; // נפילה ודאית (פותח הערה)
  onFocus(b: Building): void; // מרכוז במפה
  onOpen(b: Building): void; // פרטים / איפוס
}

type Row = { b: Building; d: number };
type Group = { street: string; rows: Row[] };

/** קיבוץ לפי רחוב, ממוין לפי מספר בית; מבנים ללא כתובת בסוף לפי מרחק מהמוקד */
function groupByStreet(rows: Row[]): Group[] {
  const m = new Map<string, Row[]>();
  const none: Row[] = [];
  for (const r of rows) {
    if (!r.b.street) none.push(r);
    else (m.get(r.b.street) ?? m.set(r.b.street, []).get(r.b.street)!).push(r);
  }
  const out = [...m.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "he"))
    .map(([street, rs]) => ({
      street,
      rows: rs.sort((a, b) => (a.b.houseNum ?? 0) - (b.b.houseNum ?? 0) || (a.b.houseNumber ?? "").localeCompare(b.b.houseNumber ?? "", "he")),
    }));
  if (none.length) out.push({ street: "מבנים ללא כתובת רשומה", rows: none.sort((a, b) => a.d - b.d) });
  return out;
}

/** רשימת סריקה למובייל: ממתינים למעלה (עם 2 כפתורים ישירים), נסרקו למטה */
export function MobileScanList({ inScene, statusOf, onClear, onFall, onFocus, onOpen }: Props) {
  const [showDone, setShowDone] = useState(true);
  const { pending, done } = useMemo(() => {
    const pending: Row[] = [];
    const done: Row[] = [];
    for (const r of inScene) {
      const s = statusOf(r.b.id)?.status;
      (s === "CLEAR" || s === "DAMAGE" ? done : pending).push(r);
    }
    return { pending: groupByStreet(pending), done: groupByStreet(done) };
  }, [inScene, statusOf]);
  const nPending = pending.reduce((n, g) => n + g.rows.length, 0);
  const nDone = done.reduce((n, g) => n + g.rows.length, 0);

  const label = (b: Building, d: number, inStreet: boolean) =>
    inStreet && b.street && b.houseNumber ? `${b.street} ${b.houseNumber}` : b.street ? addressLabel(b) : `מבנה · ${Math.round(d)} מ' מהמוקד`;

  return (
    <div className="msl">
      <div className="msl-summary">
        <span>🟡 ממתינים <b>{nPending}</b></span>
        <span>✅ נסרקו <b>{nDone}</b></span>
        <span>סה"כ <b>{inScene.length}</b></span>
      </div>

      <h3 className="msl-title">🟡 ממתינים לסריקה ({nPending})</h3>
      {nPending === 0 && <div className="empty-state">✅ כל המבנים בגזרה נסרקו</div>}
      {pending.map((g) => (
        <section key={g.street} className="msl-street">
          <h4>{g.street} <small>({g.rows.length})</small></h4>
          {g.rows.map(({ b, d }) => (
            <div key={b.id} className="msl-row">
              <button className="msl-addr" onClick={() => onFocus(b)} title="הצג במפה">
                <b>{label(b, d, true)}</b>
                <small>📍 הצג במפה · {Math.round(d)} מ' מהמוקד</small>
              </button>
              <div className="msl-btns">
                <button className="msl-clear" onClick={() => onClear(b)}>🟢 נסרק - אין נפילה</button>
                <button className="msl-fall" onClick={() => onFall(b)}>🔴 נפילה ודאית</button>
              </div>
            </div>
          ))}
        </section>
      ))}

      {nDone > 0 && (
        <>
          <button className="msl-title msl-toggle" onClick={() => setShowDone((v) => !v)}>
            ✅ נסרקו ({nDone}) <span>{showDone ? "▲ הסתר" : "▼ הצג"}</span>
          </button>
          {showDone &&
            done.map((g) => (
              <section key={g.street} className="msl-street done">
                <h4>{g.street} <small>({g.rows.length})</small></h4>
                {g.rows.map(({ b, d }) => {
                  const st = statusOf(b.id)!;
                  return (
                    <button key={b.id} className={`msl-done ${st.status === "DAMAGE" ? "is-fall" : ""}`} onClick={() => onOpen(b)}>
                      <span className="msl-done-ic">{st.status === "DAMAGE" ? "🔴" : "🟢"}</span>
                      <span className="msl-done-tx">
                        <b>{label(b, d, true)}</b>
                        <small>
                          {st.status === "DAMAGE" ? "נפילה ודאית" : "נסרק - אין נפילה"} · {reporterLine(st)} · {fmtTime(st.updatedAt)}
                          {st.note ? ` · 📝 ${st.note}` : ""}
                        </small>
                      </span>
                      <span className="msl-done-go">‹</span>
                    </button>
                  );
                })}
              </section>
            ))}
        </>
      )}
    </div>
  );
}

