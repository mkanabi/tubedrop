// Builds a single self-contained installer for the helper, straight from the
// files bundled with the extension, with this extension's ID filled in.
// Chrome can't run programs, so the user downloads it and Chrome opens it.

const TubedropSetup = (() => {
  const isWindows = navigator.userAgent.includes('Windows');

  async function fileBase64(name) {
    const res = await fetch(chrome.runtime.getURL(`helper/${name}`));
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/.{1,76}/g, '$&\n');
  }

  async function windowsScript() {
    const id = chrome.runtime.id;
    // A batch file with the PowerShell installer and the helper embedded as
    // base64 below "exit /b", where cmd never reads.
    const lines = [
      '@echo off',
      'title Tubedrop setup',
      'setlocal',
      'set "TD=%TEMP%\\tubedrop-setup"',
      'if not exist "%TD%" mkdir "%TD%"',
      'powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = Get-Content -Raw -LiteralPath \'%~f0\'; foreach ($m in [regex]::Matches($s, \'(?s)::FILE (\\S+)\\r?\\n(.*?)::END\')) { [IO.File]::WriteAllBytes((Join-Path $env:TD $m.Groups[1].Value), [Convert]::FromBase64String(($m.Groups[2].Value -replace \'[^A-Za-z0-9+/=]\', \'\'))) }"',
      'if errorlevel 1 (echo Could not unpack the installer. & pause & exit /b 1)',
      `powershell -NoProfile -ExecutionPolicy Bypass -File "%TD%\\install.ps1" -ExtensionId ${id} -Yes`,
      'echo.',
      'echo You can close this window.',
      'pause >nul',
      'exit /b',
    ];
    for (const name of ['install.ps1', 'tubedrop_host.py']) {
      lines.push(`::FILE ${name}`, (await fileBase64(name)).trimEnd().replace(/\n/g, '\r\n'), '::END');
    }
    return lines.join('\r\n') + '\r\n';
  }

  async function unixScript() {
    const id = chrome.runtime.id;
    const parts = [
      '#!/usr/bin/env bash',
      '# Tubedrop setup: unpacks the helper installer and runs it.',
      'set -euo pipefail',
      'TD="$(mktemp -d)"',
    ];
    for (const name of ['install.sh', 'tubedrop_host.py']) {
      parts.push(`base64 --decode > "$TD/${name}" <<'B64'`, (await fileBase64(name)).trimEnd(), 'B64');
    }
    parts.push(`bash "$TD/install.sh" --extension-id=${id}`, 'rm -rf "$TD"');
    return parts.join('\n') + '\n';
  }

  function waitForDownload(id) {
    return new Promise((resolve, reject) => {
      const check = (item) => {
        if (!item) return;
        if (item.state === 'complete') done(item);
        else if (item.state === 'interrupted') fail(new Error(item.error || 'Download interrupted'));
        else if (item.danger && !['safe', 'accepted'].includes(item.danger) && !asked) {
          // .cmd files are flagged by Chrome; this shows Chrome's own Keep dialog.
          asked = true;
          chrome.downloads
            .acceptDanger(id)
            .then(() => chrome.downloads.search({ id }))
            .then(([it]) => {
              if (it && it.state !== 'complete' && it.danger && !['safe', 'accepted'].includes(it.danger)) {
                fail(new Error('the file was not kept. Press the button again and choose Keep'));
              }
            })
            .catch(() => {});
        }
      };
      let asked = false;
      const listener = (delta) => {
        if (delta.id !== id) return;
        chrome.downloads.search({ id }).then(([item]) => check(item));
      };
      const done = (item) => {
        chrome.downloads.onChanged.removeListener(listener);
        resolve(item);
      };
      const fail = (e) => {
        chrome.downloads.onChanged.removeListener(listener);
        reject(e);
      };
      chrome.downloads.onChanged.addListener(listener);
      chrome.downloads.search({ id }).then(([item]) => check(item));
    });
  }

  function build() {
    return isWindows ? windowsScript() : unixScript();
  }

  async function download() {
    const text = await build();
    const blob = new Blob([text], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    try {
      const id = await chrome.downloads.download({
        url,
        filename: isWindows ? 'Tubedrop-Setup.cmd' : 'tubedrop-setup.sh',
        conflictAction: 'overwrite',
        saveAs: false,
      });
      return await waitForDownload(id);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  }

  async function open(item) {
    await chrome.downloads.open(item.id);
  }

  return { isWindows, build, download, open };
})();
