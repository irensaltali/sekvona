export const skillDirectories = {
  "claude-code": ".claude",
  codex: ".agents",
  cursor: ".cursor",
  "kiro-cli": ".kiro",
} as const;
export type SkillAgent = keyof typeof skillDirectories;
export interface Target {
  directory: string;
  agent: SkillAgent;
}
export interface Placement extends Target {
  selected: boolean;
  writing?: string;
  installed?: string;
  error?: string;
}
export interface GithubSource {
  repo: string;
  branch: string;
  folder: string;
}
export interface Skill {
  id: string;
  folder?: string;
  name: string;
  description: string;
  enabled: boolean;
  automatic: boolean;
  version: string;
  pending?: string;
  revision?: string;
  pendingRevision?: string;
  local?: string;
  github?: GithubSource;
  stars?: number;
  installs?: number;
  checked?: number;
  error?: string;
  targets: Placement[];
}
export interface Candidate {
  catalogOnly?: boolean;
  stars?: number;
  name: string;
  repo: string;
  installs?: number;
  rating?: number;
  ratingScale?: number;
}
export interface SkillsView {
  skills: Skill[];
  claudePersonal?: { name: string; kind: "skill" | "command"; path: string }[];
  unmanaged: (Target & { name: string })[];
}
export type SkillCommand =
  | { op: "list" | "check" }
  | { op: "import"; path: string; targets?: Target[]; adopt?: Target; disable?: boolean }
  | { op: "github"; source: GithubSource; targets?: Target[]; installs?: number }
  | { op: "set"; id: string; enabled?: boolean; automatic?: boolean }
  | { op: "target"; id: string; target: Target; selected: boolean }
  | { op: "link"; id: string; path: string }
  | { op: "update" | "retry" | "remove"; id: string };
export interface SkillsApi {
  skills(project: string, command: SkillCommand): Promise<SkillsView>;
  searchSkills(query: string): Promise<Candidate[]>;
  inspectSkillRepo(
    repo: string,
    skill?: string,
  ): Promise<{ stars: number; sources: GithubSource[]; preview?: string }>;
}
