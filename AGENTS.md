# AGENTS.md

## Project
- Name: `motion-comic`
- Purpose: 社内向けモーションコミック生成ツール（MVP, 生成AI動くコマ対応）
- Runtime: Node.js + TypeScript + Express + SQLite + FFmpeg

## Quick Commands
- Install: `npm install`
- Dev server: `npm run dev`
- Worker (dev): `npm run worker`
- Build: `npm run build`
- Start (built): `npm run start`
- Worker (built): `npm run worker:start`
- Test: `npm test`

## Docker
- Start: `docker compose up --build -d`
- Stop: `docker compose down`
- Logs: `docker compose logs -f app` / `docker compose logs -f worker`

## Access Mode
- 認証なし運用（暫定）。
- すべての業務APIは未認証で利用可能。
- `POST /auth/login` は存在しない（404）。
- ロック機能は維持し、システムユーザー（ID=1）として実行される。

## AI Workflow
- `POST /projects/:id/panels/extract` でコマ抽出。
- `POST /projects/:id/panels/:panelId/characters/extract` でキャラ抽出。
- `PUT /projects/:id/panels/:panelId/characters/:charId/mask` でマスク修正。
- `POST /projects/:id/panels/:panelId/motion-jobs` で動き生成ジョブ投入。
- `POST /projects/:id/panels/:panelId/generated-clips/:clipId/adopt` でタイムライン採用。
- 生成回数上限は 1コマあたり `MAX_PANEL_REGENERATIONS`（既定3）。

## Important Paths
- API app: `src/app.ts`
- Worker loop: `src/worker.ts`
- Worker job processor: `src/worker-core.ts`
- Renderer: `src/renderer.ts`
- Frontend script: `public/app.js`

## Validation Checklist
- `GET /` returns 200.
- `GET /projects` returns 200 without auth.
- `POST /projects` returns 201 without auth.
- `POST /auth/login` returns 404.
- Worker is running and can pick queued motion/render jobs.

## Notes
- FFmpeg must be available (Docker image already includes it).
- Data is persisted under `data/` (or Docker volume `motion_comic_data`).
- 認証なしのため、外部公開環境での運用は避けること。
