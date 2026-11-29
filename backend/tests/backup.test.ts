import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("backup", () => {
  it("exports encrypted and restores without plaintext leakage", async () => {
    const { accessToken } = await registerOrg();
    await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Backup me" });
    const exp = await request(app).post("/api/backup/export").set(auth(accessToken)).send({ passphrase: "correct horse battery" });
    expect(exp.status).toBe(200);
    expect(exp.body.encrypted.alg).toBe("aes-256-gcm");
    expect(JSON.stringify(exp.body)).not.toContain("Backup me");

    const wrong = await request(app)
      .post("/api/backup/restore")
      .set(auth(accessToken))
      .send({ passphrase: "wrong passphrase", backup: exp.body.encrypted });
    expect(wrong.status).toBe(400);

    const right = await request(app)
      .post("/api/backup/restore")
      .set(auth(accessToken))
      .send({ passphrase: "correct horse battery", backup: exp.body.encrypted });
    expect(right.status).toBe(200);
    expect(right.body.ok).toBe(true);
  });

  it("requires backup:manage permission", async () => {
    const owner = await registerOrg();
    const member = await request(app)
      .post("/api/org/users")
      .set(auth(owner.accessToken))
      .send({ email: "m@test.local", name: "M", password: "password123", role: "member" });
    const login = await request(app).post("/api/auth/login").send({ email: "m@test.local", password: "password123" });
    const res = await request(app).post("/api/backup/export").set(auth(login.body.accessToken)).send({ passphrase: "password123" });
    expect(res.status).toBe(403);
  });
});
