import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

import type { ServerEvent } from "@jervis/schemas";
import { CoreCallError, CoreClient } from "./client";

const TOKEN = "phase-1-test-token";

const servers: WebSocketServer[] = [];
const clients: CoreClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const server of servers.splice(0)) server.close();
});

/** A fake core that enforces the token and implements ping. */
async function startFakeCore(): Promise<number> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  servers.push(server);

  server.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.searchParams.get("token") !== TOKEN) {
      socket.close(4401, "invalid token");
      return;
    }

    socket.send(
      JSON.stringify({
        event: "status",
        data: {
          core: "ready",
          version: "test",
          online: false,
          startedAt: new Date().toISOString(),
        },
      }),
    );

    socket.on("message", (data) => {
      const request = JSON.parse(String(data)) as {
        id: string;
        method: string;
        params?: { echo?: string };
      };
      if (request.method === "ping") {
        socket.send(
          JSON.stringify({
            id: request.id,
            result: {
              pong: true,
              time: new Date().toISOString(),
              echo: request.params?.echo,
            },
          }),
        );
      } else {
        socket.send(
          JSON.stringify({
            id: request.id,
            error: { code: -32601, message: "method not found" },
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake core has no port");
  return address.port;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("waitFor: condition not met in time");
}

function createClient(port: number, token = TOKEN, onEvent?: (event: ServerEvent) => void) {
  const client = new CoreClient({
    endpoint: { url: `ws://127.0.0.1:${port}/ws`, token },
    retryLimit: 2,
    onEvent,
  });
  clients.push(client);
  client.connect();
  return client;
}

describe("CoreClient", () => {
  it("receives event:status and round-trips ping with the echo intact", async () => {
    const port = await startFakeCore();
    const status = new Promise<ServerEvent>((resolve) => {
      createClient(port, TOKEN, (event) => {
        if (event.event === "status") resolve(event);
      });
    });

    const event = await status;
    expect(event.event).toBe("status");

    const client = clients[0];
    const result = await client.ping("round-trip");

    expect(result.pong).toBe(true);
    expect(result.echo).toBe("round-trip");
    expect(Number.isNaN(new Date(result.time).getTime())).toBe(false);
  });

  it("turns a server error body into a CoreCallError", async () => {
    const port = await startFakeCore();
    const opened = new Promise<void>((resolve) => {
      const client = createClient(port);
      const timer = setInterval(() => {
        if (client.connectionState === "open") {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });
    await opened;

    await expect(clients[0].call("nope")).rejects.toBeInstanceOf(CoreCallError);
    await expect(clients[0].call("nope")).rejects.toMatchObject({ code: -32601 });
  });

  it("re-resolves the endpoint when the core restarts on a new port", async () => {
    const firstPort = await startFakeCore();
    let port = firstPort;

    const client = new CoreClient({
      endpoint: { url: `ws://127.0.0.1:${firstPort}/ws`, token: TOKEN },
      endpointProvider: async () => ({ url: `ws://127.0.0.1:${port}/ws`, token: TOKEN }),
      retryLimit: 4,
    });
    clients.push(client);
    client.connect();
    await waitFor(() => client.connectionState === "open");

    // Take the core down and bring a new one up on another port, exactly like
    // the Rust supervisor does after a crash.
    for (const server of servers) {
      for (const socket of server.clients) socket.close();
    }
    port = await startFakeCore();

    let result;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        result = await client.ping("after-restart");
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    expect(result?.echo).toBe("after-restart");
  });
});
