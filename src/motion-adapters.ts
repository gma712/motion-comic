import { spawn } from "child_process";
import path from "path";
import { config, type AiBackend } from "./config";
import { ensureDir } from "./utils";

export interface MotionGenerationRequest {
  projectId: number;
  panelId: number;
  inputImagePath: string;
  characterMasks: Array<{ id: number; name: string; mask: Record<string, unknown> }>;
  prompt: string;
  styleHint: string;
  durationSec: number;
  outputPath: string;
}

export interface MotionGenerationResult {
  clipPath: string;
  metadata: Record<string, unknown>;
}

export interface MotionAdapter {
  backend: AiBackend;
  generatePanelMotion(request: MotionGenerationRequest): Promise<MotionGenerationResult>;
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

class FallbackMotionAdapter implements MotionAdapter {
  public readonly backend: AiBackend;

  constructor(backend: AiBackend) {
    this.backend = backend;
  }

  async generatePanelMotion(request: MotionGenerationRequest): Promise<MotionGenerationResult> {
    ensureDir(path.dirname(request.outputPath));

    const fps = config.fps;
    const frames = Math.max(2, Math.round(request.durationSec * fps));
    const zoomExpr = `1+0.08*on/${frames - 1}`;
    const xExpr = "iw/2-(iw/zoom/2)";
    const yExpr = "ih/2-(ih/zoom/2)";
    const filter = `zoompan=z=${zoomExpr}:x=${xExpr}:y=${yExpr}:d=1:s=1280x720:fps=${fps},format=yuv420p`;

    await runFfmpeg([
      "-y",
      "-loop",
      "1",
      "-i",
      request.inputImagePath,
      "-vf",
      filter,
      "-t",
      String(Number(request.durationSec.toFixed(3))),
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      request.outputPath,
    ]);

    return {
      clipPath: request.outputPath,
      metadata: {
        backend: this.backend,
        prompt: request.prompt,
        styleHint: request.styleHint,
        characters: request.characterMasks.length,
      },
    };
  }
}

const cloudAdapter = new FallbackMotionAdapter("cloud");
const comfyAdapter = new FallbackMotionAdapter("self_host");

export function resolveMotionAdapter(backend: AiBackend): MotionAdapter {
  return backend === "self_host" ? comfyAdapter : cloudAdapter;
}
