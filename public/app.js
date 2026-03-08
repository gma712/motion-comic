const MAX_REGENERATIONS = 3;

const state = {
  projects: [],
  selectedProjectId: null,
  project: null,
  jobs: [],
  panels: [],
  selectedPanelId: null,
  selectedCharacterId: null,
  motionPollTimer: null,
};

const els = {
  message: document.getElementById("message"),
  projectScreen: document.getElementById("projectScreen"),
  editorScreen: document.getElementById("editorScreen"),
  exportScreen: document.getElementById("exportScreen"),
  createProjectForm: document.getElementById("createProjectForm"),
  projectList: document.getElementById("projectList"),
  selectedProjectTitle: document.getElementById("selectedProjectTitle"),
  aiBackendSelect: document.getElementById("aiBackendSelect"),
  allowExternalInferenceCheckbox: document.getElementById("allowExternalInferenceCheckbox"),
  saveAiSettingsBtn: document.getElementById("saveAiSettingsBtn"),
  importImagesForm: document.getElementById("importImagesForm"),
  importZipForm: document.getElementById("importZipForm"),
  autoSuggestBtn: document.getElementById("autoSuggestBtn"),
  extractPanelsBtn: document.getElementById("extractPanelsBtn"),
  refreshPanelsBtn: document.getElementById("refreshPanelsBtn"),
  saveTimelineBtn: document.getElementById("saveTimelineBtn"),
  timelineTableBody: document.querySelector("#timelineTable tbody"),
  timelineMeta: document.getElementById("timelineMeta"),
  pagePreview: document.getElementById("pagePreview"),
  panelPreview: document.getElementById("panelPreview"),
  panelList: document.getElementById("panelList"),
  panelMeta: document.getElementById("panelMeta"),
  characterSelect: document.getElementById("characterSelect"),
  maskEditor: document.getElementById("maskEditor"),
  motionPrompt: document.getElementById("motionPrompt"),
  styleHint: document.getElementById("styleHint"),
  motionDuration: document.getElementById("motionDuration"),
  extractCharactersBtn: document.getElementById("extractCharactersBtn"),
  saveMaskBtn: document.getElementById("saveMaskBtn"),
  createMotionBtn: document.getElementById("createMotionBtn"),
  motionJobStatus: document.getElementById("motionJobStatus"),
  generatedClipsList: document.getElementById("generatedClipsList"),
  lockBtn: document.getElementById("lockBtn"),
  unlockBtn: document.getElementById("unlockBtn"),
  refreshJobsBtn: document.getElementById("refreshJobsBtn"),
  jobsList: document.getElementById("jobsList"),
  exportBtns: document.querySelectorAll(".exportBtn"),
};

