import { Router } from "express";
import { z } from "zod";
import { query, queryOne, withTransaction } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { parsePage, pageEnvelope } from "../utils/pagination";
import { badRequest, conflict, notFound } from "../utils/errors";
import { logActivity, notify } from "../services/notify";

const router = Router();
router.use(requireAuth);

const requestSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(20000).optional(),
  type: z.string().min(1).max(80).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  workflowId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
});

router.post("/", requirePermission("request:create"), validateBody(requestSchema), async (req, res, next) => {
  try {
    const input = req.body;
    let stage: string | null = null;
    if (input.workflowId) {
      const wf = await queryOne<any>("SELECT * FROM workflows WHERE id = $1 AND org_id = $2", [input.workflowId, req.user!.orgId]);
      if (!wf) throw badRequest("Workflow not found in this organisation");
      const stages = typeof wf.stages === "string" ? JSON.parse(wf.stages) : wf.stages;
      stage = stages[0]?.id ?? null;
    }
    const row = await queryOne<any>(
      `INSERT INTO requests (org_id, title, description, type, priority, requester_id, assignee_id, workflow_id, current_stage, due_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        req.user!.orgId,
        input.title,
        input.description ?? null,
        input.type ?? "general",
        input.priority ?? "medium",
        req.user!.id,
        input.assigneeId ?? null,
        input.workflowId ?? null,
        stage,
        input.dueDate ?? null,
      ]
    );
    await logActivity(req.user!.orgId, req.user!.id, "request", row.id, "created", { title: row.title });
    if (input.assigneeId) {
      await notify({
        userId: input.assigneeId,
        category: "request_assignment",
        title: `Request assigned: ${row.title}`,
        entityType: "request",
        entityId: row.id,
        dedupKey: `req-assign:${row.id}:${input.assigneeId}`,
      });
    }
    res.status(201).json({ request: row });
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
    if (q.type) add("type = ?", q.type);
    if (q.priority) add("priority = ?", q.priority);
    if (q.assigneeId) add("assignee_id = ?", q.assigneeId);
    if (q.requesterId) add("requester_id = ?", q.requesterId);
    if (q.search) add("title ILIKE ? OR description ILIKE ?", `%${q.search}%`);
    const totalRow = await queryOne<any>(`SELECT count(*)::int AS c FROM requests WHERE ${where.join(" AND ")}`, params);
    params.push(p.pageSize, p.offset);
    const rows = await query<any>(
      `SELECT * FROM requests WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json(pageEnvelope(rows, totalRow!.c, p));
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT * FROM requests WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!row) throw notFound("Request not found");
    const comments = await query<any>("SELECT * FROM request_comments WHERE request_id = $1 ORDER BY created_at", [row.id]);
    const history = await query<any>(
      "SELECT * FROM activity_log WHERE org_id = $1 AND entity_type = 'request' AND entity_id = $2 ORDER BY created_at DESC LIMIT 200",
      [req.user!.orgId, row.id]
    );
    res.json({ request: row, comments, history });
  } catch (err) {
    next(err);
  }
});

const transitionSchema = z.object({
  toStatus: z.string().min(1).max(60).optional(),
  toStage: z.string().min(1).max(60).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  note: z.string().max(5000).optional(),
  baseVersion: z.number().int().optional(),
});

