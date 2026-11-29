import { Router } from "express";
import { z } from "zod";
import { query, queryOne, withTransaction } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { parsePage, pageEnvelope } from "../utils/pagination";
import { badRequest, conflict, notFound } from "../utils/errors";
import { logActivity, notify } from "../services/notify";
import { enqueueJob } from "../services/jobs";

const router = Router();
router.use(requireAuth);

export const TASK_STATUSES = ["inbox", "pending", "accepted", "in_progress", "blocked", "under_review", "completed", "cancelled"];
export const PRIORITIES = ["low", "medium", "high", "urgent"];

const taskSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(20000).optional(),
  status: z.enum(TASK_STATUSES as [string, ...string[]]).optional(),
  priority: z.enum(PRIORITIES as [string, ...string[]]).optional(),
  projectId: z.string().uuid().nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  visibility: z.enum(["org", "private", "team"]).optional(),
  dueDate: z.string().datetime().nullable().optional(),
  startDate: z.string().datetime().nullable().optional(),
  estimatedMinutes: z.number().int().min(0).nullable().optional(),
  actualMinutes: z.number().int().min(0).nullable().optional(),
  recurrence: z.object({ interval: z.number().int().min(1), unit: z.enum(["days", "weeks", "months", "years"]) }).nullable().optional(),
  reminderAt: z.string().datetime().nullable().optional(),
  customFields: z.record(z.any()).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  assigneeIds: z.array(z.string().uuid()).optional(),
  collaboratorIds: z.array(z.string().uuid()).optional(),
  tags: z.array(z.string().min(1).max(60)).optional(),
  dependsOnIds: z.array(z.string().uuid()).optional(),
  checklist: z.array(z.object({ text: z.string().min(1), done: z.boolean().optional() })).optional(),
});

