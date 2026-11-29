import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { z } from "zod";
import { requirePermission } from "../middleware/rbac";

const router = Router();
router.use(requireAuth);

/**
 * Pull sync: everything changed since a timestamp, for offline clients.
 * Uses updated_at + version; clients store the server clock they received.
 */
router.get("/pull", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const since = (req.query.since as string) || "1970-01-01T00:00:00.000Z";
    const [tasks, requests, comments, reqComments, projects] = await Promise.all([
      query<any>("SELECT * FROM tasks WHERE org_id = $1 AND updated_at > $2 ORDER BY updated_at", [org, since]),
      query<any>("SELECT * FROM requests WHERE org_id = $1 AND updated_at > $2 ORDER BY updated_at", [org, since]),
      query<any>(
        `SELECT c.* FROM task_comments c JOIN tasks t ON t.id = c.task_id WHERE t.org_id = $1 AND c.updated_at > $2 ORDER BY c.updated_at`,
        [org, since]
      ),
      query<any>(
        `SELECT c.* FROM request_comments c JOIN requests r ON r.id = c.request_id WHERE r.org_id = $1 AND c.updated_at > $2 ORDER BY c.updated_at`,
        [org, since]
      ),
      query<any>("SELECT * FROM projects WHERE org_id = $1 AND updated_at > $2 ORDER BY updated_at", [org, since]),
    ]);
    res.json({
      serverTime: new Date().toISOString(),
      tasks,
      requests,
      taskComments: comments,
      requestComments: reqComments,
      projects,
    });
  } catch (err) {
    next(err);
  }
});

const pushItem = z.object({
  id: z.string().uuid(),
  baseVersion: z.number().int().positive(),
  fields: z.object({
    title: z.string().min(1).max(500).optional(),
    description: z.string().max(20000).optional(),
    status: z.enum(["inbox", "pending", "accepted", "in_progress", "blocked", "under_review", "completed", "cancelled"]).optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    dueDate: z.string().datetime().optional(),
    progress: z.number().int().min(0).max(100).optional(),
  }).strict(),
}).strict();

/**
 * Push sync: apply client mutations with optimistic concurrency.
 * A stale baseVersion yields 409 with the server copy — never a silent
 * overwrite of newer data.
 */
router.post(
  "/push",
  requirePermission("task:edit"),
  validateBody(z.object({ tasks: z.array(pushItem).max(200).default([]), requests: z.array(z.never()).max(0).default([]) }).strict()),
  async (req, res, next) => {
    try {
      const org = req.user!.orgId;
      const results: any[] = [];
      for (const item of req.body.tasks ?? []) {
        const server = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [item.id, org]);
        if (!server) {
          results.push({ kind: "task", id: item.id, status: "not_found" });
          continue;
        }
        if (server.version !== item.baseVersion) {
          results.push({ kind: "task", id: item.id, status: "conflict", serverVersion: server.version, serverTask: server });
          continue;
        }
        const f = item.fields;
        const updated = await queryOne<any>(
          `UPDATE tasks SET title = COALESCE($1, title), description = COALESCE($2, description),
            status = COALESCE($3, status), priority = COALESCE($4, priority),
            due_date = COALESCE($5, due_date), progress = COALESCE($6, progress),
            completed_at = CASE WHEN $3 = 'completed' AND status <> 'completed' THEN now()
              WHEN $3 IS NOT NULL AND $3 <> 'completed' THEN NULL ELSE completed_at END,
            version = version + 1, updated_at = now()
           WHERE id = $7 AND org_id = $8 AND version = $9 AND deleted_at IS NULL RETURNING *`,
          [f.title ?? null, f.description ?? null, f.status ?? null, f.priority ?? null, f.dueDate ?? null, f.progress ?? null, item.id, org, item.baseVersion]
        );
        if (!updated) {
          const current = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [item.id, org]);
          results.push(current ? { kind: "task", id: item.id, status: "conflict", serverVersion: current.version, serverTask: current } : { kind: "task", id: item.id, status: "not_found" });
          continue;
        }
        results.push({ kind: "task", id: item.id, status: "applied", version: updated.version });
      }
      res.json({ results, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