router.post("/:id/transition", requirePermission("request:create"), validateBody(transitionSchema), async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT * FROM requests WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!row) throw notFound("Request not found");
    const input = req.body;
    if (input.baseVersion !== undefined && input.baseVersion !== row.version) {
      throw conflict("Request was modified by someone else. Refresh and retry.", { serverVersion: row.version });
    }
    // Validate against workflow transitions when a workflow is attached.
    if (row.workflow_id && (input.toStage || input.toStatus)) {
      const wf = await queryOne<any>("SELECT * FROM workflows WHERE id = $1", [row.workflow_id]);
      if (wf) {
        const transitions = typeof wf.transitions === "string" ? JSON.parse(wf.transitions) : wf.transitions;
        const target = input.toStage ?? input.toStatus;
        const allowed = transitions
          .filter((t: any) => t.from === row.current_stage || t.from === row.status)
          .map((t: any) => t.to);
        if (allowed.length && !allowed.includes(target)) {
          throw badRequest(`Transition to '${target}' is not allowed from '${row.current_stage ?? row.status}'. Allowed: ${allowed.join(", ")}`);
        }
      }
    }
    const updated = await queryOne<any>(
      `UPDATE requests SET
        status = COALESCE($1, status), current_stage = COALESCE($2, current_stage),
        assignee_id = COALESCE($3, assignee_id),
        completed_at = CASE WHEN $1 IN ('completed','approved') THEN now() ELSE completed_at END,
        version = version + 1, updated_at = now()
       WHERE id = $4 RETURNING *`,
      [input.toStatus ?? null, input.toStage ?? null, input.assigneeId ?? null, row.id]
    );
    await logActivity(req.user!.orgId, req.user!.id, "request", row.id, "transition", {
      from: row.status,
      to: updated.status,
      stage: updated.current_stage,
      note: input.note ?? null,
    });
    const notifyTargets = new Set([row.requester_id, updated.assignee_id].filter(Boolean));
    for (const uid of notifyTargets) {
      if (uid === req.user!.id) continue;
      await notify({
        userId: uid,
        category: "request_status",
        title: `Request updated: ${updated.title}`,
        body: `Status is now ${updated.status}${updated.current_stage ? ` (${updated.current_stage})` : ""}.`,
        entityType: "request",
        entityId: row.id,
      });
    }
    res.json({ request: updated });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/approve", requirePermission("request:approve"), validateBody(z.object({ note: z.string().max(5000).optional() })), async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT * FROM requests WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!row) throw notFound("Request not found");
    const updated = await queryOne<any>(
      "UPDATE requests SET status = 'approved', completed_at = now(), version = version + 1, updated_at = now() WHERE id = $1 RETURNING *",
      [row.id]
    );
    await logActivity(req.user!.orgId, req.user!.id, "request", row.id, "approved", { note: req.body.note ?? null });
    if (row.requester_id && row.requester_id !== req.user!.id) {
      await notify({
        userId: row.requester_id,
        category: "approval",
        title: `Approved: ${row.title}`,
        entityType: "request",
        entityId: row.id,
      });
    }
    res.json({ request: updated });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/reject", requirePermission("request:approve"), validateBody(z.object({ note: z.string().max(5000).optional() })), async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT * FROM requests WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!row) throw notFound("Request not found");
    const updated = await queryOne<any>(
      "UPDATE requests SET status = 'rejected', version = version + 1, updated_at = now() WHERE id = $1 RETURNING *",
      [row.id]
    );
    await logActivity(req.user!.orgId, req.user!.id, "request", row.id, "rejected", { note: req.body.note ?? null });
    if (row.requester_id && row.requester_id !== req.user!.id) {
      await notify({
        userId: row.requester_id,
        category: "rejection",
        title: `Rejected: ${row.title}`,
        body: req.body.note ?? undefined,
        entityType: "request",
        entityId: row.id,
      });
    }
    res.json({ request: updated });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/comments", requirePermission("request:create"), validateBody(z.object({ body: z.string().min(1).max(20000) })), async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT * FROM requests WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [
      req.params.id,
      req.user!.orgId,
    ]);
    if (!row) throw notFound("Request not found");
    const comment = await queryOne<any>(
      "INSERT INTO request_comments (request_id, user_id, body) VALUES ($1,$2,$3) RETURNING *",
      [row.id, req.user!.id, req.body.body]
    );
    await query("UPDATE requests SET updated_at = now(), version = version + 1 WHERE id = $1", [row.id]);
    res.status(201).json({ comment });
  } catch (err) {
    next(err);
  }
});

// ---- Workflows (admin-configurable, no code changes needed) ----

const workflowSchema = z.object({
  name: z.string().min(1).max(200),
  stages: z.array(z.object({ id: z.string().min(1), label: z.string().min(1), approverRole: z.string().optional() })).min(1),
  transitions: z.array(z.object({ from: z.string().min(1), to: z.string().min(1), action: z.string().optional() })).default([]),
  active: z.boolean().optional(),
});

router.post("/workflows", requirePermission("workflow:manage"), validateBody(workflowSchema), async (req, res, next) => {
  try {
    const row = await queryOne<any>(
      "INSERT INTO workflows (org_id, name, stages, transitions, active) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [
        req.user!.orgId,
        req.body.name,
        JSON.stringify(req.body.stages),
        JSON.stringify(req.body.transitions),
        req.body.active ?? true,
      ]
    );
    res.status(201).json({ workflow: row });
  } catch (err) {
    next(err);
  }
});

router.get("/workflows", async (req, res, next) => {
  try {
    const rows = await query<any>("SELECT * FROM workflows WHERE org_id = $1 ORDER BY created_at DESC", [req.user!.orgId]);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.patch("/workflows/:id", requirePermission("workflow:manage"), validateBody(workflowSchema.partial()), async (req, res, next) => {
  try {
    const existing = await queryOne<any>("SELECT * FROM workflows WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!existing) throw notFound("Workflow not found");
    const input = req.body;
    const updated = await queryOne<any>(
      `UPDATE workflows SET name = COALESCE($1, name), stages = COALESCE($2, stages),
        transitions = COALESCE($3, transitions), active = COALESCE($4, active), updated_at = now()
       WHERE id = $5 RETURNING *`,
      [
        input.name ?? null,
        input.stages ? JSON.stringify(input.stages) : null,
        input.transitions ? JSON.stringify(input.transitions) : null,
        input.active ?? null,
        existing.id,
      ]
    );
    res.json({ workflow: updated });
  } catch (err) {
    next(err);
  }
});

export default router;
