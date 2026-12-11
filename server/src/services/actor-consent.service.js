import { prisma } from "../lib/prisma.js";

function consentError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export async function createActorConsent({
  organizationId,
  workspaceId,
  userId,
  actorId,
  actorAssetId,
  evidenceMediaAssetId,
  signerName,
  signerIdentityRef,
  signatureVerified,
  permitsImageUse,
  permitsRecordedVoice,
  permitsAiVoiceCloning,
  permitsCommercialUse,
  termsVersion,
  permittedUseDescription,
  compensationTerms,
  territory,
  allowedPlatforms,
  signedAt,
  expiresAt,
  prismaClient = prisma,
}) {
  if (!termsVersion?.trim() || !signedAt) {
    throw consentError("Agreement version and signing timestamp are required.");
  }
  if (signatureVerified !== true) {
    throw consentError("An uploaded agreement is not proof of signature. signatureVerified must be true after identity/signature verification.");
  }
  if (!String(signerName || "").trim() || !String(signerIdentityRef || "").trim()) {
    throw consentError("Signer name and separate signer identity reference are required.");
  }
  const signed = new Date(signedAt);
  const expiry = expiresAt ? new Date(expiresAt) : null;
  if (Number.isNaN(signed.valueOf()) || (expiry && Number.isNaN(expiry.valueOf()))) {
    throw consentError("Signing and expiry timestamps must be valid.");
  }
  if (expiry && expiry <= signed) throw consentError("Consent expiry must be after signing.");

  const consent = await prismaClient.$transaction(async (tx) => {
    const actor = await tx.actor.findFirst({
      where: { id: actorId, organizationId, workspaceId, isActive: true },
      select: { id: true },
    });
    if (!actor) throw consentError("Active actor was not found in this workspace.", 404);

    if (actorAssetId) {
      const actorAsset = await tx.actorAsset.findFirst({
        where: { id: actorAssetId, actorId: actor.id, actor: { organizationId, workspaceId } },
        select: { id: true },
      });
      if (!actorAsset) throw consentError("Actor asset was not found in this workspace.", 404);
    }
    const evidence = await tx.mediaAsset.findFirst({
      where: { id: evidenceMediaAssetId, organizationId, workspaceId, status: "AVAILABLE" },
      select: { id: true },
    });
    if (!evidence) throw consentError("Signed agreement evidence asset was not found or is unavailable.", 404);

    const created = await tx.actorConsent.create({
      data: {
        actorId: actor.id,
        actorAssetId: actorAssetId || null,
        evidenceMediaAssetId: evidence.id,
        grantedById: userId,
        signerName: signerName.trim(),
        signerIdentityRef: signerIdentityRef.trim(),
        signatureVerified: true,
        signatureVerifiedAt: signed,
        status: "ACTIVE",
        permitsImageUse: permitsImageUse === true,
        permitsRecordedVoice: permitsRecordedVoice === true,
        permitsAiVoiceCloning: permitsAiVoiceCloning === true,
        permitsCommercialUse: permitsCommercialUse === true,
        termsVersion: termsVersion.trim(),
        permittedUseDescription: permittedUseDescription?.trim() || null,
        compensationTerms: compensationTerms?.trim() || null,
        territory: territory?.trim() || null,
        allowedPlatforms: allowedPlatforms?.trim() || null,
        signedAt: signed,
        expiresAt: expiry,
      },
    });
    await tx.actorConsentAudit.create({
      data: {
        organizationId,
        workspaceId,
        consentId: created.id,
        actorId: actor.id,
        userId,
        action: "CREATED",
        toStatus: "ACTIVE",
        metadata: {
          actorAssetId: actorAssetId || null,
          evidenceMediaAssetId: evidence.id,
          termsVersion: termsVersion.trim(),
        },
      },
    });
    return created;
  });
  return consent;
}

