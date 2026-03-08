import fs from "fs";
import path from "path";
import express from "express";
import cors from "cors";
import multer from "multer";
import { initDb, db } from "./db";
import {
  acquireLock,
  adoptGeneratedClip,
  autoSuggestShots,
  createMotionJob,
  createProject,
  enqueueExportJobs,
  extractCharacters,
  extractPanels,
  getMotionJob,
  getPanels,
  getProject,
  importProjectAssets,
  mapProjectRow,
  mapRenderJobRow,
  releaseLock,
  saveTimeline,
  updateCharacterMask,
  updateProjectAiSettings,
} from "./project-service";
import { config, exportPresets, type AiBackend, type ExportPreset } from "./config";
import { ensureDir } from "./utils";

initDb();

ensureDir(config.tempDir);
const upload = multer({ dest: config.tempDir });
const SYSTEM_USER_ID = 1;
type HttpErrorLike = Error & { status?: number; statusCode?: number; code?: string };

function parseId(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${label}`);
  }
  return parsed;
}

function parseProjectId(req: express.Request): number {
  const raw = req.params.id;
  return parseId(Array.isArray(raw) ? raw[0] : raw, "project id");
}

function parseJobId(req: express.Request): number {
  const raw = req.params.jobId;
  return parseId(Array.isArray(raw) ? raw[0] : raw, "job id");
}

function parsePanelId(req: express.Request): number {
  const raw = req.params.panelId;
  return parseId(Array.isArray(raw) ? raw[0] : raw, "panel id");
}

function parseCharacterId(req: express.Request): number {
  const raw = req.params.charId;
  return parseId(Array.isArray(raw) ? raw[0] : raw, "character id");
}

function parseClipId(req: express.Request): number {
  const raw = req.params.clipId;
  return parseId(Array.isArray(raw) ? raw[0] : raw, "clip id");
}

export function parseAiBackend(value: unknown): AiBackend {
  if (value === undefined || value === null || value === "") {
    return "cloud";
  }
  if (value === "cloud" || value === "self_host") {
    return value;
  }
  throw new Error("Invalid aiBackend. Allowed values: cloud | self_host");
}

function toCleanupFiles(files: Array<{ path: string }>): void {
  for (const file of files) {
    if (fs.existsSync(file.path)) {
      fs.rmSync(file.path, { force: true });
    }
  }
}

export function statusFromError(error: unknown): number {
  const err = error as HttpErrorLike;
  if (err?.code === "ENOENT") {
    return 404;
  }
  const status = err?.status ?? err?.statusCode;
  if (typeof status === "number" && status >= 400 && status < 600) {
    return status;
  }
  return 500;
}

function sendFileWithErrorHandling(res: express.Response, filePath: string, notFoundMessage: string): void {
  res.sendFile(path.resolve(filePath), (error) => {
    if (!error || res.headersSent) {
      return;
    }
    const status = statusFromError(error);
    const message = status === 404 ? notFoundMessage : (error.message || "Failed to send file");
    res.status(status).json({ error: message });
  });
}

function downloadWithErrorHandling(res: express.Response, filePath: string, notFoundMessage: string): void {
  res.download(path.resolve(filePath), (error) => {
    if (!error || res.headersSent) {
      return;
    }
    const status = statusFromError(error);
    const message = status === 404 ? notFoundMessage : (error.message || "Failed to send file");
    res.status(status).json({ error: message });
  });
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "8mb" }));
  app.use("/", express.static(path.join(process.cwd(), "public")));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/projects", (_req, res) => {
    const projects = db
      .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
      .all()
      .map(mapProjectRow);
    res.json({ projects });
  });

  app.post("/projects", (req, res) => {
    try {
      const name = String(req.body?.name ?? "").trim();
      const description = String(req.body?.description ?? "").trim();

      if (!name) {
        res.status(400).json({ error: "name is required" });
        return;
      }

      const project = createProject(name, description, SYSTEM_USER_ID, {
        aiBackend: parseAiBackend(req.body?.aiBackend),
        allowExternalInference: req.body?.allowExternalInference !== false,
      });
      res.status(201).json(project);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.put("/projects/:id/ai-settings", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const settings = updateProjectAiSettings(projectId, SYSTEM_USER_ID, {
        aiBackend: parseAiBackend(req.body?.aiBackend),
        allowExternalInference: req.body?.allowExternalInference !== false,
      });
      const project = getProject(projectId);
      res.json({ settings, project });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/projects/:id", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const project = getProject(projectId);
      if (!project) {
        res.status(404).json({ error: "Project not found" });
        return;
      }

      res.json(project);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post(
    "/projects/:id/import",
    upload.fields([
      { name: "archive", maxCount: 1 },
      { name: "images", maxCount: 500 },
    ]),
    (req, res) => {
      const files = req.files as Record<string, Express.Multer.File[]>;
      const cleanup: Array<{ path: string }> = [];

      try {
        const projectId = parseProjectId(req);

        const archiveFile = files?.archive?.[0];
        const imageFiles = files?.images ?? [];

        if (archiveFile) {
          cleanup.push({ path: archiveFile.path });
        }

        for (const imageFile of imageFiles) {
          cleanup.push({ path: imageFile.path });
        }

        const result = importProjectAssets(
          projectId,
          SYSTEM_USER_ID,
          archiveFile?.path,
          imageFiles.map((file) => ({ originalname: file.originalname, path: file.path }))
        );

        const project = getProject(projectId);
        res.json({ ...result, project });
      } catch (error) {
        res.status(400).json({ error: (error as Error).message });
      } finally {
        toCleanupFiles(cleanup);
      }
    }
  );

  app.post("/projects/:id/auto-suggest", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const result = autoSuggestShots(projectId, SYSTEM_USER_ID);
      const project = getProject(projectId);
      res.json({ ...result, project });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.put("/projects/:id/timeline", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const shots = req.body?.shots;
      const result = saveTimeline(projectId, SYSTEM_USER_ID, shots);
      const project = getProject(projectId);
      res.json({ ...result, project });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/panels/extract", async (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const result = await extractPanels(projectId, SYSTEM_USER_ID);
      const panels = getPanels(projectId);
      res.json({ ...result, ...panels });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/projects/:id/panels", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const data = getPanels(projectId);
      res.json(data);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/projects/:id/panels/:panelId/file", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const panelId = parsePanelId(req);

      const row = db
        .prepare("SELECT image_path FROM panels WHERE id = ? AND project_id = ?")
        .get(panelId, projectId) as { image_path: string } | undefined;

      if (!row) {
        res.status(404).json({ error: "Panel not found" });
        return;
      }

      sendFileWithErrorHandling(res, row.image_path, "Panel file missing");
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/panels/:panelId/characters/extract", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const panelId = parsePanelId(req);
      const result = extractCharacters(projectId, panelId, SYSTEM_USER_ID);
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.put("/projects/:id/panels/:panelId/characters/:charId/mask", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const panelId = parsePanelId(req);
      const charId = parseCharacterId(req);
      const mask = req.body?.mask;

      if (!mask || typeof mask !== "object") {
        res.status(400).json({ error: "mask object is required" });
        return;
      }

      const character = updateCharacterMask(projectId, panelId, charId, SYSTEM_USER_ID, mask as Record<string, unknown>);
      res.json({ character });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/panels/:panelId/motion-jobs", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const panelId = parsePanelId(req);
      const result = createMotionJob(projectId, panelId, SYSTEM_USER_ID, {
        prompt: String(req.body?.prompt ?? ""),
        styleHint: String(req.body?.styleHint ?? ""),
        durationSec: req.body?.durationSec,
      });
      res.status(202).json(result);
    } catch (error) {
      const message = (error as Error).message;
      const status = message.includes("limit") || message.includes("disabled") ? 409 : 400;
      res.status(status).json({ error: message });
    }
  });

  app.get("/motion-jobs/:jobId", (req, res) => {
    try {
      const jobId = parseJobId(req);
      const job = getMotionJob(jobId);
      if (!job) {
        res.status(404).json({ error: "Motion job not found" });
        return;
      }
      res.json(job);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/panels/:panelId/generated-clips/:clipId/adopt", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const panelId = parsePanelId(req);
      const clipId = parseClipId(req);
      const result = adoptGeneratedClip(projectId, panelId, clipId, SYSTEM_USER_ID);
      const project = getProject(projectId);
      res.json({ ...result, project });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/generated-clips/:clipId/file", (req, res) => {
    try {
      const clipId = parseClipId(req);
      const row = db
        .prepare("SELECT clip_path FROM generated_clips WHERE id = ?")
        .get(clipId) as { clip_path: string } | undefined;

      if (!row) {
        res.status(404).json({ error: "Generated clip not found" });
        return;
      }

      if (!fs.existsSync(row.clip_path)) {
        res.status(404).json({ error: "Generated clip file missing" });
        return;
      }

      sendFileWithErrorHandling(res, row.clip_path, "Generated clip file missing");
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/lock", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const lock = acquireLock(projectId, SYSTEM_USER_ID);
      res.json(lock);
    } catch (error) {
      const message = (error as Error).message;
      res.status(message.includes("another user") ? 409 : 400).json({ error: message });
    }
  });

  app.delete("/projects/:id/lock", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      releaseLock(projectId, SYSTEM_USER_ID);
      res.status(204).send();
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.post("/projects/:id/exports", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const preset = String(req.body?.preset ?? "") as ExportPreset | "BOTH";
      if (![...Object.keys(exportPresets), "BOTH"].includes(preset)) {
        res.status(400).json({ error: "Invalid preset" });
        return;
      }

      const result = enqueueExportJobs(projectId, SYSTEM_USER_ID, preset);
      res.status(202).json(result);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/projects/:id/exports", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const jobs = db
        .prepare("SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC")
        .all(projectId)
        .map(mapRenderJobRow);
      res.json({ jobs });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/exports/:jobId", (req, res) => {
    try {
      const jobId = parseJobId(req);
      const job = db.prepare("SELECT * FROM render_jobs WHERE id = ?").get(jobId);
      if (!job) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      res.json(mapRenderJobRow(job));
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/exports/:jobId/download", (req, res) => {
    try {
      const jobId = parseJobId(req);
      const job = db
        .prepare("SELECT output_path, status FROM render_jobs WHERE id = ?")
        .get(jobId) as { output_path: string | null; status: string } | undefined;

      if (!job) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      if (job.status !== "completed" || !job.output_path) {
        res.status(400).json({ error: "Export is not ready" });
        return;
      }

      if (!fs.existsSync(job.output_path)) {
        res.status(404).json({ error: "Export file missing" });
        return;
      }

      downloadWithErrorHandling(res, job.output_path, "Export file missing");
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/projects/:id/pages/:assetId/file", (req, res) => {
    try {
      const projectId = parseProjectId(req);
      const assetId = parseId(req.params.assetId, "asset id");

      const row = db
        .prepare("SELECT file_path FROM page_assets WHERE id = ? AND project_id = ?")
        .get(assetId, projectId) as { file_path: string } | undefined;

      if (!row) {
        res.status(404).json({ error: "Asset not found" });
        return;
      }

      sendFileWithErrorHandling(res, row.file_path, "Asset file missing");
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get("/audit-logs", (_req, res) => {
    const logs = db
      .prepare(
        `SELECT a.id, a.user_id, u.username, a.project_id, a.action, a.metadata, a.created_at
         FROM audit_logs a
         INNER JOIN users u ON u.id = a.user_id
         ORDER BY a.created_at DESC
         LIMIT 200`
      )
      .all();
    res.json({ logs });
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = error instanceof Error ? error.message : "Unexpected error";
    res.status(statusFromError(error)).json({ error: message });
  });

  return app;
}
