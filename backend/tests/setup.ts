import fs from "fs";
import path from "path";
import { newDb, DataType } from "pg-mem";
import { setPool } from "../src/db";

process.env.APP_SECRET = "test-secret-at-least-32-characters-long";
process.env.NODE_ENV = "test";
process.env.ENABLE_EXPERIMENTAL_SYNC = "true";
process.env.ENABLE_EXPERIMENTAL_BACKUP = "true";

const db = newDb({ autoCreateForeignKeyIndices: true });
// pg-mem does not ship pgcrypto; provide gen_random_uuid ourselves.
db.public.registerFunction({
  name: "gen_random_uuid",
  returns: DataType.uuid,
  impure: true,
  implementation: () => require("crypto").randomUUID(),
});

const dir = path.join(__dirname, "..", "migrations");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

const pool: any = new (db.adapters.createPg().Pool as any)();
setPool(pool);

export async function runMigrations() {
  for (const file of files) {
    let sql = fs.readFileSync(path.join(dir, file), "utf8");
    sql = sql.replace(/CREATE EXTENSION[^;]*;/gi, "");
    await pool.query(sql);
  }
}

export async function resetDb() {
  const tables = [
    "notifications", "notification_prefs", "dashboard_layouts", "report_configs", "jobs",
    "push_tokens", "ai_settings", "calendar_connections", "request_comments", "requests", "workflows",
    "task_comments", "attachments", "activity_log", "audit_log", "task_dependencies", "checklist_items",
    "task_tags", "task_collaborators", "task_assignees", "tasks", "project_members", "projects",
    "team_members", "teams", "email_verifications", "password_resets", "sessions", "users", "organizations",
  ];
  for (const t of tables) {
    await pool.query(`DELETE FROM ${t}`);
  }
}

export { pool };
