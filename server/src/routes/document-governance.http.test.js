import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { access } from "node:fs/promises";
import {
  createDocumentGovernanceRouter,
} from "./document-governance.routes.js";

const authenticatedUser = {
  id: "creator-1",
  email: "creator@example.test",
};

function createTestAuthentication() {
  return (req, res, next) => {
    if (req.headers.authorization !== "Bearer test-token") {
      return res.status(401).json({ error: "Authentication required." });
    }

    req.user = authenticatedUser;
    return next();
  };
}

function createPermissionDb({ authorised = true } = {}) {
  return {
    organization: {
      findFirst: async () => ({ id: "org-1" }),
    },
    organizationMember: {
      findFirst: async () => ({ id: "org-member-1" }),
    },
    workspace: {
      findFirst: async () => ({ id: "workspace-1" }),
    },
    workspaceMember: {
      findFirst: async () => ({ id: "workspace-member-1" }),
    },
    userRole: {
      findMany: async () => authorised
        ? [{
            role: {
              permissions: [{
                permission: { name: "documents.governance.create" },
              }],
            },
          }]
        : [{
            role: {
              permissions: [{
                permission: { name: "documents.governance.read" },
              }],
            },
          }],
    },
  };
}

async function startHttpServer(router) {
  const app = express();
  app.use(express.json());
  app.use("/api/document-governance", router);

  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/document-governance`,
  };
}

async function stopHttpServer(server) {
  if (!server) return;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

function createRequestForm() {
  const form = new FormData();
  form.set("templateVersionId", "template-version-1");
  form.set("title", "Actor production agreement");
  form.set("description", "HTTP integration test");
  form.set("sourceModule", "actors");
  form.set("sourceRecordType", "ActorContract");
  form.set("sourceRecordId", "actor-contract-1");
  form.set(
    "document",
    new Blob(
      ["%PDF-1.4\n% Document Governance HTTP integration test\n"],
      { type: "application/pdf" }
    ),
    "actor-agreement.pdf"
  );
  return form;
}

function createContextHeaders() {
  return {
    Authorization: "Bearer test-token",
    "x-organization-id": "org-1",
    "x-workspace-id": "workspace-1",
  };
}

test("HTTP creates a governance workflow after authentication, permission checks and PDF upload", async () => {
  let received;
  const expectedWorkflow = {
    id: "workflow-http-1",
    reference: "DG-HTTP-001",
    status: "IN_REVIEW",
  };

  const router = createDocumentGovernanceRouter({
    authenticate: createTestAuthentication(),
    permissionDb: createPermissionDb(),
    prismaClient: {},
    createWorkflow: async (args) => {
      received = args;
      return expectedWorkflow;
    },
  });

  const instance = await startHttpServer(router);

  try {
    const response = await fetch(instance.baseUrl, {
      method: "POST",
      headers: createContextHeaders(),
      body: createRequestForm(),
    });

    const body = await response.json();

    assert.equal(response.status, 201);
    assert.deepEqual(body, {
      success: true,
      workflow: expectedWorkflow,
    });

    assert.equal(received.organizationId, "org-1");
    assert.equal(received.workspaceId, "workspace-1");
    assert.equal(received.createdById, authenticatedUser.id);
    assert.equal(received.templateVersionId, "template-version-1");
    assert.equal(received.title, "Actor production agreement");
    assert.equal(received.sourceModule, "actors");
    assert.equal(received.sourceRecordType, "ActorContract");
    assert.equal(received.sourceRecordId, "actor-contract-1");
    assert.equal(received.document.originalname, "actor-agreement.pdf");
    assert.equal(received.document.mimetype, "application/pdf");
    assert.ok(received.document.size > 5);
    assert.ok(received.document.path);

    await assert.rejects(access(received.document.path));
  } finally {
    await stopHttpServer(instance.server);
  }
});

test("HTTP rejects an unauthenticated workflow creation request before permission checks", async () => {
  const router = createDocumentGovernanceRouter({
    authenticate: createTestAuthentication(),
    permissionDb: createPermissionDb(),
    createWorkflow: async () => {
      assert.fail("Workflow creation must not run for an unauthenticated request.");
    },
  });

  const instance = await startHttpServer(router);

  try {
    const response = await fetch(instance.baseUrl, {
      method: "POST",
      body: createRequestForm(),
    });

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: "Authentication required.",
    });
  } finally {
    await stopHttpServer(instance.server);
  }
});

test("HTTP rejects a user without the document governance create permission", async () => {
  const router = createDocumentGovernanceRouter({
    authenticate: createTestAuthentication(),
    permissionDb: createPermissionDb({ authorised: false }),
    createWorkflow: async () => {
      assert.fail("Workflow creation must not run without create permission.");
    },
  });

  const instance = await startHttpServer(router);

  try {
    const response = await fetch(instance.baseUrl, {
      method: "POST",
      headers: createContextHeaders(),
      body: createRequestForm(),
    });

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      error: "Document governance permission denied.",
    });
  } finally {
    await stopHttpServer(instance.server);
  }
});