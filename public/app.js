const input = document.querySelector('#video-url');
const urlField = document.querySelector('#url-field');
const status = document.querySelector('#status');
const button = document.querySelector('#download-btn');
const progressBox = document.querySelector('#download-progress');
const progressTrack = document.querySelector('#progress-track');
const progressFill = document.querySelector('#progress-fill');
const progressLabel = document.querySelector('#progress-label');
const progressPercent = document.querySelector('#progress-percent');
const progressMeta = document.querySelector('#progress-meta');

function showProgress(percent, label, meta = '') {
  progressBox.hidden = false;
  progressBox.classList.remove('error');
  const numeric = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  progressTrack.classList.toggle('is-indeterminate', numeric === null);
  progressTrack.setAttribute('aria-valuenow', String(Math.round(numeric ?? 0)));
  progressFill.style.width = numeric === null ? '' : `${numeric}%`;
  progressPercent.textContent = numeric === null ? '' : `${Math.round(numeric)}%`;
  progressLabel.textContent = label;
  progressMeta.textContent = meta;
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

document.querySelector('#paste-btn').addEventListener('click', async () => {
  try {
    input.value = await navigator.clipboard.readText();
    input.dispatchEvent(new Event('input'));
    input.focus();
  } catch {
    input.focus();
    status.textContent = 'Clipboard tidak tersedia. Tempel tautan dengan Ctrl+V.';
    status.className = 'status';
  }
});

input.addEventListener('input', () => {
  urlField.classList.remove('invalid');
  status.textContent = '';
  status.className = 'status';
});

button.addEventListener('click', async () => {
  const url = input.value.trim();
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch {}
  if (!url || !['youtube.com', 'm.youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host)) {
    urlField.classList.add('invalid');
    status.textContent = 'Masukkan tautan video YouTube yang valid untuk melanjutkan.';
    status.className = 'status error';
    input.focus();
    return;
  }

  const progressId = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let pollTimer;
  let polling = false;
  button.disabled = true;
  button.querySelector('span').textContent = 'Sedang mengunduh…';
  status.textContent = '';
  status.className = 'status';
  showProgress(null, 'Menyiapkan unduhan', 'Menghubungkan ke video...');

  const pollProgress = async () => {
    if (polling) return;
    polling = true;
    try {
      const response = await fetch(`/api/progress/${encodeURIComponent(progressId)}`, { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      const labels = {
        starting: 'Menyiapkan unduhan',
        downloading: 'Mengunduh dari YouTube',
        processing: 'Menyiapkan file',
        sending: 'Mengirim file ke browser',
        error: 'Unduhan gagal'
      };
      const details = [data.speed, data.eta ? `sisa ${data.eta}` : ''].filter(Boolean).join(' · ');
      showProgress(data.phase === 'starting' ? null : data.percent, labels[data.phase] || 'Memproses video', details || 'Proses berjalan di server.');
      if (data.phase === 'error') progressBox.classList.add('error');
    } catch {} finally { polling = false; }
  };

  try {
    pollTimer = setInterval(pollProgress, 500);
    const response = await fetch('/api/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url,
        format: document.querySelector('#format').value,
        quality: document.querySelector('#quality').value,
        progressId
      })
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      const detail = result.detail ? ` (${result.detail.replace(/\s+/g, ' ').slice(-260)})` : '';
      throw new Error((result.error || 'Unduhan gagal. Coba lagi.') + detail);
    }

    clearInterval(pollTimer);
    const total = Number(response.headers.get('content-length')) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    showProgress(total ? 0 : null, 'Mengirim file ke perangkat', total ? `0 B dari ${formatBytes(total)}` : 'Menerima file...');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      showProgress(total ? received / total * 100 : null, 'Mengirim file ke perangkat', total ? `${formatBytes(received)} dari ${formatBytes(total)}` : formatBytes(received));
    }

    const blob = new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' });
    const disposition = response.headers.get('content-disposition') || '';
    const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || 'zenvio-download';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showProgress(100, 'Unduhan selesai', `${formatBytes(received)} siap disimpan.`);
    status.textContent = 'File mulai diunduh ke perangkatmu.';
    status.className = 'status success';
  } catch (error) {
    progressBox.hidden = true;
    status.textContent = error.message;
    status.className = 'status error';
  } finally {
    clearInterval(pollTimer);
    button.disabled = false;
    button.querySelector('span').textContent = document.querySelector('#format').value === 'mp3' ? 'Unduh audio' : 'Unduh video';
  }
});

const formatSelect = document.querySelector('#format');
const formatTabs = [...document.querySelectorAll('.format-tab')];

function syncFormat(value) {
  const isAudio = value === 'mp3';
  button.querySelector('span').textContent = isAudio ? 'Unduh audio' : 'Unduh video';
  document.querySelector('#quality').disabled = isAudio;
  formatTabs.forEach(tab => {
    const active = tab.dataset.format === value;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.querySelector('#format-description').textContent = isAudio
    ? 'Ambil suara saja sebagai MP3. Pilihan kualitas video tidak diperlukan untuk format audio.'
    : 'Video dengan gambar dan suara, dengan pilihan kualitas hingga 1080p.';
  document.querySelector('#preview-kind').textContent = isAudio ? 'AUDIO FILE' : 'VIDEO FILE';
  document.querySelector('#preview-extension').textContent = isAudio ? '.MP3' : '.MP4';
  const quality = document.querySelector('#quality').value;
  document.querySelector('#preview-quality').textContent = isAudio ? 'Audio only' : quality === 'best' ? 'Best available' : `Up to ${quality}p`;
  document.querySelector('.format-visual').classList.toggle('is-audio', isAudio);
}

formatSelect.addEventListener('change', event => syncFormat(event.target.value));
formatTabs.forEach(tab => tab.addEventListener('click', () => {
  formatSelect.value = tab.dataset.format;
  formatSelect.dispatchEvent(new Event('change'));
}));
document.querySelector('#quality').addEventListener('change', () => syncFormat(formatSelect.value));
syncFormat(formatSelect.value);
