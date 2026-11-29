import { Router } from "express";
import { queryOne } from "../db";
import { emailStatus } from "../services/email";
import { aiStatus } from "../services/ai";

const router = Router();

router.get("/health", async (_req, res) => {
  let db = "unknown";
  try {
    await queryOne("SELECT 1");
    db = "ok";
  } catch {
    db = "down";
  }
  res.json({
    status: db === "ok" ? "ok" : "degraded",
    db,
    time: new Date().toISOString(),
    email: emailStatus(),
    ai: aiStatus(),
  });
});

export default router;
