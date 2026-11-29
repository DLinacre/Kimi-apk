import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb, pool } from "./setup";
import { processDueJobs, enqueueJob, nextRecurrenceDate } from "../src/services/jobs";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("jobs & recurrence", () => {
  it("computes next recurrence dates", () => {
    const next = nextRecurrenceDate("2026-01-01T00:00:00.000Z", { interval: 2, unit: "weeks" });
    expect(next!.toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });

  it("generates recurring instances without duplication", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app)
      .post("/api/tasks")
      .set(auth(accessToken))
      .send({ title: "Weekly standup", dueDate: "2026-01-01T09:00:00.000Z", recurrence: { interval: 1, unit: "weeks" } });
    const taskId = created.body.task.id;
    await enqueueJob("recurrence_generate", { taskId }, new Date("2026-01-01T09:00:00.000Z"));
    await processDueJobs();
    await processDueJobs(); // second run must not duplicate
    const rows = await pool.query("SELECT id, parent_id, due_date FROM tasks WHERE parent_id = $1", [taskId]);
    expect(rows.rows).toHaveLength(1);
  });

  it("sends overdue notifications via the worker", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app)
      .post("/api/tasks")
      .set(auth(accessToken))
      .send({ title: "Late task", dueDate: new Date(Date.now() - 86400000).toISOString(), assigneeIds: [] });
    await pool.query("INSERT INTO task_assignees (task_id, user_id) VALUES ($1, $2)", [created.body.task.id, created.body.task.creator_id]);
    await enqueueJob("overdue_scan", {}, new Date());
    await processDueJobs();
    const notes = await pool.query("SELECT * FROM notifications WHERE category = 'overdue'");
    expect(notes.rows.length).toBeGreaterThan(0);
  });
});
