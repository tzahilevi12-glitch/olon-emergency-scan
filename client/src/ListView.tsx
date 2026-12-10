import { useMemo, useState } from "react";
import type { Building, Status, StatusRow } from "./types";
import { STATUS_META } from "./types";
import { addressLabel, fmtTime } from "./geo";
import { reporterLine } from "./BuildingSheet";

type Filter = "ALL" | "NONE" | Status;

interface Props {
  inScene: { b: Building; d: number }[];
  statusOf(id: string): StatusRow | undefined;
  onOpen(b: Building): void;
  onQuick(b: Building, s: Status): void;
  onShowOnMap(b: Building): void;
}

interface StreetGroup {
  street: string;
  even: { b: Building; d: number }[];
  odd: { b: Building; d: number }[];
  other: { b: Building; d: number }[];
}

export function ListView({ inScene, statusOf, onOpen, onQuick, onShowOnMap }: Props) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const [side, setSide] = useState<"all" | "even" | "odd">("all");

  const filtered = useMemo(
    () =>
      inScene.filter(({ b }) => {
        const s = statusOf(b.id)?.status ?? null;
        if (filter === "ALL") return true;
        if (filter === "NONE") return !s;
        return s === filter;
      }),
    [inScene, statusOf, filter]
  );

  const { groups, noAddr } = useMemo(() => {
    const map = new Map<string, StreetGroup>();
    const noAddr: { b: Building; d: number }[] = [];
    for (const x of filtered) {
      if (!x.b.street) {
        noAddr.push(x);
        continue;
      }
      const g = map.get(x.b.street) ?? { street: x.b.street, even: [], odd: [], other: [] };
      if (x.b.houseNum === null) g.other.push(x);
      else if (x.b.houseNum % 2 === 0) g.even.push(x);
      else g.odd.push(x);
      map.set(x.b.street, g);
    }
    const sortNum = (a: { b: Building }, b: { b: Building }) =>
      (a.b.houseNum ?? 0) - (b.b.houseNum ?? 0) || (a.b.houseNumber ?? "").localeCompare(b.b.houseNumber ?? "", "he");
    for (const g of map.values()) {
      g.even.sort(sortNum);
      g.odd.sort(sortNum);
    }
    noAddr.sort((a, b) => a.d - b.d);
    return { groups: [...map.values()].sort((a, b) => a.street.localeCompare(b.street, "he")), noAddr };
  }, [filtered]);

  const counts = useMemo(() => {
    const c = { ALL: inScene.length, NONE: 0, SCANNING: 0, CLEAR: 0, DAMAGE: 0 };
    for (const { b } of inScene) c[(statusOf(b.id)?.status ?? "NONE") as keyof typeof c]++;
    return c;
  }, [inScene, statusOf]);

  const Row = ({ b, d }: { b: Building; d: number }) => {
    const st = statusOf(b.id);
    const s = st?.status ?? null;
    return (
      <li className={`lrow lr-${s ?? "NONE"}`}>
        <button className="lrow-main" onClick={() => onOpen(b)}>
          <span className="lrow-dot">{STATUS_META[s ?? "NONE"].emoji}</span>
          <span className="lrow-text">
            <b>{b.street && b.houseNumber ? b.houseNumber : addressLabel(b)}</b>
            <small>
              {b.name ? b.name + " · " : ""}
              {st && s ? `${reporterLine(st)} · ${fmtTime(st.updatedAt)}` : `${Math.round(d)} מ' מהמוקד`}
              {s === "DAMAGE" && st?.tags.length ? ` · ${st.tags.join(", ")}` : ""}
            </small>
          </span>
        </button>
        <div className="lrow-quick">
          <button title="בסריקה" className={s === "SCANNING" ? "on" : ""} onClick={() => onQuick(b, "SCANNING")}>🔵</button>
          <button title="נסרק" className={s === "CLEAR" ? "on" : ""} onClick={() => onQuick(b, "CLEAR")}>🟢</button>
          <button title="חריג" className={s === "DAMAGE" ? "on" : ""} onClick={() => onOpen(b)}>🔴</button>
          <button title="הצג במפה" onClick={() => onShowOnMap(b)}>📍</button>
        </div>
      </li>
    );
  };

  const FILTERS: { k: Filter; label: string }[] = [
    { k: "ALL", label: `הכל ${counts.ALL}` },
    { k: "NONE", label: `🟡 ממתינים ${counts.NONE}` },
    { k: "SCANNING", label: `🔵 ${counts.SCANNING}` },
    { k: "CLEAR", label: `🟢 ${counts.CLEAR}` },
    { k: "DAMAGE", label: `🔴 ${counts.DAMAGE}` },
  ];

  return (
    <div className="list-view">
      <div className="list-filters">
        <div className="chips scroll">
          {FILTERS.map((f) => (
            <button key={f.k} className={`chip ${filter === f.k ? "on" : ""}`} onClick={() => setFilter(f.k)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="seg small-seg">
          <button className={side === "all" ? "on" : ""} onClick={() => setSide("all")}>כל הבתים</button>
          <button className={side === "even" ? "on" : ""} onClick={() => setSide("even")}>זוגיים</button>
          <button className={side === "odd" ? "on" : ""} onClick={() => setSide("odd")}>אי-זוגיים</button>
        </div>
      </div>
      {groups.length === 0 && noAddr.length === 0 && <div className="empty-state">אין מבנים להצגה בסינון הנוכחי</div>}
      {groups.map((g) => (
        <section key={g.street} className="street-group">
          <h4>
            {g.street} <small>({g.even.length + g.odd.length + g.other.length})</small>
          </h4>
          <div className="sides">
            {side !== "odd" && g.even.length > 0 && (
              <div>
                <div className="side-title">זוגיים</div>
                <ul>{g.even.map((x) => <Row key={x.b.id} {...x} />)}</ul>
              </div>
            )}
            {side !== "even" && g.odd.length > 0 && (
              <div>
                <div className="side-title">אי-זוגיים</div>
                <ul>{g.odd.map((x) => <Row key={x.b.id} {...x} />)}</ul>
              </div>
            )}
          </div>
          {side === "all" && g.other.length > 0 && (
            <ul>{g.other.map((x) => <Row key={x.b.id} {...x} />)}</ul>
          )}
        </section>
      ))}
      {side === "all" && noAddr.length > 0 && (
        <section className="street-group">
          <h4>
            מבנים ללא כתובת רשומה <small>({noAddr.length}, לפי מרחק מהמוקד)</small>
          </h4>
          <ul>{noAddr.map((x) => <Row key={x.b.id} {...x} />)}</ul>
        </section>
      )}
    </div>
  );
}
