import { useState } from "react";
import type { Profile } from "./types";

/** מסך כניסה מפוצל: מפקד כוח / כוחות בשטח */
export function LoginScreen({ initial, onSave, onCancel }: { initial?: Profile | null; onSave(p: Profile): void; onCancel?(): void }) {
  const [role, setRole] = useState<Profile["role"] | null>(initial?.role ?? null);
  const [cmdName, setCmdName] = useState(initial?.role === "commander" ? initial.name : "");
  const f = initial?.role === "field" ? initial : null;
  const [name, setName] = useState(f?.name ?? "");
  const [partner, setPartner] = useState(f?.partner ?? "");
  const [team, setTeam] = useState(f?.team ?? "");
  const [unit, setUnit] = useState(f?.unit ?? "");

  const fieldOk = [name, partner, team, unit].every((v) => v.trim().length > 0);
  const cmdOk = cmdName.trim().length > 1;

  return (
    <div className="modal-backdrop login">
      <div className="modal wide">
        <div className="modal-logo">🚨</div>
        <h2>סריקות חירום – חולון</h2>
        <p className="muted center">ניהול אירועי נפילה וסריקות היקף</p>

        <div className="role-pick">
          <button className={`role-card ${role === "commander" ? "on" : ""}`} onClick={() => setRole("commander")}>
            <span>🎖️</span>
            <b>כניסת מפקד כוח</b>
            <small>פתיחת זירות, שיגור כוחות, פו"ש</small>
          </button>
          <button className={`role-card ${role === "field" ? "on" : ""}`} onClick={() => setRole("field")}>
            <span>🚓</span>
            <b>כניסת כוחות בשטח</b>
            <small>סריקת מבנים ודיווח מהשטח</small>
          </button>
        </div>

        {role === "commander" && (
          <form
            className="login-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (cmdOk) onSave({ role: "commander", name: cmdName.trim() });
            }}
          >
            <label>
              שם מלא של מפקד המשמרת
              <input autoFocus value={cmdName} onChange={(e) => setCmdName(e.target.value)} placeholder='לדוגמה: רס"ר צחי לוי' />
            </label>
            <button className="btn btn-primary btn-lg" disabled={!cmdOk} type="submit">
              כניסה כמפקד כוח
            </button>
          </form>
        )}

        {role === "field" && (
          <form
            className="login-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (fieldOk)
                onSave({ role: "field", name: name.trim(), partner: partner.trim(), team: team.trim(), unit: unit.trim() });
            }}
          >
            <div className="grid2">
              <label>
                שם מלא *
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="דני כהן" autoComplete="name" />
              </label>
              <label>
                שם שותף *
                <input value={partner} onChange={(e) => setPartner(e.target.value)} placeholder="רון לוי" />
              </label>
              <label>
                מספר ציוות *
                <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="7" />
              </label>
              <label>
                מספר ניידת *
                <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="חולון 402" />
              </label>
            </div>
            <p className="muted small">הפרטים נשמרים בפרופיל הצוות ומוצמדים אוטומטית לכל דיווח סריקה והתייצבות בזירה.</p>
            <button className="btn btn-primary btn-lg" disabled={!fieldOk} type="submit">
              כניסה לשטח
            </button>
          </form>
        )}

        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            ביטול
          </button>
        )}
      </div>
    </div>
  );
}
