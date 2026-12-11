export class DocumentGovernanceApproverResolutionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DocumentGovernanceApproverResolutionError";
    this.code = code;
  }
}

function requireId(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new DocumentGovernanceApproverResolutionError(
      "INVALID_INPUT",
      `${field} is required.`
    );
  }
}

export async function resolveDocumentGovernanceStageApprover({
  organizationId,
  workspaceId = null,
  stage,
  prismaClient,
}) {
  requireId(organizationId, "organizationId");

  if (!prismaClient) {
    throw new DocumentGovernanceApproverResolutionError(
      "INVALID_INPUT",
      "prismaClient is required."
    );
  }

  if (!stage || typeof stage !== "object") {
    throw new DocumentGovernanceApproverResolutionError(
      "INVALID_STAGE",
      "A template stage is required."
    );
  }

  requireId(stage.approverRoleId, "stage.approverRoleId");

  if (!["ORGANIZATION", "WORKSPACE"].includes(stage.approverScope)) {
    throw new DocumentGovernanceApproverResolutionError(
      "INVALID_SCOPE",
      "The template stage has an unsupported approver scope."
    );
  }

  const organization = await prismaClient.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, isActive: true },
  });

  if (!organization || !organization.isActive) {
    throw new DocumentGovernanceApproverResolutionError(
      "ORGANIZATION_UNAVAILABLE",
      "The organisation does not exist or is inactive."
    );
  }

  let assignmentWorkspaceId = null;

  if (stage.approverScope === "WORKSPACE") {
    requireId(workspaceId, "workspaceId");

    const workspace = await prismaClient.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        organizationId: true,
        isActive: true,
      },
    });

    if (
      !workspace ||
      !workspace.isActive ||
      workspace.organizationId !== organizationId
    ) {
      throw new DocumentGovernanceApproverResolutionError(
        "WORKSPACE_UNAVAILABLE",
        "The workspace does not exist, is inactive, or belongs to another organisation."
      );
    }

    assignmentWorkspaceId = workspace.id;
  }

  const userRoleWhere = {
    organizationId,
    workspaceId: assignmentWorkspaceId,
    roleId: stage.approverRoleId,
    user: {
      is: {
        isActive: true,
        organizationMemberships: {
          some: { organizationId },
        },
        ...(assignmentWorkspaceId
          ? {
              workspaceMemberships: {
                some: { workspaceId: assignmentWorkspaceId },
              },
            }
          : {}),
      },
    },
  };

  const assignments = await prismaClient.userRole.findMany({
    where: userRoleWhere,
    select: {
      id: true,
      userId: true,
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  });

  if (!Array.isArray(assignments) || assignments.length === 0) {
    throw new DocumentGovernanceApproverResolutionError(
      "APPROVER_NOT_FOUND",
      "No eligible active user has the required role and scope."
    );
  }

  if (assignments.length !== 1) {
    throw new DocumentGovernanceApproverResolutionError(
      "APPROVER_AMBIGUOUS",
      "More than one eligible role assignment exists. Resolve the assignment before creating this workflow."
    );
  }

  const assignment = assignments[0];

  if (!assignment.user || assignment.user.id !== assignment.userId) {
    throw new DocumentGovernanceApproverResolutionError(
      "APPROVER_INVALID",
      "The matching role assignment has no valid user."
    );
  }

  return {
    userId: assignment.userId,
    roleAssignmentId: assignment.id,
    scope: stage.approverScope,
    user: assignment.user,
  };
}