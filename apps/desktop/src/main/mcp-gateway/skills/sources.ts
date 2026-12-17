import { parse } from "yaml";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Candidate, GithubSource } from "./types.ts";

export interface FileEntry {
  path: string;
  data: string;
  executable: boolean;
}
export type Bundle = FileEntry[];
const limit = 32 * 1024 * 1024;
export function safePart(s: string) {
  if (
    !s ||
    /[\\/:*?"<>|\x00-\x1f]/.test(s) ||
    /[. ]$/.test(s) ||
    s === "." ||
    s === ".." ||
    s.toLowerCase() === ".git" ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)
  )
    throw Error("Unsupported package path.");
  return s;
}
export function digest(files: Bundle) {
  return createHash("sha256")
    .update(JSON.stringify([...files].sort((a, b) => (a.path < b.path ? -1 : 1))))
    .digest("hex");
}
export function metadata(files: Bundle) {
  const manifest = files.find((f) => f.path === "SKILL.md");
  if (!manifest) throw Error("This folder needs a SKILL.md manifest.");
  const md = Buffer.from(manifest.data, "base64").toString("utf8");
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(md)?.[1] ?? "";
  const header = parse(front);
  if (typeof header?.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(header.name))
    throw Error("SKILL.md needs a valid skill name.");
  return {
    name: safePart(header.name),
    description: typeof header.description === "string" ? header.description : "",
  };
}
export async function readBundle(root: string): Promise<Bundle> {
  if (!(await fs.lstat(root)).isDirectory()) throw Error("Expected a regular skill folder.");
  const out: Bundle = [];
  let size = 0;
  async function walk(rel: string) {
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
      if (e.name.toLowerCase() === ".git")
        throw Error("Select a skill folder without Git metadata.");
      const key = path.posix.join(rel, safePart(e.name));
      const file = path.join(root, key);
      if (e.isDirectory()) await walk(key);
      else {
        if (!e.isFile()) throw Error("Skill contains a link or special file.");
        const stat = await fs.stat(file);
        size += stat.size;
        if (size > limit || out.length >= 1024) throw Error("Skill exceeds package limits.");
        out.push({
          path: key,
          data: (await fs.readFile(file)).toString("base64"),
          executable: process.platform !== "win32" && !!(stat.mode & 0o111),
        });
      }
    }
  }
  await walk("");
  return out;
}
async function response(url: URL | string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
  if (!r.ok) throw Error(`Source returned HTTP ${r.status}. Try again later.`);
  return r;
}
export async function searchCatalog(query: string): Promise<Candidate[]> {
  const url = new URL("https://skills.sh/api/search");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "20");
  const body = (await (await response(url)).json()) as {
    skills: {
      source: string;
      skillId: string;
      installs?: number;
      rating?: number;
      ratingScale?: number;
    }[];
  };
  const results = body.skills
    .filter((s) => typeof s.source === "string" && typeof s.skillId === "string")
    .map((s) => ({
      repo: s.source,
      name: s.skillId,
      installs: s.installs,
      rating: s.rating,
      ratingScale: s.ratingScale,
      catalogOnly: !repoPattern.test(s.source),
    }));
  const repos = [...new Set(results.filter((r) => !r.catalogOnly).map((r) => r.repo))];
  const stars = new Map<string, number>();
  await Promise.all(
    repos.map(async (repo) => {
      const info = await repoInfo(repo).catch(() => undefined);
      if (info) stars.set(repo, info.stars);
    }),
  );
  return results.map((r) => ({ ...r, stars: stars.get(r.repo) }));
}
const repoPattern = /^[\w-]+\/[\w.-]+$/;
function repoUrl(repo: string) {
  if (!repoPattern.test(repo) || repo.split("/").some((p) => p === "." || p === ".."))
    throw Error("Enter a GitHub repository URL.");
  return "https://api.github.com/repos/" + repo;
}
interface TreeFile {
  path: string;
  type: string;
  mode: string;
  size?: number;
}
async function tree(repo: string, ref: string) {
  const body = (await (
    await response(repoUrl(repo) + "/git/trees/" + encodeURIComponent(ref) + "?recursive=1")
  ).json()) as { truncated: boolean; tree: TreeFile[] };
  if (body.truncated) throw Error("Repository tree is too large.");
  return body.tree as TreeFile[];
}
const ratings = new Map<string, { stars: number; time: number; branch: string }>();
export async function repoInfo(repo: string) {
  const cached = ratings.get(repo);
  if (cached && Date.now() - cached.time < 86400000) return cached;
  const info = (await (await response(repoUrl(repo))).json()) as {
    stargazers_count: number;
    default_branch: string;
  };
  const entry = {
    stars: Number(info.stargazers_count),
    branch: String(info.default_branch),
    time: Date.now(),
  };
  ratings.set(repo, entry);
  return entry;
}
export async function inspectRepo(input: string, skill?: string) {
  const location = input
    .trim()
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
  const [owner, project, kind, ref, ...rest] = location.split("/");
  const repo = owner + "/" + (project ?? "");
  if (kind && (!["tree", "blob"].includes(kind) || !ref))
    throw Error("Expected a repository or skill folder URL.");
  const info = await repoInfo(repo);
  const branch = ref ? decodeURIComponent(ref) : info.branch;
  const selected = rest
    .map(decodeURIComponent)
    .join("/")
    .replace(/(^|\/)SKILL\.md$/, "");

  const files = await tree(repo, branch);
  const manifests = files.filter(
    (f) =>
      f.type === "blob" &&
      path.posix.basename(f.path) === "SKILL.md" &&
      (!selected || f.path.startsWith(selected + "/")),
  );
  const sources = manifests.map((f) => ({ repo, branch, folder: path.posix.dirname(f.path) }));
  const infoWithSources = { stars: info.stars, sources };
  if (!skill) return infoWithSources;

  const matches = manifests.filter((f) => path.posix.basename(path.posix.dirname(f.path)) === skill);
  const manifest = matches.length === 1 ? matches[0] : manifests.length === 1 ? manifests[0] : undefined;
  if (!manifest || (manifest.size ?? Infinity) > 256 * 1024) return infoWithSources;
  const url = rawFileUrl(repo, branch, manifest.path);
  const preview = await response(url).then((r) => r.text()).catch(() => undefined);
  return { ...infoWithSources, preview };
}

