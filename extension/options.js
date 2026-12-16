const DEFAULTS = {
  downloadDir: '',
  subfolder: true,
  defaultQuality: 'best',
  audioFormat: 'mp3',
  compatible: false,
  subtitles: false,
  hidePremiumButton: true,
  prefetch: true,
  cookiesFromBrowser: '',
};

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: String(e) }));

async function loadSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  if (s.defaultQuality === 'ask') s.defaultQuality = 'best';
  for (const [key, value] of Object.entries(s)) {
    const input = $(key);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = value;
    input.addEventListener('change', () => {
      chrome.storage.sync.set({ [key]: input.type === 'checkbox' ? input.checked : input.value.trim() });
    });
  }
}

async function checkHelper() {
  const [dot, text] = $('status').children;
  dot.className = 'dot';
  text.textContent = 'Checking…';
  $('details').textContent = '';
  const r = await send({ cmd: 'status' });
  if (r.ok) {
    const s = r.status;
    dot.className = 'dot ok';
    text.textContent = 'Helper installed and working';
    const parts = [`Helper ${s.version}`, `yt-dlp ${s.ytdlp || 'not installed'}`, `Python ${s.python}`];
    parts.push(s.ffmpeg ? 'ffmpeg found' : 'ffmpeg missing: videos are limited to 360p');
    parts.push(s.jsRuntime ? `${s.jsRuntime} found` : 'no JavaScript runtime (install Deno): some videos may fail');
    $('details').textContent = parts.join(' · ');
    if (!$('downloadDir').value) $('downloadDir').placeholder = s.downloadDir;
    $('install').hidden = true;
    $('update').hidden = !s.ytdlp;
  } else {
    dot.className = 'dot bad';
    text.textContent = r.error === 'NOT_INSTALLED' ? 'Helper not installed yet' : `Helper not responding: ${r.error}`;
    $('install').hidden = false;
    $('update').hidden = true;
  }
}

// ------------------------------------------------ one-click helper install

let pollTimer = null;

function installMessage(text, isError = false) {
  $('install-msg').textContent = text;
  $('install-msg').classList.toggle('err', isError);
}

function waitForHelper() {
  clearInterval(pollTimer);
  const started = Date.now();
  pollTimer = setInterval(async () => {
    const r = await send({ cmd: 'status' });
    if (r.ok) {
      clearInterval(pollTimer);
      checkHelper();
    } else if (Date.now() - started > 10 * 60 * 1000) {
      clearInterval(pollTimer);
    }
  }, 3000);
}

if (!TubedropSetup.isWindows) {
  $('install-steps-win').hidden = true;
  $('install-btn').textContent = 'Download installer';
}

$('install-btn').onclick = async () => {
  const button = $('install-btn');
  button.disabled = true;
  installMessage('Preparing the installer…');
  try {
    const item = await TubedropSetup.download();
    if (TubedropSetup.isWindows) {
      try {
        await TubedropSetup.open(item);
        installMessage('The setup window is open. Follow it there; this page updates by itself when it finishes.');
      } catch {
        // Chrome only lets an extension open a file right after a click.
        installMessage('Downloaded. Click "Run installer" to start it.');
        button.textContent = 'Run installer';
        button.onclick = async () => {
          try {
            await TubedropSetup.open(item);
            installMessage('The setup window is open. Follow it there; this page updates by itself when it finishes.');
          } catch (e) {
            installMessage(`Couldn't open it (${e.message}). Open Tubedrop-Setup.cmd from your Downloads folder.`, true);
          }
        };
      }
    } else {
      const command = `bash "${item.filename}"`;
      $('unix-cmd').textContent = command;
      $('install-steps-unix').hidden = false;
      $('copy-cmd').onclick = () => navigator.clipboard.writeText(command).then(() => ($('copy-cmd').textContent = 'Copied'));
      installMessage('Downloaded. Run the command below; this page updates by itself when it finishes.');
    }
    waitForHelper();
  } catch (e) {
    installMessage(`The installer couldn't be downloaded: ${e.message}`, true);
  } finally {
    button.disabled = false;
  }
};

$('recheck').onclick = checkHelper;
$('update').onclick = async () => {
  $('update').disabled = true;
  $('update-msg').textContent = 'Updating yt-dlp… this can take a minute.';
  const r = await send({ cmd: 'update' });
  $('update').disabled = false;
  $('update-msg').textContent = r.ok ? 'yt-dlp is up to date.' : `Update failed: ${r.message}`;
  setTimeout(checkHelper, 800);
};
$('shortcuts').onclick = (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
};

loadSettings();
checkHelper();
