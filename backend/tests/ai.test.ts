import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("ai", () => {
  it("reports local-rules availability honestly", async () => {
    const { accessToken } = await registerOrg();
    const res = await request(app).get("/api/ai/status").set(auth(accessToken));
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe("local-rules");
    expect(res.body.available).toBe(true);
    expect(res.body.k3.note).toContain("cannot run on a phone");
  });

  it("parses natural language into a draft without creating a task", async () => {
    const { accessToken } = await registerOrg();
    const res = await request(app).post("/api/ai/parse").set(auth(accessToken)).send({ text: "Urgent: fix login bug tomorrow" });
    expect(res.status).toBe(200);
    expect(res.body.draft.priority).toBe("urgent");
    expect(res.body.note).toContain("Nothing was created");
    const list = await request(app).get("/api/tasks").set(auth(accessToken));
    expect(list.body.total).toBe(0);
  });

  it("categorizes and suggests priority", async () => {
    const { accessToken } = await registerOrg();
    const cat = await request(app).post("/api/ai/categorize").set(auth(accessToken)).send({ title: "Fix crash on login" });
    expect(cat.body.category).toBe("bug");
    const pri = await request(app).post("/api/ai/suggest-priority").set(auth(accessToken)).send({ title: "ASAP deploy" });
    expect(pri.body.suggestion.priority).toBe("urgent");
  });
});
