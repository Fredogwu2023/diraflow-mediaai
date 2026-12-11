import express from "express";
import {
  requestPasswordReset,
  confirmPasswordReset,
} from "../services/password-reset.service.js";

export function createPasswordResetRouter({
  requestReset = requestPasswordReset,
  confirmReset = confirmPasswordReset,
} = {}) {
  const router = express.Router();

  router.post("/request", async (req, res) => {
    try {
      const email = typeof req.body?.email === "string"
        ? req.body.email.trim()
        : "";

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid email address.",
        });
      }

      await requestReset({
        email,
        ipAddress: req.ip,
      });

      return res.json({
        success: true,
        message: "If an active DiraFlow account exists for that email, password-reset instructions will be sent.",
      });
    } catch (error) {
      console.error("Password-reset request failed:", error?.message || "Unknown error");
      return res.status(503).json({
        success: false,
        message: "Password recovery is temporarily unavailable. Please try again later.",
      });
    }
  });

  router.post("/confirm", async (req, res) => {
    try {
      const { token, password } = req.body || {};

      if (
        typeof token !== "string" ||
        !token.trim() ||
        typeof password !== "string" ||
        password.length < 8 ||
        Buffer.byteLength(password, "utf8") > 72
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid reset link and a password of at least 8 characters.",
        });
      }

      const result = await confirmReset({ token: token.trim(), password });

      if (!result?.reset) {
        return res.status(400).json({
          success: false,
          message: "This password-reset link is invalid, expired, or has already been used. Request a new one.",
        });
      }

      return res.json({
        success: true,
        message: "Your password has been reset. You can now sign in.",
      });
    } catch (error) {
      console.error("Password-reset confirmation failed:", error?.message || "Unknown error");
      return res.status(503).json({
        success: false,
        message: "Password reset is temporarily unavailable. Please try again later.",
      });
    }
  });

  return router;
}

export default createPasswordResetRouter();