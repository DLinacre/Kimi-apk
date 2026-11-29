import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { z } from "zod";
import { aiStatus, parseToTask, summarize, suggestPriority } from "../services/ai";
import { encryptText, decryptText } from "../utils/crypto";

const router = Router();
router.use(requireAuth, requirePermission("ai:use"));

router.get("/status", async (_req, res) => {
  res.json(aiStatus());
});

router.post("/parse", validateBody(z.object({ text: z.string().min(1).max(5000) })), async (req, res, next) => {
  try {
    const draft = await parseToTask(req.body.text);
    res.json({ draft, note: "Draft only — confirm in the app to create a task. Nothing was created automatically." });
  } catch (err) {
    next(err);
  }
});

router.post("/summarize", validateBody(z.object({ text: z.string().min(1).max(20000) })), async (req, res, next) => {
  try {
    const summary = await summarize(req.body.text);
    res.json({ summary });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/suggest-priority",
  validateBody(z.object({ title: z.string().min(1), description: z.string().max(10000).optional() })),
  async (req, res, next) => {
    try {
      const suggestion = await suggestPriority(req.body.title, req.body.description ?? "");
      res.json({ suggestion });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/categorize",
  validateBody(z.object({ title: z.string().min(1), description: z.string().max(10000).optional() })),
  async (req, res, next) => {
    try {
      const text = `${req.body.title} ${req.body.description ?? ""}`.toLowerCase();
      const categories: Record<string, string[]> = {
        bug: ["bug", "error", "crash", "fix"],
        meeting: ["meeting", "call", "sync", "standup"],
        documentation: ["doc", "write", "readme", "guide"],
        finance: ["invoice", "budget", "payment", "expense"],
        design: ["design", "ui", "ux", "mockup"],
        development: ["code", "api", "feature", "implement", "deploy"],
      };
      let best = "general";
      let bestScore = 0;
      for (const [cat, keywords] of Object.entries(categories)) {
        const score = keywords.filter((k) => text.includes(k)).length;
        if (score > bestScore) {
          bestScore = score;
          best = cat;
        }
      }
      res.json({ category: best, confidence: bestScore ? "keyword-match" : "default" });
    } catch (err) {
      next(err);
    }
  }
);

router.get("/settings", async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT provider, updated_at FROM ai_settings WHERE user_id = $1", [req.user!.id]);
    res.json({ settings: row ?? { provider: "local-rules" }, status: aiStatus() });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/settings",
  validateBody(
    z.object({
      provider: z.enum(["local-rules", "openai-compatible", "k3-sidecar"]),
      apiKey: z.string().max(500).optional(),
      baseUrl: z.string().url().optional(),
      model: z.string().max(120).optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const config = { baseUrl: req.body.baseUrl ?? null, model: req.body.model ?? null };
      const encrypted = req.body.apiKey ? encryptText(req.body.apiKey) : null;
      await query(
        `INSERT INTO ai_settings (user_id, provider, config_encrypted) VALUES ($1,$2,$3)
         ON CONFLICT (user_id) DO UPDATE SET provider = $2, config_encrypted = COALESCE($3, ai_settings.config_encrypted), updated_at = now()`,
        [req.user!.id, req.body.provider, encrypted ? JSON.stringify({ ...config, apiKeyEnc: encrypted }) : null]
      );
      res.json({ ok: true, note: "Server-level AI_PROVIDER env var still controls the active provider; per-user settings are stored for future use." });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
