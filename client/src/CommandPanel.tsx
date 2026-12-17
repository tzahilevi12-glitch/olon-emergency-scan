import { useMemo, useState, type ReactNode } from "react";
import type { Building, Scene, StatusRow, Team } from "./types";
import { CLEARANCE_TEXT, STATUS_META, hotLabel } from "./types";
import { addressLabel, fmtTime, sortByAddress, timeAgo } from "./geo";
import { computeStats, streetProgress, unionMembers, type Member, type Ops } from "./ops";
import { reporterLine } from "./BuildingSheet";
import { SceneTimer } from "./timer";

export type C2Tab = "falls" | "units" | "streets" | "damage" | "tasks";
type Tab = C2Tab;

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
  units: Team[]; // כוחות פעילים בשטח
  onEndShift(u: Team): void;
  onEndAllShifts(): void;
  tab?: C2Tab;
  onTabChange?(t: C2Tab): void;
  /** מובייל: כל האזורים ברצף אחד (זירות, רחובות, נפילות ודאיות, כוחות) במקום לשוניות */
  stacked?: boolean;
  /** תוכן בראש גוף הפאנל (למשל כרטיסי סיכום במובייל) */
  intro?: ReactNode;
}

/** הזירה שהכוח משובץ / מטפל בה כרגע (לפי ניידת + ציוות) */
export const unitScene = (u: { unit: string; teamNo: string }, scenes: Scene[]) =>
  scenes.find((s) => s.forceStatus !== "NONE" && s.forceUnit === u.unit && s.forceTeam === u.teamNo) ?? null;

export function forceLabel(s: Scene) {
  if (s.forceStatus === "NONE") return "ללא כוח";
  return `${s.forceStatus === "ARRIVED" ? "במקום" : "בדרך"}: ${[s.forceUnit, s.forceTeam && `ציוות ${s.forceTeam}`].filter(Boolean).join(" · ")}`;
}

