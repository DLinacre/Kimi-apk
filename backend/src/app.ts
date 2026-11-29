import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import healthRouter from "./routes/health";
import authRouter from "./routes/auth";
import tasksRouter from "./routes/tasks";
import requestsRouter from "./routes/requests";
import orgRouter from "./routes/org";
import dashboardRouter from "./routes/dashboard";
import analyticsRouter from "./routes/analytics";
import reportsRouter from "./routes/reports";
import notificationsRouter from "./routes/notifications";
import adminRouter from "./routes/admin";
import calendarRouter from "./routes/calendar";
import aiRouter from "./routes/ai";
import syncRouter from "./routes/sync";
import backupRouter from "./routes/backup";
import settingsRouter from "./routes/settings";

export function createApp() {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : true }));
  app.use(express.json({ limit: "2mb" }));

  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false });
  app.use("/api/", limiter);

  app.use("/", healthRouter);
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });
  app.use("/api/auth/login", authLimiter);
  app.use("/api/auth/forgot-password", authLimiter);
  app.use("/api/auth", authRouter);
  app.use("/api/tasks", tasksRouter);
  app.use("/api/requests", requestsRouter);
  app.use("/api/org", orgRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/analytics", analyticsRouter);
  app.use("/api/reports", reportsRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/calendar", calendarRouter);
  app.use("/api/ai", aiRouter);
  // These incomplete APIs are opt-in for development only. Neither is safe
  // to rely on for data protection or offline synchronisation yet.
  if (process.env.ENABLE_EXPERIMENTAL_SYNC === "true") app.use("/api/sync", syncRouter);
  if (process.env.ENABLE_EXPERIMENTAL_BACKUP === "true") app.use("/api/backup", backupRouter);
  app.use("/api/settings", settingsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