function rawFileUrl(repo: string, ref: string, file: string) {
  return `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${file.split("/").map(encodeURIComponent).join("/")}`;
}
export async function githubBundle(source: GithubSource) {
  const ref = (await (
    await response(repoUrl(source.repo) + "/commits/" + encodeURIComponent(source.branch))
  ).json()) as { sha: string };
  const revision = String(ref.sha);
  if (!/^[0-9a-f]{40}$/.test(revision)) throw Error("Invalid GitHub revision.");
  const prefix = source.folder === "." ? "" : source.folder + "/";
  const entries = (await tree(source.repo, revision)).filter(
    (f) => f.type !== "tree" && f.path.startsWith(prefix),
  );
  if (entries.length > 1024 || entries.reduce((s, f) => s + (f.size ?? 0), 0) > limit)
    throw Error("Skill exceeds package limits.");
  const files: Bundle = [];
  for (const f of entries) {
    if (!["100644", "100755"].includes(f.mode)) throw Error("Unsupported repository file type.");
    const rel = f.path.slice(prefix.length);
    rel.split("/").forEach(safePart);
    const url = rawFileUrl(source.repo, revision, f.path);
    files.push({
      path: rel,
      data: Buffer.from(await (await response(url)).arrayBuffer()).toString("base64"),
      executable: process.platform !== "win32" && f.mode === "100755",
    });
  }
  return { files, revision };
}
