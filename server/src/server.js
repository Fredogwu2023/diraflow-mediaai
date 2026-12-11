import "dotenv/config";
import express from "express";
import cors from "cors";
import { prisma } from "./lib/prisma.js";
import authRoutes from "./routes/auth.routes.js";
import passwordResetRoutes from "./routes/password-reset.routes.js";
import contentRoutes from "./routes/content.routes.js";
import assetsRoutes from "./routes/assets.routes.js";
import libraryRoutes from "./routes/library.routes.js";
import distributionRoutes from "./routes/distribution.routes.js";
import voiceRoutes from "./routes/voice.routes.js";
import receptionistRoutes from "./routes/receptionist.routes.js";
import scriptUploadRoutes from "./routes/script-upload.routes.js";
import videoRoutes from "./routes/video.routes.js";
import liveNewsRoutes from "./routes/live-news.routes.js";
import studioRoutes from "./routes/studio.routes.js";
import actorConsentRoutes from "./routes/actor-consent.routes.js";
import actorsRoutes from "./routes/actors.routes.js";
import actorSigningDelegationRoutes from "./routes/actor-signing-delegations.routes.js";
import signingRoutes from "./routes/signing.routes.js";
import signingDistributionRoutes from "./routes/signing-distribution.routes.js";
import signingFilingRoutes from "./routes/signing-filing.routes.js";
import organizationEmailRoutes from "./routes/organization-email.routes.js";
import organizationInvitationsRoutes from "./routes/organization-invitations.routes.js";
import signingPublicRoutes from "./routes/signing-public.routes.js";
import documentGovernanceRoutes from "./routes/document-governance.routes.js";
import platformRoutes from "./routes/platform.routes.js";



const app = express();
const PORT = process.env.PORT || 5000;

// Make Prisma available to routes through Express
app.locals.prisma = prisma;

// Global middleware
app.use(cors());
app.use(express.json());

// Root endpoint
app.get("/", (req, res) => {
  res.json({
    name: "DiraFlow MediaAI API",
    version: "1.0.0",
    status: "running",
  });
});

// Health + database test
app.get("/api/health", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    res.json({
      success: true,
      message: "DiraFlow MediaAI API is running",
      database: "connected",
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Database connection error:", error);

    res.status(500).json({
      success: false,
      message: "API is running but database connection failed",
      database: "disconnected",
    });
  }
});

// Authentication routes
app.use("/api/auth", authRoutes);
app.use("/api/auth/password-reset", passwordResetRoutes);

// Content routes
app.use("/api/content", contentRoutes);
app.use("/api/assets", assetsRoutes);
app.use("/api/library", libraryRoutes);
app.use("/api/distribution", distributionRoutes);

// Voice preview routes
app.use("/api/voices", voiceRoutes);
app.use("/api/receptionist", receptionistRoutes);
app.use("/api/scripts", scriptUploadRoutes);
app.use("/api/video", videoRoutes);
app.use("/api/live-news", liveNewsRoutes);
app.use("/api/studio", studioRoutes);
app.use("/api/actor-consents", actorConsentRoutes);
app.use("/api/actors", actorsRoutes);
app.use("/api/actors/:actorId/signing-delegations", actorSigningDelegationRoutes);
app.use("/api/signing", signingRoutes);
app.use("/api/signing", signingDistributionRoutes);
app.use("/api/signing", signingFilingRoutes);
app.use("/api/signing", organizationEmailRoutes);
app.use("/api/organizations", organizationInvitationsRoutes);
app.use("/api/signing/public", signingPublicRoutes);
app.use("/api/document-governance", documentGovernanceRoutes);
app.use("/api/platform", platformRoutes);

// Start server
app.listen(PORT, () => {
  console.log(
    `DiraFlow MediaAI API running on http://localhost:${PORT}`
  );
});





