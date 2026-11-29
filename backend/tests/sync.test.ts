import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("sync", () => {
  it("pulls changes since a timestamp", async () => {
    const { accessToken } = await registerOrg();
    await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Sync me" });
    const pull = await request(app).get("/api/sync/pull?since=1970-01-01T00:00:00.000Z").set(auth(accessToken));
    expect(pull.status).toBe(200);
    expect(pull.body.tasks).toHaveLength(1);
    expect(pull.body.serverTime).toBeTruthy();
    const empty = await request(app).get(`/api/sync/pull?since=${pull.body.serverTime}`).set(auth(accessToken));
    expect(empty.body.tasks).toHaveLength(0);
  });

  it("pushes mutations and reports conflicts without overwriting", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Original" });
    const task = created.body.task;
    // Server advances the version first.
    await request(app).patch(`/api/tasks/${task.id}`).set(auth(accessToken)).send({ title: "Server edit" });
    const push = await request(app)
      .post("/api/sync/push")
      .set(auth(accessToken))
      .send({ tasks: [{ id: task.id, baseVersion: task.version, fields: { title: "Offline edit" } }] });
    expect(push.status).toBe(200);
    expect(push.body.results[0].status).toBe("conflict");
    expect(push.body.results[0].serverTask.title).toBe("Server edit");
    // Fresh push with the right version applies.
    const push2 = await request(app)
      .post("/api/sync/push")
      .set(auth(accessToken))
      .send({ tasks: [{ id: task.id, baseVersion: push.body.results[0].serverVersion, fields: { title: "Offline edit" } }] });
    expect(push2.body.results[0].status).toBe("applied");
  });
  it("rejects viewer mutations, unknown fields and workflow bypass attempts", async () => {
    const owner = await registerOrg();
    await request(app).post("/api/org/users").set(auth(owner.accessToken)).send({ email: "viewer@test.local", name: "V", password: "password123", role: "viewer" });
    const login = await request(app).post("/api/auth/login").send({ email: "viewer@test.local", password: "password123" });
    const created = await request(app).post("/api/tasks").set(auth(owner.accessToken)).send({ title: "Protected" });
    const item = { id: created.body.task.id, baseVersion: 1, fields: { title: "Changed" } };
    const denied = await request(app).post("/api/sync/push").set(auth(login.body.accessToken)).send({ tasks: [item] });
    expect(denied.status).toBe(403);
    const invalid = await request(app).post("/api/sync/push").set(auth(owner.accessToken)).send({ tasks: [{ ...item, fields: { title: "Changed", creator_id: "x" } }] });
    expect(invalid.status).toBe(422);
    const bypass = await request(app).post("/api/sync/push").set(auth(owner.accessToken)).send({ requests: [item] });
    expect(bypass.status).toBe(422);
  });

});
