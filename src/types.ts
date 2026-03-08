import type { AiBackend, ExportPreset } from "./config";

export interface User {
  id: number;
  username: string;
  role: "admin" | "editor";
}

export interface Project {
  id: number;
  name: string;
  description: string;
  status: string;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
  lockedBy: number | null;
  lockedAt: string | null;
  aiBackend: AiBackend;
  allowExternalInference: boolean;
}

export interface PageAsset {
  id: number;
  projectId: number;
  pageNumber: number;
  filename: string;
  filePath: string;
  width: number;
  height: number;
  createdAt: string;
}

export interface Shot {
  id: number;
  projectId: number;
  pageAssetId: number;
  shotOrder: number;
  durationSec: number;
  startZoom: number;
  endZoom: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  sourceType: "IMAGE" | "AI_CLIP";
  sourceRefId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RenderJob {
  id: number;
  projectId: number;
  preset: ExportPreset;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  outputPath: string | null;
  errorMessage: string | null;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineInputShot {
  pageAssetId: number;
  durationSec: number;
  startZoom: number;
  endZoom: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  sourceType?: "IMAGE" | "AI_CLIP";
  sourceRefId?: number | null;
}

export interface ProjectAiSettings {
  aiBackend: AiBackend;
  allowExternalInference: boolean;
}

export interface Panel {
  id: number;
  projectId: number;
  pageAssetId: number;
  panelOrder: number;
  x: number;
  y: number;
  width: number;
  height: number;
  imagePath: string;
  createdAt: string;
  updatedAt: string;
  attemptsUsed: number;
}

export interface CharacterMask {
  id: number;
  projectId: number;
  panelId: number;
  name: string;
  mask: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface MotionGenerationJob {
  id: number;
  projectId: number;
  panelId: number;
  backend: AiBackend;
  prompt: string;
  styleHint: string;
  durationSec: number;
  attemptNo: number;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  errorMessage: string | null;
  generatedClipId: number | null;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedClip {
  id: number;
  projectId: number;
  panelId: number;
  motionJobId: number;
  backend: AiBackend;
  clipPath: string;
  durationSec: number;
  prompt: string;
  styleHint: string;
  isAdopted: boolean;
  createdAt: string;
  updatedAt: string;
}