function setMessage(message) {
  els.message.textContent = message;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
    },
  });

  if (!response.ok) {
    let errorText = response.statusText;
    try {
      const payload = await response.json();
      errorText = payload.error || errorText;
    } catch {
      // ignore
    }
    throw new Error(errorText);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

function formatDuration(value) {
  return Number(value || 0).toFixed(2);
}

function refreshVisibleScreens() {
  const hasProject = !!state.selectedProjectId;
  els.projectScreen.classList.remove("hidden");
  els.editorScreen.classList.toggle("hidden", !hasProject);
  els.exportScreen.classList.toggle("hidden", !hasProject);
}

function stopMotionPolling() {
  if (state.motionPollTimer) {
    clearInterval(state.motionPollTimer);
    state.motionPollTimer = null;
  }
}

function getSelectedPanel() {
  if (!state.selectedPanelId) {
    return null;
  }
  return state.panels.find((panel) => panel.id === state.selectedPanelId) || null;
}

function getSelectedCharacter() {
  const panel = getSelectedPanel();
  if (!panel) {
    return null;
  }

  if (!panel.characters || panel.characters.length === 0) {
    return null;
  }

  if (!state.selectedCharacterId) {
    return panel.characters[0];
  }

  return panel.characters.find((character) => character.id === state.selectedCharacterId) || panel.characters[0];
}

function syncAiSettingsUi() {
  if (!state.project) {
    return;
  }

  els.aiBackendSelect.value = state.project.aiBackend || "cloud";
  els.allowExternalInferenceCheckbox.checked = !!state.project.allowExternalInference;
}

function renderProjects() {
  els.projectList.innerHTML = "";

  if (state.projects.length === 0) {
    els.projectList.textContent = "案件がありません。";
    return;
  }

  for (const project of state.projects) {
    const item = document.createElement("div");
    item.className = "projectItem";

    const meta = document.createElement("div");
    meta.textContent = `#${project.id} ${project.name} / AI=${project.aiBackend} / external=${project.allowExternalInference ? "on" : "off"} / 更新 ${new Date(project.updatedAt).toLocaleString()}`;

    const button = document.createElement("button");
    button.textContent = "開く";
    button.addEventListener("click", () => selectProject(project.id));

    item.appendChild(meta);
    item.appendChild(button);
    els.projectList.appendChild(item);
  }
}

function renderTimeline() {
  els.timelineTableBody.innerHTML = "";

  const shots = state.project?.timeline?.shots || [];
  const total = shots.reduce((sum, shot) => sum + Number(shot.durationSec || 0), 0);
  els.timelineMeta.textContent = `ショット数: ${shots.length} / 合計尺: ${formatDuration(total)}秒`;

  for (const shot of shots) {
    const row = document.createElement("tr");
    row.dataset.shotId = String(shot.id);

    const inputCell = (key, value) => {
      const td = document.createElement("td");
      const input = document.createElement("input");
      input.type = "number";
      input.step = "0.01";
      input.value = value;
      input.dataset.key = key;
      input.addEventListener("focus", () => showPreviewByShot(shot));
      td.appendChild(input);
      return td;
    };

    const shotOrderTd = document.createElement("td");
    shotOrderTd.textContent = String(shot.shotOrder);

    const pageTd = document.createElement("td");
    pageTd.textContent = String(shot.pageAssetId);

    const sourceTd = document.createElement("td");
    sourceTd.textContent = shot.sourceType === "AI_CLIP" ? `AI_CLIP:${shot.sourceRefId || "?"}` : "IMAGE";

    row.appendChild(shotOrderTd);
    row.appendChild(pageTd);
    row.appendChild(sourceTd);
    row.appendChild(inputCell("durationSec", shot.durationSec));
    row.appendChild(inputCell("startZoom", shot.startZoom));
    row.appendChild(inputCell("endZoom", shot.endZoom));
    row.appendChild(inputCell("startX", shot.startX));
    row.appendChild(inputCell("startY", shot.startY));
    row.appendChild(inputCell("endX", shot.endX));
    row.appendChild(inputCell("endY", shot.endY));

    els.timelineTableBody.appendChild(row);
  }

  if (shots.length > 0) {
    showPreviewByShot(shots[0]);
  } else {
    els.pagePreview.src = "";
    els.pagePreview.style.transform = "scale(1)";
  }
}

function showPreviewByShot(shot) {
  if (!state.project) return;
  const asset = state.project.assets.find((a) => a.id === shot.pageAssetId);
  if (!asset) return;

  const url = `/projects/${state.project.id}/pages/${asset.id}/file`;
  const zoom = Number(shot.startZoom || 1);
  els.pagePreview.src = url;
  els.pagePreview.style.transformOrigin = `${Number(shot.startX || 0.5) * 100}% ${Number(shot.startY || 0.5) * 100}%`;
  els.pagePreview.style.transform = `scale(${zoom})`;
}

function collectTimelineRows() {
  const rows = [...els.timelineTableBody.querySelectorAll("tr")];
  return rows.map((row) => {
    const shotId = Number(row.dataset.shotId);
    const source = state.project.timeline.shots.find((s) => s.id === shotId);
    const values = {};

    row.querySelectorAll("input").forEach((input) => {
      values[input.dataset.key] = Number(input.value);
    });

    return {
      pageAssetId: source.pageAssetId,
      durationSec: values.durationSec,
      startZoom: values.startZoom,
      endZoom: values.endZoom,
      startX: values.startX,
      startY: values.startY,
      endX: values.endX,
      endY: values.endY,
      sourceType: source.sourceType || "IMAGE",
      sourceRefId: source.sourceRefId || null,
    };
  });
}

function renderPanelList() {
  els.panelList.innerHTML = "";

  if (!state.panels || state.panels.length === 0) {
    els.panelList.textContent = "コマがありません。先に「コマ抽出」を実行してください。";
    return;
  }

  for (const panel of state.panels) {
    const item = document.createElement("div");
    item.className = `panelItem ${panel.id === state.selectedPanelId ? "active" : ""}`;

    const meta = document.createElement("div");
    meta.textContent = `P${panel.panelOrder} (page:${panel.pageAssetId}) / regenerate ${panel.attemptsUsed}/${MAX_REGENERATIONS}`;

    const openBtn = document.createElement("button");
    openBtn.textContent = "選択";
    openBtn.addEventListener("click", () => {
      state.selectedPanelId = panel.id;
      state.selectedCharacterId = panel.characters?.[0]?.id || null;
      renderPanelList();
      renderSelectedPanel();
    });

    item.appendChild(meta);
    item.appendChild(openBtn);
    els.panelList.appendChild(item);
  }
}

function renderCharacterOptions() {
  const panel = getSelectedPanel();
  els.characterSelect.innerHTML = "";

  if (!panel || !panel.characters || panel.characters.length === 0) {
    const opt = document.createElement("option");
    opt.textContent = "キャラクターなし";
    opt.value = "";
    els.characterSelect.appendChild(opt);
    state.selectedCharacterId = null;
    els.maskEditor.value = "";
    return;
  }

  if (!state.selectedCharacterId || !panel.characters.some((item) => item.id === state.selectedCharacterId)) {
    state.selectedCharacterId = panel.characters[0].id;
  }

  for (const character of panel.characters) {
    const opt = document.createElement("option");
    opt.value = String(character.id);
    opt.textContent = `${character.name} (#${character.id})`;
    opt.selected = character.id === state.selectedCharacterId;
    els.characterSelect.appendChild(opt);
  }

  const selected = getSelectedCharacter();
  els.maskEditor.value = JSON.stringify(selected?.mask || {}, null, 2);
}

function renderGeneratedClips() {
  const panel = getSelectedPanel();
  els.generatedClipsList.innerHTML = "";

  if (!panel || !panel.generatedClips || panel.generatedClips.length === 0) {
    els.generatedClipsList.textContent = "生成クリップはまだありません。";
    return;
  }

  for (const clip of panel.generatedClips) {
    const item = document.createElement("div");
    item.className = "clipItem";

    const meta = document.createElement("div");
    meta.textContent = `clip#${clip.id} / ${clip.backend} / ${formatDuration(clip.durationSec)}s / ${clip.isAdopted ? "採用中" : "未採用"}`;

    const prompt = document.createElement("div");
    prompt.className = "clipPrompt";
    prompt.textContent = `prompt: ${clip.prompt}`;

    const video = document.createElement("video");
    video.controls = true;
    video.muted = true;
    video.preload = "metadata";
    video.src = `/generated-clips/${clip.id}/file`;

    const adoptBtn = document.createElement("button");
    adoptBtn.textContent = clip.isAdopted ? "採用済み" : "このクリップを採用";
    adoptBtn.disabled = !!clip.isAdopted;
    adoptBtn.addEventListener("click", async () => {
      if (!state.selectedProjectId || !panel) return;

      try {
        await api(`/projects/${state.selectedProjectId}/panels/${panel.id}/generated-clips/${clip.id}/adopt`, {
          method: "POST",
        });
        await selectProject(state.selectedProjectId);
        setMessage(`クリップ #${clip.id} をタイムラインに採用しました`);
      } catch (error) {
        setMessage(`採用失敗: ${error.message}`);
      }
    });

    item.appendChild(meta);
    item.appendChild(prompt);
    item.appendChild(video);
    item.appendChild(adoptBtn);
    els.generatedClipsList.appendChild(item);
  }
}

function renderSelectedPanel() {
  const panel = getSelectedPanel();
  if (!panel || !state.selectedProjectId) {
    els.panelMeta.textContent = "コマ未選択";
    els.panelPreview.src = "";
    els.motionJobStatus.textContent = "";
    els.maskEditor.value = "";
    els.characterSelect.innerHTML = "";
    els.generatedClipsList.innerHTML = "";
    return;
  }

  const remaining = Math.max(0, MAX_REGENERATIONS - Number(panel.attemptsUsed || 0));
  els.panelMeta.textContent = `panel#${panel.id} / order:${panel.panelOrder} / attempts:${panel.attemptsUsed}/${MAX_REGENERATIONS} / remaining:${remaining}`;
  els.panelPreview.src = `/projects/${state.selectedProjectId}/panels/${panel.id}/file?t=${Date.now()}`;

  if (panel.latestMotionJob) {
    els.motionJobStatus.textContent = `最新ジョブ #${panel.latestMotionJob.id} / ${panel.latestMotionJob.status} / ${Math.round(Number(panel.latestMotionJob.progress || 0) * 100)}%`;
  } else {
    els.motionJobStatus.textContent = "ジョブ未投入";
  }

  renderCharacterOptions();
  renderGeneratedClips();
}

async function loadProjects() {
  const data = await api("/projects");
  state.projects = data.projects;
  renderProjects();
}

async function loadPanels() {
  if (!state.selectedProjectId) return;

  const data = await api(`/projects/${state.selectedProjectId}/panels`);
  state.panels = data.panels || [];

  if (!state.selectedPanelId || !state.panels.some((panel) => panel.id === state.selectedPanelId)) {
    state.selectedPanelId = state.panels[0]?.id || null;
  }

  const selectedPanel = getSelectedPanel();
  if (selectedPanel?.characters?.length > 0) {
    if (!state.selectedCharacterId || !selectedPanel.characters.some((item) => item.id === state.selectedCharacterId)) {
      state.selectedCharacterId = selectedPanel.characters[0].id;
    }
  } else {
    state.selectedCharacterId = null;
  }

  renderPanelList();
  renderSelectedPanel();
}

async function selectProject(projectId) {
  stopMotionPolling();
  state.selectedProjectId = projectId;
  state.project = await api(`/projects/${projectId}`);
  els.selectedProjectTitle.textContent = `案件: #${state.project.id} ${state.project.name}`;
  syncAiSettingsUi();
  renderTimeline();
  refreshVisibleScreens();
  await Promise.all([loadJobs(), loadPanels()]);
}

async function loadJobs() {
  if (!state.selectedProjectId) return;
  const data = await api(`/projects/${state.selectedProjectId}/exports`);
  state.jobs = data.jobs;

  els.jobsList.innerHTML = "";
  for (const job of state.jobs) {
    const item = document.createElement("div");
    item.className = "jobItem";

    const meta = document.createElement("div");
    meta.textContent = `#${job.id} ${job.preset} / ${job.status} / 進捗 ${Math.round(job.progress * 100)}%`;

    item.appendChild(meta);

    if (job.status === "completed") {
      const download = document.createElement("a");
      download.href = `/exports/${job.id}/download`;
      download.textContent = "ダウンロード";
      download.target = "_blank";
      item.appendChild(download);
    }

    els.jobsList.appendChild(item);
  }
}

async function pollMotionJob(jobId) {
  stopMotionPolling();

  state.motionPollTimer = setInterval(async () => {
    try {
      const job = await api(`/motion-jobs/${jobId}`);
      const progress = Math.round(Number(job.progress || 0) * 100);
      els.motionJobStatus.textContent = `ジョブ #${job.id} / ${job.status} / ${progress}%`;

      if (job.status === "completed" || job.status === "failed") {
        stopMotionPolling();
        await loadPanels();
        if (job.status === "completed") {
          setMessage(`動き生成が完了しました (job:${job.id})`);
        } else {
          setMessage(`動き生成に失敗しました: ${job.errorMessage || "unknown"}`);
        }
      }
    } catch (error) {
      stopMotionPolling();
      setMessage(`ジョブ監視失敗: ${error.message}`);
    }
  }, 2000);
}

els.createProjectForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const form = new FormData(els.createProjectForm);
    await api("/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        description: form.get("description") || "",
        aiBackend: form.get("aiBackend") || "cloud",
        allowExternalInference: form.get("allowExternalInference") !== null,
      }),
    });

    els.createProjectForm.reset();
    await loadProjects();
    setMessage("案件を作成しました");
  } catch (error) {
    setMessage(`案件作成失敗: ${error.message}`);
  }
});

