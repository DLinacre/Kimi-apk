import { Router } from "express";
import { query, withTransaction } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { z } from "zod";
import { encryptBackup, decryptBackup } from "../utils/crypto";
import { badRequest } from "../utils/errors";
import { logAudit } from "../services/notify";

const router = Router();
router.use(requireAuth, requirePermission("backup:manage"));

/**
 * Encrypted backup export. The payload (tasks, projects, requests, teams,
 * users WITHOUT password hashes) is AES-256-GCM encrypted with a
 * user-supplied passphrase (scrypt KDF). Plaintext never leaves the server
 * unencrypted.
 */
router.post("/export", validateBody(z.object({ passphrase: z.string().min(8).max(200) })), async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const [users, teams, projects, tasks, requests, workflows] = await Promise.all([
      query<any>("SELECT id, email, name, role, created_at FROM users WHERE org_id = $1 AND deleted_at IS NULL", [org]),
      query<any>("SELECT * FROM teams WHERE org_id = $1", [org]),
      query<any>("SELECT * FROM projects WHERE org_id = $1", [org]),
      query<any>("SELECT * FROM tasks WHERE org_id = $1 AND deleted_at IS NULL", [org]),
      query<any>("SELECT * FROM requests WHERE org_id = $1 AND deleted_at IS NULL", [org]),
      query<any>("SELECT * FROM workflows WHERE org_id = $1", [org]),
    ]);
    const payload = JSON.stringify({
      format: "k3-taskflow-backup-v1",
      exportedAt: new Date().toISOString(),
      orgId: org,
      data: { users, teams, projects, tasks, requests, workflows },
    });
    const encrypted = encryptBackup(payload, req.body.passphrase);
    await logAudit(org, req.user!.id, "backup.export", "org", org, { tasks: tasks.length }, req.ip);
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", "attachment; filename=k3-taskflow-backup.json.enc");
    res.json({ encrypted: JSON.parse(encrypted), note: "AES-256-GCM encrypted with your passphrase. Keep the passphrase safe — it cannot be recovered." });
  } catch (err) {
    next(err);
  }
});

router.post("/restore", validateBody(z.object({ passphrase: z.string().min(8).max(200), backup: z.any() })), async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    let plaintext: string;
    try {
      plaintext = decryptBackup(JSON.stringify(req.body.backup), req.body.passphrase);
    } catch {
      throw badRequest("Decryption failed — wrong passphrase or corrupt backup file");
    }
    const parsed = JSON.parse(plaintext);
    if (parsed.format !== "k3-taskflow-backup-v1" || parsed.orgId !== org) {
      throw badRequest("Backup does not belong to this organisation or has an unsupported format");
    }
    const d = parsed.data;
    await withTransaction(async (client) => {
      for (const p of d.projects ?? []) {
        await client.query(
          `INSERT INTO projects (id, org_id, name, description, color, archived, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
          [p.id, org, p.name, p.description, p.color, p.archived, p.created_by, p.created_at, p.updated_at]
        );
      }
      for (const t of d.tasks ?? []) {
        await client.query(
          `INSERT INTO tasks (id, org_id, title, description, status, priority, project_id, parent_id, creator_id, visibility,
            due_date, start_date, completed_at, archived, estimated_minutes, actual_minutes, recurrence, custom_fields, progress, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) ON CONFLICT (id) DO NOTHING`,
          [
            t.id, org, t.title, t.description, t.status, t.priority, t.project_id, t.parent_id, t.creator_id, t.visibility,
            t.due_date, t.start_date, t.completed_at, t.archived, t.estimated_minutes, t.actual_minutes,
            t.recurrence ? JSON.stringify(t.recurrence) : null, JSON.stringify(t.custom_fields ?? {}), t.progress, t.version, t.created_at, t.updated_at,
          ]
        );
      }
      for (const r of d.requests ?? []) {
        await client.query(
          `INSERT INTO requests (id, org_id, title, description, type, status, priority, requester_id, assignee_id, workflow_id, current_stage, due_date, completed_at, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (id) DO NOTHING`,
          [r.id, org, r.title, r.description, r.type, r.status, r.priority, r.requester_id, r.assignee_id, r.workflow_id, r.current_stage, r.due_date, r.completed_at, r.version, r.created_at, r.updated_at]
        );
      }
    });
    await logAudit(org, req.user!.id, "backup.restore", "org", org, { tasks: d.tasks?.length ?? 0 }, req.ip);
    res.json({ ok: true, restored: { tasks: d.tasks?.length ?? 0, requests: d.requests?.length ?? 0, projects: d.projects?.length ?? 0 } });
  } catch (err) {
    next(err);
  }
});

export default router;
