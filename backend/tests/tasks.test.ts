import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("tasks", () => {
  it("creates, reads, updates and completes a task", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app)
      .post("/api/tasks")
      .set(auth(accessToken))
      .send({ title: "Write report", priority: "high", dueDate: new Date(Date.now() + 86400000).toISOString() });
    expect(created.status).toBe(201);
    const id = created.body.task.id;
    expect(created.body.task.status).toBe("pending");

    const updated = await request(app)
      .patch(`/api/tasks/${id}`)
      .set(auth(accessToken))
      .send({ status: "completed", progress: 100 });
    expect(updated.status).toBe(200);
    expect(updated.body.task.status).toBe("completed");
    expect(updated.body.task.completed_at).toBeTruthy();
    expect(updated.body.task.version).toBe(2);
  });

  it("returns 409 on stale baseVersion (no silent overwrite)", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "T" });
    const id = created.body.task.id;
    await request(app).patch(`/api/tasks/${id}`).set(auth(accessToken)).send({ title: "T2" });
    const stale = await request(app)
      .patch(`/api/tasks/${id}`)
      .set(auth(accessToken))
      .send({ title: "T3", baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("CONFLICT");
  });

  it("supports bulk create, duplicate, archive and search", async () => {
    const { accessToken } = await registerOrg();
    const bulk = await request(app)
      .post("/api/tasks/bulk")
      .set(auth(accessToken))
      .send({ tasks: [{ title: "Alpha task" }, { title: "Beta task", priority: "urgent" }] });
    expect(bulk.status).toBe(201);
    expect(bulk.body.count).toBe(2);

    const search = await request(app).get("/api/tasks?search=alpha").set(auth(accessToken));
    expect(search.body.total).toBe(1);

    const dup = await request(app).post(`/api/tasks/${bulk.body.data[0].id}/duplicate`).set(auth(accessToken));
    expect(dup.status).toBe(201);
    expect(dup.body.task.title).toContain("(copy)");

    const archived = await request(app).post(`/api/tasks/${bulk.body.data[0].id}/archive`).set(auth(accessToken));
    expect(archived.body.task.archived).toBe(true);
  });

  it("adds comments and checklist items", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app)
      .post("/api/tasks")
      .set(auth(accessToken))
      .send({ title: "With checklist", checklist: [{ text: "Step 1" }, { text: "Step 2", done: true }] });
    expect(created.body.task.checklist).toHaveLength(2);
    const comment = await request(app)
      .post(`/api/tasks/${created.body.task.id}/comments`)
      .set(auth(accessToken))
      .send({ body: "Looks good" });
    expect(comment.status).toBe(201);
  });

  it("isolates organisations: another org cannot see the task", async () => {
    const a = await registerOrg("Org A", "a@test.local");
    const b = await registerOrg("Org B", "b@test.local");
    const created = await request(app).post("/api/tasks").set(auth(a.accessToken)).send({ title: "Secret A" });
    const seen = await request(app).get(`/api/tasks/${created.body.task.id}`).set(auth(b.accessToken));
    expect(seen.status).toBe(404);
    const list = await request(app).get("/api/tasks").set(auth(b.accessToken));
    expect(list.body.total).toBe(0);
  });
});
