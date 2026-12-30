const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream');

const root = path.join(__dirname, 'public');
const port = Number(process.env.PORT || 3000);
const progressJobs = new Map();
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function send(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function expireProgress(id) {
  const cleanup = setTimeout(() => progressJobs.delete(id), 60_000);
  cleanup.unref?.();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 16_384) reject(new Error('Request too large')); });
    req.on('end', () => { try { resolve(JSON.parse(body)); } catch { reject(new Error('Invalid request')); } });
    req.on('error', reject);
  });
}

function validYoutubeUrl(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return url.protocol === 'https:' && ['youtube.com', 'm.youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host);
  } catch { return false; }
}

function runYtdlp(args, onStderr, onClose, onMissing) {
  const candidates = process.env.YTDLP_PATH
    ? [[process.env.YTDLP_PATH, args]]
    : process.platform === 'win32'
      ? [['yt-dlp', args], ['py', ['-m', 'yt_dlp', ...args]], ['python', ['-m', 'yt_dlp', ...args]]]
      : [['yt-dlp', args], ['python3', ['-m', 'yt_dlp', ...args]], ['python', ['-m', 'yt_dlp', ...args]]];

  function attempt(index) {
    if (index >= candidates.length) return onMissing();
    const [command, commandArgs] = candidates[index];
    const child = spawn(command, commandArgs, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let failedToStart = false;
    child.stderr.on('data', onStderr);
    child.once('error', error => {
      failedToStart = true;
      if (error.code === 'ENOENT') attempt(index + 1);
      else onMissing();
    });
    child.once('close', code => { if (!failedToStart) onClose(code); });
  }
  attempt(0);
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const onPath = spawnSync('ffmpeg', ['-version'], { windowsHide: true, stdio: 'ignore' });
  if (!onPath.error && onPath.status === 0) return 'ffmpeg';

  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const packages = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    try {
      const install = fs.readdirSync(packages).find(name => name.startsWith('Gyan.FFmpeg.Shared_'));
      if (install) {
        const builds = path.join(packages, install);
        for (const build of fs.readdirSync(builds)) {
          const executable = path.join(builds, build, 'bin', 'ffmpeg.exe');
          if (fs.existsSync(executable)) return executable;
        }
      }
    } catch {}
  }
  return null;
}

