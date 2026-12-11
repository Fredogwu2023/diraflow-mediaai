import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not configured");
}

const adapter = new PrismaPg({
  connectionString,
});

const prisma = new PrismaClient({
  adapter,
});

const roles = [
  {
    name: "Organization Admin",
    description: "Full administrative access to the organization.",
  },
{
  name: "platform_admin",
  description: "LMS platform administrator with platform-wide management authority.",
},  
{
    name: "Content Creator",
    description: "Creates and manages content drafts.",
  },
  {
    name: "Reviewer",
    description: "Reviews content before approval.",
  },
  {
    name: "Approver",
    description: "Approves content for publishing.",
  },
  {
    name: "Social Media Manager",
    description: "Publishes approved content to social channels.",
  },
  {
    name: "Organization Manager",
    description: "Manages delegated Actor and production workflows, with explicitly scoped contract-signing authority.",
  },
];

const permissions = [
  {
    name: "organization.read",
    description: "View organization information.",
    resource: "organization",
    action: "read",
  },
{
  name: "platform:manage",
  description: "Manage platform organisations, workspaces and administration.",
  resource: "platform",
  action: "manage",
},  
{
    name: "organization.update",
    description: "Update organization information.",
    resource: "organization",
    action: "update",
  },
  {
    name: "organization.users.manage",
    description: "Invite, remove, and manage organization users.",
    resource: "organization.users",
    action: "manage",
  },
  {
    name: "organization.roles.manage",
    description: "Manage organization roles and role assignments.",
    resource: "organization.roles",
    action: "manage",
  },
  {
    name: "workspace.read",
    description: "View workspace information.",
    resource: "workspace",
    action: "read",
  },
  {
    name: "workspace.manage",
    description: "Manage workspace configuration and membership.",
    resource: "workspace",
    action: "manage",
  },
  {
    name: "content.create",
    description: "Create content.",
    resource: "content",
    action: "create",
  },
  {
    name: "content.read",
    description: "View content.",
    resource: "content",
    action: "read",
  },
  {
    name: "content.review",
    description: "Review content.",
    resource: "content",
    action: "review",
  },
  {
    name: "content.approve",
    description: "Approve content for publishing.",
    resource: "content",
    action: "approve",
  },
  {
    name: "production.approve",
    description: "Approve approved content for production handoff.",
    resource: "production",
    action: "approve",
  },
  {
    name: "news.sources.manage",
    description: "Manage authorised Live News sources and ingestion.",
    resource: "news.sources",
    action: "manage",
  },
  {
    name: "content.publish",
    description: "Publish approved content.",
    resource: "content",
    action: "publish",
  },
  {
    name: "library.create",
    description: "Create and upload reusable project library items.",
    resource: "library",
    action: "create",
  },
  {
    name: "library.read",
    description: "View and retrieve project library items.",
    resource: "library",
    action: "read",
  },
  {
    name: "library.manage",
    description: "Manage project library items and versions.",
    resource: "library",
    action: "manage",
  },
  {
    name: "actors.create",
    description: "Create actor profiles and add actor media.",
    resource: "actors",
    action: "create",
  },
  {
    name: "actors.read",
    description: "View actor profiles and authorised media.",
    resource: "actors",
    action: "read",
  },
  {
    name: "actors.manage",
    description: "Manage actor consent, permissions and actor records.",
    resource: "actors",
    action: "manage",
  },
  {
    name: "actors.consent.manage",
    description: "Create and revoke Actor consent records.",
    resource: "actors.consent",
    action: "manage",
  },
  {
    name: "vault.actor.documents.read",
    description: "Read authorised Actor contracts and consent documents in the Vault.",
    resource: "vault.actor.documents",
    action: "read",
  },
  {
    name: "vault.actor.documents.share.readonly",
    description: "Send authorised Actor Vault documents as read-only copies without modifying originals.",
    resource: "vault.actor.documents",
    action: "share_readonly",
  },
  {
    name: "signing.envelopes.read",
    description: "Read organisation-scoped signing envelope and workflow status records.",
    resource: "signing.envelopes",
    action: "read",
  },
  {
    name: "signing.envelopes.create",
    description: "Create organisation-scoped signing envelopes.",
    resource: "signing.envelopes",
    action: "create",
  },
  {
    name: "signing.email.manage",
    description: "Configure and verify organisation signing email accounts.",
    resource: "signing.email",
    action: "manage",
  },
  {
    name: "signing.documents.distribute",
    description: "Distribute completed signed agreements to recorded signatories.",
    resource: "signing.documents",
    action: "distribute",
  },
  {
    name: "documents.governance.read",
    description: "Read organisation-scoped document governance workflows and audit history.",
    resource: "documents.governance",
    action: "read",
  },
  {
    name: "documents.governance.create",
    description: "Create document governance workflows and submit documents for approval.",
    resource: "documents.governance",
    action: "create",
  },
  {
    name: "documents.governance.approve",
    description: "Approve and sign, or reject, assigned document governance stages.",
    resource: "documents.governance",
    action: "approve",
  },
  {
    name: "documents.governance.manage",
    description: "Configure organisation document governance profiles and approval stages.",
    resource: "documents.governance",
    action: "manage",
  },
  {
    name: "actors.contracts.sign",
    description: "Sign Actor contracts only where authority has been explicitly delegated.",
    resource: "actors",
    action: "contracts.sign",
  },
  {
    name: "commercial.read",
    description: "View commercial advertising campaigns and their review status.",
    resource: "commercial",
    action: "read",
  },
  {
    name: "commercial.create",
    description: "Submit commercial advertising campaigns for review.",
    resource: "commercial",
    action: "create",
  },
  {
    name: "commercial.review",
    description: "Review commercial advertising policy compliance.",
    resource: "commercial",
    action: "review",
  },
  {
    name: "commercial.approve",
    description: "Approve or reject policy-cleared commercial campaigns.",
    resource: "commercial",
    action: "approve",
  },];

