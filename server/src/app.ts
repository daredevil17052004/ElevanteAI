import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import { AppError } from "./lib/errors.js";
import closeJobsRouter from "./routes/closeJobs.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  app.get("/health", (_req, res) => {
    res.status(200).json({
      ok: true,
      service: "elevante-month-end-close",
      marketplaceCompatible: true,
    });
  });

  app.use("/api", closeJobsRouter);

  // Serve built frontend when client/dist exists
  const clientDistDir = path.resolve(__dirname, "../../client/dist");
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get("/{*splat}", (_req, res, next) => {
      const indexHtml = path.join(clientDistDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        error: err.issues
          .map((i) => (i.message && i.message !== "Invalid input" ? i.message : `${i.path.join(".")}: ${i.message}`))
          .join("; "),
      });
      return;
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    res.status(500).json({ error: message });
  });

  return app;
}