function staticFile(req, res) {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(root, requested);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const progressMatch = req.method === 'GET' && req.url.match(/^\/api\/progress\/([a-zA-Z0-9_-]{8,80})$/);
  if (progressMatch) {
    const progress = progressJobs.get(progressMatch[1]);
    if (!progress) return send(res, 404, { error: 'Progres unduhan tidak ditemukan.' });
    return send(res, 200, progress);
  }

  if (req.method === 'POST' && req.url === '/api/download') {
    let body;
    try { body = await readBody(req); } catch (err) { return send(res, 400, { error: err.message }); }
    const url = String(body.url || '').trim();
    const format = body.format === 'mp3' ? 'mp3' : 'mp4';
    const quality = ['best', '1080', '720', '480'].includes(body.quality) ? body.quality : 'best';
    const progressId = String(body.progressId || '');
    if (!validYoutubeUrl(url)) return send(res, 400, { error: 'Masukkan URL YouTube yang valid.' });
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(progressId)) return send(res, 400, { error: 'ID progres tidak valid.' });
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) {
      return send(res, 503, { error: `FFmpeg belum tersedia. Pasang FFmpeg agar hasil ${format.toUpperCase()} bisa dibuat dengan benar.` });
    }

    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zenvio-'));
    const output = path.join(folder, 'download.%(ext)s');
    const args = ['--ignore-config', '--no-playlist', '--no-warnings', '--newline', '--force-ipv4', '--restrict-filenames', '-o', output];
    if (format === 'mp3') {
      args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      const cap = quality === 'best' ? '' : `[height<=${quality}]`;
      args.push('-f', `bestvideo${cap}+bestaudio/best${cap}`, '--merge-output-format', 'mp4', '--remux-video', 'mp4');
    }
    args.push('--ffmpeg-location', ffmpeg);
    args.push(url);
    progressJobs.set(progressId, { phase: 'starting', percent: 0, speed: '', eta: '', updatedAt: Date.now() });
    let stderr = '';
    let progressBuffer = '';
    runYtdlp(args,
      chunk => {
        const text = chunk.toString();
        stderr = (stderr + text).slice(-4000);
        progressBuffer += text;
        const lines = progressBuffer.split(/[\r\n]+/);
        progressBuffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.includes('[download]')) continue;
          const match = line.match(/(\d{1,3}(?:\.\d+)?)%/);
          if (!match) continue;
          const previous = progressJobs.get(progressId) || {};
          progressJobs.set(progressId, {
            phase: 'downloading', percent: Math.max(0, Math.min(100, Number(match[1]))),
            speed: line.match(/\bat\s+([\d.]+\s*[KMG]?i?B\/s)/i)?.[1] || previous.speed || '',
            eta: line.match(/\bETA\s+([\d:]+)/i)?.[1] || '', updatedAt: Date.now()
          });
        }
      },
      code => {
      if (code !== 0) {
        fs.rmSync(folder, { recursive: true, force: true });
        progressJobs.set(progressId, { phase: 'error', percent: 0, updatedAt: Date.now() });
        expireProgress(progressId);
        const forbidden = /HTTP Error 403|403 Forbidden/i.test(stderr);
        const error = forbidden ? 'YouTube menolak akses ke video ini (HTTP 403).' : 'Unduhan gagal. Periksa URL dan instalasi yt-dlp.';
        const detail = forbidden
          ? 'Tidak ada data video yang berhasil diterima. Coba lagi nanti; jika semua video gagal, periksa koneksi atau VPN/proxy.'
          : stderr.slice(-700);
        if (!res.headersSent) send(res, 502, { error, detail });
        return;
      }
      progressJobs.set(progressId, { phase: 'processing', percent: 100, updatedAt: Date.now() });
      const expectedExtension = format === 'mp3' ? '.mp3' : '.mp4';
      const files = fs.readdirSync(folder).filter(name => name.toLowerCase().endsWith(expectedExtension));
      if (!files.length) {
        const found = fs.readdirSync(folder).filter(name => !name.endsWith('.part')).join(', ');
        fs.rmSync(folder, { recursive: true, force: true });
        progressJobs.set(progressId, { phase: 'error', percent: 0, updatedAt: Date.now() });
        expireProgress(progressId);
        return send(res, 502, { error: `Format ${format.toUpperCase()} tidak berhasil dibuat.`, detail: found ? `File yang dihasilkan: ${found}. Pastikan FFmpeg terpasang.` : 'Tidak ada file hasil.' });
      }
      const file = path.join(folder, files[0]);
      const name = `zenvio-${Date.now()}.${path.extname(file).slice(1)}`;
      progressJobs.set(progressId, { phase: 'sending', percent: 100, updatedAt: Date.now() });
      res.writeHead(200, { 'content-type': format === 'mp3' ? 'audio/mpeg' : 'video/mp4', 'content-disposition': `attachment; filename="${name}"`, 'content-length': fs.statSync(file).size, 'cache-control': 'no-store' });
      pipeline(fs.createReadStream(file), res, () => {
        fs.rmSync(folder, { recursive: true, force: true });
        expireProgress(progressId);
      });
      },
      () => {
        fs.rmSync(folder, { recursive: true, force: true });
        progressJobs.set(progressId, { phase: 'error', percent: 0, updatedAt: Date.now() });
        expireProgress(progressId);
        if (!res.headersSent) send(res, 503, { error: 'yt-dlp tidak ditemukan. Jalankan: py -m pip install --user yt-dlp, lalu mulai ulang server.' });
      }
    );
    return;
  }
  if (req.method === 'GET') return staticFile(req, res);
  send(res, 405, { error: 'Method not allowed' });
});

server.listen(port, () => console.log(`Zenvio ready at http://localhost:${port}`));
