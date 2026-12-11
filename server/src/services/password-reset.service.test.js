import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";

const testDirectory = dirname(fileURLToPath(import.meta.url));

dotenv.config({
  path: resolve(testDirectory, "../../.env"),
  quiet: true,
});

// Test-only secret. This is never written to server/.env.
process.env.PASSWORD_RESET_PEPPER =
  "password-reset-test-pepper-only-never-use-in-production-2026";

const {
  requestPasswordReset,
  confirmPasswordReset,
} = await import("./password-reset.service.js");

const { verifyPassword } = await import("./auth.service.js");

const NOW = new Date("2026-12-06T10:00:00.000Z");
const USER_ID = "test-user-1";
const ORG_ID = "test-diraflow-org";

function createRequestPrisma({
  emailCount = 0,
  ipCount = 0,
  user = { id: USER_ID, isActive: true },
} = {}) {
  const state = {
    created: [],
    cleanup: [],
    transactionOptions: [],
    organizationLookups: [],
  };

  const tx = {
    passwordResetRequest: {
      count: async ({ where }) =>
        where.emailHash ? emailCount : ipCount,
      create: async ({ data }) => {
        state.created.push(data);
        return { id: `reset-${state.created.length}`, ...data };
      },
    },
    user: {
      findUnique: async () => user,
    },
  };

  const prismaClient = {
    $transaction: async (callback, options) => {
      state.transactionOptions.push(options);
      return callback(tx);
    },
    organization: {
      findUnique: async (args) => {
        state.organizationLookups.push(args);
        return { id: ORG_ID, isActive: true };
      },
    },
    passwordResetRequest: {
      updateMany: async (args) => {
        state.cleanup.push(args);
        return { count: 1 };
      },
    },
  };

  return { prismaClient, state };
}

