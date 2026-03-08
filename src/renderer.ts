import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { config, exportPresets, type ExportPreset } from "./config";
import { ensureDir } from "./utils";

export interface RenderShot {
  order: number;
  sourceType: "IMAGE" | "AI_CLIP";
  imagePath?: string;
  clipPath?: string;
  durationSec: number;
  startZoom: number;
  endZoom: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export function buildImageZoomPanFilter(params: {
  shot: Pick<RenderShot, "durationSec" | "startZoom" | "endZoom" | "startX" | "startY" | "endX" | "endY">;
  width: number;
  height: number;
  fps: number;
}): { frames: number; filter: string } {
  const { shot, width, height, fps } = params;
  const frames = Math.max(1, Math.round(shot.durationSec * fps));
  const frameProgress = `on/${Math.max(1, frames - 1)}`;

  const startZoom = Number(shot.startZoom.toFixed(4));
  const endZoom = Number(shot.endZoom.toFixed(4));
  const startX = Number(shot.startX.toFixed(4));
  const endX = Number(shot.endX.toFixed(4));
  const startY = Number(shot.startY.toFixed(4));
  const endY = Number(shot.endY.toFixed(4));

  const zoomExpr = `${startZoom}+(${endZoom}-${startZoom})*${frameProgress}`;
  const centerXExpr = `${startX}+(${endX}-${startX})*${frameProgress}`;
  const centerYExpr = `${startY}+(${endY}-${startY})*${frameProgress}`;
  const xExpr = `iw*(${centerXExpr})-iw/zoom/2`;
  const yExpr = `ih*(${centerYExpr})-ih/zoom/2`;

  const filter = `zoompan=z=${zoomExpr}:x=${xExpr}:y=${yExpr}:d=${frames}:s=${width}x${height}:fps=${fps},format=yuv420p`;
  return { frames, filter };
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: "pipe" });

    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      reject(error);
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
    });
  });
}

function presetScaleFilter(width: number, height: number, fps: number): string {
  return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},format=yuv420p`;
}

async function renderImageSegment(params: {
  shot: RenderShot;
  width: number;
  height: number;
  fps: number;
  segmentPath: string;
}): Promise<void> {
  const { shot, width, height, fps, segmentPath } = params;
  if (!shot.imagePath) {
    throw new Error(`Missing imagePath for IMAGE shot #${shot.order}`);
  }

  const { filter } = buildImageZoomPanFilter({ shot, width, height, fps });

  await runFfmpeg([
    "-y",
    "-loop",
    "1",
    "-i",
    shot.imagePath,
    "-vf",
    filter,
    "-t",
    String(Number(shot.durationSec.toFixed(3))),
    "-r",
    String(fps),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    segmentPath,
  ]);
}

async function renderClipSegment(params: {
  shot: RenderShot;
  width: number;
  height: number;
  fps: number;
  segmentPath: string;
}): Promise<void> {
  const { shot, width, height, fps, segmentPath } = params;
  if (!shot.clipPath) {
    throw new Error(`Missing clipPath for AI_CLIP shot #${shot.order}`);
  }

  if (!fs.existsSync(shot.clipPath)) {
    throw new Error(`Clip file not found: ${shot.clipPath}`);
  }

  await runFfmpeg([
    "-y",
    "-stream_loop",
    "-1",
    "-i",
    shot.clipPath,
    "-t",
    String(Number(shot.durationSec.toFixed(3))),
    "-vf",
    presetScaleFilter(width, height, fps),
    "-r",
    String(fps),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    segmentPath,
  ]);
}

export async function renderWithFfmpeg(params: {
  projectId: number;
  preset: ExportPreset;
  shots: RenderShot[];
  outputPath: string;
}): Promise<void> {
  const { projectId, preset, shots, outputPath } = params;
  const presetConfig = exportPresets[preset];
  const fps = config.fps;

  ensureDir(path.dirname(outputPath));

  const workDir = fs.mkdtempSync(path.join(config.tempDir, `render-${projectId}-`));
  try {
    const segments: string[] = [];

    for (const shot of shots) {
      const segmentPath = path.join(workDir, `shot_${String(shot.order).padStart(4, "0")}.mp4`);
      segments.push(segmentPath);

      if (shot.sourceType === "AI_CLIP") {
        await renderClipSegment({
          shot,
          width: presetConfig.width,
          height: presetConfig.height,
          fps,
          segmentPath,
        });
      } else {
        await renderImageSegment({
          shot,
          width: presetConfig.width,
          height: presetConfig.height,
          fps,
          segmentPath,
        });
      }
    }

    const concatFile = path.join(workDir, "concat.txt");
    const concatText = segments.map((segment) => `file '${segment.replace(/'/g, "'\\''")}'`).join(os.EOL);
    fs.writeFileSync(concatFile, concatText, "utf8");

    await runFfmpeg([
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatFile,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(fps),
      outputPath,
    ]);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
