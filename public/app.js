const form = document.querySelector("#clone-form");
const statusEl = document.querySelector("#status");
const bar = document.querySelector("#bar");
const log = document.querySelector("#log");
const download = document.querySelector("#download");
const diff = document.querySelector("#diff");
const remoteHash = document.querySelector("#remote-hash");
const localHash = document.querySelector("#local-hash");
const assetCount = document.querySelector("#asset-count");
const divergence = document.querySelector("#divergence");
const previewSection = document.querySelector("#preview-section");
const remotePreview = document.querySelector("#remote-preview");
const localPreview = document.querySelector("#local-preview");
const remoteShot = document.querySelector("#remote-shot");
const localShot = document.querySelector("#local-shot");
const remoteWait = document.querySelector("#remote-wait");
const localWait = document.querySelector("#local-wait");
const remoteUrl = document.querySelector("#remote-url");
const localUrl = document.querySelector("#local-url");
const openRemote = document.querySelector("#open-remote");
const openLocal = document.querySelector("#open-local");

let pollTimer = null;

function setStatus(text, progress) {
  statusEl.textContent = text;
  bar.style.width = `${progress}%`;
}

function renderJob(job) {
  log.innerHTML = "";
  for (const step of job.steps || []) {
    const item = document.createElement("li");
    item.textContent = step;
    log.appendChild(item);
  }

  remoteHash.textContent = job.remoteHash || "-";
  localHash.textContent = job.localHash || "-";
  assetCount.textContent = Number.isInteger(job.downloadedCount) ? `${job.downloadedCount} ok / ${job.failedCount} falha` : "-";
  divergence.textContent = job.status === "done" ? (job.allowedDivergenceOnly ? "Nao" : "Sim") : "-";

  if (job.previewReady) {
    const previewBase = job.previewUrl || `/preview/${job.id}/index.html`;
    previewSection.hidden = false;
    remotePreview.hidden = true;
    remotePreview.removeAttribute("src");
    localPreview.hidden = true;
    localPreview.removeAttribute("src");
    if (job.realShotUrl) {
      remoteShot.hidden = false;
      remoteShot.src = job.realShotUrl;
      remoteWait.hidden = true;
    } else {
      remoteShot.hidden = true;
      remoteWait.hidden = false;
    }
    if (job.cloneShotUrl) {
      localShot.hidden = false;
      localShot.src = job.cloneShotUrl;
      localPreview.hidden = true;
      localPreview.removeAttribute("src");
      localWait.hidden = true;
    } else {
      localShot.hidden = true;
      localWait.hidden = job.status === "done";
      localPreview.hidden = job.status !== "done";
      if (job.status === "done") {
        if (localPreview.getAttribute("src") !== previewBase) localPreview.src = previewBase;
      } else {
        localWait.textContent = "Aquecendo clone local...";
      }
    }
    remoteUrl.textContent = job.source || "-";
    localUrl.textContent = previewBase;
    openRemote.href = job.source || "#";
    openLocal.href = previewBase;
  }

  if (job.status === "done") {
    setStatus(job.allowedDivergenceOnly ? "Validado" : "Divergiu", 100);
    download.href = `/download/${job.id}`;
    download.classList.remove("disabled");
    download.removeAttribute("aria-disabled");
    if (job.diff) {
      diff.hidden = false;
      diff.textContent = `Primeira divergencia normalizada no indice ${job.diff.index}\n\nREMOTO:\n${job.diff.remote}\n\nLOCAL:\n${job.diff.local}`;
    } else {
      diff.hidden = true;
      diff.textContent = "";
    }
    clearInterval(pollTimer);
  }

  if (job.status === "error") {
    setStatus("Erro", 100);
    const item = document.createElement("li");
    item.textContent = job.error || "Falha desconhecida";
    log.appendChild(item);
    clearInterval(pollTimer);
  }
}

async function poll(jobId) {
  const response = await fetch(`/api/jobs/${jobId}`);
  const job = await response.json();
  renderJob(job);
  if (job.status === "running") {
    const progress = Math.min(92, 12 + (job.steps || []).length * 18);
    setStatus(job.assetProgress ? `Assets ${job.assetProgress}` : "Rodando", progress);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearInterval(pollTimer);
  download.classList.add("disabled");
  download.setAttribute("aria-disabled", "true");
  download.href = "#";
  diff.hidden = true;
  diff.textContent = "";
  previewSection.hidden = true;
  remotePreview.removeAttribute("src");
  localPreview.removeAttribute("src");
  remotePreview.hidden = false;
  localPreview.hidden = false;
  remoteShot.hidden = true;
  localShot.hidden = true;
  remoteWait.hidden = false;
  localWait.hidden = false;
  remoteShot.removeAttribute("src");
  localShot.removeAttribute("src");
  remoteUrl.textContent = "-";
  localUrl.textContent = "-";
  openRemote.href = "#";
  openLocal.href = "#";
  setStatus("Iniciando", 8);
  log.innerHTML = "";
  remoteHash.textContent = "-";
  localHash.textContent = "-";
  assetCount.textContent = "-";
  divergence.textContent = "-";

  const button = form.querySelector("button");
  button.disabled = true;

  try {
    const response = await fetch("/api/clone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: form.url.value.trim() })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Nao foi possivel iniciar.");
    pollTimer = setInterval(() => poll(payload.jobId), 1000);
    await poll(payload.jobId);
  } catch (error) {
    setStatus("Erro", 100);
    log.innerHTML = `<li>${error.message}</li>`;
  } finally {
    button.disabled = false;
  }
});

const autoUrl = new URLSearchParams(window.location.search).get("url");
if (autoUrl) {
  form.url.value = autoUrl;
  form.requestSubmit();
}
