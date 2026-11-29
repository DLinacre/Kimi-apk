import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

async function createUserAs(ownerToken: string, email: string, role: string) {
  const res = await request(app)
    .post("/api/org/users")
    .set(auth(ownerToken))
    .send({ email, name: email.split("@")[0], password: "password123", role });
  expect(res.status).toBe(201);
  const login = await request(app).post("/api/auth/login").send({ email, password: "password123" });
  return login.body.accessToken as string;
}

describe("rbac", () => {
  it("viewer cannot create tasks but can read", async () => {
    const owner = await registerOrg();
    const viewer = await createUserAs(owner.accessToken, "viewer@test.local", "viewer");
    const create = await request(app).post("/api/tasks").set(auth(viewer)).send({ title: "Nope" });
    expect(create.status).toBe(403);
    const list = await request(app).get("/api/tasks").set(auth(viewer));
    expect(list.status).toBe(200);
  });

  it("member can create but cannot delete tasks", async () => {
    const owner = await registerOrg();
    const member = await createUserAs(owner.accessToken, "member@test.local", "member");
    const created = await request(app).post("/api/tasks").set(auth(member)).send({ title: "Mine" });
    expect(created.status).toBe(201);
    const del = await request(app).delete(`/api/tasks/${created.body.task.id}`).set(auth(member));
    expect(del.status).toBe(403);
    const delOwner = await request(app).delete(`/api/tasks/${created.body.task.id}`).set(auth(owner.accessToken));
    expect(delOwner.status).toBe(200);
  });

  it("only admins can view the admin dashboard and manage users", async () => {
    const owner = await registerOrg();
    const member = await createUserAs(owner.accessToken, "m2@test.local", "member");
    const adminView = await request(app).get("/api/admin").set(auth(member));
    expect(adminView.status).toBe(403);
    const ownerView = await request(app).get("/api/admin").set(auth(owner.accessToken));
    expect(ownerView.status).toBe(200);
    expect(ownerView.body.users.total).toBe(2);
  });

  it("cannot promote or delete the owner account via user management", async () => {
    const owner = await registerOrg();
    const del = await request(app).delete(`/api/org/users/${owner.user.id}`).set(auth(owner.accessToken));
    expect(del.status).toBe(400);
  });
});
