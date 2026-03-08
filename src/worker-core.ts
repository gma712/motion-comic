import path from "path";
import { db } from "./db";
import { config, type AiBackend, type ExportPreset } from "./config";
import { nowIso } from "./utils";
import { renderWithFfmpeg, type RenderShot } from "./renderer";
import { resolveMotionAdapter, type MotionAdapter } from "./motion-adapters";

export type JobRenderer = (params: {
  projectId: number;
  preset: ExportPreset;
  shots: RenderShot[];
  outputPath: string;
}) => Promise<void>;

export type MotionAdapterResolver = (backend: AiBackend) => MotionAdapter;

function pickQueuedMotionJob():
  | {
      id: number;
      project_id: number;
      panel_id: number;
      backend: AiBackend;
      prompt: string;
      style_hint: string;
      duration_sec: number;
      created_by: number;
    }
  | null {
  const job = db
    .prepare(
      `SELECT id, project_id, panel_id, backend, prompt, style_hint, duration_sec, created_by
       FROM motion_generation_jobs
       WHERE status = 'queued'
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .get() as
    | {
        id: number;
        project_id: number;
        panel_id: number;
        backend: AiBackend;
        prompt: string;
        style_hint: string;
        duration_sec: number;
        created_by: number;
      }
    | undefined;

  if (!job) {
    return null;
  }

  const updated = db
    .prepare(
      "UPDATE motion_generation_jobs SET status = 'processing', progress = 0.05, updated_at = ? WHERE id = ? AND status = 'queued'"
    )
    .run(nowIso(), job.id);

  if (updated.changes === 0) {
    return null;
  }

  return job;
}

function pickQueuedRenderJob(): { id: number; project_id: number; preset: ExportPreset } | null {
  const job = db
    .prepare("SELECT id, project_id, preset FROM render_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
    .get() as { id: number; project_id: number; preset: ExportPreset } | undefined;

  if (!job) {
    return null;
  }

  const updated = db
    .prepare("UPDATE render_jobs SET status = 'processing', progress = 0.05, updated_at = ? WHERE id = ? AND status = 'queued'")
    .run(nowIso(), job.id);

  if (updated.changes === 0) {
    return null;
  }

  return job;
}

function loadRenderShots(projectId: number): RenderShot[] {
  const rows = db
    .prepare(
      `SELECT
         s.shot_order,
         s.duration_sec,
         s.start_zoom,
         s.end_zoom,
         s.start_x,
         s.start_y,
         s.end_x,
         s.end_y,
         s.source_type,
         a.file_path AS image_path,
         gc.clip_path AS clip_path
       FROM shots s
       INNER JOIN page_assets a ON a.id = s.page_asset_id
       LEFT JOIN generated_clips gc ON gc.id = s.source_ref_id
       WHERE s.project_id = ?
       ORDER BY s.shot_order ASC`
    )
    .all(projectId) as Array<{
    shot_order: number;
    duration_sec: number;
    start_zoom: number;
    end_zoom: number;
    start_x: number;
    start_y: number;
    end_x: number;
    end_y: number;
    source_type: "IMAGE" | "AI_CLIP";
    image_path: string;
    clip_path: string | null;
  }>;

  return rows.map((row) => ({
    order: row.shot_order,
    sourceType: row.source_type === "AI_CLIP" ? "AI_CLIP" : "IMAGE",
    imagePath: row.image_path,
    clipPath: row.clip_path ?? undefined,
    durationSec: row.duration_sec,
    startZoom: row.start_zoom,
    endZoom: row.end_zoom,
    startX: row.start_x,
    startY: row.start_y,
    endX: row.end_x,
    endY: row.end_y,
  }));
}

export async function processNextQueuedMotionJob(
  adapterResolver: MotionAdapterResolver = resolveMotionAdapter
): Promise<number | null> {
  const job = pickQueuedMotionJob();
  if (!job) {
    return null;
  }

  try {
    const panel = db
      .prepare("SELECT id, image_path FROM panels WHERE id = ? AND project_id = ?")
      .get(job.panel_id, job.project_id) as { id: number; image_path: string } | undefined;

    if (!panel) {
      throw new Error("Panel not found");
    }

    const project = db
      .prepare("SELECT ai_backend, allow_external_inference FROM projects WHERE id = ?")
      .get(job.project_id) as { ai_backend: AiBackend; allow_external_inference: number } | undefined;

    if (!project) {
      throw new Error("Project not found");
    }

    const backend = job.backend === "self_host" ? "self_host" : "cloud";
    if (backend === "cloud" && !(project.allow_external_inference === 1)) {
      throw new Error("External inference is disabled for this project");
    }

    const characterMasks = db
      .prepare("SELECT id, name, mask_json FROM character_masks WHERE project_id = ? AND panel_id = ? ORDER BY id ASC")
      .all(job.project_id, job.panel_id)
      .map((row: any) => {
        let parsed: Record<string, unknown> = {};
        try {
          const obj = JSON.parse(String(row.mask_json));
          if (obj && typeof obj === "object") {
            parsed = obj as Record<string, unknown>;
          }
        } catch {
          parsed = {};
        }

        return {
          id: Number(row.id),
          name: String(row.name),
          mask: parsed,
        };
      });

    db.prepare("UPDATE motion_generation_jobs SET progress = 0.35, updated_at = ? WHERE id = ?").run(nowIso(), job.id);

    const outputPath = path.join(
      config.generatedDir,
      String(job.project_id),
      "clips",
      `panel_${job.panel_id}_job_${job.id}.mp4`
    );

    const adapter = adapterResolver(backend);
    const result = await adapter.generatePanelMotion({
      projectId: job.project_id,
      panelId: job.panel_id,
      inputImagePath: panel.image_path,
      characterMasks,
      prompt: job.prompt,
      styleHint: job.style_hint,
      durationSec: job.duration_sec,
      outputPath,
    });

    const now = nowIso();
    const clipId = db.transaction(() => {
      const clipResult = db
        .prepare(
          `INSERT INTO generated_clips
          (project_id, panel_id, motion_job_id, backend, clip_path, duration_sec, prompt, style_hint, is_adopted, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          job.project_id,
          job.panel_id,
          job.id,
          backend,
          result.clipPath,
          job.duration_sec,
          job.prompt,
          job.style_hint,
          now,
          now
        );

      const generatedClipId = Number(clipResult.lastInsertRowid);

      db.prepare(
        "UPDATE motion_generation_jobs SET status = 'completed', progress = 1, generated_clip_id = ?, error_message = NULL, updated_at = ? WHERE id = ?"
      ).run(generatedClipId, now, job.id);

      db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), job.project_id);

      return generatedClipId;
    })();

    return clipId;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown motion generation error";
    db.prepare(
      "UPDATE motion_generation_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?"
    ).run(message, nowIso(), job.id);
    return job.id;
  }
}

