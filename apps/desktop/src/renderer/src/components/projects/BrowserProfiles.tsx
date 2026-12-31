import { useState } from "react";
import { Pencil, Star, X } from "lucide-react";
import type { BrowserProfileBinding } from "../../../../main/mcp-gateway/types";
import type { BindableProfileView } from "../../types";

export type Rows = readonly BrowserProfileBinding[];

export function addProfile(rows: Rows, profileId: string, name: string): Rows {
  if (rows.some(row => row.profileId === profileId)) return rows;
  const base = name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "profile";
  const used = new Set(rows.map(row => row.alias));
  let alias = base;
  for (let n = 2; used.has(alias); n++) alias = base + "-" + n;
  return [...rows, { profileId, alias }];
}

// The editor keeps the default first. The persisted default is always explicit.
export function BrowserProfiles({ rows, profiles, busy, onChange, onLaunch, onEditing }: {
  rows: Rows;
  profiles: readonly BindableProfileView[];
  busy: boolean;
  onChange: (rows: Rows) => void;
  onLaunch?: (id: string) => void;
  onEditing?: (active: boolean) => void;
}) {
  const [edit, setEdit] = useState<BrowserProfileBinding>();
  const valid = edit && /^[a-z0-9_-]+$/.test(edit.alias) &&
    !rows.some(r => r.profileId !== edit.profileId && r.alias === edit.alias);
  function editing(row?: BrowserProfileBinding) {
    setEdit(row);
    onEditing?.(!!row);
  }
  function save() {
    if (!edit || !valid || busy) return;
    onChange(rows.map(r => r.profileId === edit.profileId ? edit : r));
    editing();
  }
  const action = "rounded px-1.5 py-1 text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40";
  return (
    <div className="space-y-1.5 text-[12px]">
      {rows.map((row, index) => {
        const { profileId, alias } = row;
        const local = profiles.find(p => p.profileId === profileId);
        const name = local?.name ?? alias;
        const locked = index === 0 && rows.length > 1;
        return (
          <div key={profileId} className="flex flex-wrap items-center gap-1 rounded-lg bg-white/[0.035] px-2 py-2">
            <button type="button" className={action} disabled={busy || !!edit || index === 0}
              aria-label={index === 0 ? name + " is default" : "Set " + name + " as default"}
              title={index === 0 ? "Default for MCP and OAuth" : "Set as default"}
              onClick={() => onChange([row, ...rows.filter(r => r !== row)])}>
              <Star size={15} fill={index === 0 ? "currentColor" : "none"}
                className={index === 0 ? "text-amber-300" : ""} />
            </button>
            <div className="min-w-0 flex-1 basis-24">
              <div className="truncate text-slate-200" title={name}>{name}</div>
              <div className="mono text-[11px] text-sky-300 truncate">{alias}</div>
            </div>
            {onLaunch && (
              <span className={local?.running ? "text-emerald-400" : "text-slate-500"}>
                {!local ? "Unavailable" : local.running ? "Running" : "Stopped"}
              </span>
            )}
            {onLaunch && local && (!local.running || local.headless) && (
              <button type="button" className={action} disabled={busy || !!edit}
                onClick={() => onLaunch(profileId)}>{local.running ? "Show" : "Launch"}</button>
            )}
            <button type="button" className={action} disabled={busy || !!edit}
              aria-label={"Edit alias for " + name} title="Edit alias" onClick={() => editing(row)}>
              <Pencil size={13} />
            </button>
            <button type="button" className={action} disabled={busy || locked || !!edit}
              aria-label={"Remove " + name + " from project"}
              title={locked ? "Choose another default first" : "Remove from project"}
              onClick={() => onChange(rows.filter(r => r !== row))}><X size={15} /></button>
            {edit?.profileId === profileId && (
              <div className="flex flex-wrap items-center gap-1 w-full">
                <input aria-label="Profile alias" autoFocus value={edit.alias} disabled={busy}
                  className="flex-1 min-w-0 rounded bg-black/30 px-2 py-1 text-slate-100"
                  onChange={e => editing({ profileId, alias: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.key === "Enter") save();
                      else editing();
                    }
                  }} />
                <button type="button" className={action} disabled={!valid || busy} onClick={save}>Save</button>
                <button type="button" className={action} onClick={() => editing()}>Cancel</button>
                {!valid && <span role="alert" className="w-full text-amber-300">
                  Use a unique alias with lowercase letters, numbers, - or _.
                </span>}
              </div>
            )}
          </div>
        );
      })}
      {rows.length > 0 && <p className="text-[11px] text-slate-500">
        The starred profile handles OAuth and calls without a profile alias.
        {rows.length > 1 && " Choose another default before removing it."}
      </p>}
    </div>
  );
}