test("request stores only a token hash and sends a 15-minute reset link", async () => {
  const { prismaClient, state } = createRequestPrisma();
  let sentEmail;

  const result = await requestPasswordReset({
    email: "  FredO@Yahoo.com ",
    ipAddress: "127.0.0.1",
    prismaClient,
    publicBaseUrl: "https://diraflow.example",
    now: NOW,
    sendEmail: async (args) => {
      sentEmail = args;
    },
  });

  assert.deepEqual(result, { accepted: true });
  assert.equal(state.created.length, 1);

  const record = state.created[0];

  assert.equal(record.userId, USER_ID);
  assert.match(record.emailHash, /^[a-f0-9]{64}$/);
  assert.match(record.ipHash, /^[a-f0-9]{64}$/);
  assert.match(record.tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(record.emailHash.includes("yahoo"), false);
  assert.equal(record.ipHash.includes("127.0.0.1"), false);

  assert.equal(
    record.expiresAt.getTime() - NOW.getTime(),
    15 * 60 * 1000
  );

  assert.equal(sentEmail.to, "fredo@yahoo.com");
  assert.equal(sentEmail.organizationId, ORG_ID);
  assert.equal(sentEmail.subject, "Reset your DiraFlow password");
  assert.equal(
    state.organizationLookups[0].where.slug,
    "diraflow-mediaai"
  );

  const match = sentEmail.text.match(
    /reset-password\?token=([A-Za-z0-9_-]+)/
  );

  assert.ok(match, "Email should contain a reset URL");
  assert.equal(
    record.tokenHash,
    createHash("sha256").update(match[1]).digest("hex")
  );

  assert.equal(
    sentEmail.text.includes(match[1]),
    true
  );

  assert.equal(
    state.transactionOptions[0].isolationLevel,
    "Serializable"
  );
});

test("request does not send email or reveal account existence for an unknown account", async () => {
  const { prismaClient, state } = createRequestPrisma({
    user: null,
  });

  let emailSent = false;

  const result = await requestPasswordReset({
    email: "unknown@example.com",
    ipAddress: "127.0.0.1",
    prismaClient,
    publicBaseUrl: "https://diraflow.example",
    now: NOW,
    sendEmail: async () => {
      emailSent = true;
    },
  });

  assert.deepEqual(result, { accepted: true });
  assert.equal(emailSent, false);
  assert.equal(state.created.length, 1);
  assert.equal(state.created[0].userId, null);
  assert.equal(state.created[0].tokenHash, null);
  assert.equal(state.created[0].expiresAt, null);
});

test("request does not send email for an inactive account", async () => {
  const { prismaClient, state } = createRequestPrisma({
    user: { id: USER_ID, isActive: false },
  });

  let emailSent = false;

  const result = await requestPasswordReset({
    email: "inactive@example.com",
    ipAddress: "127.0.0.1",
    prismaClient,
    publicBaseUrl: "https://diraflow.example",
    now: NOW,
    sendEmail: async () => {
      emailSent = true;
    },
  });

  assert.deepEqual(result, { accepted: true });
  assert.equal(emailSent, false);
  assert.equal(state.created[0].userId, null);
  assert.equal(state.created[0].tokenHash, null);
});

test("request rate-limits an email without sending another reset message", async () => {
  const { prismaClient, state } = createRequestPrisma({
    emailCount: 3,
  });

  let emailSent = false;

  const result = await requestPasswordReset({
    email: "person@example.com",
    ipAddress: "127.0.0.1",
    prismaClient,
    publicBaseUrl: "https://diraflow.example",
    now: NOW,
    sendEmail: async () => {
      emailSent = true;
    },
  });

  assert.deepEqual(result, { accepted: true });
  assert.equal(emailSent, false);
  assert.equal(state.created.length, 0);
});

test("request invalidates the token when email delivery fails", async () => {
  const { prismaClient, state } = createRequestPrisma();

  const originalError = console.error;
  console.error = () => {};

  try {
    const result = await requestPasswordReset({
      email: "person@example.com",
      ipAddress: "127.0.0.1",
      prismaClient,
      publicBaseUrl: "https://diraflow.example",
      now: NOW,
      sendEmail: async () => {
        throw new Error("Simulated delivery failure");
      },
    });

    assert.deepEqual(result, { accepted: true });
    assert.equal(state.cleanup.length, 1);
    assert.equal(
      state.cleanup[0].where.tokenHash,
      state.created[0].tokenHash
    );
    assert.equal(state.cleanup[0].data.usedAt, NOW);
    assert.equal(state.cleanup[0].data.tokenHash, null);
  } finally {
    console.error = originalError;
  }
});

test("request invalidates the token when the public reset URL is not HTTPS", async () => {
  const { prismaClient, state } = createRequestPrisma();

  const originalError = console.error;
  console.error = () => {};

  try {
    const result = await requestPasswordReset({
      email: "person@example.com",
      ipAddress: "127.0.0.1",
      prismaClient,
      publicBaseUrl: "http://untrusted.example",
      now: NOW,
      sendEmail: async () => {
        assert.fail("Email must not be sent over HTTP");
      },
    });

    assert.deepEqual(result, { accepted: true });
    assert.equal(state.cleanup.length, 1);
    assert.equal(state.cleanup[0].data.tokenHash, null);
  } finally {
    console.error = originalError;
  }
});

test("confirmation changes only passwordHash and consumes outstanding reset requests", async () => {
  const token = "a-valid-one-time-reset-token-2026";
  const hashedToken = createHash("sha256").update(token).digest("hex");

  const state = {
    lookup: null,
    consumed: [],
    userUpdates: [],
    invalidated: [],
    transactionOptions: [],
  };

  const tx = {
    passwordResetRequest: {
      updateMany: async (args) => {
        if (args.where.id === "reset-1") {
          state.consumed.push(args);
          return { count: 1 };
        }

        state.invalidated.push(args);
        return { count: 2 };
      },
    },
    user: {
      update: async (args) => {
        state.userUpdates.push(args);
        return { id: USER_ID };
      },
    },
  };

  const prismaClient = {
    passwordResetRequest: {
      findFirst: async (args) => {
        state.lookup = args;
        return { id: "reset-1", userId: USER_ID };
      },
    },
    $transaction: async (callback, options) => {
      state.transactionOptions.push(options);
      return callback(tx);
    },
  };

  const result = await confirmPasswordReset({
    token,
    password: "A-new-secure-password-2026",
    prismaClient,
    now: NOW,
  });

  assert.deepEqual(result, { reset: true });
  assert.equal(state.lookup.where.tokenHash, hashedToken);
  assert.equal(state.lookup.where.usedAt, null);
  assert.deepEqual(state.lookup.where.expiresAt, { gt: NOW });
  assert.deepEqual(state.lookup.where.user, { isActive: true });

  assert.equal(state.userUpdates.length, 1);
  assert.deepEqual(
    Object.keys(state.userUpdates[0].data),
    ["passwordHash"]
  );
  assert.equal(state.userUpdates[0].where.id, USER_ID);

  const newHash = state.userUpdates[0].data.passwordHash;
  assert.notEqual(newHash, "A-new-secure-password-2026");
  assert.equal(
    await verifyPassword("A-new-secure-password-2026", newHash),
    true
  );

  assert.equal(state.consumed.length, 1);
  assert.equal(state.consumed[0].where.tokenHash, hashedToken);
  assert.equal(state.consumed[0].data.tokenHash, null);
  assert.equal(state.invalidated.length, 1);
  assert.deepEqual(
    state.transactionOptions[0],
    { isolationLevel: "Serializable" }
  );

  // No membership, workspace, role or organisation delegates are called.
});

test("confirmation refuses a token that has already been consumed", async () => {
  const prismaClient = {
    passwordResetRequest: {
      findFirst: async () => ({
        id: "reset-1",
        userId: USER_ID,
      }),
    },
    $transaction: async (callback) =>
      callback({
        passwordResetRequest: {
          updateMany: async () => ({ count: 0 }),
        },
        user: {
          update: async () => {
            assert.fail("A consumed token must not change the password");
          },
        },
      }),
  };

  const result = await confirmPasswordReset({
    token: "a-valid-one-time-reset-token-2026",
    password: "A-new-secure-password-2026",
    prismaClient,
    now: NOW,
  });

  assert.deepEqual(result, { reset: false });
});

test("confirmation retries a transient Serializable transaction conflict", async () => {
  const token = "another-valid-one-time-reset-token";
  let transactionAttempts = 0;
  let userUpdateCount = 0;

  const tx = {
    passwordResetRequest: {
      updateMany: async () => ({ count: 1 }),
    },
    user: {
      update: async () => {
        userUpdateCount += 1;
      },
    },
  };

  const prismaClient = {
    passwordResetRequest: {
      findFirst: async () => ({
        id: "reset-1",
        userId: USER_ID,
      }),
    },
    $transaction: async (callback) => {
      transactionAttempts += 1;

      if (transactionAttempts === 1) {
        const error = new Error("Simulated serialization conflict");
        error.code = "P2034";
        throw error;
      }

      return callback(tx);
    },
  };

  const result = await confirmPasswordReset({
    token,
    password: "A-new-secure-password-2026",
    prismaClient,
    now: NOW,
  });

  assert.deepEqual(result, { reset: true });
  assert.equal(transactionAttempts, 2);
  assert.equal(userUpdateCount, 1);
});

test("confirmation rejects short tokens and invalid passwords", async () => {
  let databaseCalled = false;

  const prismaClient = {
    passwordResetRequest: {
      findFirst: async () => {
        databaseCalled = true;
        return null;
      },
    },
  };

  const shortToken = await confirmPasswordReset({
    token: "too-short",
    password: "A-new-secure-password-2026",
    prismaClient,
    now: NOW,
  });

  assert.deepEqual(shortToken, { reset: false });
  assert.equal(databaseCalled, false);

  await assert.rejects(
    confirmPasswordReset({
      token: "a-valid-one-time-reset-token-2026",
      password: "short",
      prismaClient,
      now: NOW,
    }),
    /at least 8 characters/
  );

  assert.equal(databaseCalled, false);
});