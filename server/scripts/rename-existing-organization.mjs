import dotenv from "dotenv";
dotenv.config({ path: ".env", quiet: true });

const { prisma } = await import("../src/lib/prisma.js");

const organizationId = "cmtbmnka50000a0uh9kip5ksj";
const expectedName = "DiraFlow MediaAI";
const newName = "Lewisham Multi Solutions Limited";
const expectedOwnerId = "cmvf7jtdh0000g8uhx34jup02";

try {
  const result = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        businessOwnerUserId: true,
      },
    });

    if (!org) throw new Error("STOP: Organisation not found.");
    if (org.name !== expectedName) {
      throw new Error(`STOP: Unexpected current name: ${org.name}`);
    }
    if (org.businessOwnerUserId !== expectedOwnerId) {
      throw new Error("STOP: Registered owner does not match.");
    }

    const updated = await tx.organization.updateMany({
      where: {
        id: organizationId,
        name: expectedName,
        businessOwnerUserId: expectedOwnerId,
      },
      data: { name: newName },
    });

    if (updated.count !== 1) {
      throw new Error("STOP: Expected exactly one organisation update.");
    }

    return tx.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        businessOwnerUserId: true,
      },
    });
  });

  console.log("Organisation renamed successfully:");
  console.log(JSON.stringify(result, null, 2));
} finally {
  await prisma.$disconnect();
}
