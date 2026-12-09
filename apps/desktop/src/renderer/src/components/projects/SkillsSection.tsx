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
  const targets = bindings.flatMap((b) =>
    b.agents
      .filter((a) => Object.hasOwn(skillDirectories, a.agent))
      .map((a) => ({ directory: b.directory, agent: a.agent as SkillAgent })),
  );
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
  const inspect = (input: string, item?: Candidate) =>
    run(async () => {
      setChoices([]);
      setCandidate(item);
      const info = await api.inspectSkillRepo(input);
      if (!info.sources.length) throw Error("No skills found in this repository.");
      const matches = item
        ? info.sources.filter((s) => s.folder.split("/").pop() === item.name)
        : [];
      setChoices(matches.length ? matches : info.sources);
      setStars(info.stars);
    });
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <fieldset disabled={busy} className="space-y-3 rounded-xl border border-white/10 p-4 text-sm">
      <legend className="px-1 font-semibold">Skills</legend>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Search skills"
          placeholder="Search skills"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setResults([]);
          }}
        />
        <Button
          disabled={!query.trim()}
          onClick={() => run(async () => setResults(await api.searchSkills(query.trim())))}
        >
          Search skills.sh
        </Button>
        <Button
          onClick={() =>
            run(async () => {
              const folder = await api.pickDirectory();
              if (folder) setView(await api.skills(projectId, { op: "import", path: folder }));
            })
          }
        >
          Import folder
        </Button>
        <Button onClick={() => execute({ op: "check" })}>Check for updates</Button>
      </div>
      <div className="flex items-center gap-2">
        <input
          aria-label="GitHub repository"
          placeholder="GitHub owner/repository"
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
        />
        <Button disabled={!repo.trim()} onClick={() => inspect(repo)}>
          Browse repository
        </Button>
      </div>
      {error && (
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
              <Button onClick={() => inspect(r.repo, r)}>View skill</Button>
            )}
          </div>
        ))}
      {choices.map((s) => (
        <div key={s.folder} className="flex items-center gap-2">
          {s.repo} / {s.folder} · {stars} repository stars{" "}
          <Button
            onClick={() =>
              run(async () => {
                setView(
                  await api.skills(projectId, {
                    op: "github",
                    source: s,
                    installs: candidate?.installs,
                  }),
                );
                setChoices([]);
                setQuery("");
                setResults([]);
              })
            }
          >
            Add to project
          </Button>
        </div>
      ))}
      {view.unmanaged
        .filter((t) => matches(t.name))
        .map((t) => (
          <div key={JSON.stringify(t)}>
            {t.name} · Local · {t.directory}/{skillDirectories[t.agent]}/skills{" "}
            <Button
              onClick={() =>
                execute({
                  op: "import",
                  path: t.directory + "/" + skillDirectories[t.agent] + "/skills/" + t.name,
                  adopt: { directory: t.directory, agent: t.agent },
                })
              }
            >
              Manage skill
            </Button>
          </div>
        ))}
      {view.skills
        .filter((s) => matches([s.name, s.description, s.github?.repo, s.local].join(" ")))
        .map((s) => (
          <div key={s.id} className="space-y-2 border-t border-white/10 pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <label>
                <input
                  type="checkbox"
                  checked={s.enabled}
                  onChange={(e) => execute({ op: "set", id: s.id, enabled: e.target.checked })}
                />{" "}
                <strong>{s.name}</strong>
              </label>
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
                <Button onClick={() => execute({ op: "update", id: s.id })}>Install update</Button>
              )}
              <Button onClick={() => execute({ op: "remove", id: s.id })}>Remove skill</Button>
            </div>
            <p>
              {s.github?.repo ?? s.local ?? "No update source"}{" "}
              {s.stars != null && <> · {s.stars.toLocaleString()} repository stars</>}{" "}
              {s.installs != null && <> · {s.installs.toLocaleString()} installs</>}
            </p>
            {!s.github && !s.local && (
              <Button
                onClick={() =>
                  run(async () => {
                    const path = await api.pickDirectory();
                    if (path) setView(await api.skills(projectId, { op: "link", id: s.id, path }));
                  })
                }
              >
                Link update source
              </Button>
            )}
            {s.checked && <small>Last checked {new Date(s.checked).toLocaleString()}</small>}
            {s.error && <p role="alert">{s.error}</p>}
            {targets.map((t) => {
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
                    {t.directory}/{skillDirectories[t.agent]}/skills/{s.name}
                  </label>{" "}
                  · {p?.error ?? (p?.installed ? "Installed" : "Off")}{" "}
                  {p?.installed && <small>{p.installed.slice(0, 8)}</small>}{" "}
                  {p?.error && (
                    <Button onClick={() => execute({ op: "retry", id: s.id })}>Retry</Button>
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
    </fieldset>
  );
}