els.saveAiSettingsBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;

  try {
    await api(`/projects/${state.selectedProjectId}/ai-settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiBackend: els.aiBackendSelect.value,
        allowExternalInference: els.allowExternalInferenceCheckbox.checked,
      }),
    });

    await selectProject(state.selectedProjectId);
    setMessage("AI設定を保存しました");
  } catch (error) {
    setMessage(`AI設定保存失敗: ${error.message}`);
  }
});

els.importImagesForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selectedProjectId) return;

  const formData = new FormData(els.importImagesForm);
  const files = formData.getAll("images").filter(Boolean);
  if (files.length === 0) {
    setMessage("画像を選択してください");
    return;
  }

  try {
    await api(`/projects/${state.selectedProjectId}/import`, {
      method: "POST",
      body: formData,
    });

    await selectProject(state.selectedProjectId);
    setMessage("画像を取り込みました");
  } catch (error) {
    setMessage(`画像取り込み失敗: ${error.message}`);
  }
});

els.importZipForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selectedProjectId) return;

  const formData = new FormData(els.importZipForm);
  const archive = formData.get("archive");
  if (!(archive instanceof File) || archive.size === 0) {
    setMessage("ZIPを選択してください");
    return;
  }

  try {
    await api(`/projects/${state.selectedProjectId}/import`, {
      method: "POST",
      body: formData,
    });

    await selectProject(state.selectedProjectId);
    setMessage("ZIPを取り込みました");
  } catch (error) {
    setMessage(`ZIP取り込み失敗: ${error.message}`);
  }
});

els.autoSuggestBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  try {
    await api(`/projects/${state.selectedProjectId}/auto-suggest`, { method: "POST" });
    await selectProject(state.selectedProjectId);
    setMessage("静止ショット自動提案を作成しました");
  } catch (error) {
    setMessage(`自動提案失敗: ${error.message}`);
  }
});

els.extractPanelsBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;

  try {
    await api(`/projects/${state.selectedProjectId}/panels/extract`, { method: "POST" });
    await loadPanels();
    setMessage("コマ抽出を実行しました");
  } catch (error) {
    setMessage(`コマ抽出失敗: ${error.message}`);
  }
});

els.refreshPanelsBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;

  try {
    await loadPanels();
    setMessage("コマ一覧を更新しました");
  } catch (error) {
    setMessage(`コマ更新失敗: ${error.message}`);
  }
});

els.characterSelect.addEventListener("change", () => {
  state.selectedCharacterId = Number(els.characterSelect.value);
  const selected = getSelectedCharacter();
  els.maskEditor.value = JSON.stringify(selected?.mask || {}, null, 2);
});

els.extractCharactersBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  const panel = getSelectedPanel();
  if (!panel) {
    setMessage("コマを選択してください");
    return;
  }

  try {
    await api(`/projects/${state.selectedProjectId}/panels/${panel.id}/characters/extract`, {
      method: "POST",
    });
    await loadPanels();
    setMessage("キャラクター抽出を実行しました");
  } catch (error) {
    setMessage(`キャラクター抽出失敗: ${error.message}`);
  }
});

els.saveMaskBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  const panel = getSelectedPanel();
  const character = getSelectedCharacter();

  if (!panel || !character) {
    setMessage("キャラクター抽出後にマスク編集してください");
    return;
  }

  try {
    const parsedMask = JSON.parse(els.maskEditor.value || "{}");
    await api(`/projects/${state.selectedProjectId}/panels/${panel.id}/characters/${character.id}/mask`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mask: parsedMask }),
    });
    await loadPanels();
    setMessage("マスクを保存しました");
  } catch (error) {
    setMessage(`マスク保存失敗: ${error.message}`);
  }
});

els.createMotionBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  const panel = getSelectedPanel();
  if (!panel) {
    setMessage("コマを選択してください");
    return;
  }

  const prompt = String(els.motionPrompt.value || "").trim();
  if (!prompt) {
    setMessage("動きプロンプトを入力してください");
    return;
  }

  try {
    const result = await api(`/projects/${state.selectedProjectId}/panels/${panel.id}/motion-jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        styleHint: String(els.styleHint.value || ""),
        durationSec: Number(els.motionDuration.value || 2),
      }),
    });

    setMessage(`生成ジョブ投入: job=${result.jobId} (attempt ${result.attemptNo}/${MAX_REGENERATIONS})`);
    els.motionJobStatus.textContent = `ジョブ #${result.jobId} / queued`;
    await pollMotionJob(result.jobId);
  } catch (error) {
    setMessage(`生成ジョブ投入失敗: ${error.message}`);
  }
});

