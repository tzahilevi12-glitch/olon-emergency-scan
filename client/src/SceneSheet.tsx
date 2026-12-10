import { useEffect, useState } from "react";
import type { Scene } from "./types";
import { RADII } from "./types";

interface CreateProps {
  mode: "create";
  lat: number;
  lng: number;
  suggestedName: string;
  radius: number;
  inRadiusCount: number;
  onRadius(r: number): void;
  onCreate(name: string, radius: number): Promise<void>;
  onCancel(): void;
}
interface EditProps {
  mode: "edit";
  scene: Scene;
  inRadiusCount: number;
  onSave(patch: { name?: string; radius?: number }): Promise<void>;
  onCloseScene(): Promise<void>;
  onCancel(): void;
}

export function SceneSheet(props: CreateProps | EditProps) {
  const initialName = props.mode === "create" ? props.suggestedName : props.scene.name;
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [radius, setRadiusLocal] = useState(props.mode === "create" ? props.radius : props.scene.radius);
  useEffect(() => setName(initialName), [initialName]);

  const setRadius = (r: number) => {
    setRadiusLocal(r);
    if (props.mode === "create") props.onRadius(r);
  };

  return (
    <div className="sheet" role="dialog">
      <div className="sheet-handle" onClick={props.onCancel} />
      <div className="sheet-head">
        <h3>{props.mode === "create" ? "💥 פתיחת זירה חדשה" : "⚙️ ניהול זירה"}</h3>
        <button className="icon-btn" onClick={props.onCancel} aria-label="סגור">
          ✕
        </button>
      </div>
      <div className="sheet-body">
        <label>
          שם / כתובת הזירה
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="לדוגמה: נפילה – סוקולוב 40" />
        </label>
        <div>
          <b>רדיוס סריקה</b>
          <div className="seg">
            {RADII.map((r) => (
              <button key={r} className={radius === r ? "on" : ""} onClick={() => setRadius(r)}>
                {r} מ'
              </button>
            ))}
          </div>
          <div className="muted small">
            {props.mode === "create" || radius === props.scene.radius
              ? `${props.inRadiusCount} מבנים בתוך הרדיוס`
              : "שמור כדי לעדכן את הרדיוס"}
          </div>
        </div>
        {props.mode === "create" ? (
          <>
            <button
              className="btn btn-danger btn-lg"
              disabled={busy || !name.trim()}
              onClick={async () => {
                setBusy(true);
                await props.onCreate(name.trim(), radius).finally(() => setBusy(false));
              }}
            >
              פתיחת הזירה
            </button>
            <div className="muted small">טיפ: לחיצה ארוכה על המפה מזיזה את המוקד לנקודה אחרת.</div>
          </>
        ) : (
          <>
            <button
              className="btn btn-primary btn-lg"
              disabled={busy || !name.trim()}
              onClick={async () => {
                setBusy(true);
                await props.onSave({ name: name.trim(), radius }).finally(() => setBusy(false));
              }}
            >
              שמירת שינויים
            </button>
            <button
              className="btn btn-ghost danger-text"
              disabled={busy}
              onClick={async () => {
                if (!confirm(`לסגור את הזירה "${props.scene.name}"? הנתונים יישמרו במסד אך הזירה תוסר מהתצוגה.`)) return;
                setBusy(true);
                await props.onCloseScene().finally(() => setBusy(false));
              }}
            >
              🏁 סגירת הזירה (סיום אירוע)
            </button>
          </>
        )}
      </div>
    </div>
  );
}
