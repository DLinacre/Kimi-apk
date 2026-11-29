import { Request, Response, NextFunction } from "express";
import { ZodSchema } from "zod";
import { unprocessable } from "../utils/errors";

export function validateBody(schema: ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(unprocessable("Validation failed", result.error.flatten().fieldErrors));
    }
    req.body = result.data;
    next();
  };
}

export function validateQuery(schema: ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      return next(unprocessable("Query validation failed", result.error.flatten().fieldErrors));
    }
    req.query = result.data as any;
    next();
  };
}
