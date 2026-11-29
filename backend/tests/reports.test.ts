import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("reports", () => {
  it("exports CSV with headers and PDF", async () => {
    const { accessToken } = await registerOrg();
    await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Report task" });
    const csv = await request(app).get("/api/reports/tasks.csv").set(auth(accessToken));
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("id,title,description,status,priority");
    expect(csv.text).toContain("Report task");
    const pdf = await request(app).get("/api/reports/tasks.pdf").set(auth(accessToken));
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
  });

  it("exports the calendar as ICS", async () => {
    const { accessToken } = await registerOrg();
    await request(app).post("/api/tasks").set(auth(accessToken)).send({ title: "Cal task", dueDate: new Date().toISOString() });
    const ics = await request(app).get("/api/calendar/export.ics").set(auth(accessToken));
    expect(ics.status).toBe(200);
    expect(ics.text).toContain("BEGIN:VCALENDAR");
    expect(ics.text).toContain("Cal task");
  });

  it("denies exports to viewers", async () => {
    const owner = await registerOrg();
    const viewer = await request(app)
      .post("/api/org/users")
      .set(auth(owner.accessToken))
      .send({ email: "v@test.local", name: "V", password: "password123", role: "viewer" });
    const login = await request(app).post("/api/auth/login").send({ email: "v@test.local", password: "password123" });
    const res = await request(app).get("/api/reports/tasks.csv").set(auth(login.body.accessToken));
    expect(res.status).toBe(403);
  });
});