export async function revokeActorConsent({ organizationId, workspaceId, userId, consentId, prismaClient = prisma }) {
  return prismaClient.$transaction(async (tx) => {
    const consent = await tx.actorConsent.findFirst({
      where: { id: consentId, actor: { organizationId, workspaceId } },
    });
    if (!consent) throw consentError("Actor consent was not found.", 404);
    if (consent.status === "REVOKED") return consent;
    const updated = await tx.actorConsent.update({
      where: { id: consent.id },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    await tx.actorConsentAudit.create({
      data: {
        organizationId,
        workspaceId,
        consentId: consent.id,
        actorId: consent.actorId,
        userId,
        action: "REVOKED",
        fromStatus: consent.status,
        toStatus: "REVOKED",
      },
    });
    return updated;
  });
}

export async function assertActorAssetsConsent({
  organizationId,
  workspaceId,
  mediaAssetIds,
  aiVoiceCloning = false,
  commercialUse = false,
  requiredActorAssetIds = [],
  prismaClient = prisma,
}) {
  const ids = [...new Set((mediaAssetIds || []).filter((id) => typeof id === "string" && id.trim()))];
  if (!ids.length) return;
  if (!prismaClient?.actorAsset) return;
  const requiredIds = [...new Set((requiredActorAssetIds || []).filter((id) => typeof id === "string" && id.trim()))];
  if (requiredIds.length) {
    const registeredIds = await prismaClient.actorAsset.findMany({
      where: { id: { in: requiredIds }, actor: { organizationId, workspaceId, isActive: true } },
      select: { id: true, mediaAssetId: true },
    });
    if (registeredIds.length !== requiredIds.length) {
      throw consentError("Production is blocked because an actor asset identity or ActorAsset association could not be established.", 409);
    }
  }
  const now = new Date();
  const actorAssets = await prismaClient.actorAsset.findMany({
    where: {
      mediaAssetId: { in: ids },
      actor: { organizationId, workspaceId, isActive: true },
    },
    include: {
      mediaAsset: { select: { id: true, mimeType: true } },
      consents: true,
    },
  });
  for (const actorAsset of actorAssets) {
    const mime = actorAsset.mediaAsset.mimeType.toLowerCase();
    const validConsents = actorAsset.consents.filter((consent) =>
      consent.status === "ACTIVE" &&
      consent.signatureVerified === true &&
      consent.signerName &&
      consent.signerIdentityRef &&
      consent.revokedAt == null &&
      consent.signedAt <= now &&
      (consent.expiresAt == null || consent.expiresAt > now) &&
      (consent.actorAssetId == null || consent.actorAssetId === actorAsset.id)
    );
    const permitted = validConsents.some((consent) => {
      if (commercialUse && !consent.permitsCommercialUse) return false;
      if (mime.startsWith("image/")) return consent.permitsImageUse;
      if (mime.startsWith("audio/")) {
        return aiVoiceCloning
          ? consent.permitsAiVoiceCloning
          : consent.permitsRecordedVoice;
      }
      if (mime.startsWith("video/")) return consent.permitsRecordedVoice || consent.permitsImageUse;
      return false;
    });
    if (!permitted) {
      throw consentError(
        `Production is blocked: actor consent is missing, expired, revoked, or outside scope for actor asset ${actorAsset.id}.`,
        409
      );
    }
  }
}

export async function listActorConsents({ organizationId, workspaceId, actorId }) {
  return prisma.actorConsent.findMany({
    where: {
      actor: { organizationId, workspaceId },
      ...(actorId ? { actorId } : {}),
    },
    include: {
      actor: { select: { id: true, displayName: true } },
      actorAsset: { include: { mediaAsset: { select: { id: true, originalFilename: true, mimeType: true } } } },
      evidenceMediaAsset: { select: { id: true, originalFilename: true, mimeType: true, status: true } },
      auditEvents: { orderBy: { createdAt: "desc" } },
    },
    orderBy: { createdAt: "desc" },
  });
}
