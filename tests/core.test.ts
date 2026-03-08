import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { imageSize } from "image-size";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe("Motion Comic AI panel workflow", () => {
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5Wv6YAAAAASUVORK5CYII=",
    "base64"
  );

  let rootDir = "";
  let db: any;
  let createProject: any;
  let updateProjectAiSettings: any;
  let importProjectAssets: any;
  let autoSuggestShots: any;
  let getProject: any;
  let extractPanels: any;
  let getPanels: any;
  let extractCharacters: any;
  let updateCharacterMask: any;
  let createMotionJob: any;
  let getMotionJob: any;
  let adoptGeneratedClip: any;
  let enqueueExportJobs: any;
  let processNextQueuedMotionJob: any;
  let processNextQueuedRenderJob: any;
  let buildImageZoomPanFilter: any;
  let parseAiBackend: any;
  let statusFromError: any;

  async function createSolidImage(filePath: string, width: number, height: number): Promise<void> {
    await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toFile(filePath);
  }

  beforeAll(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "motion-comic-test-"));
    process.env.DATA_DIR = rootDir;
    process.env.DB_PATH = path.join(rootDir, "app.db");
    process.env.UPLOAD_DIR = path.join(rootDir, "uploads");
    process.env.EXPORT_DIR = path.join(rootDir, "exports");
    process.env.GENERATED_DIR = path.join(rootDir, "generated");
    process.env.TEMP_DIR = path.join(rootDir, "tmp");

    const dbModule = await import("../src/db");
    const projectModule = await import("../src/project-service");
    const workerModule = await import("../src/worker-core");
    const appModule = await import("../src/app");
    const rendererModule = await import("../src/renderer");

    db = dbModule.db;
    dbModule.initDb();

    createProject = projectModule.createProject;
    updateProjectAiSettings = projectModule.updateProjectAiSettings;
    importProjectAssets = projectModule.importProjectAssets;
    autoSuggestShots = projectModule.autoSuggestShots;
    getProject = projectModule.getProject;
    extractPanels = projectModule.extractPanels;
    getPanels = projectModule.getPanels;
    extractCharacters = projectModule.extractCharacters;
    updateCharacterMask = projectModule.updateCharacterMask;
    createMotionJob = projectModule.createMotionJob;
    getMotionJob = projectModule.getMotionJob;
    adoptGeneratedClip = projectModule.adoptGeneratedClip;
    enqueueExportJobs = projectModule.enqueueExportJobs;
    processNextQueuedMotionJob = workerModule.processNextQueuedMotionJob;
    processNextQueuedRenderJob = workerModule.processNextQueuedRenderJob;
    buildImageZoomPanFilter = rendererModule.buildImageZoomPanFilter;
    parseAiBackend = appModule.parseAiBackend;
    statusFromError = appModule.statusFromError;
  });

  beforeEach(() => {
    db.exec(`
      DELETE FROM render_jobs;
      DELETE FROM shots;
      DELETE FROM generated_clips;
      DELETE FROM motion_generation_jobs;
      DELETE FROM character_masks;
      DELETE FROM panels;
      DELETE FROM page_assets;
      DELETE FROM projects;
      DELETE FROM audit_logs;
    `);

    for (const dir of ["uploads", "exports", "generated", "tmp"]) {
      const target = path.join(rootDir, dir);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
      fs.mkdirSync(target, { recursive: true });
    }
  });

  afterAll(() => {
    if (rootDir) {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("extracts panels, edits character mask, generates motion clip, and adopts it", async () => {
    const systemUser = db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: number };
    const project = createProject("AI Project", "", systemUser.id, {
      aiBackend: "cloud",
      allowExternalInference: true,
    });

    const page = path.join(rootDir, "panel-source.png");
    fs.writeFileSync(page, tinyPng);
    importProjectAssets(project.id, systemUser.id, undefined, [{ originalname: "01.png", path: page }]);

    const extracted = await extractPanels(project.id, systemUser.id);
    expect(extracted.extractedPanels).toBeGreaterThanOrEqual(1);

    const panelData = getPanels(project.id).panels;
    expect(panelData.length).toBeGreaterThanOrEqual(1);

    const panel = panelData[0];
    const charResult = extractCharacters(project.id, panel.id, systemUser.id);
    expect(charResult.createdCharacters).toBe(1);

    const updatedMask = updateCharacterMask(project.id, panel.id, charResult.characters[0].id, systemUser.id, {
      type: "rect",
      x: 2,
      y: 2,
      width: 40,
      height: 40,
    });
    expect(updatedMask.mask.type).toBe("rect");

    const motion = createMotionJob(project.id, panel.id, systemUser.id, {
      prompt: "キャラクターが一歩前に出る",
      styleHint: "line-preserve",
      durationSec: 1.2,
    });

    expect(motion.attemptNo).toBe(1);
    expect(motion.remainingAttempts).toBe(2);

    await processNextQueuedMotionJob((backend: "cloud" | "self_host") => ({
      backend,
      async generatePanelMotion({ outputPath }: { outputPath: string }) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, Buffer.from("fake-ai-clip"));
        return { clipPath: outputPath, metadata: { mocked: true } };
      },
    }));

    const motionJob = getMotionJob(motion.jobId);
    expect(motionJob?.status).toBe("completed");
    expect(motionJob?.generatedClipId).toBeTruthy();

    const panelAfter = getPanels(project.id).panels[0];
    const generatedClip = panelAfter.generatedClips[0];
    expect(generatedClip).toBeTruthy();

    const adopted = adoptGeneratedClip(project.id, panel.id, generatedClip.id, systemUser.id);
    expect(adopted.clipId).toBe(generatedClip.id);

    const fullProject = getProject(project.id);
    expect(fullProject.timeline.shots.some((shot: any) => shot.sourceType === "AI_CLIP")).toBe(true);
  });

  it("extracts cropped panel files with the same dimensions as panel layout", async () => {
    const systemUser = db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: number };
    const project = createProject("Panel Crop Project", "", systemUser.id, {
      aiBackend: "cloud",
      allowExternalInference: true,
    });

    const page = path.join(rootDir, "panel-crop-source.png");
    await createSolidImage(page, 120, 80);
    importProjectAssets(project.id, systemUser.id, undefined, [{ originalname: "01.png", path: page }]);

    const extracted = await extractPanels(project.id, systemUser.id);
    expect(extracted.extractedPanels).toBe(2);

    const panels = getPanels(project.id).panels;
    expect(panels).toHaveLength(2);

    for (const panel of panels) {
      const dimensions = imageSize(fs.readFileSync(panel.imagePath));
      expect(dimensions.width).toBe(panel.width);
      expect(dimensions.height).toBe(panel.height);
    }
  });

  it("builds zoompan filter with linear pan interpolation", () => {
    const { frames, filter } = buildImageZoomPanFilter({
      shot: {
        durationSec: 2,
        startZoom: 1,
        endZoom: 1.2,
        startX: 0.1,
        startY: 0.2,
        endX: 0.9,
        endY: 0.8,
      },
      width: 1280,
      height: 720,
      fps: 30,
    });

    expect(frames).toBe(60);
    expect(filter).toContain("0.1+(0.9-0.1)*on/59");
    expect(filter).toContain("0.2+(0.8-0.2)*on/59");
    expect(filter).not.toContain("iw*0.5-iw/zoom/2");
  });

  it("validates aiBackend and keeps cloud default when omitted", () => {
    expect(parseAiBackend(undefined)).toBe("cloud");
    expect(parseAiBackend(null)).toBe("cloud");
    expect(parseAiBackend("cloud")).toBe("cloud");
    expect(parseAiBackend("self_host")).toBe("self_host");
    expect(() => parseAiBackend("invalid")).toThrow(/Invalid aiBackend/);
  });

  it("maps file and http errors to the correct status code", () => {
    expect(statusFromError({ code: "ENOENT" })).toBe(404);
    expect(statusFromError({ status: 404 })).toBe(404);
    expect(statusFromError({ statusCode: 409 })).toBe(409);
    expect(statusFromError(new Error("unknown"))).toBe(500);
  });

  it("enforces external inference policy and regeneration limit", async () => {
    const systemUser = db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: number };
    const project = createProject("Policy Project", "", systemUser.id, {
      aiBackend: "cloud",
      allowExternalInference: false,
    });

    const page = path.join(rootDir, "policy-source.png");
    fs.writeFileSync(page, tinyPng);
    importProjectAssets(project.id, systemUser.id, undefined, [{ originalname: "01.png", path: page }]);
    await extractPanels(project.id, systemUser.id);

    const panel = getPanels(project.id).panels[0];

    expect(() =>
      createMotionJob(project.id, panel.id, systemUser.id, {
        prompt: "禁止されるはず",
      })
    ).toThrow(/disabled/);

    updateProjectAiSettings(project.id, systemUser.id, {
      aiBackend: "self_host",
      allowExternalInference: false,
    });

    createMotionJob(project.id, panel.id, systemUser.id, { prompt: "take1" });
    createMotionJob(project.id, panel.id, systemUser.id, { prompt: "take2" });
    createMotionJob(project.id, panel.id, systemUser.id, { prompt: "take3" });

    expect(() =>
      createMotionJob(project.id, panel.id, systemUser.id, {
        prompt: "take4",
      })
    ).toThrow(/limit/);
  });

  it("processes render jobs with mixed IMAGE and AI_CLIP timeline shots", async () => {
    const systemUser = db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: number };
    const project = createProject("Render Project", "", systemUser.id, {
      aiBackend: "cloud",
      allowExternalInference: true,
    });

    const page = path.join(rootDir, "render-source.png");
    fs.writeFileSync(page, tinyPng);
    importProjectAssets(project.id, systemUser.id, undefined, [{ originalname: "01.png", path: page }]);
    autoSuggestShots(project.id, systemUser.id);

    await extractPanels(project.id, systemUser.id);
    const panel = getPanels(project.id).panels[0];
    extractCharacters(project.id, panel.id, systemUser.id);

    createMotionJob(project.id, panel.id, systemUser.id, { prompt: "軽く動く" });

    await processNextQueuedMotionJob((backend: "cloud" | "self_host") => ({
      backend,
      async generatePanelMotion({ outputPath }: { outputPath: string }) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, Buffer.from("fake-ai-clip"));
        return { clipPath: outputPath, metadata: { mocked: true } };
      },
    }));

    const generatedClip = getPanels(project.id).panels[0].generatedClips[0];
    adoptGeneratedClip(project.id, panel.id, generatedClip.id, systemUser.id);

    const jobs = enqueueExportJobs(project.id, systemUser.id, "VERTICAL_1080x1920_H264");
    expect(jobs.jobIds).toHaveLength(1);

    await processNextQueuedRenderJob(async ({ outputPath }: { outputPath: string }) => {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from("fake-render-video"));
    });

    const row = db.prepare("SELECT status, output_path FROM render_jobs WHERE id = ?").get(jobs.jobIds[0]) as {
      status: string;
      output_path: string | null;
    };

    expect(row.status).toBe("completed");
    expect(row.output_path).toContain(".mp4");
  });
});
