import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import type { ProfileManager } from "@multizen/profile-manager";
import { MockBrowserDriver } from "@multizen/mcp-server";
import { ProfileSessions } from "../../ProfileSessions.ts";
import { GatewayHttpRouter } from "../GatewayHttpRouter.ts";
import { GatewayRuntime } from "../GatewayRuntime.ts";
import { createProfileBoundServer } from "../ProfileBoundServer.ts";
import { fakeStdioFactory } from "./testSupport.ts";

async function fixture(t: TestContext) {
  const id = "bound";
  const driver = new MockBrowserDriver();
  const bindings = [{ profileId: id, alias: "admin", isDefault: true }];
  let launches = 0;
  let views = 0;
  const sessions = new ProfileSessions(
    async (key, headless) => {
      launches++;
      assert.ok(bindings.some(b => b.profileId === key));
      return driver.launch(key, headless);
    },
    key => driver.isHeadless(key),
    async () => { views++; },
  );
  const bound = await createProfileBoundServer({
    bindings: () => bindings,
    profileManager: { get: (key: string) => key === "missing" ? null : { id: key, name: key.toUpperCase() } } as unknown as ProfileManager,
    browserDriver: Object.assign(driver, { hasDesktopView: () => views > 0 }),
    boundProfileId: id,
    profileLifecycle: { launch: sessions.launch.bind(sessions) },
  });
  const runtime = new GatewayRuntime({ stdioFactory: fakeStdioFactory() });
  const allowedHosts: string[] = [];
  const router = new GatewayHttpRouter({
    runtime, allowedHosts,
    authPolicyFor: async () => ({ authRequired: false }),
    projectEnabled: key => key === "garden",
    boundServerFor: async () => bound,
  });
  const http = createServer((req, res) => {
    void router.handle(req, res).catch(() => res.writeHead(500).end());
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  const host = "127.0.0.1:" + address.port;
  allowedHosts.push(host);
  const url = "http://" + host + "/mcp/projects/garden/browser";
  t.after(async () => {
    http.close();
    http.closeAllConnections();
    await router.shutdown();
    await bound.close();
    await runtime.shutdown();
  });
  const post = (method: string, params: unknown, sid?: string, signal = AbortSignal.timeout(12000)) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(sid ? { "mcp-session-id": sid } : {}),
      },
      // Deliberately reuse the same request ID across connections.
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal,
    });
  const call = async (name: string, args = {}) => {
    const response = await post("tools/call", { name, arguments: args });
    assert.equal(response.status, 200);
    const { result, error } = JSON.parse(await response.text());
    assert.ok(result, JSON.stringify(error));
    return { failed: !!result.isError, data: JSON.parse(result.content[0].text) };
  };
  return { id, driver, bindings, sessions, url, post, call, counts: () => [launches, views] };
}

test("browser HTTP reconnects without SSE, stale session IDs or replay", async t => {
  const { post, url, counts, call } = await fixture(t);
  for (let i = 0; i < 2; i++) {
    const init = await post("initialize", { protocolVersion: "2025-06-18", capabilities: {},
      clientInfo: { name: "codex-test", version: "1" } });
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("mcp-session-id"), null);
    assert.ok(JSON.parse(await init.text()).result);
    const list = JSON.parse(await (await post("tools/list", {})).text());
    const launch = list.result.tools.find((tool: { name: string }) => tool.name === "launch_profile");
    assert.equal(launch.inputSchema.properties.headless.default, true);
    assert.equal(launch.inputSchema.properties.profile_id, undefined);
  }
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await post("tools/call", { name: "launch_profile" }, "stale")).status, 404);
  assert.deepEqual(counts(), [0, 0]);
  assert.match((await call("list_tabs")).data.error.message, /not running/);
});

for (const first of ["desktop", "mcp"] as const) {
  test(first + " first shares one writer and protects the user's session", async t => {
    const { id, sessions, driver, call, counts } = await fixture(t);
    if (first === "desktop") await sessions.launch(id, false);
    const launch = await call("launch_profile");
    assert.equal(launch.data.headless, first === "mcp");
    assert.deepEqual(counts(), [1, 0]);
    if (first === "mcp") await sessions.launch(id, false);
    assert.deepEqual(counts(), [1, first === "mcp" ? 1 : 0]);
    for (const name of ["list_tabs", "launch_profile", "list_tabs"]) {
      assert.equal((await call(name)).failed, false);
    }
    assert.equal((await call("close_profile")).failed, true);
    assert.equal(driver.isRunning(id), true);
    assert.deepEqual(counts(), [1, first === "mcp" ? 1 : 0]);
  });
}