async function assertOrgUser(orgId: string, userId: string) {
  const u = await queryOne<any>("SELECT id FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [userId, orgId]);
  if (!u) throw badRequest(`User ${userId} is not in this organisation`);
}

async function enrich(tasks: any[]) {
  if (!tasks.length) return tasks;
  const ids = tasks.map((t) => t.id);
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(",");
  const assignees = await query<any>(`SELECT task_id, user_id FROM task_assignees WHERE task_id IN (${placeholders})`, ids);
  const tags = await query<any>(`SELECT task_id, tag FROM task_tags WHERE task_id IN (${placeholders})`, ids);
  const checklist = await query<any>(`SELECT * FROM checklist_items WHERE task_id IN (${placeholders}) ORDER BY position`, ids);
  const deps = await query<any>(`SELECT task_id, depends_on_id FROM task_dependencies WHERE task_id IN (${placeholders})`, ids);
  return tasks.map((t) => ({
    ...t,
    assigneeIds: assignees.filter((a) => a.task_id === t.id).map((a) => a.user_id),
    tags: tags.filter((a) => a.task_id === t.id).map((a) => a.tag),
    checklist: checklist.filter((c) => c.task_id === t.id),
    dependsOnIds: deps.filter((d) => d.task_id === t.id).map((d) => d.depends_on_id),
  }));
}

async function createTask(orgId: string, creatorId: string, input: any) {
  const task = await withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO tasks (org_id, title, description, status, priority, project_id, parent_id, creator_id, visibility,
        due_date, start_date, estimated_minutes, actual_minutes, recurrence, reminder_at, custom_fields, progress)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [
        orgId,
        input.title,
        input.description ?? null,
        input.status ?? "pending",
        input.priority ?? "medium",
        input.projectId ?? null,
        input.parentId ?? null,
        creatorId,
        input.visibility ?? "org",
        input.dueDate ?? null,
        input.startDate ?? null,
        input.estimatedMinutes ?? null,
        input.actualMinutes ?? null,
        input.recurrence ? JSON.stringify(input.recurrence) : null,
        input.reminderAt ?? null,
        JSON.stringify(input.customFields ?? {}),
        input.progress ?? 0,
      ]
    );
    const row = res.rows[0];
    for (const uid of input.assigneeIds ?? []) {
      await assertOrgUser(orgId, uid);
      await client.query("INSERT INTO task_assignees (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [row.id, uid]);
    }
    for (const uid of input.collaboratorIds ?? []) {
      await assertOrgUser(orgId, uid);
      await client.query("INSERT INTO task_collaborators (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [row.id, uid]);
    }
    for (const tag of input.tags ?? []) {
      await client.query("INSERT INTO task_tags (task_id, tag) VALUES ($1,$2) ON CONFLICT DO NOTHING", [row.id, tag]);
    }
    for (const dep of input.dependsOnIds ?? []) {
      await client.query("INSERT INTO task_dependencies (task_id, depends_on_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [row.id, dep]);
    }
    let pos = 0;
    for (const item of input.checklist ?? []) {
      await client.query("INSERT INTO checklist_items (task_id, text, done, position) VALUES ($1,$2,$3,$4)", [
        row.id,
        item.text,
        item.done ?? false,
        pos++,
      ]);
    }
    return row;
  });
  await logActivity(orgId, creatorId, "task", task.id, "created", { title: task.title });
  for (const uid of input.assigneeIds ?? []) {
    await notify({
      userId: uid,
      category: "assignment",
      title: `Assigned: ${task.title}`,
      body: "You have been assigned a task.",
      entityType: "task",
      entityId: task.id,
      dedupKey: `assign:${task.id}:${uid}`,
    });
  }
  if (task.reminder_at) {
    await enqueueJob("task_reminder", { taskId: task.id, scheduledFor: task.reminder_at }, new Date(task.reminder_at));
  }
  if (task.recurrence && task.due_date) {
    await enqueueJob("recurrence_generate", { taskId: task.id }, new Date(task.due_date));
  }
  return task;
}

router.post("/", requirePermission("task:create"), validateBody(taskSchema), async (req, res, next) => {
  try {
    const task = await createTask(req.user!.orgId, req.user!.id, req.body);
    res.status(201).json({ task: (await enrich([task]))[0] });
  } catch (err) {
    next(err);
  }
});

router.post("/bulk", requirePermission("task:create"), async (req, res, next) => {
  try {
    const items = req.body?.tasks;
    if (!Array.isArray(items) || !items.length || items.length > 100) {
      throw badRequest("Provide 1–100 tasks in { tasks: [...] }");
    }
    const created = [];
    for (const item of items) {
      const parsed = taskSchema.safeParse(item);
      if (!parsed.success) throw badRequest("One of the tasks failed validation", parsed.error.flatten().fieldErrors);
      created.push(await createTask(req.user!.orgId, req.user!.id, parsed.data));
    }
    res.status(201).json({ data: await enrich(created), count: created.length });
  } catch (err) {
    next(err);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const p = parsePage(req.query);
    const q = req.query as any;
    const where: string[] = ["org_id = $1", "deleted_at IS NULL"];
    const params: any[] = [req.user!.orgId];
    const add = (cond: string, val: any) => {
      params.push(val);
      where.push(cond.split("?").join(`$${params.length}`));
    };
    if (q.status) add("status = ?", q.status);
    if (q.priority) add("priority = ?", q.priority);
    if (q.projectId) add("project_id = ?", q.projectId);
    if (q.assigneeId) {
      params.push(q.assigneeId);
      where.push(`id IN (SELECT task_id FROM task_assignees WHERE user_id = $${params.length})`);
    }
    if (q.search) add("title ILIKE ? OR description ILIKE ?", `%${q.search}%`);
    if (q.archived !== undefined) add("archived = ?", q.archived === "true");
    else where.push("archived = false");
    if (q.overdue === "true") where.push("due_date < now() AND status NOT IN ('completed','cancelled')");
    if (q.dueBefore) add("due_date <= ?", q.dueBefore);
    if (q.dueAfter) add("due_date >= ?", q.dueAfter);
    const sort = q.sort === "due" ? "due_date ASC NULLS LAST" : q.sort === "priority" ? "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END" : "updated_at DESC";
    const totalRow = await queryOne<any>(`SELECT count(*)::int AS c FROM tasks WHERE ${where.join(" AND ")}`, params);
    params.push(p.pageSize, p.offset);
    const rows = await query<any>(
      `SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY ${sort} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json(pageEnvelope(await enrich(rows), totalRow!.c, p));
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!task) throw notFound("Task not found");
    const comments = await query<any>("SELECT * FROM task_comments WHERE task_id = $1 ORDER BY created_at", [task.id]);
    res.json({ task: (await enrich([task]))[0], comments });
  } catch (err) {
    next(err);
  }
});

const updateSchema = taskSchema.partial().extend({ baseVersion: z.number().int().optional() });

router.patch("/:id", requirePermission("task:edit"), validateBody(updateSchema), async (req, res, next) => {
  try {
    const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!task) throw notFound("Task not found");
    const input = req.body;
    if (input.baseVersion !== undefined && input.baseVersion !== task.version) {
      throw conflict("Task was modified by someone else. Refresh and retry.", { serverVersion: task.version, serverTask: task });
    }
    const updated = await withTransaction(async (client) => {
      const res2 = await client.query(
        `UPDATE tasks SET
          title = COALESCE($1, title), description = COALESCE($2, description), status = COALESCE($3, status),
          priority = COALESCE($4, priority), project_id = COALESCE($5, project_id), parent_id = COALESCE($6, parent_id),
          visibility = COALESCE($7, visibility), due_date = COALESCE($8, due_date), start_date = COALESCE($9, start_date),
          estimated_minutes = COALESCE($10, estimated_minutes), actual_minutes = COALESCE($11, actual_minutes),
          recurrence = COALESCE($12, recurrence), reminder_at = COALESCE($13, reminder_at),
          custom_fields = COALESCE($14, custom_fields), progress = COALESCE($15, progress),
          completed_at = CASE WHEN $3 = 'completed' THEN now() WHEN $3 IS NOT NULL THEN NULL ELSE completed_at END,
          version = version + 1, updated_at = now()
         WHERE id = $16 AND org_id = $17 AND version = $18 AND deleted_at IS NULL RETURNING *`,
        [
          input.title ?? null,
          input.description ?? null,
          input.status ?? null,
          input.priority ?? null,
          input.projectId ?? null,
          input.parentId ?? null,
          input.visibility ?? null,
          input.dueDate ?? null,
          input.startDate ?? null,
          input.estimatedMinutes ?? null,
          input.actualMinutes ?? null,
          input.recurrence ? JSON.stringify(input.recurrence) : null,
          input.reminderAt ?? null,
          input.customFields ? JSON.stringify(input.customFields) : null,
          input.progress ?? null,
          task.id,
          req.user!.orgId,
          task.version,
        ]
      );
      if (!res2.rows.length) throw conflict("Task was modified by someone else. Refresh and retry.");
      if (input.assigneeIds) {
        await client.query("DELETE FROM task_assignees WHERE task_id = $1", [task.id]);
        for (const uid of input.assigneeIds) {
          await assertOrgUser(req.user!.orgId, uid);
          await client.query("INSERT INTO task_assignees (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [task.id, uid]);
        }
      }
      if (input.tags) {
        await client.query("DELETE FROM task_tags WHERE task_id = $1", [task.id]);
        for (const tag of input.tags) {
          await client.query("INSERT INTO task_tags (task_id, tag) VALUES ($1,$2) ON CONFLICT DO NOTHING", [task.id, tag]);
        }
      }
      if (input.checklist) {
        await client.query("DELETE FROM checklist_items WHERE task_id = $1", [task.id]);
        let pos = 0;
        for (const item of input.checklist) {
          await client.query("INSERT INTO checklist_items (task_id, text, done, position) VALUES ($1,$2,$3,$4)", [
            task.id,
            item.text,
            item.done ?? false,
            pos++,
          ]);
        }
      }
      return res2.rows[0];
    });
    await logActivity(req.user!.orgId, req.user!.id, "task", task.id, "updated", { fields: Object.keys(input) });
    if (input.status && input.status !== task.status) {
      const assignees = await query<any>("SELECT user_id FROM task_assignees WHERE task_id = $1", [task.id]);
      for (const a of assignees) {
        if (a.user_id === req.user!.id) continue;
        await notify({
          userId: a.user_id,
          category: "status",
          title: `Status changed: ${updated.title}`,
          body: `Status is now ${input.status}.`,
          entityType: "task",
          entityId: task.id,
        });
      }
    }
    res.json({ task: (await enrich([updated]))[0] });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/duplicate", requirePermission("task:create"), async (req, res, next) => {
  try {
    const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!task) throw notFound("Task not found");
    const copy = await createTask(req.user!.orgId, req.user!.id, {
      title: `${task.title} (copy)`,
      description: task.description,
      priority: task.priority,
      projectId: task.project_id,
      dueDate: task.due_date,
      estimatedMinutes: task.estimated_minutes,
    });
    res.status(201).json({ task: (await enrich([copy]))[0] });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/archive", requirePermission("task:edit"), async (req, res, next) => {
  try {
    const task = await queryOne<any>(
      "UPDATE tasks SET archived = true, version = version + 1, updated_at = now() WHERE id = $1 AND org_id = $2 RETURNING *",
      [req.params.id, req.user!.orgId]
    );
    if (!task) throw notFound("Task not found");
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", requirePermission("task:delete"), async (req, res, next) => {
  try {
    const task = await queryOne<any>(
      "UPDATE tasks SET deleted_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND org_id = $2 RETURNING *",
      [req.params.id, req.user!.orgId]
    );
    if (!task) throw notFound("Task not found");
    await logActivity(req.user!.orgId, req.user!.id, "task", task.id, "deleted", {});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/comments", requirePermission("task:edit"), validateBody(z.object({ body: z.string().min(1).max(20000) })), async (req, res, next) => {
  try {
    const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!task) throw notFound("Task not found");
    const comment = await queryOne<any>(
      "INSERT INTO task_comments (task_id, user_id, body) VALUES ($1,$2,$3) RETURNING *",
      [task.id, req.user!.id, req.body.body]
    );
    await query("UPDATE tasks SET updated_at = now(), version = version + 1 WHERE id = $1", [task.id]);
    const watchers = await query<any>(
      "SELECT user_id FROM task_assignees WHERE task_id = $1 UNION SELECT user_id FROM task_collaborators WHERE task_id = $1",
      [task.id]
    );
    for (const w of watchers) {
      if (w.user_id === req.user!.id) continue;
      await notify({
        userId: w.user_id,
        category: "comment",
        title: `New comment on: ${task.title}`,
        body: req.body.body.slice(0, 200),
        entityType: "task",
        entityId: task.id,
      });
    }
    res.status(201).json({ comment });
  } catch (err) {
    next(err);
  }
});

router.get("/:id/activity", async (req, res, next) => {
  try {
    const rows = await query<any>(
      "SELECT * FROM activity_log WHERE org_id = $1 AND entity_type = 'task' AND entity_id = $2 ORDER BY created_at DESC LIMIT 200",
      [req.user!.orgId, req.params.id]
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

export default router;
