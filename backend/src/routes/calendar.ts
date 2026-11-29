import { Router } from "express";
import { query } from "../db";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { z } from "zod";
import { encryptText, decryptText } from "../utils/crypto";

const router = Router();
router.use(requireAuth);

/** Calendar events derived from real task/request dates. */
router.get("/events", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const from = (req.query.from as string) || new Date(Date.now() - 30 * 86400000).toISOString();
    const to = (req.query.to as string) || new Date(Date.now() + 90 * 86400000).toISOString();
    const tasks = await query<any>(
      `SELECT id, title, due_date, start_date, status, priority, 'task' AS kind FROM tasks
       WHERE org_id = $1 AND deleted_at IS NULL AND archived = false
         AND ((due_date BETWEEN $2 AND $3) OR (start_date BETWEEN $2 AND $3))`,
      [org, from, to]
    );
    const requests = await query<any>(
      `SELECT id, title, due_date, created_at AS start_date, status, priority, 'request' AS kind FROM requests
       WHERE org_id = $1 AND deleted_at IS NULL AND due_date BETWEEN $2 AND $3`,
      [org, from, to]
    );
    const events = [...tasks, ...requests].map((e: any) => ({
      id: e.id,
      title: e.title,
      kind: e.kind,
      status: e.status,
      priority: e.priority,
      start: e.start_date,
      end: e.due_date,
    }));
    res.json({ data: events });
  } catch (err) {
    next(err);
  }
});

/** iCalendar export — importable into Google Calendar and other clients. */
router.get("/export.ics", async (req, res, next) => {
  try {
    const org = req.user!.orgId;
    const tasks = await query<any>(
      "SELECT id, title, description, due_date FROM tasks WHERE org_id = $1 AND deleted_at IS NULL AND due_date IS NOT NULL",
      [org]
    );
    const stamp = (d: string) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\..*/, "Z");
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//K3 TaskFlow//EN",
      ...tasks.map(
        (t: any) =>
          `BEGIN:VEVENT\r\nUID:${t.id}@k3taskflow\r\nDTSTAMP:${stamp(new Date().toISOString())}\r\nDTSTART:${stamp(t.due_date)}\r\nSUMMARY:${String(t.title).replace(/\n/g, " ")}\r\nEND:VEVENT`
      ),
      "END:VCALENDAR",
    ];
    res.setHeader("Content-Type", "text/calendar");
    res.setHeader("Content-Disposition", "attachment; filename=taskflow-calendar.ics");
    res.send(lines.join("\r\n"));
  } catch (err) {
    next(err);
  }
});

// ---- Optional calendar connections (Google etc.). Stored encrypted; the
// API never claims sync until a provider integration is actually wired. ----
router.get("/connections", async (req, res, next) => {
  try {
    const rows = await query<any>("SELECT id, provider, status, created_at FROM calendar_connections WHERE user_id = $1", [
      req.user!.id,
    ]);
    res.json({
      data: rows,
      note: "Calendar sync is optional. Connect a provider to enable two-way sync; until then, use the iCalendar export.",
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/connections",
  validateBody(z.object({ provider: z.enum(["google", "outlook", "ical"]), config: z.record(z.any()).optional() })),
  async (req, res, next) => {
    try {
      const encrypted = req.body.config ? encryptText(JSON.stringify(req.body.config)) : null;
      const row = await query<any>(
        "INSERT INTO calendar_connections (user_id, provider, config_encrypted, status) VALUES ($1,$2,$3,'pending') RETURNING id, provider, status",
        [req.user!.id, req.body.provider, encrypted]
      );
      res.status(201).json({ connection: Array.isArray(row) ? row[0] : row, note: "Stored as pending. Complete provider OAuth to activate sync." });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