/** פאנל פו"ש – פיקוד ושליטה למפקד הכוח */
export function CommandPanel(p: Props) {
  const [tabLocal, setTabLocal] = useState<Tab>("falls");
  const tab = p.tab ?? tabLocal;
  const setTab = p.onTabChange ?? setTabLocal;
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
  const extList = useMemo(() => list.filter((m) => m.ext).sort((a, b) => sortByAddress(a.b, b.b)), [list]);
  const pendingByStreet = useMemo(() => streetProgress(pending, p.statusOf), [pending, p.statusOf]);

  const TABS: { k: Tab; label: string; badge?: number; alert?: boolean }[] = [
    { k: "falls", label: "מוקדי נפילה", badge: scopeScenes.length, alert: scopeScenes.some((s) => s.forceStatus === "NONE") },
    { k: "units", label: "כוחות בשטח", badge: p.units.length },
    { k: "streets", label: "סטטוס רחובות" },
    { k: "damage", label: "נפילה ודאית", badge: damage.length, alert: damage.length > 0 },
    { k: "tasks", label: "משימות להמשך", badge: pending.length },
  ];

  const show = (k: Tab) => (p.stacked ? k !== "tasks" : tab === k);
  const SecHead = ({ title, n, alert }: { title: string; n?: number; alert?: boolean }) =>
    p.stacked ? (
      <h3 className={`c2-sec-title ${alert ? "alert" : ""}`}>
        {title}
        {n !== undefined && <span className={`badge ${alert ? "alert" : ""}`}>{n}</span>}
      </h3>
    ) : null;

  return (
    <div className={`c2 ${p.stacked ? "stacked" : ""}`}>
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
        {!p.stacked && <div className="c2-tabs">
          {TABS.map((t) => (
            <button key={t.k} className={`${tab === t.k ? "on" : ""}`} onClick={() => setTab(t.k)}>
              {t.label}
              {t.badge !== undefined && <span className={`badge ${t.alert ? "alert" : ""}`}>{t.badge}</span>}
            </button>
          ))}
        </div>}
      </div>

      <div className="c2-body">
        {p.intro}
        {show("units") && (
          <div className="c2-sec c2-sec-units">
          <SecHead title="🚓 כוחות פעילים בשטח" n={p.units.length} />
          <div className="units-tab">
            <div className="units-head">
              <h4>🚓 כוחות פעילים בשטח ({p.units.length} ניידות)</h4>
              <small className="muted">
                {p.units.filter((u) => !unitScene(u, ops.scenes)).length} פנויים ·{" "}
                {p.units.filter((u) => unitScene(u, ops.scenes)).length} מטפלים בזירה
              </small>
            </div>
            {p.units.length === 0 && <div className="empty-state">אין כוחות רשומים במשמרת. כוחות נרשמים בכניסה דרך /field.</div>}
            <ul className="c2-list">
              {p.units.map((u) => {
                const sc = unitScene(u, ops.scenes);
                return (
                  <li key={u.id} className={`unit-row ${sc ? "busy" : "free"}`}>
                    <div className="unit-main">
                      <div className="unit-top">
                        <b>🚓 {u.unit}</b>
                        <span>ציוות {u.teamNo}</span>
                      </div>
                      <div className="small">{u.name} · {u.partner}</div>
                      <div className="small muted">
                        כניסה למשמרת {fmtTime(u.startedAt)} · נראה לאחרונה {timeAgo(u.lastSeenAt)}
                      </div>
                      {sc ? (
                        <button className="unit-tag tag-busy" onClick={() => p.onOpenScene(sc.id)}>
                          {sc.forceStatus === "ARRIVED" ? "מטפל בזירה" : "משובץ לזירה (בדרך)"}: {sc.address ?? sc.name}
                        </button>
                      ) : (
                        <span className="unit-tag tag-free">פנוי לטיפול</span>
                      )}
                    </div>
                    <button className="btn btn-danger unit-end" onClick={() => p.onEndShift(u)}>
                      🏁 סיום משמרת / הוצא מהשטח
                    </button>
                  </li>
                );
              })}
            </ul>
            {p.units.length > 0 && (
              <button className="btn btn-ghost danger-text clear-shift" onClick={p.onEndAllShifts}>
                🔄 ניקוי משמרת קודמת (הוצאת כל הכוחות)
              </button>
            )}
          </div>
          </div>
        )}

        {show("falls") && (
          <div className="c2-sec c2-sec-falls">
          <SecHead title="💥 מוקדי נפילה" n={scopeScenes.length} alert={scopeScenes.some((s) => s.forceStatus === "NONE" && !s.clearedAt)} />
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
                  <SceneTimer scene={s} compact />
                  <div className={`fall-force ${hot ? "hot" : ""}`}>
                    {hot ? `⚠️ ${hotLabel(s)}` : `🚓 ${forceLabel(s)}`}
                    {s.forceMembers && !hot ? <small> ({s.forceMembers})</small> : null}
                  </div>
                  {s.clearedAt && (
                    <div className="fall-clear">
                      ✅ {CLEARANCE_TEXT} · {s.clearedBy} {fmtTime(s.clearedAt)}
                    </div>
                  )}
                  <div className="mini-progress">
                    <span className="p-green" style={{ width: `${(st.clear / Math.max(1, st.total)) * 100}%` }} />
                    <span className="p-red" style={{ width: `${(st.damage / Math.max(1, st.total)) * 100}%` }} />
                  </div>
                  <small>
                    נסרקו {st.scanned}/{st.total} ({st.pct}%) · 🟢 {st.clear} אין נפילה · 🔴 {st.damage} נפילה ודאית · 🟡 {st.pending} ממתינים
                  </small>
                </button>
              );
            })}
          </>
          </div>
        )}

        {show("streets") && (
          <div className="c2-sec c2-sec-streets">
          <SecHead title="🛣️ התקדמות סריקה לפי רחובות" />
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
                  </div>
                  <small>
                    {r.stats.pct}% · 🟢 {r.stats.clear} אין נפילה · 🔴 {r.stats.damage} נפילה ודאית · 🟡 {r.stats.pending} ממתינים
                  </small>
                </button>
              </li>
            ))}
          </ul>
          </div>
        )}

        {show("damage") && (
          <div className="c2-sec c2-sec-damage">
          <SecHead title="🔴 נפילות ודאיות" n={damage.length} alert={damage.length > 0} />
          <ul className="c2-list">
            {damage.length === 0 && <li className="empty-state">✅ לא דווחה נפילה ודאית במבנים</li>}
            {damage.map(({ b, ext }) => {
              const st = p.statusOf(b.id)!;
              const scenes = (ops.buildingScenes.get(b.id) ?? []).map((id) => ops.scenes.find((s) => s.id === id)?.address).filter(Boolean);
              return (
                <li key={b.id}>
                  <button className="damage-row" onClick={() => p.onFocusBuilding(b)}>
                    <div className="street-row-top">
                      <b>🔴 {addressLabel(b)}{ext && <span className="ext-tag">➕ הרחבת שטח</span>}</b>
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
          </div>
        )}

        {show("damage") && extList.length > 0 && (
          <div className="c2-sec c2-sec-ext">
            <SecHead title="➕ הרחבת שטח – דיווחי כוחות מחוץ לגזרה" n={extList.length} />
            <ul className="c2-list">
              {extList.map(({ b }) => {
                const st = p.statusOf(b.id);
                return (
                  <li key={b.id}>
                    <button className="damage-row ext-row" onClick={() => p.onFocusBuilding(b)}>
                      <div className="street-row-top">
                        <b>
                          {st?.status ? STATUS_META[st.status].emoji : STATUS_META.NONE.emoji} {addressLabel(b)}
                        </b>
                        {st && <small>{fmtTime(st.updatedAt)}</small>}
                      </div>
                      <div className="small muted">
                        {st?.status ? STATUS_META[st.status].label : "ממתין לסריקה"}
                        {st ? ` · 👤 ${reporterLine(st)}` : ""}
                      </div>
                      {st?.note && <div className="small">📝 {st.note}</div>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {show("tasks") && (
          <div className="c2-sec c2-sec-tasks">
          
          <div>
            <div className="small muted pad">
              {pending.length} מבנים ממתינים לסריקה
            </div>
            {pendingByStreet.map((g) => (
              <section key={g.street} className="street-group">
                <h4>
                  {g.street} <small>({g.items.length})</small>
                </h4>
                <div className="task-chips">
                  {g.items.map(({ b, ext }) => (
                    <button key={b.id} className={`task-chip ${ext ? "is-ext" : ""}`} onClick={() => p.onFocusBuilding(b)}>
                      {ext && "➕ "}
                      {STATUS_META.NONE.emoji} {b.street ? b.houseNumber ?? "ללא מס'" : addressLabel(b)}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            {pending.length === 0 && <div className="empty-state">✅ כל המבנים בגזרות טופלו</div>}
          </div>
          </div>
        )}
      </div>

    </div>
  );
}