export async function processNextQueuedRenderJob(renderer: JobRenderer = renderWithFfmpeg): Promise<number | null> {
  const job = pickQueuedRenderJob();
  if (!job) {
    return null;
  }

  const outputPath = path.join(config.exportDir, `${job.project_id}_${job.id}_${job.preset.toLowerCase()}.mp4`);

  try {
    const shots = loadRenderShots(job.project_id);
    if (shots.length === 0) {
      throw new Error("No shots found for this project");
    }

    await renderer({
      projectId: job.project_id,
      preset: job.preset,
      shots,
      outputPath,
    });

    db.prepare(
      "UPDATE render_jobs SET status = 'completed', progress = 1, output_path = ?, error_message = NULL, updated_at = ? WHERE id = ?"
    ).run(outputPath, nowIso(), job.id);

    return job.id;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown render error";
    db.prepare("UPDATE render_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
      message,
      nowIso(),
      job.id
    );
    return job.id;
  }
}

export async function processNextQueuedJob(
  renderer: JobRenderer = renderWithFfmpeg,
  adapterResolver: MotionAdapterResolver = resolveMotionAdapter
): Promise<number | null> {
  const motionId = await processNextQueuedMotionJob(adapterResolver);
  if (motionId) {
    return motionId;
  }

  return processNextQueuedRenderJob(renderer);
}