test("headless false offers a live view without replacing a running process", async t => {
  const { call, counts } = await fixture(t);
  const background = await call("launch_profile", { headless: true });
  const manual = await call("launch_profile", { headless: false });
  assert.equal(background.data.pid, manual.data.pid);
  assert.equal(manual.data.headless, true);
  assert.equal(manual.data.desktop, true);
  assert.deepEqual(counts(), [1, 1]);
});

test("concurrent launch requests share preparation in both orders", async t => {
  for (const first of [true, false]) {
    const { sessions, id, counts } = await fixture(t);
    const [one, two] = await Promise.all([sessions.launch(id, first), sessions.launch(id, !first)]);
    assert.equal(one.pid, two.pid);
    assert.deepEqual(counts(), [1, first ? 1 : 0]);
    sessions.closingProfile(id);
    await assert.rejects(sessions.launch(id), /closing/);
  }
});

test("a stalled list_tabs times out and does not block the next request", async t => {
  const { call, driver } = await fixture(t);
  await call("launch_profile");
  const list = driver.listTabs.bind(driver);
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  driver.listTabs = () => { started(); return new Promise(() => {}); };
  const stalled = call("list_tabs");
  await entered;
  driver.listTabs = list;
  assert.equal((await call("list_tabs")).failed, false);
  const res = await stalled;
  assert.equal(res.failed, true);
  assert.equal(res.data.error.code, "TIMEOUT");
});

test("disconnecting a client releases the connection without stopping a profile", async t => {
  const { post, driver, id, sessions, call, counts } = await fixture(t);
  await sessions.launch(id, true);
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  driver.listTabs = () => { entered(); return new Promise(() => {}); };
  const controller = new AbortController();
  const interrupted = post("tools/call", { name: "list_tabs", arguments: {} }, undefined, controller.signal);
  await started;
  controller.abort();
  await assert.rejects(interrupted, /abort/i);
  assert.equal((await call("launch_profile")).failed, false);
  assert.equal(driver.isRunning(id), true);
  assert.deepEqual(counts(), [1, 0]);
});

test("one HTTP endpoint isolates concurrent aliases and observes live changes", async t => {
  const { bindings, call, driver, post, id } = await fixture(t);
  bindings.push({ profileId: "second", alias: "student", isDefault: false });
  const response = await post("tools/list", {});
  const { result: { tools } } = JSON.parse(await response.text());
  for (const tool of tools) {
    if (tool.name !== "list_profiles") assert.equal(tool.inputSchema.properties.profile.type, "string");
  }
  const [admin, student] = await Promise.all([
    call("launch_profile"), call("launch_profile", { profile: "student" }),
  ]);
  assert.equal(admin.data.id, id);
  assert.equal(student.data.id, "second");
  assert.deepEqual((await call("list_profiles")).data.profiles, [
    { name: "BOUND", alias: "admin", default: true, running: true, available: true },
    { name: "SECOND", alias: "student", default: false, running: true, available: true },
  ]);
  assert.equal((await call("list_tabs", { profile: "student", profile_id: id })).failed, true);
  assert.equal((await call("close_profile", { profile: "second" })).failed, true);
  assert.equal(driver.isRunning(id), true);
  bindings.shift();
  bindings[0]!.isDefault = true;
  assert.equal((await call("close_profile", { profile: "admin" })).failed, true);
  assert.equal(driver.isRunning(id), true);
  assert.equal((await call("close_profile")).failed, false);
  assert.equal(driver.isRunning("second"), false);
  bindings.unshift({ profileId: "missing", alias: "offline", isDefault: true });
  bindings[1]!.isDefault = false;
  assert.equal((await call("launch_profile")).data.error.code, "PROFILE_UNAVAILABLE");
  assert.equal(driver.isRunning("second"), false);
});
