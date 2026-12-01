import assert from "node:assert/strict";
import { once } from "node:events";
import { get } from "node:http";
import { test } from "node:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { HttpTransport } from "./HttpTransport.js";

test("stop disconnects MCP clients with an open event stream", { timeout: 3000 }, async (t) => {
  const transport = new HttpTransport({
    port: 0,
    authToken: "test-token",
    gatewayHandler: async (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: connected\n\n");
      return true;
    },
  });
  await transport.start(() => new Server({ name: "test", version: "1.0.0" }));

  const address = transport["server"].address();
  assert.ok(address && typeof address !== "string");
  const request = get(`http://127.0.0.1:${address.port}`);
  t.after(async () => {
    request.destroy();
    await transport.stop();
  });
  const [response] = await once(request, "response");
  const disconnected = assert.rejects(once(response, "close"), { code: "ECONNRESET" });
  await Promise.all([transport.stop(), disconnected]);
  assert.equal(response.complete, false);
});
