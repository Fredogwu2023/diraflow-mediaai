import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";

const testDirectory = dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: resolve(testDirectory, "../../.env"),
  quiet: true,
});

const { createPasswordResetRouter } = await import("./password-reset.routes.js");

async function startTestServer(router) {
  const app = express();
  app.use(express.json());
  app.use("/api/auth/password-reset", router);

  const server = createServer(app);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();

  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/auth/password-reset`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("POST /request rejects invalid email without calling the service", async () => {
  let called = false;

  const router = createPasswordResetRouter({
    requestReset: async () => {
      called = true;
    },
  });

  const instance = await startTestServer(router);

  try {
    for (const email of ["", "not-an-email", "missing-domain@"]) {
      const response = await fetch(`${instance.baseUrl}/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      assert.equal(response.status, 400);
    }

    assert.equal(called, false);
  } finally {
    await instance.close();
  }
});

test("POST /request normalises email, passes client IP and returns a generic response", async () => {
  let received;

  const router = createPasswordResetRouter({
    requestReset: async (args) => {
      received = args;
      return { accepted: true };
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "  FredO@example.com  " }),
    });

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.match(body.message, /If an active DiraFlow account exists/i);
    assert.equal(received.email, "FredO@example.com");
    assert.equal(typeof received.ipAddress, "string");
    assert.ok(received.ipAddress.length > 0);
  } finally {
    await instance.close();
  }
});

test("POST /request uses the same public response regardless of service result", async () => {
  let serviceResult = { accepted: true };

  const router = createPasswordResetRouter({
    requestReset: async () => serviceResult,
  });

  const instance = await startTestServer(router);

  try {
    const request = () =>
      fetch(`${instance.baseUrl}/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "person@example.com" }),
      });

    const first = await request();
    const firstBody = await first.json();

    serviceResult = { accepted: false };

    const second = await request();
    const secondBody = await second.json();

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(secondBody, firstBody);
  } finally {
    await instance.close();
  }
});

test("POST /request returns a generic service error when the service fails", async () => {
  const router = createPasswordResetRouter({
    requestReset: async () => {
      throw new Error("Private internal failure");
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const body = await response.json();

    assert.equal(response.status, 503);
    assert.equal(body.success, false);
    assert.doesNotMatch(JSON.stringify(body), /Private internal failure/);
  } finally {
    await instance.close();
  }
});

test("POST /confirm rejects missing or invalid credentials without calling the service", async () => {
  let called = false;

  const router = createPasswordResetRouter({
    confirmReset: async () => {
      called = true;
      return { reset: true };
    },
  });

  const instance = await startTestServer(router);

  try {
    const invalidBodies = [
      {},
      { token: "", password: "long-enough-password" },
      { token: "valid-token", password: "short" },
      { token: "valid-token", password: "x".repeat(73) },
    ];

    for (const body of invalidBodies) {
      const response = await fetch(`${instance.baseUrl}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      assert.equal(response.status, 400);
    }

    assert.equal(called, false);
  } finally {
    await instance.close();
  }
});

test("POST /confirm passes valid credentials and reports successful reset", async () => {
  let received;

  const router = createPasswordResetRouter({
    confirmReset: async (args) => {
      received = args;
      return { reset: true };
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "one-time-reset-token",
        password: "A-new-secure-password-2026",
      }),
    });

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(received.token, "one-time-reset-token");
    assert.equal(received.password, "A-new-secure-password-2026");
  } finally {
    await instance.close();
  }
});

test("POST /confirm rejects expired, used or unknown tokens", async () => {
  const router = createPasswordResetRouter({
    confirmReset: async () => ({ reset: false }),
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "expired-or-used-token",
        password: "A-new-secure-password-2026",
      }),
    });

    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.success, false);
  } finally {
    await instance.close();
  }
});

test("POST /confirm returns a generic service error when confirmation fails", async () => {
  const router = createPasswordResetRouter({
    confirmReset: async () => {
      throw new Error("Private internal failure");
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "valid-looking-token",
        password: "A-new-secure-password-2026",
      }),
    });

    const body = await response.json();

    assert.equal(response.status, 503);
    assert.equal(body.success, false);
    assert.doesNotMatch(JSON.stringify(body), /Private internal failure/);
  } finally {
    await instance.close();
  }
});