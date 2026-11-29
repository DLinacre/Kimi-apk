import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { z } from "zod";

const router = Router();
router.use(requireAuth);

/** Home dashboard: every figure is a live SQL aggregate over real data. */
router.get("/", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const me = req.user!.id;
    const [assigned, created, overdue, dueToday, dueWeek, completed, pendingRequests, awaitingApproval, blocked, upcoming, milestones, priorityTasks, projectProgress, recentActivity, unread] =
      await Promise.all([
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.deleted_at IS NULL AND t.archived = false AND t.status NOT IN ('completed','cancelled')`,
          [org, me]
        ),
        queryOne<any>(
          "SELECT count(*)::int AS c FROM tasks WHERE org_id = $1 AND creator_id = $2 AND deleted_at IS NULL AND archived = false",
          [org, me]
        ),
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.due_date < now() AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL`,
          [org, me]
        ),
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.due_date::date = $3::date AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL`,
          [org, me, new Date().toISOString().slice(0, 10)]
        ),
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.due_date BETWEEN now() AND now() + interval '7 days' AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL`,
          [org, me]
        ),
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.status = 'completed' AND t.deleted_at IS NULL`,
          [org, me]
        ),
        queryOne<any>(
          "SELECT count(*)::int AS c FROM requests WHERE org_id = $1 AND assignee_id = $2 AND status NOT IN ('completed','approved','rejected','cancelled') AND deleted_at IS NULL",
          [org, me]
        ),
        queryOne<any>(
          "SELECT count(*)::int AS c FROM requests WHERE org_id = $1 AND status = 'pending' AND deleted_at IS NULL",
          [org]
        ),
        queryOne<any>(
          `SELECT count(*)::int AS c FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.status = 'blocked' AND t.deleted_at IS NULL`,
          [org, me]
        ),
        query<any>(
          `SELECT id, title, due_date, priority, status FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.due_date >= now() AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL
           ORDER BY t.due_date ASC LIMIT 10`,
          [org, me]
        ),
        query<any>(
          `SELECT id, title, due_date FROM tasks WHERE org_id = $1 AND due_date >= now() AND status NOT IN ('completed','cancelled') AND deleted_at IS NULL
           ORDER BY due_date ASC LIMIT 10`,
          [org]
        ),
        query<any>(
          `SELECT id, title, priority, due_date FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id
           WHERE t.org_id = $1 AND ta.user_id = $2 AND t.priority IN ('high','urgent') AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL
           ORDER BY t.due_date ASC NULLS LAST LIMIT 10`,
          [org, me]
        ),
        query<any>(
          `SELECT p.id, p.name,
             count(t.id)::int AS total,
             count(*) FILTER (WHERE t.status = 'completed')::int AS completed
           FROM projects p LEFT JOIN tasks t ON t.project_id = p.id AND t.deleted_at IS NULL AND t.archived = false
           WHERE p.org_id = $1 GROUP BY p.id ORDER BY p.name`,
          [org]
        ),
        query<any>(
          "SELECT * FROM activity_log WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20",
          [org]
        ),
        queryOne<any>("SELECT count(*)::int AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL", [me]),
      ]);
    const workload = await query<any>(
      `SELECT u.id, u.name, u.email, count(t.id)::int AS open_tasks
       FROM users u LEFT JOIN task_assignees ta ON ta.user_id = u.id
       LEFT JOIN tasks t ON t.id = ta.task_id AND t.status NOT IN ('completed','cancelled') AND t.deleted_at IS NULL
       WHERE u.org_id = $1 AND u.deleted_at IS NULL GROUP BY u.id ORDER BY open_tasks DESC`,
      [org]
    );
    res.json({
      cards: {
        assignedToMe: assigned!.c,
        createdByMe: created!.c,
        overdue: overdue!.c,
        dueToday: dueToday!.c,
        dueThisWeek: dueWeek!.c,
        completedByMe: completed!.c,
        pendingRequests: pendingRequests!.c,
        awaitingApproval: awaitingApproval!.c,
        blocked: blocked!.c,
        unreadNotifications: unread!.c,
      },
      upcomingDeadlines: upcoming,
      milestones,
      priorityTasks,
      projectProgress: projectProgress.map((p: any) => ({
        ...p,
        percent: p.total ? Math.round((p.completed / p.total) * 100) : 0,
      })),
      teamWorkload: workload,
      recentActivity,
      empty: assigned!.c === 0 && created!.c === 0 && pendingRequests!.c === 0,
    });
  } catch (err) {
    next(err);
  }
});

// ---- Dashboard layouts (saved, per-user) ----
router.get("/layouts", async (req, res, next) => {
  try {
    const rows = await query<any>("SELECT * FROM dashboard_layouts WHERE user_id = $1 ORDER BY is_default DESC, updated_at DESC", [
      req.user!.id,
    ]);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/layouts",
  validateBody(z.object({ name: z.string().min(1).max(120), layout: z.array(z.any()), isDefault: z.boolean().optional() })),
  async (req, res, next) => {
    try {
      if (req.body.isDefault) {
        await query("UPDATE dashboard_layouts SET is_default = false WHERE user_id = $1", [req.user!.id]);
      }
      const row = await queryOne<any>(
        "INSERT INTO dashboard_layouts (user_id, name, layout, is_default) VALUES ($1,$2,$3,$4) RETURNING *",
        [req.user!.id, req.body.name, JSON.stringify(req.body.layout), req.body.isDefault ?? false]
      );
      res.status(201).json({ layout: row });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/layouts/:id", async (req, res, next) => {
  try {
    await query("DELETE FROM dashboard_layouts WHERE id = $1 AND user_id = $2", [req.params.id, req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
