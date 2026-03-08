import fs from "fs";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import { config } from "./config";
import { ensureDir, nowIso } from "./utils";

ensureDir(config.dataDir);
ensureDir(config.uploadDir);
ensureDir(config.exportDir);
ensureDir(config.generatedDir);
ensureDir(config.tempDir);

const dbDir = config.dbPath.split("/").slice(0, -1).join("/");
if (dbDir) {
  ensureDir(dbDir);
}

export const db = new Database(config.dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function hasColumn(table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return columns.some((entry) => entry.name === column);
}

function addColumnIfMissing(table: string, column: string, definition: string): void {
  if (!hasColumn(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initDb(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'editor',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      created_by INTEGER NOT NULL,
      locked_by INTEGER,
      locked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(created_by) REFERENCES users(id),
      FOREIGN KEY(locked_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS page_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      page_number INTEGER NOT NULL,
      filename TEXT NOT NULL,
      file_path TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS shots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      page_asset_id INTEGER NOT NULL,
      shot_order INTEGER NOT NULL,
      duration_sec REAL NOT NULL,
      start_zoom REAL NOT NULL,
      end_zoom REAL NOT NULL,
      start_x REAL NOT NULL,
      start_y REAL NOT NULL,
      end_x REAL NOT NULL,
      end_y REAL NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'IMAGE',
      source_ref_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(page_asset_id) REFERENCES page_assets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS render_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      preset TEXT NOT NULL,
      status TEXT NOT NULL,
      progress REAL NOT NULL DEFAULT 0,
      output_path TEXT,
      error_message TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS panels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      page_asset_id INTEGER NOT NULL,
      panel_order INTEGER NOT NULL,
      x INTEGER NOT NULL,
      y INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      image_path TEXT NOT NULL,
      attempts_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(page_asset_id) REFERENCES page_assets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS character_masks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      panel_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      mask_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(panel_id) REFERENCES panels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS motion_generation_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      panel_id INTEGER NOT NULL,
      backend TEXT NOT NULL,
      prompt TEXT NOT NULL,
      style_hint TEXT NOT NULL DEFAULT '',
      duration_sec REAL NOT NULL,
      attempt_no INTEGER NOT NULL,
      status TEXT NOT NULL,
      progress REAL NOT NULL DEFAULT 0,
      error_message TEXT,
      generated_clip_id INTEGER,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(panel_id) REFERENCES panels(id) ON DELETE CASCADE,
      FOREIGN KEY(created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS generated_clips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      panel_id INTEGER NOT NULL,
      motion_job_id INTEGER NOT NULL,
      backend TEXT NOT NULL,
      clip_path TEXT NOT NULL,
      duration_sec REAL NOT NULL,
      prompt TEXT NOT NULL,
      style_hint TEXT NOT NULL,
      is_adopted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(panel_id) REFERENCES panels(id) ON DELETE CASCADE,
      FOREIGN KEY(motion_job_id) REFERENCES motion_generation_jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      project_id INTEGER,
      action TEXT NOT NULL,
      metadata TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_page_assets_project_page ON page_assets(project_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_shots_project_order ON shots(project_id, shot_order);
    CREATE INDEX IF NOT EXISTS idx_render_jobs_status_created ON render_jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_panels_project_order ON panels(project_id, panel_order);
    CREATE INDEX IF NOT EXISTS idx_character_masks_panel ON character_masks(panel_id);
    CREATE INDEX IF NOT EXISTS idx_motion_jobs_status_created ON motion_generation_jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_generated_clips_panel_created ON generated_clips(panel_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_project_created ON audit_logs(project_id, created_at);
  `);

  addColumnIfMissing("projects", "ai_backend", "TEXT NOT NULL DEFAULT 'cloud'");
  addColumnIfMissing("projects", "allow_external_inference", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing("shots", "source_type", "TEXT NOT NULL DEFAULT 'IMAGE'");
  addColumnIfMissing("shots", "source_ref_id", "INTEGER");
  addColumnIfMissing("panels", "attempts_used", "INTEGER NOT NULL DEFAULT 0");

  const admin = db
    .prepare("SELECT id FROM users WHERE username = ?")
    .get("admin") as { id: number } | undefined;

  if (!admin) {
    const createdAt = nowIso();
    const passwordHash = bcrypt.hashSync("admin123", 10);
    db.prepare(
      "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, 'admin', ?)"
    ).run("admin", passwordHash, createdAt);
  }
}

export function logAudit(userId: number, action: string, projectId?: number | null, metadata?: unknown): void {
  db.prepare(
    "INSERT INTO audit_logs (user_id, project_id, action, metadata, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(userId, projectId ?? null, action, JSON.stringify(metadata ?? {}), nowIso());
}

export function cleanupProjectFiles(projectId: number): void {
  const projectDir = `${config.uploadDir}/${projectId}`;
  if (fs.existsSync(projectDir)) {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }

  const generatedDir = `${config.generatedDir}/${projectId}`;
  if (fs.existsSync(generatedDir)) {
    fs.rmSync(generatedDir, { recursive: true, force: true });
  }
}
