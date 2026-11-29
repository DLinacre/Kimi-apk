import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { parsePage, pageEnvelope } from "../utils/pagination";
import { z } from "zod";
import { emailStatus } from "../services/email";

const router = Router();
router.use(requireAuth);

router.get("/", async (req, res, next) => {
  try {
    const p = parsePage(req.query);
    const totalRow = await queryOne<any>("SELECT count(*)::int AS c FROM notifications WHERE user_id = $1", [req.user!.id]);
    const rows = await query<any>(
      "SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
      [req.user!.id, p.pageSize, p.offset]
    );
    res.json(pageEnvelope(rows, totalRow!.c, p));
  } catch (err) {
    next(err);
  }
});

router.post("/:id/read", async (req, res, next) => {
  try {
    await query("UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2", [req.params.id, req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post("/read-all", async (req, res, next) => {
  try {
    await query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    await query("DELETE FROM notifications WHERE id = $1 AND user_id = $2", [req.params.id, req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get("/prefs", async (req, res, next) => {
  try {
    const row = await queryOne<any>("SELECT prefs FROM notification_prefs WHERE user_id = $1", [req.user!.id]);
    res.json({ prefs: row?.prefs ?? {}, email: emailStatus() });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/prefs",
  validateBody(
    z.object({
      prefs: z
        .object({
          categories: z.record(z.boolean()).optional(),
          quietHours: z.object({ start: z.string(), end: z.string() }).nullable().optional(),
          email: z.boolean().optional(),
          push: z.boolean().optional(),
          reminderMinutesBefore: z.number().int().min(0).optional(),
        })
        .passthrough(),
    })
  ),
  async (req, res, next) => {
    try {
      const row = await queryOne<any>(
        `INSERT INTO notification_prefs (user_id, prefs) VALUES ($1,$2)
         ON CONFLICT (user_id) DO UPDATE SET prefs = $2, updated_at = now() RETURNING *`,
        [req.user!.id, JSON.stringify(req.body.prefs)]
      );
      res.json({ prefs: row!.prefs });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/push-token",
  validateBody(z.object({ token: z.string().min(1), platform: z.enum(["android", "ios", "web"]).default("android") })),
  async (req, res, next) => {
    try {
      await query(
        "INSERT INTO push_tokens (user_id, token, platform) VALUES ($1,$2,$3) ON CONFLICT (user_id, token) DO NOTHING",
        [req.user!.id, req.body.token, req.body.platform]
      );
      res.json({ ok: true, pushConfigured: Boolean(process.env.FCM_SERVER_KEY) });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
