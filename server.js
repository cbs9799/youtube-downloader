import express from "express";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import os from "os";
import crypto from "crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = 3300;
const DOWNLOAD_DIR = path.join(os.tmpdir(), "yt-downloads");

if (!fs.existsSync(DOWNLOAD_DIR)) {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
}

const jobs = new Map();

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function isValidYouTubeUrl(url) {
  const pattern =
    /^(https?:\/\/)?(www\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[\w-]+/;
  return pattern.test(url);
}

// yt-dlp stderr: "[download]  45.2% of ~  120.00MiB at  8.50MiB/s ETA 00:07"
const PROGRESS_RE =
  /\[download\]\s+([\d.]+)%\s+of\s+~?\s*([\d.]+\s*\w+)\s+at\s+([\d.]+\s*\w+\/s)\s+ETA\s+(\S+)/;
const MERGE_RE = /\[Merger\]|Merging formats/i;

app.get("/api/info", (req, res) => {
  const { url } = req.query;
  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: "Invalid YouTube URL" });
  }

  const proc = spawn("yt-dlp", [
    "--dump-json",
    "--no-warnings",
    "--no-playlist",
    url,
  ]);

  let stdout = "";
  let stderr = "";

  proc.stdout.on("data", (chunk) => (stdout += chunk));
  proc.stderr.on("data", (chunk) => (stderr += chunk));

  proc.on("close", (code) => {
    if (code !== 0) {
      console.error("yt-dlp info error:", stderr);
      return res
        .status(500)
        .json({ error: "Failed to fetch video info", detail: stderr.trim() });
    }
    try {
      const info = JSON.parse(stdout);
      // 비디오 포맷 수집 — H.264(avc) 우선, VP9/AV1도 표시
      const seen = new Set();
      const isH264 = (f) => f.vcodec && /^(avc|h264)/i.test(f.vcodec);
      const videoFormats = (info.formats || [])
        .filter((f) => f.vcodec !== "none" && f.height)
        .map((f) => {
          const h = f.height;
          const fps = f.fps || 30;
          const key = `${h}p${fps > 30 ? fps : ""}`;
          const codec = isH264(f) ? "H.264" : (f.vcodec || "").split(".")[0].toUpperCase();
          return { ...f, _height: h, _fps: fps, _key: key, _codec: codec, _isH264: isH264(f) };
        })
        // H.264 우선 정렬
        .sort((a, b) => b._height - a._height || b._fps - a._fps || (b._isH264 ? 1 : 0) - (a._isH264 ? 1 : 0))
        .filter((f) => {
          // 같은 해상도에서 H.264 우선, 없으면 다른 코덱
          const h264Key = f._key + "_h264";
          const anyKey = f._key;
          if (f._isH264) {
            seen.add(h264Key);
            seen.add(anyKey);
            return true;
          }
          if (seen.has(anyKey)) return false;
          seen.add(anyKey);
          return true;
        })
        .map((f) => ({
          format_id: f.format_id,
          resolution: `${f._height}p${f._fps > 30 ? f._fps : ""}`,
          filesize: f.filesize || f.filesize_approx,
          fps: f._fps,
          ext: f.ext,
          codec: f._codec,
          hasAudio: f.acodec !== "none",
          label: `${f._height}p${f._fps > 30 ? f._fps : ""} ${f._codec}`,
        }));

      res.json({
        id: info.id,
        title: info.title,
        thumbnail: info.thumbnail,
        duration: info.duration,
        uploader: info.uploader,
        formats: videoFormats,
      });
    } catch (e) {
      console.error("JSON parse error:", e);
      res.status(500).json({ error: "Failed to parse video info" });
    }
  });
});

app.post("/api/download/start", (req, res) => {
  const { url, format_id, resolution } = req.body;
  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: "Invalid YouTube URL" });
  }

  const jobId = crypto.randomUUID();
  const outputPath = path.join(DOWNLOAD_DIR, `${jobId}.mp4`);

  const args = [
    "--no-warnings",
    "--no-playlist",
    "--newline",
    "-o",
    outputPath,
  ];

  if (format_id) {
    args.push("-f", `${format_id}+bestaudio[ext=m4a]/best[ext=mp4]/best`);
  } else {
    args.push(
      "-f",
      "bestvideo[vcodec~='^(avc|h264)']+bestaudio[ext=m4a]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best"
    );
  }

  args.push("--merge-output-format", "mp4");

  const titleProc = spawn("yt-dlp", [
    "--print",
    "%(title)s",
    "--no-warnings",
    "--no-playlist",
    url,
  ]);

  let title = "";
  titleProc.stdout.on("data", (chunk) => (title += chunk));

  titleProc.on("close", () => {
    title = title.trim().replace(/[<>:"/\\|?*]/g, "_") || "video";

    const job = {
      status: "downloading",
      percent: 0,
      speed: "",
      eta: "",
      totalSize: "",
      title,
      resolution: resolution || "",
      outputPath,
      proc: null,
    };
    jobs.set(jobId, job);

    args.push(url);
    const proc = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    job.proc = proc;

    function parseProgress(chunk) {
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        const match = line.match(PROGRESS_RE);
        if (match) {
          job.percent = parseFloat(match[1]);
          job.totalSize = match[2].trim();
          job.speed = match[3].trim();
          job.eta = match[4];
        }
        if (MERGE_RE.test(line)) {
          job.status = "merging";
          job.percent = 100;
        }
        // yt-dlp destination 감지
        if (/\[download\] Destination:/.test(line)) {
          job.status = "downloading";
        }
      }
    }

    proc.stdout.on("data", parseProgress);
    proc.stderr.on("data", parseProgress);

    proc.on("close", (code) => {
      if (code === 0 && fs.existsSync(outputPath)) {
        job.status = "done";
        job.percent = 100;

        setTimeout(() => {
          jobs.delete(jobId);
          fs.unlink(outputPath, () => {});
        }, 5 * 60 * 1000);
      } else {
        job.status = "error";
      }
    });

    proc.on("error", () => {
      job.status = "error";
    });

    res.json({ jobId });
  });
});

app.get("/api/download/progress/:jobId", (req, res) => {
  const { jobId } = req.params;
  const job = jobs.get(jobId);
  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const interval = setInterval(() => {
    const data = {
      status: job.status,
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      totalSize: job.totalSize,
    };
    res.write(`data: ${JSON.stringify(data)}\n\n`);

    if (job.status === "done" || job.status === "error") {
      clearInterval(interval);
      res.end();
    }
  }, 300);

  req.on("close", () => clearInterval(interval));
});

app.get("/api/download/file/:jobId", (req, res) => {
  const { jobId } = req.params;
  const job = jobs.get(jobId);
  if (!job || job.status !== "done") {
    return res.status(404).json({ error: "File not ready" });
  }

  const resolution = job.resolution || "";
  const filename = resolution ? `${job.title}_${resolution}.mp4` : `${job.title}.mp4`;
  res.download(job.outputPath, filename);
});

app.listen(PORT, () => {
  console.log(`YouTube Downloader running at http://localhost:${PORT}`);
});
