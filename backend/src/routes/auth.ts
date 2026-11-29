import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { v4 as uuidv4 } from "uuid";
import { query, queryOne, withTransaction } from "../db";
import { signAccessToken, signRefreshToken, verifyToken, requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { badRequest, unauthorized, notFound } from "../utils/errors";
import { sha256Hex, randomToken } from "../utils/crypto";
import { sendEmail, emailConfigured } from "../services/email";
import { logAudit } from "../services/notify";

const router = Router();

const registerSchema = z.object({
  orgName: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  deviceInfo: z.string().max(500).optional(),
});

async function issueSession(user: any, deviceInfo?: string) {
  const sessionId = uuidv4();
  const refreshToken = signRefreshToken(user, sessionId);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await query(
    "INSERT INTO sessions (id, user_id, refresh_token_hash, device_info, expires_at) VALUES ($1,$2,$3,$4,$5)",
    [sessionId, user.id, sha256Hex(refreshToken), deviceInfo ?? null, expiresAt]
  );
  return { accessToken: signAccessToken(user, sessionId), refreshToken, sessionId };
}

function publicUser(u: any) {
  return {
    id: u.id,
    orgId: u.org_id,
    email: u.email,
    name: u.name,
    role: u.role,
    emailVerified: Boolean(u.email_verified_at),
  };
}

router.post("/register", validateBody(registerSchema), async (req, res, next) => {
  try {
    const { orgName, name, email, password } = req.body;
    const slug = orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + uuidv4().slice(0, 6);
    const hash = await bcrypt.hash(password, 12);
    const user = await withTransaction(async (client) => {
      const org = await client.query("INSERT INTO organizations (name, slug) VALUES ($1,$2) RETURNING *", [orgName, slug]);
      const orgId = org.rows[0].id;
      const created = await client.query(
        "INSERT INTO users (org_id, email, password_hash, name, role) VALUES ($1,$2,$3,$4,'owner') RETURNING *",
        [orgId, email.toLowerCase(), hash, name]
      );
      return created.rows[0];
    });
    // Email verification token (sent only when email is configured).
    const token = randomToken();
    await query(
      "INSERT INTO email_verifications (user_id, token_hash, expires_at) VALUES ($1,$2,$3)",
      [user.id, sha256Hex(token), new Date(Date.now() + 24 * 60 * 60 * 1000)]
    );
    if (emailConfigured()) {
      await sendEmail({
        to: email,
        subject: "Verify your K3 TaskFlow account",
        text: `Welcome to K3 TaskFlow. Verify your account with this token: ${token}`,
      }).catch(() => {});
    }
    const session = await issueSession(user, req.body.deviceInfo);
    await logAudit(user.org_id, user.id, "register", "user", user.id, {}, req.ip);
    res.status(201).json({ user: publicUser(user), ...session });
  } catch (err) {
    next(err);
  }
});

router.post("/login", validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password, deviceInfo } = req.body;
    const user = await queryOne<any>(
      "SELECT * FROM users WHERE lower(email) = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1",
      [email.toLowerCase()]
    );
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw unauthorized("Invalid email or password");
    }
    await query("UPDATE users SET last_active_at = now() WHERE id = $1", [user.id]);
    const session = await issueSession(user, deviceInfo);
    res.json({ user: publicUser(user), ...session });
  } catch (err) {
    next(err);
  }
});

router.post("/refresh", async (req, res, next) => {
  try {
    const { refreshToken } = req.body ?? {};
    if (!refreshToken) throw badRequest("refreshToken is required");
    const payload = verifyToken(refreshToken);
    if (payload.kind !== "refresh" || !payload.sid || !payload.sub) throw unauthorized("Invalid refresh token");
    // Atomic claim: concurrent refreshes cannot both rotate the same token.
    const session = await queryOne<any>(
      `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2
       AND refresh_token_hash = $3 AND revoked_at IS NULL AND expires_at > now() RETURNING *`,
      [payload.sid, payload.sub, sha256Hex(refreshToken)]
    );
    if (!session) throw unauthorized("Invalid refresh token");
    const user = await queryOne<any>("SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL", [session.user_id]);
    if (!user) throw unauthorized("User no longer exists");
    // Rotate: revoke old session, issue new one.
    const fresh = await issueSession(user, session.device_info);
    res.json({ user: publicUser(user), ...fresh });
  } catch (err) {
    next(err);
  }
});

router.post("/logout", requireAuth, async (req, res, next) => {
  try {
    const { sessionId } = req.body ?? {};
    if (sessionId) {
      await query("UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2", [sessionId, req.user!.id]);
    } else {
      await query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [req.user!.id]);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const user = await queryOne<any>("SELECT * FROM users WHERE id = $1", [req.user!.id]);
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

router.get("/sessions", requireAuth, async (req, res, next) => {
  try {
    const rows = await query<any>(
      "SELECT id, device_info, expires_at, revoked_at, created_at FROM sessions WHERE user_id = $1 ORDER BY created_at DESC",
      [req.user!.id]
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.delete("/sessions/:id", requireAuth, async (req, res, next) => {
  try {
    await query("UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2", [req.params.id, req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post("/forgot-password", async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").toLowerCase();
    const user = await queryOne<any>("SELECT * FROM users WHERE lower(email) = $1 AND deleted_at IS NULL LIMIT 1", [email]);
    let devToken: string | null = null;
    if (user) {
      const token = randomToken();
      await query("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1,$2,$3)", [
        user.id,
        sha256Hex(token),
        new Date(Date.now() + 60 * 60 * 1000),
      ]);
      if (emailConfigured()) {
        await sendEmail({
          to: email,
          subject: "Reset your K3 TaskFlow password",
          text: `Use this token within 1 hour to reset your password: ${token}`,
        }).catch(() => {});
      } else if (process.env.NODE_ENV !== "production") {
        devToken = token; // dev-only: lets tests exercise the flow without SMTP
      }
    }
    // Always generic to avoid account enumeration.
    res.json({
      ok: true,
      message: "If an account exists for that email, a reset token has been issued.",
      ...(devToken ? { devToken } : {}),
      emailConfigured: emailConfigured(),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/reset-password", async (req, res, next) => {
  try {
    const { token, password } = req.body ?? {};
    if (!token || !password || String(password).length < 8) {
      throw badRequest("token and a password of at least 8 characters are required");
    }
    const row = await queryOne<any>(
      "SELECT * FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1",
      [sha256Hex(String(token))]
    );
    if (!row) throw badRequest("Invalid or expired reset token");
    const hash = await bcrypt.hash(String(password), 12);
    await withTransaction(async (client) => {
      await client.query("UPDATE password_resets SET used_at = now() WHERE id = $1", [row.id]);
      await client.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, row.user_id]);
      await client.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1", [row.user_id]);
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post("/verify-email", async (req, res, next) => {
  try {
    const { token } = req.body ?? {};
    if (!token) throw badRequest("token is required");
    const row = await queryOne<any>(
      "SELECT * FROM email_verifications WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1",
      [sha256Hex(String(token))]
    );
    if (!row) throw badRequest("Invalid or expired verification token");
    await query("UPDATE email_verifications SET used_at = now() WHERE id = $1", [row.id]);
    await query("UPDATE users SET email_verified_at = now() WHERE id = $1", [row.user_id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
