import { Router } from "express";
import { query, queryOne } from "../db";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { z } from "zod";
import { emailStatus } from "../services/email";
import { aiStatus } from "../services/ai";

const router = Router();
router.use(requireAuth);

router.get("/", async (req, res, next) => {
  try {
    const user = await queryOne<any>("SELECT id, org_id, email, name, role FROM users WHERE id = $1", [req.user!.id]);
    const org = await queryOne<any>("SELECT id, name, slug, created_at FROM organizations WHERE id = $1", [user!.org_id]);
    res.json({
      user,
      organisation: org,
      email: emailStatus(),
      ai: aiStatus(),
      pushConfigured: Boolean(process.env.FCM_SERVER_KEY),
    });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/profile",
  validateBody(z.object({ name: z.string().min(1).max(120) })),
  async (req, res, next) => {
    try {
      const updated = await queryOne<any>("UPDATE users SET name = $1, updated_at = now() WHERE id = $2 RETURNING id, email, name, role", [
        req.body.name,
        req.user!.id,
      ]);
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
