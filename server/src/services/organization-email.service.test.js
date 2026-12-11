import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.SIGNING_CREDENTIALS_ENCRYPTION_KEY =
  crypto.randomBytes(32).toString("base64");

const service = await import("./organization-email.service.js");

function account(overrides = {}) {
  return {
    id: "email-account-1",
    organizationId: "org-1",
    provider: "GMAIL",
    authMethod: "APP_PASSWORD",
    status: "PENDING_VERIFICATION",
    senderName: "DiraFlow",
    senderEmail: "demo@example.com",
    smtpHost: "smtp.gmail.com",
    smtpPort: 587,
    useTls: true,
    username: "demo@example.com",
    encryptedCredentials: service.encryptEmailCredentials({
      username: "demo@example.com",
      password: "test-app-password",
    }),
    isDefault: false,
    lastTestedAt: null,
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

test("encrypts and decrypts SMTP credentials", () => {
  const credentials = {
    username: "demo@example.com",
    password: "secret-app-password",
  };

  const encrypted = service.encryptEmailCredentials(credentials);

  assert.notEqual(encrypted, JSON.stringify(credentials));
  assert.deepEqual(
    service.decryptEmailCredentials(encrypted),
    credentials
  );
});

test("uses a different encrypted value for each encryption", () => {
  const credentials = { username: "user", password: "password" };

  assert.notEqual(
    service.encryptEmailCredentials(credentials),
    service.encryptEmailCredentials(credentials)
  );
});

test("rejects tampered encrypted credentials", () => {
  const encrypted = service.encryptEmailCredentials({
    username: "user",
    password: "password",
  });

  const parts = encrypted.split(".");
  parts[3] = Buffer.from("tampered").toString("base64");

  assert.throws(
    () => service.decryptEmailCredentials(parts.join(".")),
    /Unsupported|authenticate|unable|decrypt/i
  );
});

test("does not accept an invalid encrypted credential format", () => {
  assert.throws(
    () => service.decryptEmailCredentials("invalid"),
    /unsupported format/i
  );
});

test("configures an organisation mailbox without returning credentials", async () => {
  let saved;
  const mockDb = {
    $transaction: async (callback) => callback({
      organizationEmailAccount: {
        upsert: async ({ create }) => {
          saved = create;
          return account(create);
        },
        updateMany: async () => ({ count: 0 }),
      },
    }),
  };

  const result = await service.configureOrganizationEmailAccount({
    organizationId: "org-1",
    createdById: "admin-1",
    provider: "GMAIL",
    authMethod: "APP_PASSWORD",
    senderName: "DiraFlow",
    senderEmail: " Demo@Example.com ",
    username: "demo@example.com",
    password: "private-app-password",
    prismaClient: mockDb,
  });

  assert.equal(saved.senderEmail, "demo@example.com");
  assert.equal(saved.status, "PENDING_VERIFICATION");
  assert.notEqual(saved.encryptedCredentials, "private-app-password");
  assert.equal(result.encryptedCredentials, undefined);
  assert.equal(result.password, undefined);
});

test("configures a Zoho organisation mailbox with the Zoho SMTP host", async () => {
  let saved;
  const mockDb = {
    $transaction: async (callback) => callback({
      organizationEmailAccount: {
        upsert: async ({ create }) => {
          saved = create;
          return account(create);
        },
        updateMany: async () => ({ count: 0 }),
      },
    }),
  };

  const result = await service.configureOrganizationEmailAccount({
    organizationId: "org-1",
    createdById: "admin-1",
    provider: "ZOHO",
    authMethod: "APP_PASSWORD",
    senderName: "DiraFlow",
    senderEmail: "fredogwu@lewishammultisolutions.com",
    username: "fredogwu@lewishammultisolutions.com",
    password: "private-zoho-app-password",
    isDefault: true,
    prismaClient: mockDb,
  });

  assert.equal(saved.provider, "ZOHO");
  assert.equal(saved.smtpHost, "smtp.zoho.com");
  assert.equal(saved.smtpPort, 587);
  assert.equal(saved.useTls, true);
  assert.equal(saved.username, "fredogwu@lewishammultisolutions.com");
  assert.equal(saved.isDefault, true);
  assert.equal(saved.status, "PENDING_VERIFICATION");
  assert.equal(result.encryptedCredentials, undefined);
  assert.equal(result.password, undefined);
});

test("rejects plaintext SMTP authentication", async () => {
  await assert.rejects(
    service.configureOrganizationEmailAccount({
      organizationId: "org-1",
      createdById: "admin-1",
      provider: "CUSTOM_SMTP",
      authMethod: "SMTP_CREDENTIALS",
      senderName: "DiraFlow",
      senderEmail: "demo@example.com",
      smtpHost: "mail.example.com",
      smtpPort: 25,
      useTls: false,
      username: "demo@example.com",
      password: "password",
      prismaClient: {},
    }),
    /TLS/i
  );
});

test("activates an account only after SMTP verification succeeds", async () => {
  const original = account();
  let updated;

  const mockDb = {
    organizationEmailAccount: {
      findFirst: async () => original,
      update: async ({ data }) => {
        updated = data;
        return account({ ...data });
      },
    },
  };

  const result = await service.verifyOrganizationEmailAccount({
    organizationId: "org-1",
    accountId: original.id,
    prismaClient: mockDb,
    transportFactory: () => ({
      verify: async () => true,
      close: () => {},
    }),
  });

  assert.equal(updated.status, "ACTIVE");
  assert.equal(result.status, "ACTIVE");
  assert.equal(result.encryptedCredentials, undefined);
});

test("keeps an account pending when SMTP verification fails", async () => {
  const original = account();
  let updated;

  const mockDb = {
    organizationEmailAccount: {
      findFirst: async () => original,
      update: async ({ data }) => {
        updated = data;
        return account({ ...data });
      },
    },
  };

  await assert.rejects(
    service.verifyOrganizationEmailAccount({
      organizationId: "org-1",
      accountId: original.id,
      prismaClient: mockDb,
      transportFactory: () => ({
        verify: async () => {
          throw new Error("SMTP authentication failed");
        },
        close: () => {},
      }),
    }),
    /SMTP verification failed/i
  );

  assert.equal(updated.status, "PENDING_VERIFICATION");
  assert.equal(updated.lastError.includes("SMTP verification failed"), true);
});

test("returns 404 when the organisation does not own the account", async () => {
  await assert.rejects(
    service.verifyOrganizationEmailAccount({
      organizationId: "other-org",
      accountId: "email-account-1",
      prismaClient: {
        organizationEmailAccount: {
          findFirst: async () => null,
        },
      },
    }),
    (error) => error.statusCode === 404
  );
});

test("sends email through the active default organisation mailbox", async () => {
  const original = account({ status: "ACTIVE", isDefault: true });
  let sentMessage;
  let transportClosed = false;

  const result = await service.sendOrganizationEmail({
    organizationId: "org-1",
    to: "Signer@Example.com",
    subject: "Please sign your agreement",
    text: "Signing invitation",
    prismaClient: {
      organizationEmailAccount: {
        findFirst: async ({ where }) => {
          assert.equal(where.organizationId, "org-1");
          assert.equal(where.status, "ACTIVE");
          assert.equal(where.isDefault, true);
          return original;
        },
      },
    },
    transportFactory: (_account, credentials) => {
      assert.equal(credentials.username, "demo@example.com");
      assert.equal(credentials.password, "test-app-password");

      return {
        sendMail: async (message) => {
          sentMessage = message;
          return {
            messageId: "smtp-message-123",
            accepted: ["signer@example.com"],
          };
        },
        close: () => {
          transportClosed = true;
        },
      };
    },
  });

  assert.equal(sentMessage.to, "signer@example.com");
  assert.equal(sentMessage.from.address, "demo@example.com");
  assert.equal(result.accepted, true);
  assert.equal(result.messageId, "smtp-message-123");
  assert.equal(result.senderEmail, "demo@example.com");
  assert.equal(transportClosed, true);
});

test("sends a validated PDF attachment through the organisation mailbox", async () => {
  const pdf = Buffer.from("%PDF-1.7\nDiraFlow agreement\n", "ascii");
  let sentMessage;

  await service.sendOrganizationEmail({
    organizationId: "org-1",
    to: "signer@example.com",
    subject: "Completed agreement",
    text: "The signed agreement is attached.",
    attachments: [
      {
        filename: "AG-2026-001-signed.pdf",
        content: pdf,
        contentType: "application/pdf",
      },
    ],
    prismaClient: {
      organizationEmailAccount: {
        findFirst: async () => account({
          status: "ACTIVE",
          isDefault: true,
        }),
      },
    },
    transportFactory: () => ({
      sendMail: async (message) => {
        sentMessage = message;
        return {
          messageId: "smtp-attachment-123",
          accepted: ["signer@example.com"],
        };
      },
      close: () => {},
    }),
  });

  assert.equal(sentMessage.attachments.length, 1);
  assert.equal(sentMessage.attachments[0].filename, "AG-2026-001-signed.pdf");
  assert.equal(sentMessage.attachments[0].contentType, "application/pdf");
  assert.deepEqual(sentMessage.attachments[0].content, pdf);
});

test("rejects invalid PDF attachments before opening an SMTP connection", async () => {
  let transportCreated = false;

  await assert.rejects(
    service.sendOrganizationEmail({
      organizationId: "org-1",
      to: "signer@example.com",
      subject: "Completed agreement",
      text: "Agreement attached.",
      attachments: [
        {
          filename: "../unsafe.pdf",
          content: Buffer.from("%PDF-1.7"),
          contentType: "application/pdf",
        },
      ],
      prismaClient: {
        organizationEmailAccount: {
          findFirst: async () => account({
            status: "ACTIVE",
            isDefault: true,
          }),
        },
      },
      transportFactory: () => {
        transportCreated = true;
        throw new Error("SMTP must not be opened");
      },
    }),
    /valid PDF/i
  );

  assert.equal(transportCreated, false);
});

test("does not send when no active default mailbox exists", async () => {
  let transportCreated = false;

  await assert.rejects(
    service.sendOrganizationEmail({
      organizationId: "org-1",
      to: "signer@example.com",
      subject: "Signing invitation",
      text: "Please sign",
      prismaClient: {
        organizationEmailAccount: {
          findFirst: async () => null,
        },
      },
      transportFactory: () => {
        transportCreated = true;
        throw new Error("Transport must not be created");
      },
    }),
    (error) => error.statusCode === 409
  );

  assert.equal(transportCreated, false);
});

test("does not report success when SMTP rejects the recipient", async () => {
  let transportClosed = false;

  await assert.rejects(
    service.sendOrganizationEmail({
      organizationId: "org-1",
      to: "signer@example.com",
      subject: "Signing invitation",
      text: "Please sign",
      prismaClient: {
        organizationEmailAccount: {
          findFirst: async () => account({
            status: "ACTIVE",
            isDefault: true,
          }),
        },
      },
      transportFactory: () => ({
        sendMail: async () => ({
          messageId: "smtp-rejected-123",
          accepted: [],
          rejected: ["signer@example.com"],
        }),
        close: () => {
          transportClosed = true;
        },
      }),
    }),
    /did not accept the recipient/i
  );

  assert.equal(transportClosed, true);
});

test("closes the SMTP transport when sending fails", async () => {
  let transportClosed = false;

  await assert.rejects(
    service.sendOrganizationEmail({
      organizationId: "org-1",
      to: "signer@example.com",
      subject: "Signing invitation",
      text: "Please sign",
      prismaClient: {
        organizationEmailAccount: {
          findFirst: async () => account({
            status: "ACTIVE",
            isDefault: true,
          }),
        },
      },
      transportFactory: () => ({
        sendMail: async () => {
          throw new Error("SMTP connection failed");
        },
        close: () => {
          transportClosed = true;
        },
      }),
    }),
    /SMTP connection failed/
  );

  assert.equal(transportClosed, true);
});


