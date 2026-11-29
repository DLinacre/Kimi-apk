import { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/errors";

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ApiError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details ?? null },
    });
  }
  if (err?.name === "JsonWebTokenError" || err?.name === "TokenExpiredError") {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Invalid or expired token" } });
  }
  if (err?.code === "23505") {
    return res.status(409).json({ error: { code: "CONFLICT", message: "Resource already exists" } });
  }
  console.error(`[error] ${req.method} ${req.path}:`, err);
  return res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error" } });
}

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
}
