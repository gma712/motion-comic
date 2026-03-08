import path from "path";

const rootDir = process.cwd();
const dataDir = process.env.DATA_DIR ?? path.join(rootDir, "data");

export type AiBackend = "cloud" | "self_host";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  dbPath: process.env.DB_PATH ?? path.join(dataDir, "app.db"),
  dataDir,
  uploadDir: process.env.UPLOAD_DIR ?? path.join(dataDir, "uploads"),
  exportDir: process.env.EXPORT_DIR ?? path.join(dataDir, "exports"),
  generatedDir: process.env.GENERATED_DIR ?? path.join(dataDir, "generated"),
  tempDir: process.env.TEMP_DIR ?? path.join(dataDir, "tmp"),
  fps: 30,
  defaultShotDurationSec: 2.5,
  defaultMotionDurationSec: 2.0,
  maxPanelRegenerations: Number(process.env.MAX_PANEL_REGENERATIONS ?? 3),
  defaultAiBackend: (process.env.DEFAULT_AI_BACKEND as AiBackend | undefined) ?? "cloud",
};

export type ExportPreset =
  | "VERTICAL_1080x1920_H264"
  | "HORIZONTAL_1920x1080_H264";

export const exportPresets: Record<ExportPreset, { width: number; height: number }> = {
  VERTICAL_1080x1920_H264: { width: 1080, height: 1920 },
  HORIZONTAL_1920x1080_H264: { width: 1920, height: 1080 },
};
