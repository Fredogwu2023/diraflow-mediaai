import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { createRequireSigningPermission } from "../middleware/signing-authorization.middleware.js";
import {
  configureOrganizationEmailAccount,
  listOrganizationEmailAccounts,
  verifyOrganizationEmailAccount,
} from "../services/organization-email.service.js";

const router = express.Router();

router.use(authenticateToken);
router.use(
  createRequireSigningPermission(
    "signing.email.manage",
    { organizationAdminOnly: true }
  )
);

function clientError(message) {
  return [
    "Organisation and account creator are required.",
    "Unsupported email provider.",
    "Custom SMTP is temporarily disabled pending network address validation.",
    "This SMTP service currently supports app passwords and SMTP credentials only. OAuth2 is not enabled.",
    "A valid sender email address is required.",
    "A sender name between 1 and 120 characters is required.",
    "Valid SMTP credentials are required.",
    "A valid SMTP host and port are required.",
    "TLS and default-account settings must be boolean values.",
    "SMTP host and port are required.",
    "SMTP username and password are required.",
    "Signing credential encryption is not configured.",
    "Signing credential encryption key must contain 32 bytes.",
  ].includes(message) || /TLS/i.test(message);
}

router.get("/email-accounts", async (req, res) => {
  try {
    const accounts = await listOrganizationEmailAccounts({
      organizationId: req.organizationId,
    });
    return res.json({ success: true, accounts });
  } catch (error) {
    console.error("Organisation email account listing failed:", error);
    return res.status(500).json({
      success: false,
      message: "Email accounts could not be loaded.",
    });
  }
});

router.post("/email-accounts", async (req, res) => {
  try {
    const account = await configureOrganizationEmailAccount({
      organizationId: req.organizationId,
      createdById: req.user.id,
      provider: req.body.provider,
      authMethod: req.body.authMethod,
      senderName: req.body.senderName,
      senderEmail: req.body.senderEmail,
      smtpHost: req.body.smtpHost,
      smtpPort: req.body.smtpPort,
      useTls: req.body.useTls === undefined ? true : req.body.useTls,
      username: req.body.username,
      password: req.body.password,
      isDefault: req.body.isDefault === undefined ? false : req.body.isDefault,
    });

    return res.status(201).json({
      success: true,
      message: "Email account saved. Verify the SMTP connection before using it.",
      account,
    });
  } catch (error) {
    if (clientError(error.message)) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Organisation email account configuration failed:", error);
    return res.status(500).json({
      success: false,
      message: "Email account could not be saved.",
    });
  }
});

router.post("/email-accounts/:accountId/verify", async (req, res) => {
  try {
    const account = await verifyOrganizationEmailAccount({
      organizationId: req.organizationId,
      accountId: req.params.accountId,
    });

    return res.json({
      success: true,
      message: "SMTP connection verified. This mailbox is active.",
      account,
    });
  } catch (error) {
    if (error.statusCode === 404) {
      return res.status(404).json({
        success: false,
        message: "Email account not found in this organisation.",
      });
    }

    if (error.statusCode === 400) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Organisation email account verification failed:", error);
    return res.status(500).json({
      success: false,
      message: "Email account verification could not be completed.",
    });
  }
});

export default router;
