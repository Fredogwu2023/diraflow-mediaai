import test from "node:test";
import assert from "node:assert/strict";
import {
  listActors,
  createActor,
  updateActor,
} from "./actor.service.js";

test("listActors scopes results to the organization and workspace", async () => {
  let received;
  const prismaClient = {
    actor: {
      findMany: async (args) => {
        received = args;
        return [];
      },
    },
  };

  await listActors({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient,
  });

  assert.deepEqual(received.where, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
    isActive: true,
  });
});

test("createActor trims and stores the actor name in the supplied workspace", async () => {
  let received;
  const prismaClient = {
    actor: {
      create: async (args) => {
        received = args;
        return args.data;
      },
    },
  };

  await createActor({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    displayName: "  Test Actor  ",
    description: "  Presenter  ",
    prismaClient,
  });

  assert.equal(received.data.organizationId, "org-1");
  assert.equal(received.data.workspaceId, "workspace-1");
  assert.equal(received.data.createdById, "user-1");
  assert.equal(received.data.displayName, "Test Actor");
  assert.equal(received.data.description, "Presenter");
});

test("createActor rejects an empty display name", async () => {
  await assert.rejects(
    createActor({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      displayName: "   ",
      prismaClient: { actor: {} },
    }),
    { message: "Actor display name is required." },
  );
});

test("updateActor scopes its update to the supplied organization and workspace", async () => {
  let updateArgs;
  const expectedActor = { id: "actor-1", displayName: "Updated Actor" };

  const prismaClient = {
    actor: {
      updateMany: async (args) => {
        updateArgs = args;
        return { count: 1 };
      },
      findFirst: async () => expectedActor,
    },
  };

  const result = await updateActor({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    displayName: "Updated Actor",
    prismaClient,
  });

  assert.deepEqual(updateArgs.where, {
    id: "actor-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
  });
  assert.deepEqual(result, expectedActor);
});

test("updateActor returns 404 when the actor is outside the workspace", async () => {
  const prismaClient = {
    actor: {
      updateMany: async () => ({ count: 0 }),
      findFirst: async () => null,
    },
  };

  await assert.rejects(
    updateActor({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      actorId: "actor-outside-workspace",
      isActive: false,
      prismaClient,
    }),
    {
      message: "Actor was not found in this workspace.",
      statusCode: 404,
    },
  );
});

test("updateActor assigns only an active Manager belonging to the same organisation and workspace", async () => {
  let managerQuery;
  let updateArgs;

  const prismaClient = {
    user: {
      findFirst: async (args) => {
        managerQuery = args;
        return { id: "manager-1" };
      },
    },
    actor: {
      updateMany: async (args) => {
        updateArgs = args;
        return { count: 1 };
      },
      findFirst: async () => ({
        id: "actor-1",
        responsibleManagerId: "manager-1",
      }),
    },
  };

  await updateActor({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    responsibleManagerId: "manager-1",
    prismaClient,
  });

  assert.equal(managerQuery.where.id, "manager-1");
  assert.equal(managerQuery.where.isActive, true);
  assert.deepEqual(
    managerQuery.where.organizationMemberships,
    { some: { organizationId: "org-1" } }
  );
  assert.deepEqual(managerQuery.where.userRoles.some, {
    organizationId: "org-1",
    role: { name: "Organization Manager" },
    OR: [
      { workspaceId: null },
      { workspaceId: "workspace-1" },
    ],
  });
  assert.equal(updateArgs.data.responsibleManagerId, "manager-1");
});

test("updateActor rejects a user who is not an eligible organisation Manager", async () => {
  let actorUpdated = false;

  const prismaClient = {
    user: {
      findFirst: async () => null,
    },
    actor: {
      updateMany: async () => {
        actorUpdated = true;
        return { count: 1 };
      },
    },
  };

  await assert.rejects(
    updateActor({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      actorId: "actor-1",
      responsibleManagerId: "user-from-another-org",
      prismaClient,
    }),
    {
      message: "The selected user is not an active Organization Manager in this organisation and workspace.",
      statusCode: 403,
    }
  );

  assert.equal(actorUpdated, false);
});

test("updateActor can clear an assigned Manager without a user lookup", async () => {
  let updateArgs;

  const prismaClient = {
    actor: {
      updateMany: async (args) => {
        updateArgs = args;
        return { count: 1 };
      },
      findFirst: async () => ({
        id: "actor-1",
        responsibleManagerId: null,
      }),
    },
  };

  await updateActor({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    responsibleManagerId: null,
    prismaClient,
  });

  assert.equal(updateArgs.data.responsibleManagerId, null);
});