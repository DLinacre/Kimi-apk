import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { parsePage, pageEnvelope } from "../utils/pagination";
import { emailStatus } from "../services/email";
import { aiStatus } from "../services/ai";

const router = Router();
router.use(requireAuth, requirePermission("admin:view"));

router.get("/", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const [users, tasks, requests, notifications, jobs, audit, storage] = await Promise.all([
      queryOne<any>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE last_active_at > now() - interval '7 days')::int AS active_7d,
                count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new_7d
         FROM users WHERE org_id = $1 AND deleted_at IS NULL`,
        [org]
      ),
      queryOne<any>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'completed')::int AS completed,
                count(*) FILTER (WHERE due_date < now() AND status NOT IN ('completed','cancelled'))::int AS overdue
         FROM tasks WHERE org_id = $1 AND deleted_at IS NULL`,
        [org]
      ),
      queryOne<any>(
        "SELECT count(*)::int AS total, count(*) FILTER (WHERE status NOT IN ('completed','approved','rejected','cancelled'))::int AS open FROM requests WHERE org_id = $1 AND deleted_at IS NULL",
        [org]
      ),
      queryOne<any>("SELECT count(*)::int AS total FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.org_id = $1", [org]),
      query<any>(
        "SELECT status, count(*)::int AS c FROM jobs GROUP BY status"
      ),
      query<any>("SELECT * FROM audit_log WHERE org_id = $1 ORDER BY created_at DESC LIMIT 50", [org]),
      queryOne<any>(
        `SELECT (SELECT count(*)::int FROM attachments a WHERE a.org_id = $1) AS attachments,
                (SELECT COALESCE(sum(size_bytes),0)::bigint FROM attachments a WHERE a.org_id = $1) AS bytes`,
        [org]
      ),
    ]);
    const failedJobs = await query<any>("SELECT * FROM jobs WHERE status = 'failed' ORDER BY created_at DESC LIMIT 20");
    res.json({
      users,
      tasks,
      requests,
      notifications,
      jobsByStatus: jobs,
      failedJobs,
      storage: { attachments: storage!.attachments, bytes: Number(storage!.bytes) },
      recentAudit: audit,
      email: emailStatus(),
      ai: aiStatus(),
      health: { ok: true, time: new Date().toISOString() },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/audit", async (req, res, next) => {
  try {
    const p = parsePage(req.query);
    const totalRow = await queryOne<any>("SELECT count(*)::int AS c FROM audit_log WHERE org_id = $1", [req.user!.orgId]);
    const rows = await query<any>(
      "SELECT * FROM audit_log WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
      [req.user!.orgId, p.pageSize, p.offset]
    );
    res.json(pageEnvelope(rows, totalRow!.c, p));
  } catch (err) {
    next(err);
  }
});

export default router;
