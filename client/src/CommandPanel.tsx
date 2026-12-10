import { useMemo, useState } from "react";
import type { Building, Scene, StatusRow } from "./types";
import { AGENCIES, AGENCY_STATUS, CLEARANCE_TEXT, STATUS_META } from "./types";
import { addressLabel, fmtTime, sortByAddress, timeAgo } from "./geo";
import { computeStats, streetProgress, unionMembers, type Member, type Ops } from "./ops";
import { reporterLine } from "./BuildingSheet";

type Tab = "falls" | "streets" | "damage" | "tasks";

interface Props {
  ops: Ops;
  scope: string; // "all" | sceneId
  setScope(s: string): void;
  statusOf(id: string): StatusRow | undefined; // בהקשר ה-scope
  sceneStats(id: string): ReturnType<typeof computeStats>;
  onOpenScene(id: string): void;
  onFocusBuilding(b: Building): void;
  onFocusPoints(pts: Building[]): void;
  onAddScene(): void;
  onCopySummary(): void;
}

export function forceLabel(s: Scene) {
  if (s.forceStatus === "NONE") return "ללא כוח";
  return `${s.forceStatus === "ARRIVED" ? "במקום" : "בדרך"}: ${[s.forceUnit, s.forceTeam && `ציוות ${s.forceTeam}`].filter(Boolean).join(" · ")}`;
}

