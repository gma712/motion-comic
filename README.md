# Motion Comic MVP

漫画原稿（PNG/JPEG または ZIP）から、編集者が微調整可能なモーションコミック動画を生成する社内向けWebツールです。

## 機能

- 認証なし運用（暫定）
- 案件作成・一覧表示
- 原稿取り込み（画像一式 / ZIP）
- 自動提案（ページ単位の基本パン/ズーム）
- タイムライン編集（時間・位置・ズーム）
- コマ抽出（ページからコマ編集対象を生成）
- キャラクター抽出（マスク）とJSONでの手動修正
- プロンプト指定の動き生成ジョブ（`cloud` / `self_host` 切替）
- 生成クリップ採用（`AI_CLIP` と既存 `IMAGE` ショット混在）
- プロジェクトロック（排他編集）
- 書き出しジョブ投入
  - `VERTICAL_1080x1920_H264`
  - `HORIZONTAL_1920x1080_H264`
  - `BOTH`
- レンダーワーカーによる MP4 出力
- 監査ログ保存

## セットアップ

```bash
npm install
```

## 起動

サーバー:

```bash
npm run dev
```

レンダーワーカー（別プロセス）:

```bash
npm run worker
```

アクセス: [http://localhost:3000](http://localhost:3000)

## Docker Compose

```bash
docker compose up --build -d
```

- Web/API: [http://localhost:3000](http://localhost:3000)
- `app` と `worker` の2サービス構成
- データは Docker volume `motion_comic_data` に永続化

停止:

```bash
docker compose down
```

ログ確認:

```bash
docker compose logs -f app
docker compose logs -f worker
```

## API

- `POST /projects`
- `GET /projects`
- `GET /projects/:id`
- `PUT /projects/:id/ai-settings`
- `POST /projects/:id/import`
- `POST /projects/:id/auto-suggest`
- `PUT /projects/:id/timeline`
- `POST /projects/:id/panels/extract`
- `GET /projects/:id/panels`
- `GET /projects/:id/panels/:panelId/file`
- `POST /projects/:id/panels/:panelId/characters/extract`
- `PUT /projects/:id/panels/:panelId/characters/:charId/mask`
- `POST /projects/:id/panels/:panelId/motion-jobs`
- `GET /motion-jobs/:jobId`
- `POST /projects/:id/panels/:panelId/generated-clips/:clipId/adopt`
- `GET /generated-clips/:clipId/file`
- `POST /projects/:id/lock`
- `DELETE /projects/:id/lock`
- `POST /projects/:id/exports`
- `GET /projects/:id/exports`
- `GET /exports/:jobId`
- `GET /exports/:jobId/download`
- `GET /projects/:id/pages/:assetId/file`
- `GET /audit-logs`
- `GET /health`

## テスト

```bash
npm test
npm run build
```

## 注意

- 書き出しには `ffmpeg` が必要です（PATHにあること）。
- Dockerイメージには `ffmpeg` を同梱済みです。
- 本実装はMVP想定です。SSO、リアルタイム共同編集、コマ自動検出、音声トラックは未対応です。
- 現在は認証を外しているため、社内ネットワークなど制御された環境でのみ運用してください。
