import { useEffect, useState } from "react";
import {
  skillDirectories,
  type Candidate,
  type GithubSource,
  type SkillCommand,
  type SkillsView,
  type SkillAgent,
} from "../../../../main/mcp-gateway/skills/types";
import type { WorkspaceBindingView } from "../../types";
import { Modal, Pill, Toggle } from "../atoms";
import { Section } from "./ProjectDetail";
import { Button } from "../atoms/Button";

export function SkillsSection({
  projectId,
  bindings,
}: {
  projectId: string;
  bindings: readonly WorkspaceBindingView[];
}) {
  const api = window.multizen.gateway;
  const [view, setView] = useState<SkillsView>({ skills: [], unmanaged: [] });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [query, setQuery] = useState(""),
    [results, setResults] = useState<Candidate[]>([]);
  const [repo, setRepo] = useState(""),
    [choices, setChoices] = useState<GithubSource[]>([]);
  const [stars, setStars] = useState<number>(),
    [candidate, setCandidate] = useState<Candidate>();
  const [preview, setPreview] = useState<string>();
  const [inspecting, setInspecting] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const targets = bindings.flatMap((b) =>
    b.agents
      .filter((a) => Object.hasOwn(skillDirectories, a.agent))
      .map((a) => ({ directory: b.directory, agent: a.agent as SkillAgent })),
  );
  const [excluded, setExcluded] = useState<string[]>([]);
  const claude = targets.filter((t) => t.agent === "claude-code");
  const selected = claude.filter((t) => !excluded.includes(t.directory));
  const installOptions = claude.map(({ directory }) => (
    <label key={directory} className="block break-all">
      <input
        type="checkbox"
        disabled={busy}
        checked={!excluded.includes(directory)}
        onChange={(e) =>
          setExcluded(
            e.target.checked ? excluded.filter((d) => d !== directory) : [...excluded, directory],
          )
        }
      />{" "}
      Install new skills in Claude Code · {directory}/.claude/skills
    </label>
  ));
  useEffect(() => {
    let active = true;
    api
      .skills(projectId, { op: "list" })
      .then((v) => {
        if (active) setView(v);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [api, projectId, bindings]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const execute = (c: SkillCommand) => run(async () => setView(await api.skills(projectId, c)));
  const adopt = (t: SkillsView["unmanaged"][number], disable: boolean) =>
    execute({
      op: "import",
      path: `${t.directory}/${skillDirectories[t.agent]}/skills/${t.name}`,
      adopt: { directory: t.directory, agent: t.agent },
      disable,
    });
  const inspect = (input: string, item?: Candidate) =>
    run(async () => {
      setChoices([]);
      setCandidate(item);
      setPreview(undefined);
      setDetailsOpen(true);
      setInspecting(true);
      const info = await api
        .inspectSkillRepo(input, item?.name)
        .finally(() => setInspecting(false));
      setPreview(info.preview);
      if (!info.sources.length) throw Error("No skills found in this repository.");
      const matches = item
        ? info.sources.filter((s) => s.folder.split("/").pop() === item.name)
        : [];
      setChoices(matches.length ? matches : info.sources);
      setStars(info.stars);
    });
  const card = "space-y-2 rounded-[10px] bg-white/[0.02] p-2.5 ring-1 ring-inset ring-white/5";
  const input =
    "min-w-0 flex-1 rounded-md bg-black/25 px-2.5 py-1.5 text-xs ring-1 ring-inset ring-white/10";
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const personal = view.claudePersonal ?? [];
  const visiblePersonal = personal.filter((entry) => matches(entry.name));
  return (
    <Section
      title={`Skills (${view.skills.length + view.unmanaged.length + personal.length})`}
      action={
        <Button size="sm" disabled={busy} onClick={() => execute({ op: "list" })}>
          Rescan folders
        </Button>
      }
    >
      <fieldset disabled={busy} className="min-w-0 space-y-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={input}
            aria-label="Search skills"
            placeholder="Search skills"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setResults([]);
            }}
          />
          <Button
            size="sm"
            disabled={!query.trim()}
            onClick={() => run(async () => setResults(await api.searchSkills(query.trim())))}
          >
            Search skills.sh
          </Button>
          <Button
            size="sm"
            onClick={() =>
              run(async () => {
                const folder = await api.pickDirectory();
                if (folder)
                  setView(
                    await api.skills(projectId, { op: "import", path: folder, targets: selected }),
                  );
              })
            }
          >
            Import folder
          </Button>
          <Button size="sm" onClick={() => execute({ op: "check" })}>
            Check for updates
          </Button>
        </div>
        {!detailsOpen && installOptions}
        <div className="flex items-center gap-2">
          <input
            className={input}
            aria-label="GitHub repository"
            placeholder="GitHub owner/repository"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
          />
          <Button size="sm" disabled={!repo.trim()} onClick={() => inspect(repo)}>
            Browse repository
          </Button>
        </div>
        {error && !detailsOpen && (
          <p role="alert" className="text-red-300">
            {error}
          </p>
        )}
        {results
          .filter((r) => !view.skills.some((s) => s.github?.repo === r.repo && s.name === r.name))
          .map((r) => (
            <div key={r.repo + "/" + r.name} className="flex items-center gap-2">
              {r.name} · {r.repo}{" "}
              {r.stars != null && <> · {r.stars.toLocaleString()} repository stars</>}
              {r.installs != null && <> · {r.installs.toLocaleString()} installs</>}{" "}
              {r.rating != null && r.ratingScale != null && (
                <>
                  {" "}
                  · skills.sh {r.rating}/{r.ratingScale}
                </>
              )}{" "}
              {r.catalogOnly ? (
                <Button
                  size="sm"
                  onClick={() =>
                    run(async () => {
                      await window.multizen.system.openExternal(
                        "https://skills.sh/site/" +
                          encodeURIComponent(r.repo) +
                          "/" +
                          encodeURIComponent(r.name),
                      );
                    })
                  }
                >
                  View on skills.sh
                </Button>
              ) : (
                <Button size="sm" onClick={() => inspect(r.repo, r)}>
                  View skill
                </Button>
              )}
            </div>
          ))}
        <Modal
          open={detailsOpen}
          title={candidate?.name ?? "Repository skills"}
          subtitle={candidate?.repo ?? repo}
          onClose={() => setDetailsOpen(false)}
        >
          <div className="space-y-3 p-5 text-xs">
            {inspecting && <p role="status">Loading skills from GitHub…</p>}
            {error && (
              <p role="alert" className="text-red-300">
                {error}
              </p>
            )}
            {installOptions}
            {choices.map((source) => (
              <div key={source.folder} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 break-all">{source.folder}/SKILL.md</span>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      setView(
                        await api.skills(projectId, {
                          op: "github",
                          source,
                          targets: selected,
                          installs: candidate?.installs,
                        }),
                      );
                      setDetailsOpen(false);
                      setQuery("");
                      setResults([]);
                    })
                  }
                >
                  Add to project
                </Button>
              </div>
            ))}
            {choices.length > 0 && (
              <p className="text-slate-400">{stars?.toLocaleString()} repository stars</p>
            )}
            {candidate &&
              choices.length > 0 &&
              (preview ? (
                <pre className="whitespace-pre-wrap break-words text-slate-300">{preview}</pre>
              ) : (
                <p className="text-slate-400">
                  Preview unavailable. Check the skill folder before adding.
                </p>
              ))}
          </div>
        </Modal>
        {view.unmanaged
          .filter((t) => matches(t.name))
          .map((t) => (
            <div key={JSON.stringify(t)} className={card}>
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-200">{t.name} · Local</span>
                <Pill kind="idle">Detected</Pill>
                <div className="flex-1" />
                <Toggle
                  checked
                  disabled={busy}
                  label={`${t.name} enabled in ${t.directory}`}
                  onChange={() => adopt(t, true)}
                />
                <Button size="sm" onClick={() => adopt(t, false)}>
                  Manage skill
                </Button>
              </div>
              <div className="mono break-all text-[10.5px] text-slate-500">
                {t.directory}/{skillDirectories[t.agent]}/skills/{t.name}
              </div>
            </div>
          ))}
        {view.skills
          .filter((s) => matches([s.name, s.description, s.github?.repo, s.local].join(" ")))
          .map((s) => (
            <div key={s.id} className={card}>
              <div className="flex flex-wrap items-center gap-3">
                <strong className="font-medium text-slate-200">{s.name}</strong>
                <Pill kind="idle">
                  {s.pending ? "Update available" : s.enabled ? "Enabled" : "Off"}
                </Pill>
                <div className="flex-1" />
                <Toggle
                  checked={s.enabled}
                  disabled={busy}
                  label={`${s.name} enabled`}
                  onChange={(enabled) => execute({ op: "set", id: s.id, enabled })}
                />
                <label>
                  <input
                    type="checkbox"
                    checked={s.automatic}
                    disabled={!s.github && !s.local}
                    onChange={(e) => execute({ op: "set", id: s.id, automatic: e.target.checked })}
                  />{" "}
                  Automatic updates
                </label>
                {s.pending && (
                  <Button size="sm" onClick={() => execute({ op: "update", id: s.id })}>
                    Install update
                  </Button>
                )}
                <Button size="sm" onClick={() => execute({ op: "remove", id: s.id })}>
                  Remove skill
                </Button>
              </div>
              <p>
                {s.github?.repo ?? s.local ?? "No update source"}{" "}
                {s.stars != null && <> · {s.stars.toLocaleString()} repository stars</>}{" "}
                {s.installs != null && <> · {s.installs.toLocaleString()} installs</>}
              </p>
              {!s.github && !s.local && (
                <Button
                  size="sm"
                  onClick={() =>
                    run(async () => {
                      const path = await api.pickDirectory();
                      if (path)
                        setView(await api.skills(projectId, { op: "link", id: s.id, path }));
                    })
                  }
                >
                  Link update source
                </Button>
              )}
              {s.checked && <small>Last checked {new Date(s.checked).toLocaleString()}</small>}
              {s.enabled && !s.targets.some((p) => p.selected) && (
                <p className="text-amber-300">
                  {targets.length
                    ? "Not installed. Select a destination below."
                    : "Not installed. Add a project directory and select an agent."}
                </p>
              )}
              {s.error && <p role="alert">{s.error}</p>}
              {[
                ...targets,
                ...s.targets.filter(
                  (p) => !targets.some((t) => t.directory === p.directory && t.agent === p.agent),
                ),
              ].map((t) => {
                const p = s.targets.find((p) => p.directory === t.directory && p.agent === t.agent);
                return (
                  <div key={JSON.stringify(t)}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!p?.selected}
                        onChange={(e) =>
                          execute({ op: "target", id: s.id, target: t, selected: e.target.checked })
                        }
                      />{" "}
                      {t.agent === "claude-code" && "Claude Code · "}
                      {t.directory}/{skillDirectories[t.agent]}/skills/{s.folder ?? s.name}
                    </label>{" "}
                    · {p?.error ?? (p?.installed ? "Installed" : "Off")}{" "}
                    {p?.installed && <small>{p.installed.slice(0, 8)}</small>}{" "}
                    {p?.error && (
                      <Button size="sm" onClick={() => execute({ op: "retry", id: s.id })}>
                        Retry
                      </Button>
                    )}
                  </div>
                );
              })}
              {targets.some((t) => t.agent === "codex") && (
                <small>
                  Other agents that read .agents/skills can discover skills installed there.
                </small>
              )}
            </div>
          ))}
        {visiblePersonal.length > 0 && (
          <div className={card}>
            <h4 className="font-medium text-slate-200">
              Claude Code · Personal ({visiblePersonal.length})
            </h4>
            <p>Available across projects · Read-only</p>
            {visiblePersonal.map((entry) => (
              <div key={entry.path} className="mt-2 break-all">
                <span className="text-slate-200">
                  {entry.name} · {entry.kind}
                </span>
                <div className="text-slate-400">{entry.path}</div>
              </div>
            ))}
          </div>
        )}
      </fieldset>
    </Section>
  );
}
