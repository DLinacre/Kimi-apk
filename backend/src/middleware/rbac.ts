import { Request, Response, NextFunction } from "express";
import { forbidden, unauthorized } from "../utils/errors";

export type Role = "owner" | "admin" | "manager" | "team_leader" | "member" | "viewer";

export const ROLES: Role[] = ["owner", "admin", "manager", "team_leader", "member", "viewer"];

/**
 * Permission matrix. Enforcement is server-side on every route; the mobile
 * UI mirrors these for convenience only.
 */
export const PERMISSIONS: Record<string, Role[]> = {
  "task:create": ["owner", "admin", "manager", "team_leader", "member"],
  "task:edit": ["owner", "admin", "manager", "team_leader", "member"],
  "task:delete": ["owner", "admin", "manager"],
  "task:assign": ["owner", "admin", "manager", "team_leader"],
  "request:create": ["owner", "admin", "manager", "team_leader", "member"],
  "request:approve": ["owner", "admin", "manager", "team_leader"],
  "project:manage": ["owner", "admin", "manager"],
  "team:manage": ["owner", "admin", "manager"],
  "user:manage": ["owner", "admin"],
  "workflow:manage": ["owner", "admin", "manager"],
  "report:export": ["owner", "admin", "manager", "team_leader"],
  "admin:view": ["owner", "admin"],
  "backup:manage": ["owner", "admin"],
  "ai:use": ["owner", "admin", "manager", "team_leader", "member"],
};

export function hasPermission(role: string, permission: string): boolean {
  const allowed = PERMISSIONS[permission];
  if (!allowed) return false;
  return allowed.includes(role as Role);
}

export function requirePermission(permission: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!hasPermission(req.user.role, permission)) {
      return next(forbidden(`Role '${req.user.role}' lacks permission '${permission}'`));
    }
    next();
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role as Role)) return next(forbidden());
    next();
  };
}
