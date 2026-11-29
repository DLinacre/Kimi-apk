import { Router } from "express";
import { query } from "../db";
import { requireAuth } from "../middleware/auth";

const router = Router();
router.use(requireAuth);

function medianOf(values: number[]): number | null {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return Math.round(nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2);
}

/**
 * Real analytics over actual database rows. When there is no data the
 * response says so explicitly (hasData: false) instead of fabricating
 * numbers.
 */
router.get("/", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const q = req.query as any;
    const from = q.from || "1970-01-01T00:00:00.000Z";
    const to = q.to || new Date().toISOString();
    const params: any[] = [org, from, to];
    let idx = 3;
    const filters: string[] = [];
    const add = (cond: string, val: any) => {
      params.push(val);
      filters.push(cond.replace("?", `$${++idx}`));
    };
    if (q.userId) add("EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = ?)", q.userId);
    if (q.projectId) add("t.project_id = ?", q.projectId);
    if (q.status) add("t.status = ?", q.status);
    if (q.priority) add("t.priority = ?", q.priority);
    const filterSql = filters.length ? ` AND ${filters.join(" AND ")}` : "";

    const [completion, avgTime, medianTime, overdueRate, onTime, byDay, byStatus, byPriority, byProject, reqByStatus, reqByPriority, workload, reqResolution] =
      await Promise.all([
        query<any>(
          `SELECT COALESCE(sum(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
                  count(*)::int AS total
           FROM tasks t
           WHERE t.org_id = $1 AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}`,
          params
        ),
        query<any>(
          `SELECT avg(extract(epoch FROM t.completed_at) - extract(epoch FROM t.created_at)) AS avg_seconds
           FROM tasks t
           WHERE t.org_id = $1 AND t.status = 'completed' AND t.completed_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}`,
          params
        ),
        query<any>(
          `SELECT (extract(epoch FROM t.completed_at) - extract(epoch FROM t.created_at)) AS secs
           FROM tasks t
           WHERE t.org_id = $1 AND t.status = 'completed' AND t.completed_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}`,
          params
        ),
        query<any>(
          `SELECT COALESCE(sum(CASE WHEN t.due_date < now() AND t.status NOT IN ('completed','cancelled') THEN 1 ELSE 0 END), 0)::int AS overdue,
                  count(*)::int AS total
           FROM tasks t
           WHERE t.org_id = $1 AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}`,
          params
        ),
        query<any>(
          `SELECT COALESCE(sum(CASE WHEN t.completed_at <= t.due_date THEN 1 ELSE 0 END), 0)::int AS on_time,
                  COALESCE(sum(CASE WHEN t.completed_at > t.due_date THEN 1 ELSE 0 END), 0)::int AS late,
                  count(*)::int AS with_due
           FROM tasks t
           WHERE t.org_id = $1 AND t.status = 'completed' AND t.due_date IS NOT NULL AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}`,
          params
        ),
        query<any>(
          `SELECT t.completed_at::date AS day, count(*)::int AS completed
           FROM tasks t
           WHERE t.org_id = $1 AND t.status = 'completed' AND t.completed_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql}
           GROUP BY day ORDER BY day`,
          params
        ),
        query<any>(
          `SELECT t.status, count(*)::int AS c FROM tasks t
           WHERE t.org_id = $1 AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql} GROUP BY t.status`,
          params
        ),
        query<any>(
          `SELECT t.priority, count(*)::int AS c FROM tasks t
           WHERE t.org_id = $1 AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql} GROUP BY t.priority`,
          params
        ),
        query<any>(
          `SELECT p.name AS project, count(*)::int AS c FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE t.org_id = $1 AND t.project_id IS NOT NULL AND t.created_at BETWEEN $2 AND $3 AND t.deleted_at IS NULL${filterSql} GROUP BY p.name`,
          params
        ),
        query<any>(
          "SELECT status, count(*)::int AS c FROM requests WHERE org_id = $1 AND created_at BETWEEN $2 AND $3 AND deleted_at IS NULL GROUP BY status",
          [org, from, to]
        ),
        query<any>(
          "SELECT priority, count(*)::int AS c FROM requests WHERE org_id = $1 AND created_at BETWEEN $2 AND $3 AND deleted_at IS NULL GROUP BY priority",
          [org, from, to]
        ),
        query<any>(
          `SELECT u.id, u.name FROM users u WHERE u.org_id = $1 AND u.deleted_at IS NULL`,
          [org]
        ),
        query<any>(
          `SELECT avg(extract(epoch FROM completed_at) - extract(epoch FROM created_at)) AS avg_seconds, count(*)::int AS resolved
           FROM requests WHERE org_id = $1 AND completed_at IS NOT NULL AND completed_at BETWEEN $2 AND $3 AND deleted_at IS NULL`,
          [org, from, to]
        ),
      ]);

    const workloadCounts = await query<any>(
      `SELECT ta.user_id, count(*)::int AS open_tasks FROM task_assignees ta
       JOIN tasks t ON t.id = ta.task_id WHERE t.org_id = $1 AND t.status NOT IN ('completed','cancelled')
       AND t.deleted_at IS NULL GROUP BY ta.user_id`, [org]
    );
    const workloadByUser = workload.map((u: any) => ({ name: u.name, open_tasks: workloadCounts.find((c: any) => c.user_id === u.id)?.open_tasks ?? 0 }));
    const c = completion[0];
    const total = c.total ?? 0;
    const hasData = total > 0;
    const completionRate = total ? Math.round((c.completed / total) * 1000) / 10 : 0;
    const orow = overdueRate[0];
    const overduePct = orow.total ? Math.round((orow.overdue / orow.total) * 1000) / 10 : 0;
    const ot = onTime[0];
    const onTimePct = ot.with_due ? Math.round((ot.on_time / ot.with_due) * 1000) / 10 : 0;

    res.json({
      range: { from, to },
      hasData,
      note: hasData ? null : "No task data in the selected range. Analytics are computed from real records only — create or complete tasks to see figures here.",
      completionRate,
      completed: c.completed,
      total,
      avgCompletionSeconds: avgTime[0].avg_seconds ? Math.round(Number(avgTime[0].avg_seconds)) : null,
      medianCompletionSeconds: medianOf(medianTime.map((r: any) => Number(r.secs))),
      overdueRate: overduePct,
      onTimeRate: onTimePct,
      completedPerDay: byDay,
      tasksByStatus: byStatus,
      tasksByPriority: byPriority,
      workloadByProject: byProject,
      requestsByStatus: reqByStatus,
      requestsByPriority: reqByPriority,
      workloadByUser,
      requestResolutionSeconds: reqResolution[0].avg_seconds ? Math.round(Number(reqResolution[0].avg_seconds)) : null,
      requestsResolved: reqResolution[0].resolved,
      bottleneck: byStatus.length
        ? byStatus.reduce((a: any, b: any) => (b.c > a.c ? b : a))
        : null,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
