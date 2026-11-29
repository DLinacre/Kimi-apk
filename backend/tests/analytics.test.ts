import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("analytics", () => {
  it("honestly reports no data when empty", async () => {
    const { accessToken } = await registerOrg();
    const res = await request(app).get("/api/analytics").set(auth(accessToken));
    expect(res.status).toBe(200);
    expect(res.body.hasData).toBe(false);
    expect(res.body.note).toContain("No task data");
    expect(res.body.completionRate).toBe(0);
  });

  it("computes real completion rates", async () => {
    const { accessToken } = await registerOrg();
    const a = await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "A" });
    const b = await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "B" });
    await request(app).patch(`/api/tasks/${a.body.task.id}`).set(auth(accessToken)).send({ status: "completed" });
    const res = await request(app).get("/api/analytics").set(auth(accessToken));
    expect(res.body.hasData).toBe(true);
    expect(res.body.total).toBe(2);
    expect(res.body.completed).toBe(1);
    expect(res.body.completionRate).toBe(50);
    expect(res.body.tasksByStatus).toContainEqual(expect.objectContaining({ status: "completed", c: 1 }));
  });

  it("dashboard aggregates reflect real data", async () => {
    const { accessToken, user } = await registerOrg();
    await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Due soon", dueDate: new Date(Date.now() + 3600000).toISOString(), assigneeIds: [user.id] });
    const res = await request(app).get("/api/dashboard").set(auth(accessToken));
    expect(res.status).toBe(200);
    expect(res.body.cards.dueToday).toBe(1);
    expect(res.body.cards.dueThisWeek).toBe(1);
  });
});
