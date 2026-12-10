const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const http = require("http");
const https = require("https");

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const OUTPUT = path.join(ROOT, "output");
const PORT = process.env.PORT || 5178;
const ASSET_TIMEOUT_MS = 12000;
const MAX_ASSETS = 260;

fs.mkdirSync(OUTPUT, { recursive: true });

const jobs = new Map();
let latestJobId = null;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload)
  });
  res.end(payload);
}

function file(res, filePath, contentType = "application/octet-stream") {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  res.writeHead(200, {
    "content-type": contentType,
    "cache-control": "no-store",
    "content-length": stat.size
  });
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end("Erro ao ler arquivo");
  });
  stream.pipe(res);
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".ktx2": "image/ktx2",
    ".ktx": "image/ktx"
  }[ext] || "application/octet-stream";
}

function jobIdFromReferer(req) {
  const referer = req.headers.referer || "";
  const match = referer.match(/\/preview\/([^/?#]+)/);
  return safeOutputId(match?.[1]) || latestJobId;
}

function safeOutputId(id) {
  return /^[a-z0-9.-]+$/i.test(id || "") ? id : null;
}

function safeSlug(input) {
  return input
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80)
    .toLowerCase() || "site";
}

function hash(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function fetchBuffer(url, redirects = 0, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error(`Muitos redirects em ${url}`));
      return;
    }

    const parsed = new URL(url);
    const client = parsed.protocol === "https:" ? https : http;
    const req = client.get(parsed, {
      headers: {
        "user-agent": "Mozilla/5.0 SiteMirrorCloner/1.0",
        "accept": "*/*"
      },
      timeout: timeoutMs
    }, (res) => {
      const location = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && location) {
        res.resume();
        resolve(fetchBuffer(new URL(location, parsed).href, redirects + 1, timeoutMs));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} ao baixar ${url}`));
        return;
      }

      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: res.headers["content-type"] || "",
        finalUrl: parsed.href
      }));
    });
    req.on("timeout", () => req.destroy(new Error(`Timeout ao baixar ${url}`)));
    req.on("error", reject);
  });
}

function uniqueFile(baseDir, relPath) {
  const clean = relPath.replace(/[?#].*$/, "").replace(/^\/+/, "");
  const parsed = path.parse(clean || "asset");
  let candidate = path.join(baseDir, parsed.dir, parsed.base || "asset");
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(baseDir, parsed.dir, `${parsed.name}-${counter}${parsed.ext}`);
    counter += 1;
  }
  return candidate;
}

function localAssetPath(assetUrl, rootUrl) {
  const parsed = new URL(assetUrl);
  const rootHost = new URL(rootUrl).hostname;
  const hostPrefix = parsed.hostname === rootHost ? "" : parsed.hostname;
  let pathname = decodeURIComponent(parsed.pathname);
  if (!path.extname(pathname)) {
    pathname = path.posix.join(pathname, "index");
  }
  return path.posix.join("assets", hostPrefix, pathname).replace(/^\/+/, "");
}

function isLikelyAsset(url) {
  const pathname = new URL(url).pathname.toLowerCase();
  return /\.(css|js|mjs|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf)(?:$|\?)/i.test(pathname);
}

function isIgnorableFailedAsset(assetUrl) {
  try {
    const parsed = new URL(assetUrl);
    const pathname = parsed.pathname.toLowerCase();
    if (/google(tagmanager|analytics)\.com$/.test(parsed.hostname)) return true;
    if (parsed.hostname === "www.google.com" && pathname.includes("/measurement/")) return true;
    if (parsed.hostname === "framerusercontent.com" && pathname.includes("/node_modules/")) return true;
    return false;
  } catch {
    return false;
  }
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractAssets(html, baseUrl, mode = "html") {
  const found = new Set();
  const attrPattern = /\b(src|href|poster)\s*=\s*["']([^"']+)["']/gi;
  const srcsetPattern = /\bsrcset\s*=\s*["']([^"']+)["']/gi;
  const cssUrlPattern = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  const jsImportPattern = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/gi;
  const jsAssetPattern = /["']((?:\.{0,2}\/|\/)?[A-Za-z0-9_@%./-]+\.(?:css|js|mjs|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|glb|gltf|bin|drc|ktx2?|basis|hdr|exr|json|wasm|mp4|webm)(?:\?[A-Za-z0-9_@%./=&-]*)?)["']/gi;

  function addCandidate(raw, requireAssetExtension) {
    const value = decodeHtmlEntities(raw.trim());
    if (!value || value.startsWith("#") || value.startsWith("data:") || value.startsWith("mailto:") || value.startsWith("tel:") || value.startsWith("javascript:")) {
      return;
    }
    try {
      const resolved = new URL(value, baseUrl).href;
      if (/^https?:\/\//i.test(resolved) && (!requireAssetExtension || isLikelyAsset(resolved))) {
        found.add(resolved);
      }
    } catch {}
  }

  let match;
  if (mode === "html") {
    while ((match = attrPattern.exec(html))) {
      const attr = match[1].toLowerCase();
      addCandidate(match[2], attr === "href");
    }

    while ((match = srcsetPattern.exec(html))) {
      for (const candidate of match[1].split(",").map((part) => part.trim().split(/\s+/)[0])) {
        addCandidate(candidate, true);
      }
    }
  }

  while ((match = cssUrlPattern.exec(html))) {
    addCandidate(match[1], true);
  }

  if (mode === "js") {
    while ((match = jsImportPattern.exec(html))) {
      addCandidate(match[1], true);
    }
    while ((match = jsAssetPattern.exec(html))) {
      addCandidate(match[1], true);
    }
  }

  return [...found];
}

function localReference(local, fromDir) {
  let ref = path.posix.relative(fromDir || ".", local.replace(/\\/g, "/")) || path.posix.basename(local);
  if (fromDir && !ref.startsWith(".") && !ref.startsWith("/")) {
    ref = `./${ref}`;
  }
  return ref;
}

function rewriteReferences(content, mapping, baseUrl, fromDir = "") {
  let output = content;
  const replacements = [];
  const assetHosts = new Set();
  let index = 0;

  for (const [remote, local] of mapping.entries()) {
    const remoteUrl = new URL(remote);
    assetHosts.add(remoteUrl.hostname);
    const localRef = localReference(local, fromDir);
    const token = `__LOCAL_ASSET_${index}__`;
    const pathnameHasExtension = Boolean(path.posix.extname(remoteUrl.pathname));
    const forms = [
      remote,
      remoteUrl.href,
      remoteUrl.pathname + remoteUrl.search
    ];
    if (pathnameHasExtension) {
      forms.push(remoteUrl.pathname);
    }
    const base = new URL(baseUrl);
    if (remoteUrl.origin === base.origin) {
      forms.push(remoteUrl.href.replace(base.origin, ""));
      if (pathnameHasExtension) {
        forms.push(remoteUrl.pathname);
      }
    }
    for (const form of [...new Set(forms.filter(Boolean))]) {
      replacements.push({ form, token, localRef });
    }
    index += 1;
  }

  replacements.sort((a, b) => b.form.length - a.form.length);
  for (const replacement of replacements) {
    output = output.split(replacement.form).join(replacement.token);
  }
  for (const replacement of replacements) {
    if (output.includes(replacement.token)) {
      output = output.split(replacement.token).join(replacement.localRef);
    }
  }

  for (const host of assetHosts) {
    const escapedHost = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    output = output.replace(new RegExp(`https?:\\/\\/${escapedHost}(?=(?:\\.\\.\\/)*assets\\/)`, "g"), "");
  }

  return output;
}

function normalizeHtml(html, sourceUrl, assetRefs = []) {
  let output = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/\s(?:integrity|crossorigin|nonce)="[^"]*"/gi, "")
    .replace(/\s(?:integrity|crossorigin|nonce)='[^']*'/gi, "");

  for (const ref of assetRefs.sort((a, b) => b.length - a.length)) {
    output = output.split(ref).join("__ASSET__");
  }

  return output
    .replace(/https?:\/\/[a-z0-9.-]+__ASSET__/gi, "__ASSET__")
    .replace(/(["'=\(])(?:\.\.\/)*assets\/__ASSET__/gi, "$1__ASSET__")
    .replace(/(["'=\(])assets__ASSET__/gi, "$1__ASSET__")
    .replace(/(["'=\(])\/__ASSET__/g, "$1__ASSET__")
    .replace(new RegExp(sourceUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "__SOURCE_URL__")
    .replace(/\s+/g, " ")
    .replace(/>\s+</g, "><")
    .trim();
}

function assetReferenceForms(mapping, baseUrl) {
  const forms = [];
  const base = new URL(baseUrl);
  for (const [remote, local] of mapping.entries()) {
    const remoteUrl = new URL(remote);
    forms.push(remote, remoteUrl.href, remoteUrl.pathname + remoteUrl.search, remoteUrl.pathname, local, `./${local}`);
    if (remoteUrl.origin === base.origin) {
      forms.push(remoteUrl.href.replace(base.origin, ""));
    }
  }
  return [...new Set(forms.filter(Boolean))];
}

function compareNormalized(remoteHtml, localHtml, sourceUrl, mapping) {
  const refs = assetReferenceForms(mapping, sourceUrl);
  const normalizedRemote = normalizeHtml(remoteHtml, sourceUrl, refs);
  const normalizedLocal = normalizeHtml(localHtml, sourceUrl, refs);
  const remoteHash = hash(normalizedRemote);
  const localHash = hash(normalizedLocal);
  return {
    remoteHash,
    localHash,
    matches: remoteHash === localHash,
    normalizedRemote,
    normalizedLocal
  };
}

function firstDiff(a, b) {
  const limit = Math.min(a.length, b.length);
  let index = 0;
  while (index < limit && a[index] === b[index]) index += 1;
  return {
    index,
    remote: a.slice(Math.max(0, index - 120), index + 180),
    local: b.slice(Math.max(0, index - 120), index + 180)
  };
}

async function createZip(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });
  return new Promise((resolve, reject) => {
    const script = `Compress-Archive -Path "${sourceDir}\\*" -DestinationPath "${zipPath}" -Force`;
    execFile("powershell.exe", ["-NoProfile", "-Command", script], (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function captureScreenshot(url, outPath, waitMs = 15000, minBytes = 0, attempts = 1) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["visual-capture.js", url, outPath, String(waitMs), String(minBytes), String(attempts)], {
      cwd: ROOT,
      timeout: Math.max(90000, waitMs * attempts + 30000)
    }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function createVisualSnapshots(job, source, id) {
  const jobDir = path.join(OUTPUT, id);
  const realPath = path.join(jobDir, "real.png");
  const clonePath = path.join(jobDir, "clone.png");
  const warmPath = path.join(jobDir, "clone-warm.png");
  const cloneUrl = `http://127.0.0.1:${PORT}/preview/${id}/index.html`;

  job.steps.push("Capturando preview visual real e clone");
  const visualErrors = [];
  try {
    await captureScreenshot(source, realPath, 18000, 20000, 2);
  } catch (error) {
    visualErrors.push(`real: ${error.message || error}`);
  }

  try {
    await captureScreenshot(cloneUrl, warmPath, 25000, 0, 1);
    await captureScreenshot(cloneUrl, clonePath, 22000, 50000, 3);
  } catch (error) {
    visualErrors.push(`clone: ${error.message || error}`);
  } finally {
    if (fs.existsSync(warmPath)) fs.rmSync(warmPath, { force: true });
  }

  job.visualErrors = visualErrors;

  return {
    realShotUrl: fs.existsSync(realPath) ? `/shot/${id}/real.png` : null,
    cloneShotUrl: fs.existsSync(clonePath) && fs.statSync(clonePath).size > 50000 ? `/shot/${id}/clone.png` : null
  };
}

function writeText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
}

async function mirrorSite(inputUrl, job) {
  const source = new URL(inputUrl.startsWith("http") ? inputUrl : `https://${inputUrl}`).href;
  const id = `${Date.now()}-${safeSlug(source)}`;
  const jobDir = path.join(OUTPUT, id);
  const siteDir = path.join(jobDir, "site");
  fs.mkdirSync(siteDir, { recursive: true });

  job.id = id;
  latestJobId = id;
  job.status = "running";
  job.source = source;
  job.referenceUrl = `/reference/${id}`;
  job.previewUrl = `/preview/${id}/index.html`;
  job.steps.push("Baixando HTML remoto");

  const remote = await fetchBuffer(source);
  const remoteHtml = remote.buffer.toString("utf8");
  const referenceHtml = remoteHtml.replace(/<head([^>]*)>/i, `<head$1>\n  <base href="${remote.finalUrl}">`);
  const provisionalHtml = remoteHtml.replace(/<head([^>]*)>/i, `<head$1>\n  <base href="${remote.finalUrl}">`);
  writeText(path.join(jobDir, "reference.html"), referenceHtml);
  writeText(path.join(siteDir, "index.html"), provisionalHtml);
  job.previewReady = true;
  job.steps.push("Referencia e preview inicial prontos");

  const assets = extractAssets(remoteHtml, remote.finalUrl);
  const mapping = new Map();
  const downloaded = [];
  const failed = [];
  const cssFiles = [];
  const jsFiles = [];
  const seen = new Set(assets);
  const queue = [...assets].slice(0, MAX_ASSETS);

  job.steps.push(`Encontrados ${assets.length} assets referenciados no HTML`);

  for (let index = 0; index < queue.length; index += 1) {
    const asset = queue[index];
    job.currentAsset = asset;
    job.downloadedCount = downloaded.length;
    job.failedCount = failed.length;
    job.assetProgress = `${index + 1}/${queue.length}`;
    try {
      const assetData = await fetchBuffer(asset, 0, ASSET_TIMEOUT_MS);
      const rel = localAssetPath(asset, source);
      const dest = uniqueFile(siteDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, assetData.buffer);
      const localRel = path.relative(siteDir, dest).replace(/\\/g, "/");
      mapping.set(asset, localRel);
      downloaded.push({ remote: asset, local: localRel, bytes: assetData.buffer.length });

      const isCss = /\.css(?:$|\?)/i.test(new URL(asset).pathname) || /text\/css/i.test(assetData.contentType);
      const isJs = /\.(?:js|mjs)(?:$|\?)/i.test(new URL(asset).pathname) || /(?:java|ecma)script/i.test(assetData.contentType);
      if (isCss) {
        const css = assetData.buffer.toString("utf8");
        cssFiles.push({ asset, dest, localRel, css });
        for (const nested of extractAssets(css, asset, "css")) {
          if (!seen.has(nested) && queue.length < MAX_ASSETS) {
            seen.add(nested);
            queue.push(nested);
          }
        }
      }
      if (isJs) {
        const js = assetData.buffer.toString("utf8");
        jsFiles.push({ asset, dest, localRel, js });
        for (const nested of extractAssets(js, asset, "js")) {
          if (!seen.has(nested) && queue.length < MAX_ASSETS) {
            seen.add(nested);
            queue.push(nested);
          }
        }
      }
    } catch (error) {
      failed.push({ remote: asset, error: error.message });
    }
  }

  const requiredFailed = failed.filter((item) => !isIgnorableFailedAsset(item.remote));
  const ignoredFailed = failed.filter((item) => isIgnorableFailedAsset(item.remote));
  job.failedCount = requiredFailed.length;
  job.ignoredFailedCount = ignoredFailed.length;
  job.steps.push(`Baixados ${downloaded.length} assets; ${requiredFailed.length} falharam`);

  for (const cssFile of cssFiles) {
    const fromDir = path.posix.dirname(cssFile.localRel);
    const rewrittenCss = rewriteReferences(cssFile.css, mapping, cssFile.asset, fromDir === "." ? "" : fromDir);
    fs.writeFileSync(cssFile.dest, rewrittenCss);
  }

  for (const jsFile of jsFiles) {
    const fromDir = path.posix.dirname(jsFile.localRel);
    const rewrittenJs = rewriteReferences(jsFile.js, mapping, jsFile.asset, fromDir === "." ? "" : fromDir);
    fs.writeFileSync(jsFile.dest, rewrittenJs);
  }

  let localHtml = rewriteReferences(remoteHtml, mapping, remote.finalUrl);
  localHtml = localHtml.replace(/<head([^>]*)>/i, `<head$1>\n  <base href="./">`);
  writeText(path.join(siteDir, "index.html"), localHtml);

  const comparison = compareNormalized(remoteHtml, localHtml, source, mapping);
  const diff = comparison.matches ? null : firstDiff(comparison.normalizedRemote, comparison.normalizedLocal);
  const shots = await createVisualSnapshots(job, source, id);
  const zipPath = path.join(jobDir, `${safeSlug(source)}.zip`);
  await createZip(siteDir, zipPath);

  const report = {
    id,
    source,
    createdAt: new Date().toISOString(),
    remoteHash: comparison.remoteHash,
    localHash: comparison.localHash,
    matches: comparison.matches,
    allowedDivergenceOnly: comparison.matches,
    downloadedCount: downloaded.length,
    failedCount: requiredFailed.length,
    ignoredFailedCount: ignoredFailed.length,
    downloaded,
    failed: requiredFailed,
    ignoredFailed,
    diff,
    localIndex: path.join(siteDir, "index.html"),
    referenceUrl: `/reference/${id}`,
    previewUrl: `/preview/${id}/index.html`,
    realShotUrl: shots.realShotUrl,
    cloneShotUrl: shots.cloneShotUrl,
    zip: zipPath
  };

  fs.writeFileSync(path.join(jobDir, "report.json"), JSON.stringify(report, null, 2));
  latestJobId = id;
  Object.assign(job, report, { status: "done", steps: [...job.steps, "ZIP final gerado"] });
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const target = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const filePath = path.join(PUBLIC, target);
  if (!filePath.startsWith(PUBLIC)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const ext = path.extname(filePath);
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8" };
  file(res, filePath, types[ext] || "application/octet-stream");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === "POST" && url.pathname === "/api/clone") {
    let body = "";
    req.on("data", (chunk) => body += chunk);
    req.on("end", async () => {
      try {
        const { url: inputUrl } = JSON.parse(body || "{}");
        if (!inputUrl) return json(res, 400, { error: "Informe uma URL." });
        const jobId = crypto.randomUUID();
        const job = { id: jobId, status: "queued", steps: [] };
        jobs.set(jobId, job);
        json(res, 202, { jobId });
        mirrorSite(inputUrl, job).catch((error) => {
          job.status = "error";
          job.error = error.message;
        });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
    });
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/jobs/")) {
    const id = url.pathname.split("/").pop();
    const job = jobs.get(id);
    if (!job) return json(res, 404, { error: "Job nao encontrado." });
    return json(res, 200, job);
  }

  if (req.method === "GET" && url.pathname.startsWith("/images/")) {
    const id = jobIdFromReferer(req);
    const safeId = safeOutputId(id);
    if (!safeId) {
      res.writeHead(404);
      res.end("Imagem nao encontrada");
      return;
    }

    const siteDir = path.join(OUTPUT, safeId, "site");
    const imageRel = path.normalize(path.join("assets", "framerusercontent.com", url.pathname.slice(1)));
    const imagePath = path.normalize(path.join(siteDir, imageRel));
    if (!imagePath.startsWith(siteDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    file(res, imagePath, contentTypeFor(imagePath));
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
    const id = jobIdFromReferer(req);
    const safeId = safeOutputId(id);
    if (!safeId) {
      res.writeHead(404);
      res.end("Asset nao encontrado");
      return;
    }

    const job = jobs.get(safeId);
    const reportPath = path.join(OUTPUT, safeId, "report.json");
    const report = job || (fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, "utf8")) : null);
    const siteDir = path.join(OUTPUT, safeId, "site");
    const assetRel = path.normalize(path.join("assets", url.pathname.slice(1)));
    const assetPath = path.normalize(path.join(siteDir, assetRel));
    if (!assetPath.startsWith(siteDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(assetPath) && report?.source) {
      try {
        const remoteAsset = new URL(decodeHtmlEntities(url.pathname + url.search), report.source).href;
        const assetData = await fetchBuffer(remoteAsset, 0, ASSET_TIMEOUT_MS);
        fs.mkdirSync(path.dirname(assetPath), { recursive: true });
        fs.writeFileSync(assetPath, assetData.buffer);
      } catch {}
    }

    file(res, assetPath, contentTypeFor(assetPath));
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/download/")) {
    const id = url.pathname.split("/").pop();
    const safeId = safeOutputId(id);
    const jobDir = safeId ? path.join(OUTPUT, safeId) : "";
    const job = jobs.get(id);
    const zipPath = job?.zip || (fs.existsSync(jobDir) ? fs.readdirSync(jobDir).find((name) => name.endsWith(".zip")) : null);
    const finalZip = zipPath && path.isAbsolute(zipPath) ? zipPath : path.join(jobDir, zipPath || "");
    if (!safeId || !fs.existsSync(finalZip) || !fs.statSync(finalZip).isFile()) {
      res.writeHead(404);
      res.end("ZIP nao encontrado");
      return;
    }
    const stat = fs.statSync(finalZip);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${path.basename(finalZip)}"`,
      "content-length": stat.size
    });
    const stream = fs.createReadStream(finalZip);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end("Erro ao ler ZIP");
    });
    stream.pipe(res);
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/preview/")) {
    const parts = url.pathname.split("/").filter(Boolean);
    const id = parts[1];
    const safeId = safeOutputId(id);
    if (!safeId) {
      res.writeHead(404);
      res.end("Preview nao encontrado");
      return;
    }
    const rel = parts.slice(2).join("/") || "index.html";
    const siteDir = path.join(OUTPUT, safeId, "site");
    let previewPath = path.normalize(path.join(siteDir, rel));
    if (!fs.existsSync(previewPath) && !rel.includes("/")) {
      previewPath = path.normalize(path.join(siteDir, "assets", "assets", rel));
    }
    if (!previewPath.startsWith(siteDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    const ext = path.extname(previewPath).toLowerCase();
    file(res, previewPath, contentTypeFor(previewPath));
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/reference/")) {
    const id = safeOutputId(url.pathname.split("/").filter(Boolean)[1]);
    const referencePath = id ? path.join(OUTPUT, id, "reference.html") : "";
    if (!id || !fs.existsSync(referencePath)) {
      res.writeHead(404);
      res.end("Referencia nao encontrada");
      return;
    }
    file(res, referencePath, "text/html; charset=utf-8");
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/shot/")) {
    const parts = url.pathname.split("/").filter(Boolean);
    const id = safeOutputId(parts[1]);
    const name = parts[2] === "clone.png" ? "clone.png" : parts[2] === "real.png" ? "real.png" : null;
    if (!id || !name) {
      res.writeHead(404);
      res.end("Screenshot nao encontrada");
      return;
    }
    file(res, path.join(OUTPUT, id, name), "image/png");
    return;
  }

  serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`Site Mirror Cloner em http://127.0.0.1:${PORT}`);
});
