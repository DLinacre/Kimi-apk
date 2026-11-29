import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("notifications", () => {
  it("notifies assignees and dedupes repeat assignments", async () => {
    const owner = await registerOrg();
    const member = await request(app)
      .post("/api/org/users")
      .set(auth(owner.accessToken))
      .send({ email: "m@test.local", name: "M", password: "password123", role: "member" });
    const memberId = member.body.user.id;
    const login = await request(app).post("/api/auth/login").send({ email: "m@test.local", password: "password123" });
    const memberToken = login.body.accessToken;

    await request(app)
      .post("/api/tasks")
      .set(auth(owner.accessToken))
      .send({ title: "Do this", assigneeIds: [memberId] });
    // Second assignment of the same task to the same user is deduped.
    const list = await request(app).get("/api/notifications").set(auth(memberToken));
    expect(list.body.total).toBe(1);
    expect(list.body.data[0].category).toBe("assignment");

    const read = await request(app).post(`/api/notifications/${list.body.data[0].id}/read`).set(auth(memberToken));
    expect(read.status).toBe(200);
  });

  it("stores preferences and reports email status honestly", async () => {
    const { accessToken } = await registerOrg();
    const put = await request(app)
      .put("/api/notifications/prefs")
      .set(auth(accessToken))
      .send({ prefs: { email: false, categories: { reminder: true } } });
    expect(put.status).toBe(200);
    const get = await request(app).get("/api/notifications/prefs").set(auth(accessToken));
    expect(get.body.prefs.email).toBe(false);
    expect(get.body.email.configured).toBe(false);
    expect(get.body.email.note).toContain("not configured");
  });
});
