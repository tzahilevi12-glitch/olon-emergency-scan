import { useState } from "react";
import type { Profile } from "./types";

/** מסך כניסה ראשי – העיר חולון · מערכת שליטה */
export function LoginScreen({
  initial, onSave, onCancel, forcedRole, notice,
}: { initial?: Profile | null; onSave(p: Profile): void; onCancel?(): void; forcedRole?: Profile["role"] | null; notice?: string | null }) {
  // forcedRole: כניסה דרך /command או /field – מדלגים על מסך הבחירה
  const [role, setRole] = useState<Profile["role"] | null>(forcedRole ?? null);
  const [cmdName, setCmdName] = useState(initial?.role === "commander" ? initial.name : "");
  const f = initial?.role === "field" ? initial : null;
  const [name, setName] = useState(f?.name ?? "");
  const [partner, setPartner] = useState(f?.partner ?? "");
  const [team, setTeam] = useState(f?.team ?? "");
  const [unit, setUnit] = useState(f?.unit ?? "");

  const fieldOk = [name, partner, team, unit].every((v) => v.trim().length > 0);
  const cmdOk = cmdName.trim().length > 1;

  return (
    <div className="landing">
      <div className="landing-inner">
        {notice && (
          <div className="shift-notice" role="alert">
            🏁 {notice}
          </div>
        )}
        <header className="landing-title">
          <div className="landing-badge">🚨</div>
          <h1>העיר חולון</h1>
          <h2>מערכת שליטה</h2>
        </header>

        {!role && (
          <div className="landing-actions">
            <button className="mega-btn mega-cmd" onClick={() => setRole("commander")}>
              <span className="mega-ico">🎖️</span>
              <span className="mega-txt">
                <b>פאנל חפ"ק מפקד כוח</b>
                <small>פתיחת זירות · שיגור כוחות · פיקוד ושליטה</small>
              </span>
            </button>
            <button className="mega-btn mega-field" onClick={() => setRole("field")}>
              <span className="mega-ico">🚓</span>
              <span className="mega-txt">
                <b>כוחות בשטח</b>
                <small>סריקת מבנים · דיווח התייצבות במוקד</small>
              </span>
            </button>
            {onCancel && (
              <button className="land-link" onClick={onCancel}>
                ← חזרה למערכת
              </button>
            )}
          </div>
        )}

        {role === "commander" && (
          <form
            className="land-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (cmdOk) onSave({ role: "commander", name: cmdName.trim() });
            }}
          >
            <h3>🎖️ כניסת מפקד כוח</h3>
            <label>
              שם מלא של מפקד המשמרת
              <input autoFocus value={cmdName} onChange={(e) => setCmdName(e.target.value)} placeholder='לדוגמה: רס"ר צחי לוי' />
            </label>
            <button className="mega-submit" disabled={!cmdOk} type="submit">
              כניסה לחפ"ק
            </button>
            <button type="button" className="land-link" onClick={() => (forcedRole ? (window.location.href = "/") : setRole(null))}>
              ← חזרה
            </button>
          </form>
        )}

        {role === "field" && (
          <form
            className="land-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (fieldOk)
                onSave({ role: "field", name: name.trim(), partner: partner.trim(), team: team.trim(), unit: unit.trim() });
            }}
          >
            <h3>🚓 ציוות כוחות בשטח</h3>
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
            <p className="land-note">הפרטים יוצמדו אוטומטית לכל דיווח סריקה והתייצבות בזירה.</p>
            <button className="mega-submit field" disabled={!fieldOk} type="submit">
              כניסה לממשק סריקה
            </button>
            <button type="button" className="land-link" onClick={() => (forcedRole ? (window.location.href = "/") : setRole(null))}>
              ← חזרה
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
