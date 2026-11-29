import "dotenv/config";
import { createApp } from "./app";
import { startWorker, stopWorker } from "./services/jobs";
import { closePool } from "./db";

if (process.env.NODE_ENV === "production" && (process.env.APP_SECRET || "").length < 32) {
  throw new Error("APP_SECRET must be at least 32 characters in production");
}

const port = parseInt(process.env.PORT || "4000", 10);
const app = createApp();

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`K3 TaskFlow API listening on :${port}`);
  startWorker();
});

const shutdown = async () => {
  stopWorker();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
