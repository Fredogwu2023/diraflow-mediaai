import { config } from "dotenv";

config({ path: new URL("./.env", import.meta.url) });

const { prisma } = await import("./src/lib/prisma.js");

try {
  const ids = [
    "cmws9vix70001qkuhs5qgxmjk",
    "cmws7a5o80002qkuho0oqj5dj",
    "cmws73fu80001qkuhfdpnmd8p",
  ];

  const rows = await prisma.mediaAsset.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      originalFilename: true,
      status: true,
      mimeType: true,
      isAdvertisement: true,
      content: {
        select: {
          id: true,
          title: true,
          status: true,
          organizationId: true,
          workspaceId: true,
        },
      },
    },
  });

  console.log(JSON.stringify(rows, null, 2));
} finally {
  await prisma.$disconnect();
}
