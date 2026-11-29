import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission, ROLES } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { badRequest, notFound } from "../utils/errors";
import { logAudit } from "../services/notify";

const router = Router();
router.use(requireAuth);

function pub(u: any) {
  return { id: u.id, orgId: u.org_id, email: u.email, name: u.name, role: u.role, emailVerified: Boolean(u.email_verified_at), createdAt: u.created_at };
}

// ---- Users ----
router.get("/users", async (req, res, next) => {
  try {
    const rows = await query<any>(
      "SELECT * FROM users WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name",
      [req.user!.orgId]
    );
    res.json({ data: rows.map(pub) });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/users",
  requirePermission("user:manage"),
  validateBody(
    z.object({
      email: z.string().email(),
      name: z.string().min(1).max(120),
      password: z.string().min(8).max(128),
      role: z.enum(ROLES as [string, ...string[]]).default("member"),
    })
  ),
  async (req, res, next) => {
    try {
      const hash = await bcrypt.hash(req.body.password, 12);
      const row = await queryOne<any>(
        "INSERT INTO users (org_id, email, password_hash, name, role) VALUES ($1,$2,$3,$4,$5) RETURNING *",
        [req.user!.orgId, req.body.email.toLowerCase(), hash, req.body.name, req.body.role]
      );
      await logAudit(req.user!.orgId, req.user!.id, "user.create", "user", row!.id, { email: row!.email }, req.ip);
      res.status(201).json({ user: pub(row) });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  "/users/:id",
  requirePermission("user:manage"),
  validateBody(
    z.object({
      name: z.string().min(1).max(120).optional(),
      role: z.enum(ROLES as [string, ...string[]]).optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const target = await queryOne<any>("SELECT * FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
        req.params.id,
        req.user!.orgId,
      ]);
      if (!target) throw notFound("User not found");
      if (target.role === "owner" && req.user!.role !== "owner") throw badRequest("Only the owner can modify the owner account");
      const updated = await queryOne<any>(
        "UPDATE users SET name = COALESCE($1, name), role = COALESCE($2, role), updated_at = now() WHERE id = $3 RETURNING *",
        [req.body.name ?? null, req.body.role ?? null, target.id]
      );
      await logAudit(req.user!.orgId, req.user!.id, "user.update", "user", target.id, { role: updated!.role }, req.ip);
      res.json({ user: pub(updated) });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/users/:id", requirePermission("user:manage"), async (req, res, next) => {
  try {
    const target = await queryOne<any>("SELECT * FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!target) throw notFound("User not found");
    if (target.id === req.user!.id) throw badRequest("You cannot delete your own account");
    if (target.role === "owner") throw badRequest("The owner account cannot be deleted");
    await query("UPDATE users SET deleted_at = now() WHERE id = $1", [target.id]);
    await logAudit(req.user!.orgId, req.user!.id, "user.delete", "user", target.id, {}, req.ip);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Teams ----
router.post("/teams", requirePermission("team:manage"), validateBody(z.object({ name: z.string().min(1).max(200) })), async (req, res, next) => {
  try {
    const row = await queryOne<any>("INSERT INTO teams (org_id, name) VALUES ($1,$2) RETURNING *", [req.user!.orgId, req.body.name]);
    res.status(201).json({ team: row });
  } catch (err) {
    next(err);
  }
});

router.get("/teams", async (req, res, next) => {
  try {
    const rows = await query<any>(
      `SELECT t.*, COALESCE(json_agg(tm.user_id) FILTER (WHERE tm.user_id IS NOT NULL), '[]') AS member_ids
       FROM teams t LEFT JOIN team_members tm ON tm.team_id = t.id
       WHERE t.org_id = $1 GROUP BY t.id ORDER BY t.name`,
      [req.user!.orgId]
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/teams/:id/members",
  requirePermission("team:manage"),
  validateBody(z.object({ userId: z.string().uuid() })),
  async (req, res, next) => {
    try {
      const team = await queryOne<any>("SELECT * FROM teams WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
      if (!team) throw notFound("Team not found");
      const user = await queryOne<any>("SELECT id FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
        req.body.userId,
        req.user!.orgId,
      ]);
      if (!user) throw badRequest("User not found in this organisation");
      await query("INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [team.id, user.id]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// ---- Projects ----
router.post(
  "/projects",
  requirePermission("project:manage"),
  validateBody(
    z.object({
      name: z.string().min(1).max(200),
      description: z.string().max(10000).optional(),
      color: z.string().max(20).optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const row = await queryOne<any>(
        "INSERT INTO projects (org_id, name, description, color, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *",
        [req.user!.orgId, req.body.name, req.body.description ?? null, req.body.color ?? null, req.user!.id]
      );
      res.status(201).json({ project: row });
    } catch (err) {
      next(err);
    }
  }
);

router.get("/projects", async (req, res, next) => {
  try {
    const rows = await query<any>("SELECT * FROM projects WHERE org_id = $1 ORDER BY name", [req.user!.orgId]);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/projects/:id",
  requirePermission("project:manage"),
  validateBody(
    z.object({
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(10000).optional(),
      color: z.string().max(20).optional(),
      archived: z.boolean().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const existing = await queryOne<any>("SELECT * FROM projects WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
      if (!existing) throw notFound("Project not found");
      const updated = await queryOne<any>(
        `UPDATE projects SET name = COALESCE($1, name), description = COALESCE($2, description),
          color = COALESCE($3, color), archived = COALESCE($4, archived), updated_at = now()
         WHERE id = $5 RETURNING *`,
        [req.body.name ?? null, req.body.description ?? null, req.body.color ?? null, req.body.archived ?? null, existing.id]
      );
      res.json({ project: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/projects/:id", requirePermission("project:manage"), async (req, res, next) => {
  try {
    const existing = await queryOne<any>("SELECT * FROM projects WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!existing) throw notFound("Project not found");
    await query("DELETE FROM projects WHERE id = $1", [existing.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
