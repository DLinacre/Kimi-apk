import { query, queryOne } from "../db";
import { sendEmail, emailConfigured } from "./email";

export interface NotifyInput {
  userId: string;
  category: string;
  title: string;
  body?: string;
  entityType?: string;
  entityId?: string;
  dedupKey?: string;
  email?: boolean;
  emailTo?: string;
}

/**
 * Creates an in-app notification with deduplication (unique dedup_key per
 * user) and optional email delivery. Quiet-hours and category preferences
 * are honoured via notification_prefs.
 */
export async function notify(input: NotifyInput): Promise<any | null> {
  const prefs = await queryOne<any>("SELECT prefs FROM notification_prefs WHERE user_id = $1", [input.userId]);
  const p = prefs?.prefs ?? {};
  if (p.categories && p.categories[input.category] === false) return null;
  if (p.quietHours && isInQuietHours(p.quietHours)) return null;

  const dedup = input.dedupKey ?? null;
  let row: any = null;
  if (dedup) {
    const existing = await queryOne<any>(
      "SELECT * FROM notifications WHERE user_id = $1 AND dedup_key = $2 AND created_at > now() - interval '24 hours'",
      [input.userId, dedup]
    );
    if (existing) return existing;
  }
  row = await queryOne<any>(
    `INSERT INTO notifications (user_id, category, title, body, entity_type, entity_id, dedup_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [input.userId, input.category, input.title, input.body ?? null, input.entityType ?? null, input.entityId ?? null, dedup]
  );

  const wantsEmail = input.email && p.email !== false && emailConfigured() && input.emailTo;
  if (wantsEmail) {
    await sendEmail({ to: input.emailTo!, subject: input.title, text: input.body ?? input.title }).catch(() => {});
  }
  return row;
}

function isInQuietHours(qh: { start: string; end: string }): boolean {
  const now = new Date();
  const hh = now.getHours();
  const mm = now.getMinutes();
  const cur = hh * 60 + mm;
  const [sh, sm] = qh.start.split(":").map(Number);
  const [eh, em] = qh.end.split(":").map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start <= end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

export async function logActivity(orgId: string, actorId: string, entityType: string, entityId: string, action: string, details: any = {}) {
  await query(
    "INSERT INTO activity_log (org_id, actor_id, entity_type, entity_id, action, details) VALUES ($1,$2,$3,$4,$5,$6)",
    [orgId, actorId, entityType, entityId, action, JSON.stringify(details)]
  );
}

export async function logAudit(orgId: string, actorId: string, action: string, targetType: string, targetId: string, details: any = {}, ip?: string) {
  await query(
    "INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [orgId, actorId, action, targetType, targetId, JSON.stringify(details), ip ?? null]
  );
}
