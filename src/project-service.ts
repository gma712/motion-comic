import fs from "fs";
import path from "path";
import AdmZip from "adm-zip";
import sharp from "sharp";
import { imageSize } from "image-size";
import { db, logAudit } from "./db";
import { config, exportPresets, type AiBackend, type ExportPreset } from "./config";
import { clamp, ensureDir, isImageFile, naturalSort, nowIso, sanitizeFilename } from "./utils";
import type {
  CharacterMask,
  GeneratedClip,
  MotionGenerationJob,
  Panel,
  ProjectAiSettings,
  TimelineInputShot,
} from "./types";

function normalizeAiBackend(value: unknown): AiBackend {
  return value === "self_host" ? "self_host" : "cloud";
}

function normalizeAllowExternal(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

function parseMask(maskJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(maskJson);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

function splitPanelLayout(width: number, height: number): Array<{ x: number; y: number; width: number; height: number }> {
  if (width <= 1 || height <= 1) {
    return [{ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) }];
  }

  if (width >= height * 1.2) {
    const leftWidth = Math.floor(width / 2);
    return [
      { x: 0, y: 0, width: leftWidth, height },
      { x: leftWidth, y: 0, width: width - leftWidth, height },
    ];
  }

  const topHeight = Math.floor(height / 2);
  return [
    { x: 0, y: 0, width, height: topHeight },
    { x: 0, y: topHeight, width, height: height - topHeight },
  ];
}

async function cropPanelImage(params: {
  sourcePath: string;
  targetPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
}): Promise<void> {
  const { sourcePath, targetPath, x, y, width, height } = params;
  try {
    await sharp(sourcePath)
      .extract({ left: x, top: y, width, height })
      .png()
      .toFile(targetPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown crop error";
    throw new Error(`Failed to crop panel image: ${message}`);
  }
}

export function mapProjectRow(row: any): any {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    createdBy: row.created_by,
    lockedBy: row.locked_by,
    lockedAt: row.locked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    aiBackend: normalizeAiBackend(row.ai_backend),
    allowExternalInference: normalizeAllowExternal(row.allow_external_inference),
  };
}

export function mapPageAssetRow(row: any): any {
  return {
    id: row.id,
    projectId: row.project_id,
    pageNumber: row.page_number,
    filename: row.filename,
    filePath: row.file_path,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
  };
}

export function mapShotRow(row: any): any {
  return {
    id: row.id,
    projectId: row.project_id,
    pageAssetId: row.page_asset_id,
    shotOrder: row.shot_order,
    durationSec: row.duration_sec,
    startZoom: row.start_zoom,
    endZoom: row.end_zoom,
    startX: row.start_x,
    startY: row.start_y,
    endX: row.end_x,
    endY: row.end_y,
    sourceType: row.source_type === "AI_CLIP" ? "AI_CLIP" : "IMAGE",
    sourceRefId: row.source_ref_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRenderJobRow(row: any): any {
  return {
    id: row.id,
    projectId: row.project_id,
    preset: row.preset,
    status: row.status,
    progress: row.progress,
    outputPath: row.output_path,
    errorMessage: row.error_message,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapPanelRow(row: any): Panel {
  return {
    id: row.id,
    projectId: row.project_id,
    pageAssetId: row.page_asset_id,
    panelOrder: row.panel_order,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    imagePath: row.image_path,
    attemptsUsed: row.attempts_used ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCharacterMaskRow(row: any): CharacterMask {
  return {
    id: row.id,
    projectId: row.project_id,
    panelId: row.panel_id,
    name: row.name,
    mask: parseMask(row.mask_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMotionJobRow(row: any): MotionGenerationJob {
  return {
    id: row.id,
    projectId: row.project_id,
    panelId: row.panel_id,
    backend: normalizeAiBackend(row.backend),
    prompt: row.prompt,
    styleHint: row.style_hint,
    durationSec: row.duration_sec,
    attemptNo: row.attempt_no,
    status: row.status,
    progress: row.progress,
    errorMessage: row.error_message,
    generatedClipId: row.generated_clip_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapGeneratedClipRow(row: any): GeneratedClip {
  return {
    id: row.id,
    projectId: row.project_id,
    panelId: row.panel_id,
    motionJobId: row.motion_job_id,
    backend: normalizeAiBackend(row.backend),
    clipPath: row.clip_path,
    durationSec: row.duration_sec,
    prompt: row.prompt,
    styleHint: row.style_hint,
    isAdopted: normalizeAllowExternal(row.is_adopted),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getProject(projectId: number): any | null {
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    return null;
  }

  const assets = db
    .prepare("SELECT * FROM page_assets WHERE project_id = ? ORDER BY page_number ASC")
    .all(projectId)
    .map(mapPageAssetRow);
  const shots = db
    .prepare("SELECT * FROM shots WHERE project_id = ? ORDER BY shot_order ASC")
    .all(projectId)
    .map(mapShotRow);

  return {
    ...mapProjectRow(project),
    assets,
    timeline: {
      shots,
      totalDurationSec: shots.reduce((sum: number, shot: any) => sum + shot.durationSec, 0),
    },
  };
}

export function createProject(
  name: string,
  description: string,
  userId: number,
  aiSettings?: Partial<ProjectAiSettings>
): any {
  const now = nowIso();
  const aiBackend = normalizeAiBackend(aiSettings?.aiBackend);
  const allowExternalInference = aiSettings?.allowExternalInference ?? true;

  const result = db
    .prepare(
      `INSERT INTO projects
      (name, description, status, created_by, created_at, updated_at, ai_backend, allow_external_inference)
      VALUES (?, ?, 'draft', ?, ?, ?, ?, ?)`
    )
    .run(name, description, userId, now, now, aiBackend, allowExternalInference ? 1 : 0);

  const projectId = Number(result.lastInsertRowid);
  logAudit(userId, "project.create", projectId, { name, aiBackend, allowExternalInference });

  return getProject(projectId);
}

export function updateProjectAiSettings(
  projectId: number,
  userId: number,
  settings: ProjectAiSettings
): ProjectAiSettings {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  const aiBackend = normalizeAiBackend(settings.aiBackend);
  const allowExternalInference = Boolean(settings.allowExternalInference);

  db.prepare(
    "UPDATE projects SET ai_backend = ?, allow_external_inference = ?, updated_at = ? WHERE id = ?"
  ).run(aiBackend, allowExternalInference ? 1 : 0, nowIso(), projectId);

  logAudit(userId, "project.ai_settings.update", projectId, { aiBackend, allowExternalInference });

  return { aiBackend, allowExternalInference };
}

function resetAssetsAndShots(projectId: number): void {
  db.prepare("DELETE FROM shots WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM generated_clips WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM motion_generation_jobs WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM character_masks WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM panels WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM page_assets WHERE project_id = ?").run(projectId);

  const uploadDir = path.join(config.uploadDir, String(projectId));
  if (fs.existsSync(uploadDir)) {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
  ensureDir(uploadDir);

  const generatedDir = path.join(config.generatedDir, String(projectId));
  if (fs.existsSync(generatedDir)) {
    fs.rmSync(generatedDir, { recursive: true, force: true });
  }
}

function insertPageAssets(projectId: number, files: Array<{ filename: string; buffer: Buffer }>): number {
  const now = nowIso();
  const projectDir = path.join(config.uploadDir, String(projectId));
  ensureDir(projectDir);

  const insertStmt = db.prepare(
    "INSERT INTO page_assets (project_id, page_number, filename, file_path, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );

  let inserted = 0;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const pageNumber = i + 1;
    const ext = path.extname(file.filename).toLowerCase() || ".png";
    const safeName = `${String(pageNumber).padStart(4, "0")}_${sanitizeFilename(path.basename(file.filename, ext))}${ext}`;
    const targetPath = path.join(projectDir, safeName);

    fs.writeFileSync(targetPath, file.buffer);

    const dimensions = imageSize(file.buffer);
    const width = dimensions.width ?? 0;
    const height = dimensions.height ?? 0;

    if (!width || !height) {
      fs.unlinkSync(targetPath);
      throw new Error(`Invalid image dimensions: ${file.filename}`);
    }

    insertStmt.run(projectId, pageNumber, safeName, targetPath, width, height, now);
    inserted += 1;
  }

  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

  return inserted;
}

export function importProjectAssets(
  projectId: number,
  userId: number,
  zipFilePath: string | undefined,
  imageFiles: Array<{ originalname: string; path: string }> | undefined
): { importedPages: number } {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  const imported = db.transaction(() => {
    resetAssetsAndShots(projectId);

    const files: Array<{ filename: string; buffer: Buffer }> = [];

    if (zipFilePath) {
      const zip = new AdmZip(zipFilePath);
      const entries = zip
        .getEntries()
        .filter((entry) => !entry.isDirectory && isImageFile(entry.entryName))
        .sort((a, b) => naturalSort(a.entryName, b.entryName));

      for (const entry of entries) {
        files.push({ filename: path.basename(entry.entryName), buffer: entry.getData() });
      }
    }

    if (imageFiles && imageFiles.length > 0) {
      const sorted = [...imageFiles].sort((a, b) => naturalSort(a.originalname, b.originalname));
      for (const file of sorted) {
        files.push({ filename: file.originalname, buffer: fs.readFileSync(file.path) });
      }
    }

    if (files.length === 0) {
      throw new Error("No valid image files found");
    }

    return insertPageAssets(projectId, files);
  })();

  logAudit(userId, "project.import", projectId, { importedPages: imported });

  return { importedPages: imported };
}

export async function extractPanels(projectId: number, userId: number): Promise<{ extractedPanels: number }> {
  const assets = db
    .prepare("SELECT id, file_path, width, height FROM page_assets WHERE project_id = ? ORDER BY page_number ASC")
    .all(projectId) as Array<{ id: number; file_path: string; width: number; height: number }>;

  if (assets.length === 0) {
    throw new Error("No page assets found. Import images first.");
  }

  const now = nowIso();
  const projectGeneratedDir = path.join(config.generatedDir, String(projectId));
  const panelDir = path.join(projectGeneratedDir, "panels");

  if (fs.existsSync(panelDir)) {
    fs.rmSync(panelDir, { recursive: true, force: true });
  }
  ensureDir(panelDir);

  const panelRecords: Array<{
    pageAssetId: number;
    panelOrder: number;
    x: number;
    y: number;
    width: number;
    height: number;
    imagePath: string;
  }> = [];

  let panelOrder = 0;
  try {
    for (const asset of assets) {
      const layouts = splitPanelLayout(asset.width, asset.height);
      for (let i = 0; i < layouts.length; i += 1) {
        panelOrder += 1;
        const layout = layouts[i];
        const panelImagePath = path.join(panelDir, `panel_${String(panelOrder).padStart(5, "0")}.png`);

        await cropPanelImage({
          sourcePath: asset.file_path,
          targetPath: panelImagePath,
          x: layout.x,
          y: layout.y,
          width: layout.width,
          height: layout.height,
        });

        panelRecords.push({
          pageAssetId: asset.id,
          panelOrder,
          x: layout.x,
          y: layout.y,
          width: layout.width,
          height: layout.height,
          imagePath: panelImagePath,
        });
      }
    }

    db.transaction(() => {
      db.prepare("DELETE FROM shots WHERE project_id = ? AND source_type = 'AI_CLIP'").run(projectId);
      db.prepare("DELETE FROM generated_clips WHERE project_id = ?").run(projectId);
      db.prepare("DELETE FROM motion_generation_jobs WHERE project_id = ?").run(projectId);
      db.prepare("DELETE FROM character_masks WHERE project_id = ?").run(projectId);
      db.prepare("DELETE FROM panels WHERE project_id = ?").run(projectId);

      const insert = db.prepare(
        `INSERT INTO panels
        (project_id, page_asset_id, panel_order, x, y, width, height, image_path, attempts_used, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      );

      for (const record of panelRecords) {
        insert.run(
          projectId,
          record.pageAssetId,
          record.panelOrder,
          record.x,
          record.y,
          record.width,
          record.height,
          record.imagePath,
          now,
          now
        );
      }
      db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);
    })();
  } catch (error) {
    if (fs.existsSync(panelDir)) {
      fs.rmSync(panelDir, { recursive: true, force: true });
    }
    throw error;
  }

  logAudit(userId, "panel.extract", projectId, { extractedPanels: panelOrder });
  return { extractedPanels: panelOrder };
}

export function getPanels(projectId: number): {
  panels: Array<
    Panel & {
      characters: CharacterMask[];
      generatedClips: GeneratedClip[];
      latestMotionJob: MotionGenerationJob | null;
    }
  >;
} {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  const panels = db
    .prepare("SELECT * FROM panels WHERE project_id = ? ORDER BY panel_order ASC")
    .all(projectId)
    .map(mapPanelRow);

  const characters = db
    .prepare("SELECT * FROM character_masks WHERE project_id = ? ORDER BY id ASC")
    .all(projectId)
    .map(mapCharacterMaskRow);

  const clips = db
    .prepare("SELECT * FROM generated_clips WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId)
    .map(mapGeneratedClipRow);

  const jobs = db
    .prepare("SELECT * FROM motion_generation_jobs WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId)
    .map(mapMotionJobRow);

  const responsePanels = panels.map((panel) => {
    const panelCharacters = characters.filter((item) => item.panelId === panel.id);
    const panelClips = clips.filter((item) => item.panelId === panel.id);
    const latestMotionJob = jobs.find((item) => item.panelId === panel.id) ?? null;

    return {
      ...panel,
      characters: panelCharacters,
      generatedClips: panelClips,
      latestMotionJob,
    };
  });

  return { panels: responsePanels };
}

export function extractCharacters(projectId: number, panelId: number, userId: number): {
  panelId: number;
  createdCharacters: number;
  characters: CharacterMask[];
} {
  const panel = db
    .prepare("SELECT id, width, height FROM panels WHERE id = ? AND project_id = ?")
    .get(panelId, projectId) as { id: number; width: number; height: number } | undefined;

  if (!panel) {
    throw new Error("Panel not found");
  }

  const now = nowIso();
  const defaultMask = {
    type: "rect",
    x: 0,
    y: 0,
    width: panel.width,
    height: panel.height,
  };

  const createdCharacters = db.transaction(() => {
    db.prepare("DELETE FROM character_masks WHERE project_id = ? AND panel_id = ?").run(projectId, panelId);

    const insert = db.prepare(
      `INSERT INTO character_masks
      (project_id, panel_id, name, mask_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`
    );

    insert.run(projectId, panelId, "Character 1", JSON.stringify(defaultMask), now, now);

    db.prepare("UPDATE panels SET updated_at = ? WHERE id = ?").run(now, panelId);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

    return 1;
  })();

  const characters = db
    .prepare("SELECT * FROM character_masks WHERE project_id = ? AND panel_id = ? ORDER BY id ASC")
    .all(projectId, panelId)
    .map(mapCharacterMaskRow);

  logAudit(userId, "panel.characters.extract", projectId, { panelId, createdCharacters });
  return { panelId, createdCharacters, characters };
}

export function updateCharacterMask(
  projectId: number,
  panelId: number,
  charId: number,
  userId: number,
  mask: Record<string, unknown>
): CharacterMask {
  const row = db
    .prepare("SELECT id FROM character_masks WHERE id = ? AND project_id = ? AND panel_id = ?")
    .get(charId, projectId, panelId) as { id: number } | undefined;

  if (!row) {
    throw new Error("Character mask not found");
  }

  const now = nowIso();
  db.prepare("UPDATE character_masks SET mask_json = ?, updated_at = ? WHERE id = ?").run(
    JSON.stringify(mask ?? {}),
    now,
    charId
  );

  db.prepare("UPDATE panels SET updated_at = ? WHERE id = ?").run(now, panelId);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

  logAudit(userId, "panel.characters.mask.update", projectId, { panelId, charId });

  const updated = db
    .prepare("SELECT * FROM character_masks WHERE id = ?")
    .get(charId) as Record<string, unknown>;

  return mapCharacterMaskRow(updated);
}

export function createMotionJob(
  projectId: number,
  panelId: number,
  userId: number,
  input: {
    prompt: string;
    styleHint?: string;
    durationSec?: number;
  }
): { jobId: number; attemptNo: number; remainingAttempts: number } {
  const project = db
    .prepare("SELECT id, ai_backend, allow_external_inference FROM projects WHERE id = ?")
    .get(projectId) as
    | { id: number; ai_backend: AiBackend; allow_external_inference: number }
    | undefined;

  if (!project) {
    throw new Error("Project not found");
  }

  const panel = db
    .prepare("SELECT id, attempts_used FROM panels WHERE id = ? AND project_id = ?")
    .get(panelId, projectId) as { id: number; attempts_used: number } | undefined;

  if (!panel) {
    throw new Error("Panel not found");
  }

  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    throw new Error("prompt is required");
  }

  const backend = normalizeAiBackend(project.ai_backend);
  const allowExternalInference = normalizeAllowExternal(project.allow_external_inference);

  if (backend === "cloud" && !allowExternalInference) {
    throw new Error("External inference is disabled for this project");
  }

  const attemptsUsed = Number(panel.attempts_used ?? 0);
  if (attemptsUsed >= config.maxPanelRegenerations) {
    throw new Error(`Regeneration limit reached for this panel (max ${config.maxPanelRegenerations})`);
  }

  const attemptNo = attemptsUsed + 1;
  const durationSec = clamp(Number(input.durationSec ?? config.defaultMotionDurationSec), 0.5, 8);
  const styleHint = String(input.styleHint ?? "").trim();
  const now = nowIso();

  const jobId = db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO motion_generation_jobs
        (project_id, panel_id, backend, prompt, style_hint, duration_sec, attempt_no, status, progress, error_message, generated_clip_id, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, NULL, NULL, ?, ?, ?)`
      )
      .run(projectId, panelId, backend, prompt, styleHint, durationSec, attemptNo, userId, now, now);

    db.prepare("UPDATE panels SET attempts_used = ?, updated_at = ? WHERE id = ?").run(attemptNo, now, panelId);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

    return Number(result.lastInsertRowid);
  })();

  const remainingAttempts = config.maxPanelRegenerations - attemptNo;
  logAudit(userId, "motion.generate.enqueue", projectId, { panelId, jobId, attemptNo, backend });

  return { jobId, attemptNo, remainingAttempts };
}

export function getMotionJob(jobId: number): MotionGenerationJob | null {
  const row = db.prepare("SELECT * FROM motion_generation_jobs WHERE id = ?").get(jobId);
  if (!row) {
    return null;
  }
  return mapMotionJobRow(row);
}

export function adoptGeneratedClip(
  projectId: number,
  panelId: number,
  clipId: number,
  userId: number
): { clipId: number; shotId: number } {
  const targetClip = db
    .prepare(
      `SELECT gc.id, gc.project_id, gc.panel_id, gc.duration_sec, p.page_asset_id
       FROM generated_clips gc
       INNER JOIN panels p ON p.id = gc.panel_id
       WHERE gc.id = ? AND gc.project_id = ? AND gc.panel_id = ?`
    )
    .get(clipId, projectId, panelId) as
    | { id: number; project_id: number; panel_id: number; duration_sec: number; page_asset_id: number }
    | undefined;

  if (!targetClip) {
    throw new Error("Generated clip not found");
  }

  const now = nowIso();

  const shotId = db.transaction(() => {
    db.prepare("UPDATE generated_clips SET is_adopted = 0, updated_at = ? WHERE project_id = ? AND panel_id = ?").run(
      now,
      projectId,
      panelId
    );
    db.prepare("UPDATE generated_clips SET is_adopted = 1, updated_at = ? WHERE id = ?").run(now, clipId);

    const existingShot = db
      .prepare(
        `SELECT s.id
         FROM shots s
         INNER JOIN generated_clips gc ON gc.id = s.source_ref_id
         WHERE s.project_id = ? AND s.source_type = 'AI_CLIP' AND gc.panel_id = ?
         ORDER BY s.shot_order ASC
         LIMIT 1`
      )
      .get(projectId, panelId) as { id: number } | undefined;

    if (existingShot) {
      db.prepare(
        `UPDATE shots
         SET page_asset_id = ?, duration_sec = ?, start_zoom = 1, end_zoom = 1, start_x = 0.5, start_y = 0.5, end_x = 0.5, end_y = 0.5,
             source_type = 'AI_CLIP', source_ref_id = ?, updated_at = ?
         WHERE id = ?`
      ).run(targetClip.page_asset_id, targetClip.duration_sec, clipId, now, existingShot.id);

      db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);
      return existingShot.id;
    }

    const maxOrderRow = db
      .prepare("SELECT COALESCE(MAX(shot_order), 0) AS maxOrder FROM shots WHERE project_id = ?")
      .get(projectId) as { maxOrder: number };
    const shotOrder = Number(maxOrderRow.maxOrder ?? 0) + 1;

    const inserted = db
      .prepare(
        `INSERT INTO shots
        (project_id, page_asset_id, shot_order, duration_sec, start_zoom, end_zoom, start_x, start_y, end_x, end_y, source_type, source_ref_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, 1, 0.5, 0.5, 0.5, 0.5, 'AI_CLIP', ?, ?, ?)`
      )
      .run(projectId, targetClip.page_asset_id, shotOrder, targetClip.duration_sec, clipId, now, now);

    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);
    return Number(inserted.lastInsertRowid);
  })();

  logAudit(userId, "motion.clip.adopt", projectId, { panelId, clipId, shotId });
  return { clipId, shotId };
}

export function autoSuggestShots(projectId: number, userId: number): { createdShots: number } {
  const assets = db
    .prepare("SELECT id, page_number FROM page_assets WHERE project_id = ? ORDER BY page_number ASC")
    .all(projectId) as Array<{ id: number; page_number: number }>;

  if (assets.length === 0) {
    throw new Error("No page assets found. Import images first.");
  }

  const now = nowIso();
  const createdShots = db.transaction(() => {
    db.prepare("DELETE FROM shots WHERE project_id = ?").run(projectId);
    const insert = db.prepare(
      `INSERT INTO shots
      (project_id, page_asset_id, shot_order, duration_sec, start_zoom, end_zoom, start_x, start_y, end_x, end_y, source_type, source_ref_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IMAGE', NULL, ?, ?)`
    );

    let count = 0;

    for (let i = 0; i < assets.length; i += 1) {
      const page = assets[i];
      const odd = i % 2 === 0;

      insert.run(
        projectId,
        page.id,
        i + 1,
        config.defaultShotDurationSec,
        odd ? 1.02 : 1.08,
        odd ? 1.1 : 1.02,
        odd ? 0.48 : 0.52,
        0.5,
        odd ? 0.52 : 0.48,
        0.5,
        now,
        now
      );
      count += 1;
    }

    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

    return count;
  })();

  logAudit(userId, "timeline.auto_suggest", projectId, { createdShots });
  return { createdShots };
}

function normalizeTimelineShot(shot: TimelineInputShot): TimelineInputShot {
  const sourceType = shot.sourceType === "AI_CLIP" ? "AI_CLIP" : "IMAGE";
  const numericSourceRef = Number(shot.sourceRefId ?? 0);
  const sourceRefId = Number.isInteger(numericSourceRef) && numericSourceRef > 0 ? numericSourceRef : null;

  return {
    pageAssetId: Number(shot.pageAssetId),
    durationSec: clamp(Number(shot.durationSec), 0.5, 20),
    startZoom: clamp(Number(shot.startZoom), 1, 4),
    endZoom: clamp(Number(shot.endZoom), 1, 4),
    startX: clamp(Number(shot.startX), 0, 1),
    startY: clamp(Number(shot.startY), 0, 1),
    endX: clamp(Number(shot.endX), 0, 1),
    endY: clamp(Number(shot.endY), 0, 1),
    sourceType,
    sourceRefId,
  };
}

export function saveTimeline(projectId: number, userId: number, shots: TimelineInputShot[]): { updatedShots: number } {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  if (!Array.isArray(shots) || shots.length === 0) {
    throw new Error("shots must be a non-empty array");
  }

  const validAssetIds = new Set<number>(
    (db
      .prepare("SELECT id FROM page_assets WHERE project_id = ?")
      .all(projectId) as Array<{ id: number }>).map((row) => row.id)
  );

  const validClipIds = new Set<number>(
    (db
      .prepare("SELECT id FROM generated_clips WHERE project_id = ?")
      .all(projectId) as Array<{ id: number }>).map((row) => row.id)
  );

  const now = nowIso();

  const updatedShots = db.transaction(() => {
    db.prepare("DELETE FROM shots WHERE project_id = ?").run(projectId);

    const insert = db.prepare(
      `INSERT INTO shots
      (project_id, page_asset_id, shot_order, duration_sec, start_zoom, end_zoom, start_x, start_y, end_x, end_y, source_type, source_ref_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let index = 0;
    for (const raw of shots) {
      const shot = normalizeTimelineShot(raw);
      if (!Number.isInteger(shot.pageAssetId) || !validAssetIds.has(shot.pageAssetId)) {
        throw new Error(`Invalid pageAssetId: ${shot.pageAssetId}`);
      }

      if (shot.sourceType === "AI_CLIP") {
        if (!shot.sourceRefId || !validClipIds.has(shot.sourceRefId)) {
          throw new Error(`Invalid sourceRefId for AI_CLIP: ${String(shot.sourceRefId)}`);
        }
      } else {
        shot.sourceRefId = null;
      }

      index += 1;
      insert.run(
        projectId,
        shot.pageAssetId,
        index,
        shot.durationSec,
        shot.startZoom,
        shot.endZoom,
        shot.startX,
        shot.startY,
        shot.endX,
        shot.endY,
        shot.sourceType,
        shot.sourceRefId,
        now,
        now
      );
    }

    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), projectId);

    return index;
  })();

  logAudit(userId, "timeline.save", projectId, { updatedShots });

  return { updatedShots };
}

export function acquireLock(projectId: number, userId: number): { lockedBy: number; lockedAt: string } {
  const project = db
    .prepare("SELECT id, locked_by, locked_at FROM projects WHERE id = ?")
    .get(projectId) as { id: number; locked_by: number | null; locked_at: string | null } | undefined;

  if (!project) {
    throw new Error("Project not found");
  }

  if (project.locked_by && project.locked_by !== userId) {
    throw new Error("Project is locked by another user");
  }

  const now = nowIso();
  db.prepare("UPDATE projects SET locked_by = ?, locked_at = ?, updated_at = ? WHERE id = ?").run(
    userId,
    now,
    now,
    projectId
  );

  logAudit(userId, "project.lock.acquire", projectId);
  return { lockedBy: userId, lockedAt: now };
}

export function releaseLock(projectId: number, userId: number): void {
  const project = db
    .prepare("SELECT id, locked_by FROM projects WHERE id = ?")
    .get(projectId) as { id: number; locked_by: number | null } | undefined;

  if (!project) {
    throw new Error("Project not found");
  }

  if (project.locked_by && project.locked_by !== userId) {
    throw new Error("You do not own this lock");
  }

  db.prepare("UPDATE projects SET locked_by = NULL, locked_at = NULL, updated_at = ? WHERE id = ?").run(nowIso(), projectId);
  logAudit(userId, "project.lock.release", projectId);
}

export function enqueueExportJobs(projectId: number, userId: number, presetOrBoth: ExportPreset | "BOTH"): { jobIds: number[] } {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  const shotCount = db
    .prepare("SELECT COUNT(*) AS count FROM shots WHERE project_id = ?")
    .get(projectId) as { count: number };

  if (shotCount.count === 0) {
    throw new Error("No timeline shots found. Run auto-suggest or save timeline first.");
  }

  const presets = presetOrBoth === "BOTH" ? (Object.keys(exportPresets) as ExportPreset[]) : [presetOrBoth];
  const now = nowIso();

  const jobIds = db.transaction(() => {
    const insert = db.prepare(
      `INSERT INTO render_jobs
      (project_id, preset, status, progress, output_path, error_message, created_by, created_at, updated_at)
      VALUES (?, ?, 'queued', 0, NULL, NULL, ?, ?, ?)`
    );

    const ids: number[] = [];
    for (const preset of presets) {
      const result = insert.run(projectId, preset, userId, now, now);
      ids.push(Number(result.lastInsertRowid));
    }
    return ids;
  })();

  logAudit(userId, "export.enqueue", projectId, { presets, jobIds });

  return { jobIds };
}
