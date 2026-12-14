import { useMemo, useRef, useState } from "react";
import type { Building } from "./types";
import { addressLabel, isStreetCenter, normalizeHe } from "./geo";

interface Props {
  buildings: Building[];
  onSelect(b: Building): void;
  placeholder?: string;
}

interface StreetEntry {
  street: string;
  norm: string;
  items: Building[];
}

type Result = { kind: "building"; b: Building; text: string; sub?: string } | { kind: "street"; s: StreetEntry };

/** חיפוש מהיר: "סוקולוב 12", "סוקו 1", "שופרסל" */
export function SearchBar({ buildings, onSelect, placeholder }: Props) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const index = useMemo(() => {
    const streets = new Map<string, StreetEntry>();
    const named: { b: Building; norm: string }[] = [];
    for (const b of buildings) {
      if (b.street) {
        const e = streets.get(b.street) ?? { street: b.street, norm: normalizeHe(b.street), items: [] };
        e.items.push(b);
        streets.set(b.street, e);
      }
      if (b.name) named.push({ b, norm: normalizeHe(b.name) });
    }
    for (const e of streets.values())
      e.items.sort((a, b) => (a.houseNum ?? 1e9) - (b.houseNum ?? 1e9) || (a.houseNumber ?? "").localeCompare(b.houseNumber ?? ""));
    return { streets: [...streets.values()].sort((a, b) => a.street.localeCompare(b.street, "he")), named };
  }, [buildings]);

  const results: Result[] = useMemo(() => {
    const raw = q.trim();
    if (!raw) return [];
    const m = raw.match(/^(.*?)[\s]*(\d+[֐-׿a-zA-Z]?)\s*$/);
    const streetPart = normalizeHe(m ? m[1] : raw);
    const num = m ? m[2] : null;
    const score = (e: StreetEntry) => {
      if (!streetPart) return 3;
      if (e.norm === streetPart) return 0;
      if (e.norm.startsWith(streetPart)) return 1;
      if (e.norm.split(" ").some((w) => w.startsWith(streetPart))) return 2;
      if (e.norm.includes(streetPart)) return 3;
      // סדר מילים הפוך ("מנחם סבידור" ↔ "סבידור מנחם")
      const qw = streetPart.split(" ").filter(Boolean);
      const sw = e.norm.split(" ");
      if (qw.length > 1 && qw.every((w) => sw.some((x) => x.startsWith(w)))) return 3;
      return -1;
    };
    const matched = index.streets
      .map((e) => ({ e, s: score(e) }))
      .filter((x) => x.s >= 0 && (streetPart || num))
      .sort((a, b) => a.s - b.s || a.e.street.localeCompare(b.e.street, "he"));
    const out: Result[] = [];
    if (num && streetPart) {
      for (const { e } of matched.slice(0, 6)) {
        const exact = e.items.filter((b) => b.houseNumber && normalizeHe(b.houseNumber) === normalizeHe(num));
        const prefix = e.items.filter(
          (b) => b.houseNumber && !exact.includes(b) && b.houseNumber.startsWith(num)
        );
        for (const b of [...exact, ...prefix]) out.push({ kind: "building", b, text: addressLabel(b), sub: b.name ?? undefined });
        if (out.length >= 10) break;
      }
      if (!out.length) {
        // אין מספר מדויק – מציעים את המספרים הקרובים ברחוב (או את מרכז הרחוב)
        const best = matched[0]?.e;
        const center = best?.items.find(isStreetCenter);
        if (center && !best!.items.some((b) => b.houseNumber))
          out.push({ kind: "building", b: center, text: addressLabel(center), sub: "אין מספרי בתים ממופים ברחוב" });
        const n = parseInt(num, 10);
        if (best) {
          const near = best.items
            .filter((b) => b.houseNum !== null)
            .sort((a, b) => Math.abs((a.houseNum ?? 0) - n) - Math.abs((b.houseNum ?? 0) - n))
            .slice(0, 5);
          for (const b of near) out.push({ kind: "building", b, text: addressLabel(b), sub: "מספר קרוב" });
        }
      }
    } else {
      for (const { e } of matched.slice(0, 7)) out.push({ kind: "street", s: e });
      const nq = normalizeHe(raw);
      if (nq.length >= 2)
        for (const { b } of index.named.filter((x) => x.norm.includes(nq)).slice(0, 4))
          out.push({ kind: "building", b, text: b.name!, sub: addressLabel(b) });
    }
    const seen = new Set<string>();
    return out
      .filter((r) => {
        const k = r.kind === "street" ? "s:" + r.s.street : `b:${r.text}|${r.sub ?? ""}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 10);
  }, [q, index]);

  const choose = (r: Result) => {
    if (r.kind === "street") {
      // רחוב ללא מספרי בתים ממופים – בוחרים ישירות את מרכז הרחוב
      const center = r.s.items.find(isStreetCenter);
      if (center && !r.s.items.some((b) => b.houseNumber)) {
        setQ(addressLabel(center));
        setOpen(false);
        inputRef.current?.blur();
        onSelect(center);
        return;
      }
      setQ(r.s.street + " ");
      setHi(0);
      inputRef.current?.focus();
      return;
    }
    setQ(r.text);
    setOpen(false);
    inputRef.current?.blur();
    onSelect(r.b);
  };

  return (
    <div className="search">
      <span className="search-icon">🔍</span>
      <input
        ref={inputRef}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        placeholder={placeholder ?? "חיפוש רחוב ומספר בית בחולון…"}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setHi(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setHi((h) => Math.min(h + 1, results.length - 1));
          else if (e.key === "ArrowUp") setHi((h) => Math.max(h - 1, 0));
          else if (e.key === "Enter" && results[hi]) choose(results[hi]);
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {q && (
        <button className="search-clear" onMouseDown={(e) => e.preventDefault()} onClick={() => { setQ(""); inputRef.current?.focus(); }} aria-label="נקה">
          ✕
        </button>
      )}
      {open && results.length > 0 && (
        <ul className="search-results">
          {results.map((r, i) => (
            <li
              key={r.kind === "street" ? "s:" + r.s.street : "b:" + r.b.id + i}
              className={i === hi ? "hi" : ""}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(r)}
            >
              {r.kind === "street" ? (
                <>
                  <b>{r.s.street}</b>
                  <small>
                    {r.s.items.some((b) => b.houseNumber)
                      ? `${r.s.items.filter((b) => b.houseNumber).length} כתובות · בחר והקלד מספר`
                      : "מרכז הרחוב · אין מספרי בתים ממופים"}
                  </small>
                </>
              ) : (
                <>
                  <b>{r.text}</b>
                  {r.sub && <small>{r.sub}</small>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && q.trim().length > 1 && results.length === 0 && (
        <ul className="search-results">
          <li className="empty">לא נמצאה כתובת תואמת</li>
        </ul>
      )}
    </div>
  );
}
