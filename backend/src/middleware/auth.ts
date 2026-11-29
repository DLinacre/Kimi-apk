import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { unauthorized } from "../utils/errors";
import { queryOne } from "../db";

export interface AuthUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function secret(): string {
  const s = process.env.APP_SECRET;
  if (!s) throw new Error("APP_SECRET is not set");
  return s;
}

export function signAccessToken(user: AuthUser, sessionId: string): string {
  return jwt.sign(
    { sub: user.id, sid: sessionId, kind: "access" },
    secret(),
    { expiresIn: "15m" }
  );
}

export function signRefreshToken(user: AuthUser, sessionId: string): string {
  return jwt.sign({ sub: user.id, sid: sessionId, kind: "refresh" }, secret(), { expiresIn: "30d" });
}

export function verifyToken(token: string): any {
  return jwt.verify(token, secret());
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw unauthorized();
    const payload = verifyToken(token);
    if (payload.kind !== "access" || !payload.sid || !payload.sub) throw unauthorized("Invalid access token");
    const user = await queryOne<any>(
      `SELECT u.id, u.org_id, u.email, u.name, u.role FROM users u
       JOIN sessions s ON s.user_id = u.id
       WHERE u.id = $1 AND s.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.deleted_at IS NULL`,
      [payload.sub, payload.sid]
    );
    if (!user) throw unauthorized("User no longer exists");
    req.user = { id: user.id, orgId: user.org_id, email: user.email, name: user.name, role: user.role };
    next();
  } catch (err) {
    next(err);
  }
}

/** Optional auth: populates req.user when a valid token is present, never rejects. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer ")) {
      const payload = verifyToken(header.slice(7));
      if (payload.kind !== "access" || !payload.sid || !payload.sub) return next();
      const user = await queryOne<any>(
        `SELECT u.id, u.org_id, u.email, u.name, u.role FROM users u JOIN sessions s ON s.user_id = u.id
         WHERE u.id = $1 AND s.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.deleted_at IS NULL`,
        [payload.sub, payload.sid]
      );
      if (user) req.user = { id: user.id, orgId: user.org_id, email: user.email, name: user.name, role: user.role };
    }
  } catch {
    /* ignore */
  }
  next();
}
