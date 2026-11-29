import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("auth", () => {
  it("registers an organisation and owner", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ orgName: "Acme", name: "Ada", email: "ada@acme.test", password: "password123" });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("owner");
    expect(res.body.accessToken).toBeTruthy();
  });

  it("rejects weak passwords", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ orgName: "Acme", name: "Ada", email: "ada@acme.test", password: "short" });
    expect(res.status).toBe(422);
  });

  it("logs in and rejects wrong passwords", async () => {
    await registerOrg();
    const ok = await request(app).post("/api/auth/login").send({ email: "owner@test.local", password: "password123" });
    expect(ok.status).toBe(200);
    const bad = await request(app).post("/api/auth/login").send({ email: "owner@test.local", password: "wrong-password" });
    expect(bad.status).toBe(401);
  });

  it("rotates refresh tokens and revokes the old one", async () => {
    const { refreshToken } = await registerOrg();
    const refreshed = await request(app).post("/api/auth/refresh").send({ refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(refreshToken);
    const replay = await request(app).post("/api/auth/refresh").send({ refreshToken });
    expect(replay.status).toBe(401);
  });

  it("completes the password reset flow", async () => {
    await registerOrg();
    const forgot = await request(app).post("/api/auth/forgot-password").send({ email: "owner@test.local" });
    expect(forgot.status).toBe(200);
    expect(forgot.body.devToken).toBeTruthy();
    const reset = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: forgot.body.devToken, password: "newpassword456" });
    expect(reset.status).toBe(200);
    const login = await request(app).post("/api/auth/login").send({ email: "owner@test.local", password: "newpassword456" });
    expect(login.status).toBe(200);
  });

  it("requires auth for /me", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
    const { accessToken } = await registerOrg();
    const me = await request(app).get("/api/auth/me").set(auth(accessToken));
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("owner@test.local");
  });
  it("rejects refresh tokens as access tokens and revokes access on logout", async () => {
    const session = await registerOrg();
    const refreshAsAccess = await request(app).get("/api/auth/me").set(auth(session.refreshToken));
    expect(refreshAsAccess.status).toBe(401);
    const logout = await request(app).post("/api/auth/logout").set(auth(session.accessToken)).send({ sessionId: session.sessionId });
    expect(logout.status).toBe(200);
    const revoked = await request(app).get("/api/auth/me").set(auth(session.accessToken));
    expect(revoked.status).toBe(401);
  });

});
