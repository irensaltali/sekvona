import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createFakeGateway, installFakeGateway } from "../../../__tests__/fakeGateway";
import { SkillsSection } from "../SkillsSection";

it("keeps local results available when catalog search fails", async () => {
  const fake = createFakeGateway();
  fake.api.skills = vi.fn(async () => ({
    skills: [],
    claudePersonal: [
      { name: "design", kind: "skill" as const, path: "/home/.claude/skills/design/SKILL.md" },
    ],
    unmanaged: [
      { agent: "codex" as const, directory: "/work", name: "reviews" },
      { agent: "codex" as const, directory: "/work", name: "deploy" },
    ],
  }));
  fake.api.searchSkills = vi.fn(async () => {
    throw Error("Offline");
  });
  installFakeGateway(fake);
  render(<SkillsSection projectId="demo" bindings={[]} />);
  const user = userEvent.setup();
  await screen.findByText(/reviews · Local/);
  expect(screen.getByText("design · skill")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Search skills" }), "review");
  await user.click(screen.getByRole("button", { name: "Search skills.sh" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  expect(screen.getByText(/reviews · Local/)).toBeVisible();
  expect(screen.queryByText("design · skill")).toBeNull();
  expect(screen.queryByText(/deploy · Local/)).toBeNull();
});

it("opens the selected skill above search results and adds its matching folder", async () => {
  const fake = createFakeGateway();
  const target = { agent: "claude-code" as const, directory: "/work" };
  const repo = "anthropics/skills";
  const source = { repo, branch: "main", folder: "skills/frontend-design" };
  fake.api.searchSkills = vi.fn(async () => [{ repo, name: "frontend-design", installs: 42 }]);
  fake.api.inspectSkillRepo = vi.fn(async () => ({
    stars: 100,
    sources: [{ ...source, folder: "skills/other" }, source],
    preview: "Frontend design instructions",
  }));
  installFakeGateway(fake);
  render(
    <SkillsSection
      projectId="demo"
      bindings={[
        {
          projectId: "demo",
          directory: target.directory,
          agents: [
            {
              agent: target.agent,
              status: "current",
              configPath: "/work/.mcp.json",
              lastInstalledAt: null,
            },
          ],
        },
      ]}
    />,
  );
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Search skills" }), "frontend-design");
  await user.click(screen.getByRole("button", { name: "Search skills.sh" }));
  await user.click(await screen.findByRole("button", { name: "View skill" }));
  const dialog = screen.getByRole("dialog", { name: "frontend-design" });
  expect(screen.getByRole("checkbox", { name: /Install new skills in Claude Code/ })).toBeChecked();
  expect(dialog).toHaveTextContent("Frontend design instructions");
  expect(dialog).toHaveTextContent("skills/frontend-design/SKILL.md");
  expect(dialog).not.toHaveTextContent("skills/other");
  await user.click(screen.getByRole("button", { name: "Add to project" }));
  expect(fake.api.skills).toHaveBeenCalledWith("demo", {
    op: "github",
    source,
    installs: 42,
    targets: [target],
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