els.saveTimelineBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId || !state.project) return;
  try {
    const shots = collectTimelineRows();
    await api(`/projects/${state.selectedProjectId}/timeline`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shots }),
    });
    await selectProject(state.selectedProjectId);
    setMessage("タイムラインを保存しました");
  } catch (error) {
    setMessage(`タイムライン保存失敗: ${error.message}`);
  }
});

els.lockBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  try {
    await api(`/projects/${state.selectedProjectId}/lock`, { method: "POST" });
    await selectProject(state.selectedProjectId);
    setMessage("ロックを取得しました");
  } catch (error) {
    setMessage(`ロック取得失敗: ${error.message}`);
  }
});

els.unlockBtn.addEventListener("click", async () => {
  if (!state.selectedProjectId) return;
  try {
    await api(`/projects/${state.selectedProjectId}/lock`, { method: "DELETE" });
    await selectProject(state.selectedProjectId);
    setMessage("ロックを解除しました");
  } catch (error) {
    setMessage(`ロック解除失敗: ${error.message}`);
  }
});

els.exportBtns.forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedProjectId) return;
    const preset = btn.dataset.preset;
    try {
      const data = await api(`/projects/${state.selectedProjectId}/exports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset }),
      });
      await loadJobs();
      setMessage(`書き出しジョブ投入: ${data.jobIds.join(", ")}`);
    } catch (error) {
      setMessage(`書き出し失敗: ${error.message}`);
    }
  });
});

els.refreshJobsBtn.addEventListener("click", async () => {
  try {
    await loadJobs();
    setMessage("ジョブ一覧を更新しました");
  } catch (error) {
    setMessage(`ジョブ更新失敗: ${error.message}`);
  }
});

(async function boot() {
  refreshVisibleScreens();
  try {
    await loadProjects();
    setMessage("準備完了");
  } catch (error) {
    setMessage(`初期化失敗: ${error.message}`);
  }
})();
