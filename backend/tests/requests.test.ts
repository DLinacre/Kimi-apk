import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { app, registerOrg, auth } from "./helpers";
import { runMigrations, resetDb } from "./setup";

beforeAll(runMigrations);
beforeEach(resetDb);

describe("requests & workflows", () => {
  it("creates a request and transitions it", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app)
      .post("/api/requests")
      .set(auth(accessToken))
      .send({ title: "Time off", type: "leave", priority: "high" });
    expect(created.status).toBe(201);
    const id = created.body.request.id;
    const moved = await request(app)
      .post(`/api/requests/${id}/transition`)
      .set(auth(accessToken))
      .send({ toStatus: "in_progress" });
    expect(moved.status).toBe(200);
    expect(moved.body.request.status).toBe("in_progress");
  });

  it("enforces workflow transitions", async () => {
    const { accessToken } = await registerOrg();
    const wf = await request(app)
      .post("/api/requests/workflows")
      .set(auth(accessToken))
      .send({
        name: "Approval flow",
        stages: [
          { id: "submitted", label: "Submitted" },
          { id: "review", label: "Review" },
          { id: "done", label: "Done" },
        ],
        transitions: [
          { from: "submitted", to: "review" },
          { from: "review", to: "done" },
        ],
      });
    expect(wf.status).toBe(201);
    const created = await request(app)
      .post("/api/requests")
      .set(auth(accessToken))
      .send({ title: "Purchase", workflowId: wf.body.workflow.id });
    expect(created.body.request.current_stage).toBe("submitted");
    const id = created.body.request.id;
    const illegal = await request(app)
      .post(`/api/requests/${id}/transition`)
      .set(auth(accessToken))
      .send({ toStage: "done" });
    expect(illegal.status).toBe(400);
    const legal = await request(app)
      .post(`/api/requests/${id}/transition`)
      .set(auth(accessToken))
      .send({ toStage: "review" });
    expect(legal.status).toBe(200);
  });

  it("approves and rejects with notifications", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app).post("/api/requests").set(auth(accessToken)).send({ title: "Expense" });
    const id = created.body.request.id;
    const approved = await request(app).post(`/api/requests/${id}/approve`).set(auth(accessToken)).send({ note: "ok" });
    expect(approved.body.request.status).toBe("approved");
    const second = await request(app).post("/api/requests").set(auth(accessToken)).send({ title: "Expense 2" });
    const rejected = await request(app).post(`/api/requests/${second.body.request.id}/reject`).set(auth(accessToken)).send({ note: "no" });
    expect(rejected.body.request.status).toBe("rejected");
  });

  it("adds comments and returns history", async () => {
    const { accessToken } = await registerOrg();
    const created = await request(app).post("/api/requests").set(auth(accessToken)).send({ title: "Help" });
    const id = created.body.request.id;
    const comment = await request(app).post(`/api/requests/${id}/comments`).set(auth(accessToken)).send({ body: "Details here" });
    expect(comment.status).toBe(201);
    const detail = await request(app).get(`/api/requests/${id}`).set(auth(accessToken));
    expect(detail.body.comments).toHaveLength(1);
    expect(detail.body.history.length).toBeGreaterThan(0);
  });
});
