import { Router } from "express";
import PDFDocument from "pdfkit";
import { query } from "../db";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/rbac";
import { validateBody } from "../middleware/validate";
import { z } from "zod";

const router = Router();
router.use(requireAuth, requirePermission("report:export"));

function csvEscape(v: any): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function taskRows(orgId: string, q: any) {
  const params: any[] = [orgId];
  const where: string[] = ["org_id = $1", "deleted_at IS NULL"];
  const add = (cond: string, val: any) => {
    params.push(val);
    where.push(cond.replace("?", `$${params.length}`));
  };
  if (q.status) add("status = ?", q.status);
  if (q.priority) add("priority = ?", q.priority);
  if (q.projectId) add("project_id = ?", q.projectId);
  if (q.from) add("created_at >= ?", q.from);
  if (q.to) add("created_at <= ?", q.to);
  return query<any>(`SELECT id, title, description, status, priority, due_date, completed_at, created_at FROM tasks WHERE ${where.join(" AND ")} ORDER BY created_at`, params);
}

router.get("/tasks.csv", async (req, res, next) => {
  try {
    const rows = await taskRows(req.user!.orgId, req.query);
    const header = "id,title,description,status,priority,due_date,completed_at,created_at";
    const lines = rows.map((r: any) =>
      [r.id, r.title, r.description, r.status, r.priority, r.due_date, r.completed_at, r.created_at].map(csvEscape).join(",")
    );
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=tasks-report.csv");
    res.send([header, ...lines].join("\n"));
  } catch (err) {
    next(err);
  }
});

router.get("/tasks.pdf", async (req, res, next) => {
  try {
    const rows = await taskRows(req.user!.orgId, req.query);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=tasks-report.pdf");
    const doc = new PDFDocument({ margin: 40 });
    doc.pipe(res);
    doc.fontSize(18).text("K3 TaskFlow — Task Report");
    doc.fontSize(10).fillColor("#666").text(`Generated ${new Date().toISOString()} · ${rows.length} tasks`);
    doc.moveDown();
    doc.fillColor("#000");
    for (const r of rows.slice(0, 200)) {
      doc.fontSize(11).text(`${r.title}  [${r.status} / ${r.priority}]`);
      doc.fontSize(9).fillColor("#555").text(`Due: ${r.due_date ?? "—"} · Completed: ${r.completed_at ?? "—"}`);
      doc.fillColor("#000");
      doc.moveDown(0.5);
    }
    if (!rows.length) doc.fontSize(11).text("No tasks matched the selected filters.");
    doc.end();
  } catch (err) {
    next(err);
  }
});

router.get("/requests.csv", async (req, res, next) => {
  try {
    const rows = await query<any>(
      "SELECT id, title, type, status, priority, due_date, created_at FROM requests WHERE org_id = $1 AND deleted_at IS NULL ORDER BY created_at",
      [req.user!.orgId]
    );
    const header = "id,title,type,status,priority,due_date,created_at";
    const lines = rows.map((r: any) => [r.id, r.title, r.type, r.status, r.priority, r.due_date, r.created_at].map(csvEscape).join(","));
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=requests-report.csv");
    res.send([header, ...lines].join("\n"));
  } catch (err) {
    next(err);
  }
});

// ---- Saved report configurations ----
router.get("/configs", async (req, res, next) => {
  try {
    const rows = await query<any>("SELECT * FROM report_configs WHERE user_id = $1 ORDER BY created_at DESC", [req.user!.id]);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/configs",
  validateBody(z.object({ name: z.string().min(1).max(120), config: z.record(z.any()) })),
  async (req, res, next) => {
    try {
      const row = await query<any>(
        "INSERT INTO report_configs (user_id, name, config) VALUES ($1,$2,$3) RETURNING *",
        [req.user!.id, req.body.name, JSON.stringify(req.body.config)]
      );
      // query returns rows array; use first
      res.status(201).json({ config: Array.isArray(row) ? row[0] : row });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
