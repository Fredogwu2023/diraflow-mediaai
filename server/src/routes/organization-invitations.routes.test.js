import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createOrganizationInvitationsRouter } from "./organization-invitations.routes.js";

const authenticatedUser = {
  id: "user-1",
  email: "admin@example.com",
};

function createTestAuthentication() {
  return (req, res, next) => {
    if (req.headers.authorization !== "Bearer test-token") {
      return res.status(401).json({
        success: false,
        message: "Invalid test authentication.",
      });
    }

    req.user = authenticatedUser;
    return next();
  };
}

async function startTestServer(router) {
  const app = express();
  app.use(express.json());
  app.use("/api/organizations", router);

  const server = createServer(app);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();

  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/organizations`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("GET invitations requires authentication", async () => {
  let called = false;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    listInvitations: async () => {
      called = true;
      return [];
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/invitations`);

    assert.equal(response.status, 401);
    assert.equal(called, false);
  } finally {
    await instance.close();
  }
});

test("GET invitations requires organisation context and passes authenticated identity", async () => {
  let received;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    listInvitations: async (args) => {
      received = args;
      return [{ id: "invitation-1" }];
    },
  });

  const instance = await startTestServer(router);

  try {
    const missingContext = await fetch(`${instance.baseUrl}/invitations`, {
      headers: { Authorization: "Bearer test-token" },
    });

    assert.equal(missingContext.status, 400);

    const response = await fetch(`${instance.baseUrl}/invitations`, {
      headers: {
        Authorization: "Bearer test-token",
        "x-organization-id": "org-1",
      },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(received, {
      organizationId: "org-1",
      requestingUserId: "user-1",
    });

    const body = await response.json();
    assert.equal(body.invitations[0].id, "invitation-1");
  } finally {
    await instance.close();
  }
});

test("POST invitations uses organisation header and authenticated inviter", async () => {
  let received;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    createInvitation: async (args) => {
      received = args;
      return { invitationId: "invitation-2", deliveryStatus: "SENT" };
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/invitations`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
        "x-organization-id": "org-2",
      },
      body: JSON.stringify({
        email: "member@example.com",
        roleId: "role-1",
        workspaceId: "workspace-1",
        organizationId: "attacker-controlled-org",
      }),
    });

    assert.equal(response.status, 201);
    assert.equal(received.organizationId, "org-2");
    assert.equal(received.invitedById, "user-1");
    assert.equal(received.email, "member@example.com");
    assert.equal(received.roleId, "role-1");
    assert.equal(received.workspaceId, "workspace-1");
  } finally {
    await instance.close();
  }
});

test("DELETE invitation passes organisation and invitation identifiers", async () => {
  let received;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    revokeInvitation: async (args) => {
      received = args;
      return { revoked: true };
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(
      `${instance.baseUrl}/invitations/invitation-3`,
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer test-token",
          "x-organization-id": "org-3",
        },
      }
    );

    assert.equal(response.status, 200);
    assert.equal(received.organizationId, "org-3");
    assert.equal(received.invitationId, "invitation-3");
    assert.equal(received.requestingUserId, "user-1");
  } finally {
    await instance.close();
  }
});

test("POST accept allows a new user without authentication", async () => {
  let received;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    acceptInvitation: async (args) => {
      received = args;
      return {
        user: { id: "new-user", email: "new@example.com" },
        organization: { id: "org-4", name: "Example Organisation" },
      };
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "invitation-token",
        firstName: "New",
        lastName: "Member",
        password: "StrongPassword123",
      }),
    });

    assert.equal(response.status, 200);
    assert.equal(received.authenticatedUserId, null);
    assert.equal(received.token, "invitation-token");
  } finally {
    await instance.close();
  }
});

test("POST accept rejects an invalid supplied bearer token", async () => {
  let called = false;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    acceptInvitation: async () => {
      called = true;
      return {};
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/invitations/accept`, {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: "invitation-token" }),
    });

    assert.equal(response.status, 401);
    assert.equal(called, false);
  } finally {
    await instance.close();
  }
});

test("Invitation service conflicts retain their HTTP status", async () => {
  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    acceptInvitation: async () => {
      const error = new Error("Invitation has already been accepted.");
      error.statusCode = 409;
      throw error;
    },
  });

  const instance = await startTestServer(router);

  try {
    const response = await fetch(`${instance.baseUrl}/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "invitation-token" }),
    });

    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.message, "Invitation has already been accepted.");
  } finally {
    await instance.close();
  }
});
test("GET roles requires authentication and organisation context", async () => {
  let received;

  const router = createOrganizationInvitationsRouter({
    authenticate: createTestAuthentication(),
    listAssignableRoles: async (args) => {
      received = args;
      return [{ id: "role-1", name: "Organization Manager" }];
    },
  });

  const instance = await startTestServer(router);

  try {
    const unauthenticated = await fetch(`${instance.baseUrl}/roles`);
    assert.equal(unauthenticated.status, 401);

    const missingContext = await fetch(`${instance.baseUrl}/roles`, {
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(missingContext.status, 400);

    const response = await fetch(`${instance.baseUrl}/roles`, {
      headers: {
        Authorization: "Bearer test-token",
        "x-organization-id": "org-roles",
      },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(received, {
      organizationId: "org-roles",
      requestingUserId: "user-1",
    });

    const body = await response.json();
    assert.equal(body.roles[0].id, "role-1");
  } finally {
    await instance.close();
  }
});