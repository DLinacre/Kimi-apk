import nodemailer from "nodemailer";

export function emailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter | null {
  if (!emailConfigured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || "587", 10),
      secure: parseInt(process.env.SMTP_PORT || "587", 10) === 465,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" }
        : undefined,
    });
  }
  return transporter;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends email when SMTP is configured. When it is not, this is a deliberate
 * no-op that logs the intent — the API reports email as unconfigured rather
 * than pretending delivery happened.
 */
export async function sendEmail(msg: EmailMessage): Promise<{ sent: boolean; reason?: string }> {
  const t = getTransporter();
  if (!t) {
    console.log(`[email:disabled] would send to ${msg.to}: ${msg.subject}`);
    return { sent: false, reason: "email_not_configured" };
  }
  await t.sendMail({ from: process.env.SMTP_FROM, ...msg });
  return { sent: true };
}

export function emailStatus() {
  return {
    configured: emailConfigured(),
    host: process.env.SMTP_HOST || null,
    from: process.env.SMTP_FROM || null,
    note: emailConfigured()
      ? "SMTP is configured; notifications will be emailed."
      : "Email is not configured. Set SMTP_HOST and SMTP_FROM to enable email notifications.",
  };
}
