import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { prisma } from "../lib/prisma.js";

const PROVIDER_HOSTS = Object.freeze({
  GMAIL: "smtp.gmail.com",
  OUTLOOK: "smtp.office365.com",
  HOTMAIL: "smtp.office365.com",
  MSN: "smtp.office365.com",
  YAHOO: "smtp.mail.yahoo.com",
  ZOHO: "smtp.zoho.com",
});

function encryptionKey() {
  const encoded = process.env.SIGNING_CREDENTIALS_ENCRYPTION_KEY;
  if (!encoded) throw new Error("Signing credential encryption is not configured.");

  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) {
    throw new Error("Signing credential encryption key must contain 32 bytes.");
  }
  return key;
}

export function encryptEmailCredentials(credentials) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(credentials), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64"),
    tag.toString("base64"),
    encrypted.toString("base64"),
  ].join(".");
}

export function decryptEmailCredentials(value) {
  if (typeof value !== "string") {
    throw new Error("Stored email credentials are unavailable.");
  }

  const [version, ivValue, tagValue, encryptedValue, extra] = value.split(".");
  if (version !== "v1" || !ivValue || !tagValue || !encryptedValue || extra) {
    throw new Error("Stored email credentials have an unsupported format.");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(ivValue, "base64")
  );
  decipher.setAuthTag(Buffer.from(tagValue, "base64"));

  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encryptedValue, "base64")),
    decipher.final(),
  ]);

  return JSON.parse(plaintext.toString("utf8"));
}

function normaliseEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function safeAccount(account) {
  if (!account) return null;
  return {
    id: account.id,
    provider: account.provider,
    authMethod: account.authMethod,
    status: account.status,
    senderName: account.senderName,
    senderEmail: account.senderEmail,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    useTls: account.useTls,
    username: account.username,
    isDefault: account.isDefault,
    lastTestedAt: account.lastTestedAt,
    lastError: account.lastError,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

export function createSmtpTransport(account, credentials) {
  if (!account.smtpHost || !account.smtpPort) {
    throw new Error("SMTP host and port are required.");
  }
  if (!credentials?.username || !credentials?.password) {
    throw new Error("SMTP username and password are required.");
  }

  return nodemailer.createTransport({
    host: account.smtpHost,
    port: account.smtpPort,
    secure: account.smtpPort === 465,
    requireTLS: account.useTls && account.smtpPort !== 465,
    auth: {
      user: credentials.username,
      pass: credentials.password,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
    tls: account.useTls ? { minVersion: "TLSv1.2" } : undefined,
  });
}

export async function configureOrganizationEmailAccount({
  organizationId,
  createdById,
  provider,
  authMethod,
  senderName,
  senderEmail,
  smtpHost,
  smtpPort = 587,
  useTls = true,
  username,
  password,
  isDefault = false,
  prismaClient = prisma,
  transportFactory = createSmtpTransport,
}) {
  if (!organizationId || !createdById) {
    throw new Error("Organisation and account creator are required.");
  }

  const supportedProviders = [
    "GMAIL", "OUTLOOK", "HOTMAIL", "MSN", "YAHOO", "ZOHO", "CUSTOM_SMTP",
  ];
  if (!supportedProviders.includes(provider)) {
    throw new Error("Unsupported email provider.");
  }

  if (!["APP_PASSWORD", "SMTP_CREDENTIALS"].includes(authMethod)) {
    throw new Error("This SMTP service currently supports app passwords and SMTP credentials only. OAuth2 is not enabled.");
  }

  const email = normaliseEmail(senderEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("A valid sender email address is required.");
  }

  const cleanSenderName = String(senderName || "").trim();
  if (!cleanSenderName || cleanSenderName.length > 120) {
    throw new Error("A sender name between 1 and 120 characters is required.");
  }

  const smtpUsername = String(username || email).trim();
  const smtpPassword = String(password || "");
  if (!smtpUsername || !smtpPassword || smtpPassword.length > 4096) {
    throw new Error("Valid SMTP credentials are required.");
  }

  const host = String(smtpHost || PROVIDER_HOSTS[provider] || "").trim().toLowerCase();
  const port = Number(smtpPort);
  if (!host || host.length > 253 || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("A valid SMTP host and port are required.");
  }
  if (useTls !== true || typeof isDefault !== "boolean") {
    throw new Error("TLS and default-account settings must be boolean values.");
  }
  if (provider === "CUSTOM_SMTP") {
    throw new Error("Custom SMTP is temporarily disabled pending network address validation.");
  }

  const encryptedCredentials = encryptEmailCredentials({
    username: smtpUsername,
    password: smtpPassword,
  });

  const accountData = {
    createdById,
    provider,
    authMethod,
    status: "PENDING_VERIFICATION",
    senderName: cleanSenderName,
    senderEmail: email,
    smtpHost: host,
    smtpPort: port,
    useTls,
    username: smtpUsername,
    encryptedCredentials,
    isDefault,
    lastTestedAt: null,
    lastError: null,
  };

  return prismaClient.$transaction(async (tx) => {
    if (isDefault) {
      await tx.organizationEmailAccount.updateMany({
        where: { organizationId },
        data: { isDefault: false },
      });
    }

    const account = await tx.organizationEmailAccount.upsert({
      where: {
        organizationId_senderEmail: {
          organizationId,
          senderEmail: email,
        },
      },
      create: {
        organizationId,
        ...accountData,
      },
      update: accountData,
    });

    return safeAccount(account);
  });
}

export async function verifyOrganizationEmailAccount({
  organizationId,
  accountId,
  prismaClient = prisma,
  transportFactory = createSmtpTransport,
}) {
  const account = await prismaClient.organizationEmailAccount.findFirst({
    where: { id: accountId, organizationId },
  });

  if (!account) {
    const error = new Error("Email account not found.");
    error.statusCode = 404;
    throw error;
  }

  let transport;
  try {
    const credentials = decryptEmailCredentials(account.encryptedCredentials);
    transport = transportFactory(account, credentials);
    await transport.verify();

    const updated = await prismaClient.organizationEmailAccount.update({
      where: { id: account.id },
      data: {
        status: "ACTIVE",
        lastTestedAt: new Date(),
        lastError: null,
      },
    });

    return safeAccount(updated);
  } catch (error) {
    console.error("[Organisation email] SMTP verification diagnostic:", {
      provider: account.provider,
      smtpHost: account.smtpHost,
      smtpPort: account.smtpPort,
      errorName: error?.name,
      errorCode: error?.code,
      errorCommand: error?.command,
      responseCode: error?.responseCode,
      hostname: error?.hostname,
      syscall: error?.syscall,
      address: error?.address,
      port: error?.port,
    });
    await prismaClient.organizationEmailAccount.update({
      where: { id: account.id },
      data: {
        status: "PENDING_VERIFICATION",
        lastTestedAt: new Date(),
        lastError: "SMTP verification failed. Check provider settings and credentials.",
      },
    }).catch(() => {});

    const failure = new Error("SMTP verification failed. Check the provider settings and credentials.");
    failure.statusCode = 400;
    throw failure;
  } finally {
    if (transport) {
      transport.close();
    }
  }
}

export async function listOrganizationEmailAccounts({
  organizationId,
  prismaClient = prisma,
  transportFactory = createSmtpTransport,
}) {
  const accounts = await prismaClient.organizationEmailAccount.findMany({
    where: { organizationId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
  });

  return accounts.map(safeAccount);
}

export async function sendOrganizationEmail({
  organizationId,
  to,
  subject,
  text,
  html,
  attachments = [],
  prismaClient = prisma,
  transportFactory = createSmtpTransport,
}) {
  if (!organizationId) {
    throw new Error("Organisation is required for email delivery.");
  }

  const recipient = String(to || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new Error("A valid email recipient is required.");
  }

  const cleanSubject = String(subject || "").trim();
  if (!cleanSubject || cleanSubject.length > 250) {
    throw new Error("A valid email subject is required.");
  }

  if ((!text || !String(text).trim()) && (!html || !String(html).trim())) {
    throw new Error("Email content is required.");
  }

  if (!Array.isArray(attachments) || attachments.length > 5) {
    throw new Error("Email attachments must be an array containing no more than five files.");
  }

  const validatedAttachments = attachments.map((attachment) => {
    if (
      !attachment ||
      typeof attachment !== "object" ||
      typeof attachment.filename !== "string" ||
      !/^[a-z0-9][a-z0-9._-]{0,119}\.pdf$/i.test(attachment.filename) ||
      !Buffer.isBuffer(attachment.content) ||
      attachment.content.length < 5 ||
      attachment.content.length > 30 * 1024 * 1024 ||
      attachment.content.subarray(0, 5).toString("ascii") !== "%PDF-" ||
      attachment.contentType !== "application/pdf"
    ) {
      throw new Error("Each email attachment must be a valid PDF with a safe filename and size no greater than 30 MB.");
    }

    return {
      filename: attachment.filename,
      content: attachment.content,
      contentType: "application/pdf",
    };
  });

  const account = await prismaClient.organizationEmailAccount.findFirst({
    where: {
      organizationId,
      status: "ACTIVE",
      isDefault: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  if (!account) {
    const error = new Error("No verified default organisation email account is configured.");
    error.statusCode = 409;
    throw error;
  }

  let transport;

  try {
    const credentials = decryptEmailCredentials(account.encryptedCredentials);
    transport = transportFactory(account, credentials);

    const result = await transport.sendMail({
      from: {
        name: account.senderName,
        address: account.senderEmail,
      },
      to: recipient,
      subject: cleanSubject,
      ...(text ? { text: String(text) } : {}),
      ...(html ? { html: String(html) } : {}),
      ...(validatedAttachments.length
        ? { attachments: validatedAttachments }
        : {}),
    });

    const accepted = (result.accepted || []).some(
      (value) => String(value).toLowerCase() === recipient
    );

    if (!accepted) {
      throw new Error("The mail server did not accept the recipient.");
    }

    return {
      messageId: result.messageId || null,
      accepted: true,
      senderEmail: account.senderEmail,
    };
  } finally {
    if (transport) transport.close();
  }
}



