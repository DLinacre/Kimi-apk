import { query, queryOne } from "../db";
import { notify } from "./notify";

/**
 * DB-backed job queue. Jobs survive restarts because they live in Postgres.
 * The worker polls every 30s and processes due jobs with retry + dedup.
 */

export async function enqueueJob(type: string, payload: any, runAt?: Date): Promise<any> {
  return queryOne(
    "INSERT INTO jobs (type, payload, run_at) VALUES ($1,$2,$3) RETURNING *",
    [type, JSON.stringify(payload), runAt ?? new Date()]
  );
}

export async function processDueJobs(limit = 50): Promise<number> {
  const jobs = await query<any>(
    "SELECT * FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT $1",
    [limit]
  );
  let processed = 0;
  for (const job of jobs) {
    try {
      await runJob(job);
      await query("UPDATE jobs SET status = 'done', completed_at = now() WHERE id = $1", [job.id]);
      processed++;
    } catch (err: any) {
      const attempts = (job.attempts ?? 0) + 1;
      if (attempts >= 5) {
        await query("UPDATE jobs SET status = 'failed', attempts = $1, last_error = $2 WHERE id = $3", [
          attempts,
          String(err.message || err),
          job.id,
        ]);
      } else {
        const backoff = new Date(Date.now() + attempts * 60_000);
        await query("UPDATE jobs SET attempts = $1, last_error = $2, run_at = $3 WHERE id = $4", [
          attempts,
          String(err.message || err),
          backoff,
          job.id,
        ]);
      }
    }
  }
  return processed;
}

async function runJob(job: any) {
  const p = typeof job.payload === "string" ? JSON.parse(job.payload) : job.payload;
  switch (job.type) {
    case "task_reminder": {
      const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1", [p.taskId]);
      if (!task || task.status === "completed" || task.status === "cancelled") return;
      const assignees = await query<any>("SELECT user_id FROM task_assignees WHERE task_id = $1", [p.taskId]);
      for (const a of assignees) {
        await notify({
          userId: a.user_id,
          category: "reminder",
          title: `Reminder: ${task.title}`,
          body: task.due_date ? `Due ${new Date(task.due_date).toISOString()}` : "Reminder for your task.",
          entityType: "task",
          entityId: task.id,
          dedupKey: `reminder:${task.id}:${p.scheduledFor ?? job.id}`,
        });
      }
      break;
    }
    case "recurrence_generate": {
      const task = await queryOne<any>("SELECT * FROM tasks WHERE id = $1", [p.taskId]);
      if (!task || task.archived || task.deleted_at) return;
      const recurrence = typeof task.recurrence === "string" ? JSON.parse(task.recurrence) : task.recurrence;
      if (!recurrence?.interval) return;
      const nextDue = nextRecurrenceDate(task.due_date, recurrence);
      if (!nextDue) return;
      // Dedup: skip if an instance already exists for this due date.
      const existing = await queryOne<any>(
        "SELECT id FROM tasks WHERE parent_id = $1 AND due_date::date = $2::date AND deleted_at IS NULL LIMIT 1",
        [task.id, nextDue]
      );
      if (existing) return;
      const created = await queryOne<any>(
        `INSERT INTO tasks (org_id, title, description, status, priority, project_id, parent_id, creator_id, due_date, recurrence, estimated_minutes)
         VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [
          task.org_id,
          task.title,
          task.description,
          task.priority,
          task.project_id,
          task.id,
          task.creator_id,
          nextDue,
          JSON.stringify(recurrence),
          task.estimated_minutes,
        ]
      );
      const assignees = await query<any>("SELECT user_id FROM task_assignees WHERE task_id = $1", [task.id]);
      for (const a of assignees) {
        await query("INSERT INTO task_assignees (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [created.id, a.user_id]);
      }
      // Schedule the next generation.
      await enqueueJob("recurrence_generate", { taskId: task.id }, nextDue);
      break;
    }
    case "overdue_scan": {
      const overdue = await query<any>(
        `SELECT t.id, t.title, t.org_id, ta.user_id FROM tasks t
         JOIN task_assignees ta ON ta.task_id = t.id
         WHERE t.due_date < now() AND t.status NOT IN ('completed','cancelled') AND t.archived = false AND t.deleted_at IS NULL`
      );
      for (const row of overdue) {
        await notify({
          userId: row.user_id,
          category: "overdue",
          title: `Overdue: ${row.title}`,
          body: "This task is past its due date.",
          entityType: "task",
          entityId: row.id,
          dedupKey: `overdue:${row.id}:${new Date().toISOString().slice(0, 10)}`,
        });
      }
      break;
    }
    case "weekly_summary": {
      const users = await query<any>("SELECT id, email FROM users WHERE deleted_at IS NULL");
      for (const u of users) {
        await notify({
          userId: u.id,
          category: "summary",
          title: "Your weekly summary is ready",
          body: "Open the dashboard to see your week at a glance.",
          email: true,
          emailTo: u.email,
          dedupKey: `weekly:${u.id}:${new Date().toISOString().slice(0, 10)}`,
        });
      }
      break;
    }
    default:
      throw new Error(`Unknown job type: ${job.type}`);
  }
}

export function nextRecurrenceDate(due: string | null, recurrence: any): Date | null {
  if (!due) return null;
  const base = new Date(due);
  const interval = parseInt(recurrence.interval, 10) || 1;
  const unit = recurrence.unit || "days";
  const next = new Date(base);
  if (unit === "days") next.setDate(next.getDate() + interval);
  else if (unit === "weeks") next.setDate(next.getDate() + interval * 7);
  else if (unit === "months") next.setMonth(next.getMonth() + interval);
  else if (unit === "years") next.setFullYear(next.getFullYear() + interval);
  else next.setDate(next.getDate() + interval);
  return next;
}

let timer: NodeJS.Timeout | null = null;

export function startWorker() {
  if (timer) return;
  const tick = async () => {
    try {
      await processDueJobs();
      // Reschedule the daily overdue scan.
      const pending = await queryOne<any>(
        "SELECT id FROM jobs WHERE type = 'overdue_scan' AND status = 'pending' LIMIT 1"
      );
      if (!pending) {
        const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
        tomorrow.setHours(8, 0, 0, 0);
        await enqueueJob("overdue_scan", {}, tomorrow);
      }
    } catch (err) {
      console.error("[worker]", err);
    }
  };
  timer = setInterval(tick, 30_000);
  tick();
}

export function stopWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}
