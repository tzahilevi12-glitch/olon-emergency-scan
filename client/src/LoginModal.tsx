import { useState } from "react";
import type { User } from "./types";

export function LoginModal({ initial, onSave, onCancel }: { initial?: User | null; onSave(u: User): void; onCancel?(): void }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [team, setTeam] = useState(initial?.team ?? "");
  const ok = name.trim().length > 1 && team.trim().length > 0;
  return (
    <div className="modal-backdrop">
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSave({ name: name.trim(), team: team.trim() });
        }}
      >
        <div className="modal-logo">🚨</div>
        <h2>סריקות חירום – חולון</h2>
        <p className="muted">הזדהות חד-פעמית. הפרטים יישמרו במכשיר ויצורפו לכל דיווח.</p>
        <label>
          שם מלא
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="לדוגמה: דני כהן" autoComplete="name" />
        </label>
        <label>
          מספר צוות / ניידת
          <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="לדוגמה: 12" inputMode="text" />
        </label>
        <button className="btn btn-primary btn-lg" disabled={!ok} type="submit">
          כניסה
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            ביטול
          </button>
        )}
      </form>
    </div>
  );
}