const rolePermissions: Record<string, string[]> = {
  "Organization Admin": [
    "commercial.read",
    "commercial.create",
    "commercial.review",
    "commercial.approve",
    "organization.read",
    "organization.update",
    "organization.users.manage",
    "organization.roles.manage",
    "workspace.read",
    "workspace.manage",
    "content.create",
    "content.read",
    "content.review",
    "content.approve",
    "content.publish",
    "news.sources.manage",
    "library.create",
    "library.read",
    "library.manage",
    "signing.email.manage",
    "signing.envelopes.read",
    "actors.create",
    "actors.read",
    "actors.manage",
    "actors.consent.manage",
    "actors.contracts.sign",
    "signing.envelopes.create",
    "signing.documents.distribute",
    "documents.governance.read",
    "documents.governance.create",
    "documents.governance.approve",
    "documents.governance.manage",
    "vault.actor.documents.read",
    "vault.actor.documents.share.readonly",
    "production.approve",
      ],
  platform_admin: ["platform:manage"],

  "Content Creator": [
    "commercial.read",
    "commercial.create",
    "content.create",
    "content.read",
    "news.sources.manage",
    "library.create",
    "library.read",
    "actors.create",
    "actors.read",
    "documents.governance.read",
    "documents.governance.create",
  ],

  Reviewer: [
    "commercial.read",
    "commercial.review",
    "content.read",
    "content.review",
    "news.sources.manage",
    "library.read",
    "actors.read",
    "documents.governance.read",
    "documents.governance.approve",
  ],

  Approver: [
    "commercial.read",
    "commercial.approve",
    "content.read",
    "content.approve",
    "news.sources.manage",
    "library.read",
    "actors.read",
    "production.approve",
    "documents.governance.read",
    "documents.governance.approve",
  ],

  "Social Media Manager": [
    "commercial.read",
    "actors.read",
    "actors.manage",
    "content.read",
    "content.publish",
    "library.read",
    "vault.actor.documents.read",
    "vault.actor.documents.share.readonly",
    "production.approve",
    "documents.governance.read",
  ],

  "Organization Manager": [
    "actors.read",
    "actors.manage",
    "actors.consent.manage",
    "actors.contracts.sign",
    "library.read",
    "vault.actor.documents.read",
    "vault.actor.documents.share.readonly",
    "production.approve",
    "documents.governance.read",
    "documents.governance.approve",
  ],
};

async function main() {
  console.log("Starting DiraFlow RBAC seed...");

  // Create/update permissions
  for (const permission of permissions) {
    await prisma.permission.upsert({
      where: {
        name: permission.name,
      },
      update: {
        description: permission.description,
        resource: permission.resource,
        action: permission.action,
      },
      create: permission,
    });
  }

  console.log(`Ã¢Å“â€œ ${permissions.length} permissions ready`);

  // Create/update roles
  for (const role of roles) {
    await prisma.role.upsert({
      where: {
        name: role.name,
      },
      update: {
        description: role.description,
      },
      create: role,
    });
  }

  console.log(`Ã¢Å“â€œ ${roles.length} roles ready`);

  // Connect roles to permissions
  for (const [roleName, permissionNames] of Object.entries(rolePermissions)) {
    const role = await prisma.role.findUnique({
      where: {
        name: roleName,
      },
    });

    if (!role) {
      throw new Error(`Role not found: ${roleName}`);
    }

    for (const permissionName of permissionNames) {
      const permission = await prisma.permission.findUnique({
        where: {
          name: permissionName,
        },
      });

      if (!permission) {
        throw new Error(`Permission not found: ${permissionName}`);
      }

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId: permission.id,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          permissionId: permission.id,
        },
      });
    }
  }

  console.log("Ã¢Å“â€œ Role-permission mappings ready");
  console.log("DiraFlow RBAC seed completed successfully.");
}

main()
  .catch((error) => {
    console.error("RBAC seed failed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });





