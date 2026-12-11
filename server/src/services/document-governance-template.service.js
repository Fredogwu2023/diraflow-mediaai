const MAX_STAGES = 20;
const MAX_NAME_LENGTH = 120;
const MAX_STAGE_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 2000;

const PROFILES = new Set(["GENERAL", "ACTOR_CONTRACT"]);
const SCOPES = new Set(["ORGANIZATION", "WORKSPACE"]);

export class DocumentGovernanceTemplateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DocumentGovernanceTemplateError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new DocumentGovernanceTemplateError(code, message);
}

function requireId(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    fail("INVALID_INPUT", `${field} is required.`);
  }
}

function validateText(value, field, maxLength, required = false) {
  if (required && (typeof value !== "string" || !value.trim())) {
    fail("INVALID_INPUT", `${field} is required.`);
  }

  if (value != null && typeof value !== "string") {
    fail("INVALID_INPUT", `${field} must be text.`);
  }

  if (typeof value === "string" && value.length > maxLength) {
    fail("INVALID_INPUT", `${field} exceeds ${maxLength} characters.`);
  }

  return typeof value === "string" ? value.trim() || null : null;
}

function validateStages(stages) {
  if (!Array.isArray(stages) || stages.length < 1 || stages.length > MAX_STAGES) {
    fail(
      "INVALID_STAGES",
      `A template must contain between 1 and ${MAX_STAGES} stages.`
    );
  }

  const normalized = stages.map((stage, index) => {
    if (!stage || typeof stage !== "object") {
      fail("INVALID_STAGES", `Stage ${index + 1} is invalid.`);
    }

    const expectedOrder = index + 1;

    if (stage.stageOrder !== expectedOrder) {
      fail(
        "INVALID_STAGE_ORDER",
        "Template stages must be supplied in contiguous order starting at 1."
      );
    }

    const name = validateText(
      stage.name,
      `Stage ${expectedOrder} name`,
      MAX_STAGE_NAME_LENGTH,
      true
    );

    requireId(stage.approverRoleId, `Stage ${expectedOrder} approverRoleId`);

    if (!SCOPES.has(stage.approverScope)) {
      fail(
        "INVALID_SCOPE",
        `Stage ${expectedOrder} has an unsupported approver scope.`
      );
    }

    return {
      stageOrder: expectedOrder,
      name,
      approverRoleId: stage.approverRoleId,
      approverScope: stage.approverScope,
    };
  });

  return normalized;
}

async function assertOrganisationCreator(tx, organizationId, createdById) {
  const [organization, creator, membership] = await Promise.all([
    tx.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, isActive: true },
    }),
    tx.user.findUnique({
      where: { id: createdById },
      select: { id: true, isActive: true },
    }),
    tx.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: createdById,
        },
      },
      select: { id: true },
    }),
  ]);

  if (!organization || !organization.isActive) {
    fail("ORGANIZATION_UNAVAILABLE", "The organisation does not exist or is inactive.");
  }

  if (!creator || !creator.isActive) {
    fail("CREATOR_UNAVAILABLE", "The template creator does not exist or is inactive.");
  }

  if (!membership) {
    fail("CREATOR_NOT_MEMBER", "The template creator is not an organisation member.");
  }
}

async function assertApproverRolesExist(tx, stages) {
  const roleIds = [...new Set(stages.map((stage) => stage.approverRoleId))];

  const roles = await tx.role.findMany({
    where: { id: { in: roleIds } },
    select: { id: true },
  });

  const found = new Set(roles.map((role) => role.id));
  const missing = roleIds.filter((id) => !found.has(id));

  if (missing.length) {
    fail(
      "APPROVER_ROLE_NOT_FOUND",
      "One or more template stages reference an unknown approver role."
    );
  }
}

async function runSerializable(prismaClient, operation) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await prismaClient.$transaction(
        (tx) => operation(tx),
        { isolationLevel: "Serializable" }
      );
    } catch (error) {
      if (error?.code === "P2034" && attempt < 3) {
        continue;
      }
      throw error;
    }
  }

  fail("TRANSACTION_RETRY_EXHAUSTED", "The template transaction could not be completed.");
}

function versionInclude() {
  return {
    stages: {
      orderBy: { stageOrder: "asc" },
      select: {
        id: true,
        stageOrder: true,
        name: true,
        approverRoleId: true,
        approverScope: true,
      },
    },
    template: {
      select: {
        id: true,
        organizationId: true,
        name: true,
        profile: true,
        isActive: true,
      },
    },
  };
}

export async function createDocumentGovernanceTemplate({
  organizationId,
  createdById,
  name,
  description = null,
  profile = "GENERAL",
  changeNote = null,
  stages,
  prismaClient,
}) {
  requireId(organizationId, "organizationId");
  requireId(createdById, "createdById");

  if (!prismaClient?.$transaction) {
    fail("INVALID_INPUT", "A Prisma client is required.");
  }

  const normalizedName = validateText(name, "name", MAX_NAME_LENGTH, true);
  const normalizedDescription = validateText(
    description,
    "description",
    MAX_DESCRIPTION_LENGTH
  );
  const normalizedChangeNote = validateText(
    changeNote,
    "changeNote",
    MAX_DESCRIPTION_LENGTH
  );

  if (!PROFILES.has(profile)) {
    fail("INVALID_PROFILE", "The template profile is unsupported.");
  }

  const normalizedStages = validateStages(stages);

  return runSerializable(prismaClient, async (tx) => {
    await assertOrganisationCreator(tx, organizationId, createdById);
    await assertApproverRolesExist(tx, normalizedStages);

    return tx.documentGovernanceTemplate.create({
      data: {
        organizationId,
        createdById,
        name: normalizedName,
        description: normalizedDescription,
        profile,
        versions: {
          create: {
            versionNumber: 1,
            changeNote: normalizedChangeNote,
            stages: {
              create: normalizedStages,
            },
          },
        },
      },
      include: {
        versions: {
          orderBy: { versionNumber: "asc" },
          include: {
            stages: {
              orderBy: { stageOrder: "asc" },
              select: {
                id: true,
                stageOrder: true,
                name: true,
                approverRoleId: true,
                approverScope: true,
              },
            },
          },
        },
      },
    });
  });
}

export async function createDocumentGovernanceTemplateVersion({
  organizationId,
  templateId,
  createdById,
  changeNote = null,
  stages,
  prismaClient,
}) {
  requireId(organizationId, "organizationId");
  requireId(templateId, "templateId");
  requireId(createdById, "createdById");

  if (!prismaClient?.$transaction) {
    fail("INVALID_INPUT", "A Prisma client is required.");
  }

  const normalizedChangeNote = validateText(
    changeNote,
    "changeNote",
    MAX_DESCRIPTION_LENGTH
  );
  const normalizedStages = validateStages(stages);

  return runSerializable(prismaClient, async (tx) => {
    await assertOrganisationCreator(tx, organizationId, createdById);
    await assertApproverRolesExist(tx, normalizedStages);

    const template = await tx.documentGovernanceTemplate.findFirst({
      where: {
        id: templateId,
        organizationId,
        isActive: true,
      },
      select: { id: true },
    });

    if (!template) {
      fail(
        "TEMPLATE_UNAVAILABLE",
        "The template does not exist, is inactive, or belongs to another organisation."
      );
    }

    const latestVersion = await tx.documentGovernanceTemplateVersion.findFirst({
      where: { templateId },
      orderBy: { versionNumber: "desc" },
      select: { versionNumber: true },
    });

    const nextVersionNumber = (latestVersion?.versionNumber ?? 0) + 1;

    return tx.documentGovernanceTemplateVersion.create({
      data: {
        templateId,
        versionNumber: nextVersionNumber,
        changeNote: normalizedChangeNote,
        stages: {
          create: normalizedStages,
        },
      },
      include: versionInclude(),
    });
  });
}