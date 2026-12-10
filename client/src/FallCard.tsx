import { useEffect, useState } from "react";
import type { AgencyKey, AgencyStatus, Profile, Scene, SceneLogEvent, SimDamage, Team } from "./types";
import { AGENCIES, AGENCY_STATUS, CLEARANCE_TEXT, SIM_DAMAGE, awaitingReplacement } from "./types";
import { fmtTime, navUrl, timeAgo } from "./geo";
import { fetchSceneLog } from "./api";
import type { Stats } from "./ops";
import { SceneTimer } from "./timer";

interface Props {
  scene: Scene;
  profile: Profile;
  stats: Stats;
  teams: Team[];
  onClose(): void;
  onArrive(): Promise<void>;
  onAssign(f: { unit: string; team: string; members: string; arrived: boolean }): Promise<void>;
  onCommanderArrived(): Promise<void>;
  onClearForce(): Promise<void>;
  onAgency(key: AgencyKey, status: AgencyStatus): Promise<void>;
  onClearance(cleared: boolean): Promise<void>;
  onEdit(): void;
  onCloseScene(): Promise<void>;
  onShowTasks(): void;
  onSimDamage(level: SimDamage): Promise<void>;
  onShow3d(): void;
}

/** כרטיס שליטה על מוקד הנפילה */
export function FallCard(p: Props) {
  const { scene: s, profile } = p;
  const isCmd = profile.role === "commander";
  const [assignOpen, setAssignOpen] = useState(false);
  const [unit, setUnit] = useState("");
  const [team, setTeam] = useState("");
  const [members, setMembers] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<SceneLogEvent[] | null>(null);
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    if (!showLog) return;
    let alive = true;
    fetchSceneLog(s.id).then((l) => alive && setLog(l)).catch(() => alive && setLog([]));
    return () => {
      alive = false;
    };
  }, [showLog, s.id, s.updatedAt]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const mine = profile.role === "field" && s.forceUnit === profile.unit && s.forceTeam === profile.team;
  const cleared = !!s.clearedAt;

  return (
    <div className="sheet fall-card" role="dialog">
      <div className="sheet-handle" onClick={p.onClose} />
      <div className="sheet-head">
        <div>
          <div className="muted small">מוקד נפילה · נפתח {fmtTime(s.createdAt)}</div>
          <h3>💥 {s.address ?? s.name}</h3>
          <div className="muted small">
            גזרה: {[s.radius ? `רדיוס ${s.radius} מ'` : null, s.streets.length ? `רחובות: ${s.streets.join(", ")}` : null].filter(Boolean).join(" + ")}
          </div>
        </div>
        <button className="icon-btn" onClick={p.onClose} aria-label="סגור">
          ✕
        </button>
      </div>

      <div className="sheet-body">
        {s.isDrill && (
          <section className="sim-card">
            <div className="sim-card-head">
              <b>🧪 הדמיית נזק – תרגיל</b>
              <button className="btn btn-ghost btn-sm" onClick={p.onShow3d}>
                🧊 הצג בתלת-ממד
              </button>
            </div>
            {isCmd ? (
              <div className="sim-levels">
                {SIM_DAMAGE.map((d) => (
                  <button
                    key={d.key}
                    disabled={busy}
                    className={`sim-level lvl-${d.key} ${(s.simDamage ?? "MEDIUM") === d.key ? "on" : ""}`}
                    onClick={() => run(() => p.onSimDamage(d.key))}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className={`sim-level lvl-${s.simDamage ?? "MEDIUM"} on`}>{SIM_DAMAGE.find((d) => d.key === (s.simDamage ?? "MEDIUM"))!.label}</div>
            )}
            <small className="muted">רמת הנזק קובעת את גובה עמוד העשן ואת רוחב טבעות ההרס במפה. אינו אירוע אמת.</small>
          </section>
        )}
        <SceneTimer scene={s} />
        {/* אישור חבלן */}
        {cleared && (
          <div className="clear-banner">
            <span>✅</span>
            <div>
              <b>{CLEARANCE_TEXT}</b>
              <div className="small">אושר ע"י {s.clearedBy} · {fmtTime(s.clearedAt!)}</div>
            </div>
          </div>
        )}

        {/* כוח מטפל */}
        <section className={`force-box fs-${s.forceStatus}`}>
          {s.forceStatus === "NONE" ? (
            <div className="force-alert">
              <span>🚨</span>
              <div>
                <b>{awaitingReplacement(s) ? "ממתין לכוח מחליף" : "טרם הגיע כוח לכתובת"}</b>
                <div className="small">{awaitingReplacement(s) ? "הכוח הקודם סיים משמרת – יש לשבץ ניידת מהמשמרת החדשה" : "זירה חמה – ללא כוח מטפל"}</div>
              </div>
            </div>
          ) : (
            <div className="force-info">
              <span>{s.forceStatus === "ARRIVED" ? "🚓" : "🚨"}</span>
              <div>
                <b>
                  {s.forceStatus === "ARRIVED" ? "כוח במקום" : "כוח שוגר – בדרך"}: {s.forceUnit ?? ""}
                  {s.forceTeam ? ` · ציוות ${s.forceTeam}` : ""}
                </b>
                {s.forceMembers && <div className="small">👥 {s.forceMembers}</div>}
                {s.forceUpdatedAt && <div className="small muted">{fmtTime(s.forceUpdatedAt)} ({timeAgo(s.forceUpdatedAt)}) · {s.forceBy}</div>}
              </div>
            </div>
          )}
          <div className="row-btns">
            {profile.role === "field" && !(mine && s.forceStatus === "ARRIVED") && (
              <button className="btn btn-success btn-lg grow" disabled={busy} onClick={() => run(p.onArrive)}>
                📍 טיפול באזור נפילה – הגעתי למוקד
              </button>
            )}
            {isCmd && (
              <>
                <button className="btn btn-primary grow" disabled={busy} onClick={() => setAssignOpen((v) => !v)}>
                  🚓 {s.forceStatus === "NONE" ? "שיוך / שיגור כוח" : "החלפת כוח"}
                </button>
                {s.forceStatus === "ASSIGNED" && (
                  <button className="btn btn-success" disabled={busy} onClick={() => run(p.onCommanderArrived)}>
                    ✔ הכוח הגיע
                  </button>
                )}
                {s.forceStatus !== "NONE" && (
                  <button className="btn btn-ghost" disabled={busy} onClick={() => confirm("לבטל את שיוך הכוח?") && run(p.onClearForce)}>
                    ביטול שיוך
                  </button>
                )}
              </>
            )}
          </div>
          {isCmd && assignOpen && (
            <div className="assign-form">
              {p.teams.length > 0 && (
                <>
                  <div className="small muted">צוותים מחוברים – בחירה מהירה:</div>
                  <div className="chips">
                    {p.teams.slice(0, 12).map((t) => (
                      <button
                        key={t.id}
                        className={`chip ${unit === t.unit && team === t.teamNo ? "on" : ""}`}
                        onClick={() => {
                          setUnit(t.unit);
                          setTeam(t.teamNo);
                          setMembers(`${t.name}, ${t.partner}`);
                        }}
                      >
                        🚓 {t.unit} · {t.teamNo}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="grid2">
                <label>
                  מספר ניידת
                  <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="חולון 402" />
                </label>
                <label>
                  מספר ציוות
                  <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="7" />
                </label>
              </div>
              <label>
                שמות השותפים
                <input value={members} onChange={(e) => setMembers(e.target.value)} placeholder="דני כהן, רון לוי" />
              </label>
              <div className="row-btns">
                <button
                  className="btn btn-primary grow"
                  disabled={busy || (!unit.trim() && !team.trim())}
                  onClick={() => run(async () => { await p.onAssign({ unit, team, members, arrived: false }); setAssignOpen(false); })}
                >
                  🚨 שגר כוח (בדרך)
                </button>
                <button
                  className="btn btn-success grow"
                  disabled={busy || (!unit.trim() && !team.trim())}
                  onClick={() => run(async () => { await p.onAssign({ unit, team, members, arrived: true }); setAssignOpen(false); })}
                >
                  ✔ שייך – כבר במקום
                </button>
              </div>
            </div>
          )}
        </section>

        {/* זימון גורמים */}
        <section>
          <b>זימון גורמים</b>
          <div className="agencies">
            {AGENCIES.map((a) => (
              <div key={a.key} className={`agency ag-${s[a.key]}`}>
                <div className="agency-name">
                  {a.icon} {a.label}
                </div>
                <div className="seg tiny-seg">
                  {(Object.keys(AGENCY_STATUS) as AgencyStatus[]).map((st) => (
                    <button
                      key={st}
                      className={s[a.key] === st ? "on" : ""}
                      disabled={busy}
                      onClick={() => s[a.key] !== st && run(() => p.onAgency(a.key, st))}
                    >
                      {AGENCY_STATUS[st].short}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* התקדמות סריקה */}
        <button className="progress-card" onClick={p.onShowTasks}>
          <div>
            <b>
              סריקת היקף: {p.stats.scanned}/{p.stats.total} ({p.stats.pct}%)
            </b>
            <div className="small">
              🟡 {p.stats.pending} ממתינים · 🟢 {p.stats.clear} נסרק - אין נפילה · 🔴 {p.stats.damage} נפילה ודאית
            </div>
          </div>
          <span>◀</span>
        </button>

        {/* אישור חבלן – למפקד */}
        {isCmd && !cleared && (
          <button
            className="btn btn-clear btn-lg"
            disabled={busy}
            onClick={() =>
              confirm(`לאשר: "${CLEARANCE_TEXT}"?\nהסטטוס יופץ מיידית לכל הכוחות.`) && run(() => p.onClearance(true))
            }
          >
            ✅ אישור חבלן — {CLEARANCE_TEXT}
          </button>
        )}
        {isCmd && cleared && (
          <button className="btn btn-ghost" disabled={busy} onClick={() => confirm("לבטל את אישור החבלן?") && run(() => p.onClearance(false))}>
            ↩️ ביטול אישור חבלן
          </button>
        )}

        <div className="row-btns">
          <a className="btn btn-ghost" href={navUrl(s.centerLat, s.centerLng)} target="_blank" rel="noreferrer">
            🧭 ניווט למוקד
          </a>
          <button className="btn btn-ghost" onClick={() => setShowLog((v) => !v)}>
            🕓 יומן מוקד
          </button>
          {isCmd && (
            <>
              <button className="btn btn-ghost" onClick={p.onEdit}>
                ✏️ עריכת זירה / גזרה
              </button>
              <button
                className="btn btn-ghost danger-text"
                disabled={busy}
                onClick={() => confirm(`לסגור את הזירה "${s.address ?? s.name}"?`) && run(p.onCloseScene)}
              >
                🏁 סגירת זירה
              </button>
            </>
          )}
        </div>

        {showLog && (
          <div className="history">
            {log === null ? (
              <div className="muted small">טוען…</div>
            ) : (
              <ul>
                {log.map((e) => (
                  <li key={e.id}>
                    <span className="small">{fmtTime(e.createdAt)}</span>
                    <div>
                      <b>{e.text}</b>
                      <div className="muted small">{e.actor}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
