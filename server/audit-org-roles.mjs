
import "dotenv/config";
import { prisma } from "./src/lib/prisma.js";

try {
  const rows = await prisma.userRole.findMany({
    select: {
      id: true,
      userId: true,
      roleId: true,
      workspaceId: true,
      createdAt: true,
      role: {
        select: { name: true }
      },
      workspace: {
        select: {
          id: true,
          name: true,
          organizationId: true,
          isActive: true,
          organization: {
            select: {
              id: true,
              name: true,
              isActive: true
            }
          }
        }
      },
      user: {
        select: {
          id: true,
          email: true,
          isActive: true,
          organizationMemberships: {
            select: {
              organizationId: true,
              organization: {
                select: {
                  name: true,
                  isActive: true
                }
              }
            }
          },
          workspaceMemberships: {
            select: {
              workspaceId: true,
              workspace: {
                select: {
                  organizationId: true
                }
              }
            }
          }
        }
      }
    }
  });

  const results = rows.map((r) => {
    const orgMemberships = r.user.organizationMemberships;
    const workspaceMemberships = r.user.workspaceMemberships;

    const result = {
      assignmentId: r.id,
      userId: r.userId,
      email: r.user.email,
      userActive: r.user.isActive,
      role: r.role.name,
      workspaceId: r.workspaceId,
      scope: null,
      organizationId: null,
      organization: null,
      workspace: null,
      issues: []
    };

    if (!r.workspaceId) {
      result.scope = "ORGANIZATION";

      if (orgMemberships.length === 1) {
        result.organizationId = orgMemberships[0].organizationId;
        result.organization = orgMemberships[0].organization.name;

        if (!orgMemberships[0].organization.isActive) {
          result.issues.push("Organisation is inactive");
        }
      } else {
        result.issues.push(
          `Expected exactly one organisation membership; found ${orgMemberships.length}`
        );
      }
    } else {
      result.scope = "WORKSPACE";

      if (!r.workspace) {
        result.issues.push("Workspace does not exist");
      } else {
        result.organizationId = r.workspace.organizationId;
        result.organization = r.workspace.organization.name;
        result.workspace = r.workspace.name;

        if (!r.workspace.isActive) {
          result.issues.push("Workspace is inactive");
        }

        if (!r.workspace.organization.isActive) {
          result.issues.push("Organisation is inactive");
        }

        const hasWorkspaceMembership = workspaceMemberships.some(
          (m) => m.workspaceId === r.workspaceId
        );

        const hasOrganizationMembership = orgMemberships.some(
          (m) => m.organizationId === r.workspace.organizationId
        );

        if (!hasWorkspaceMembership) {
          result.issues.push("Missing matching workspace membership");
        }

        if (!hasOrganizationMembership) {
          result.issues.push("Missing matching organisation membership");
        }
      }
    }

    if (!r.user.isActive) {
      result.issues.push("User is inactive");
    }

    return result;
  });

  const issues = results.filter((r) => r.issues.length > 0);

  console.log("\nROLE ASSIGNMENT AUDIT");
  console.log(JSON.stringify(results, null, 2));

  console.log("\nAUDIT SUMMARY");
  console.log(JSON.stringify({
    totalAssignments: results.length,
    organizationAssignments: results.filter(
      (r) => r.scope === "ORGANIZATION"
    ).length,
    workspaceAssignments: results.filter(
      (r) => r.scope === "WORKSPACE"
    ).length,
    assignmentsWithIssues: issues.length,
    readyForMigration: issues.length === 0
  }, null, 2));

} catch (error) {
  console.error("AUDIT FAILED:", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