/** פאנל פו"ש – פיקוד ושליטה למפקד הכוח */
export function CommandPanel(p: Props) {
  const [tab, setTab] = useState<Tab>("falls");
  const { ops } = p;
  const scopeScenes = p.scope === "all" ? ops.scenes : ops.scenes.filter((s) => s.id === p.scope);
  const list: Member[] = useMemo(() => unionMembers(ops, scopeScenes.map((s) => s.id)), [ops, scopeScenes]);
  const streets = useMemo(() => streetProgress(list, p.statusOf), [list, p.statusOf]);
  const damage = useMemo(
    () =>
      list
        .filter(({ b }) => p.statusOf(b.id)?.status === "DAMAGE")
        .sort((a, b) => (p.statusOf(b.b.id)!.updatedAt > p.statusOf(a.b.id)!.updatedAt ? 1 : -1)),
    [list, p.statusOf]
  );
  const pending = useMemo(() => list.filter(({ b }) => !p.statusOf(b.id)?.status).sort((a, b) => sortByAddress(a.b, b.b)), [list, p.statusOf]);
  const scanningCount = useMemo(() => list.filter(({ b }) => p.statusOf(b.id)?.status === "SCANNING").length, [list, p.statusOf]);
  const pendingByStreet = useMemo(() => streetProgress(pending, p.statusOf), [pending, p.statusOf]);

  const TABS: { k: Tab; label: string; badge?: number; alert?: boolean }[] = [
    { k: "falls", label: "מוקדי נפילה", badge: scopeScenes.length, alert: scopeScenes.some((s) => s.forceStatus === "NONE") },
    { k: "streets", label: "סטטוס רחובות" },
    { k: "damage", label: "חריגים", badge: damage.length, alert: damage.length > 0 },
    { k: "tasks", label: "משימות להמשך", badge: pending.length },
  ];

  return (
    <div className="c2">
      <div className="c2-head">
        <div className="c2-scope chips scroll">
          <button className={`chip ${p.scope === "all" ? "on" : ""}`} onClick={() => p.setScope("all")}>
            🏙️ כל העיר ({ops.scenes.length})
          </button>
          {ops.scenes.map((s) => (
            <button
              key={s.id}
              className={`chip ${p.scope === s.id ? "on" : ""} ${s.forceStatus === "NONE" && !s.clearedAt ? "chip-hot" : ""} ${s.clearedAt ? "chip-clear" : ""}`}
              onClick={() => p.setScope(s.id)}
            >
              {s.clearedAt ? "✅" : s.forceStatus === "NONE" ? "🚨" : "💥"} {s.address ?? s.name}
            </button>
          ))}
        </div>
        <div className="c2-tabs">
          {TABS.map((t) => (
            <button key={t.k} className={`${tab === t.k ? "on" : ""}`} onClick={() => setTab(t.k)}>
              {t.label}
              {t.badge !== undefined && <span className={`badge ${t.alert ? "alert" : ""}`}>{t.badge}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="c2-body">
        {tab === "falls" && (
          <>
            {scopeScenes.length === 0 && (
              <div className="empty-state">
                <p>אין מוקדי נפילה פעילים.</p>
                <button className="btn btn-danger btn-lg" onClick={p.onAddScene}>
                  ➕ הוספת זירת נפילה חדשה
                </button>
              </div>
            )}
            {scopeScenes.map((s) => {
              const st = p.sceneStats(s.id);
              const hot = s.forceStatus === "NONE" && !s.clearedAt;
              return (
                <button key={s.id} className={`fall-row ${hot ? "hot" : ""} ${s.clearedAt ? "cleared" : ""}`} onClick={() => p.onOpenScene(s.id)}>
                  <div className="fall-row-top">
                    <b>
                      {s.clearedAt ? "✅" : hot ? "🚨" : "💥"} {s.address ?? s.name}
                    </b>
                    <small>{fmtTime(s.createdAt)}</small>
                  </div>
                  <div className={`fall-force ${hot ? "hot" : ""}`}>
                    {hot ? "⚠️ זירה חמה – טרם הגיע כוח!" : `🚓 ${forceLabel(s)}`}
                    {s.forceMembers && !hot ? <small> ({s.forceMembers})</small> : null}
                  </div>
                  <div className="agency-chips">
                    {AGENCIES.map((a) => (
                      <span key={a.key} className={`ag-chip ag-${s[a.key]}`}>
                        {a.icon} {a.label}: {AGENCY_STATUS[s[a.key]].short}
                      </span>
                    ))}
                  </div>
                  {s.clearedAt && (
                    <div className="fall-clear">
                      ✅ {CLEARANCE_TEXT} · {s.clearedBy} {fmtTime(s.clearedAt)}
                    </div>
                  )}
                  <div className="mini-progress">
                    <span className="p-green" style={{ width: `${(st.clear / Math.max(1, st.total)) * 100}%` }} />
                    <span className="p-red" style={{ width: `${(st.damage / Math.max(1, st.total)) * 100}%` }} />
                    <span className="p-blue" style={{ width: `${(st.scanning / Math.max(1, st.total)) * 100}%` }} />
                  </div>
                  <small>
                    נסרקו {st.scanned}/{st.total} ({st.pct}%) · 🔵 {st.scanning} · 🔴 {st.damage} · 🟡 {st.pending}
                  </small>
                </button>
              );
            })}
          </>
        )}

        {tab === "streets" && (
          <ul className="c2-list">
            {streets.length === 0 && <li className="empty-state">אין מבנים בגזרות</li>}
            {streets.map((r) => (
              <li key={r.street}>
                <button className="street-row" onClick={() => p.onFocusPoints(r.items.map((m) => m.b))}>
                  <div className="street-row-top">
                    <b>{r.street}</b>
                    <span className={r.stats.pct === 100 ? "done" : ""}>
                      {r.stats.scanned}/{r.stats.total} נסרקו
                    </span>
                  </div>
                  <div className="mini-progress">
                    <span className="p-green" style={{ width: `${(r.stats.clear / Math.max(1, r.stats.total)) * 100}%` }} />
                    <span className="p-red" style={{ width: `${(r.stats.damage / Math.max(1, r.stats.total)) * 100}%` }} />
                    <span className="p-blue" style={{ width: `${(r.stats.scanning / Math.max(1, r.stats.total)) * 100}%` }} />
                  </div>
                  <small>
                    {r.stats.pct}% · 🔵 {r.stats.scanning} · 🔴 {r.stats.damage} · 🟡 {r.stats.pending}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        )}

        {tab === "damage" && (
          <ul className="c2-list">
            {damage.length === 0 && <li className="empty-state">✅ אין חריגים מדווחים</li>}
            {damage.map(({ b }) => {
              const st = p.statusOf(b.id)!;
              const scenes = (ops.buildingScenes.get(b.id) ?? []).map((id) => ops.scenes.find((s) => s.id === id)?.address).filter(Boolean);
              return (
                <li key={b.id}>
                  <button className="damage-row" onClick={() => p.onFocusBuilding(b)}>
                    <div className="street-row-top">
                      <b>🔴 {addressLabel(b)}</b>
                      <small>{fmtTime(st.updatedAt)} ({timeAgo(st.updatedAt)})</small>
                    </div>
                    {st.tags.length > 0 && <div className="tags-inline">{st.tags.map((t) => <span key={t}>{t}</span>)}</div>}
                    {st.note && <div className="small">📝 {st.note}</div>}
                    <div className="small muted">
                      👤 {reporterLine(st)}
                      {scenes.length ? ` · זירה: ${scenes.join(", ")}` : ""}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {tab === "tasks" && (
          <div>
            <div className="small muted pad">
              {pending.length} מבנים ממתינים לסריקה{scanningCount ? ` · ${scanningCount} נוספים בסריקה כעת (🔵)` : ""}
            </div>
            {pendingByStreet.map((g) => (
              <section key={g.street} className="street-group">
                <h4>
                  {g.street} <small>({g.items.length})</small>
                </h4>
                <div className="task-chips">
                  {g.items.map(({ b }) => (
                    <button key={b.id} className="task-chip" onClick={() => p.onFocusBuilding(b)}>
                      {STATUS_META.NONE.emoji} {b.street ? b.houseNumber ?? "ללא מס'" : addressLabel(b)}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            {pending.length === 0 && <div className="empty-state">✅ כל המבנים בגזרות טופלו</div>}
          </div>
        )}
      </div>

      <div className="c2-actions">
        <button className="btn btn-danger grow" onClick={p.onAddScene}>
          ➕ הוספת זירת נפילה
        </button>
        <button className="btn btn-wa grow" onClick={p.onCopySummary}>
          📋 העתק סיכום למפקדים
        </button>
      </div>
    </div>
  );
}
