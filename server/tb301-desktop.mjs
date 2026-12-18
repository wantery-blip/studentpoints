import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { getAsset } from 'node:sea';

const upstream = 'https://studentpoints-lookup-867747313306.asia-east1.run.app/student/classroom';
const tokenFile = join(process.env.LOCALAPPDATA, 'TB301', 'classroom-token.dpapi');
const demo = process.argv.includes('--demo');
const settingUp = !demo && (process.argv.includes('--setup') || !existsSync(tokenFile));
const port = demo ? 8791 : Number(process.env.TB301_LOCAL_PORT || 8790);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('本機查分連接埠設定不正確。');
}
const host = `127.0.0.1:${port}`;
const base = `http://${host}/`;
const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const settingsArgs = ['-NoLogo', '-NoProfile', '-Command'];
const powershellEnv = { ...process.env };
for (const key of Object.keys(powershellEnv)) {
  if (key.toLowerCase() === 'psmodulepath') delete powershellEnv[key];
}
const tokenPathScript = "$tokenPath = Join-Path $env:LOCALAPPDATA 'TB301/classroom-token.dpapi'";

function readToken() {
  const result = spawnSync(powershell, [...settingsArgs, `
    $ErrorActionPreference = 'Stop'
    ${tokenPathScript}
    $secure = Get-Content -LiteralPath $tokenPath | ConvertTo-SecureString
    [System.Net.NetworkCredential]::new('', $secure).Password
  `], { env: powershellEnv, encoding: 'utf8', windowsHide: true, shell: false });
  const token = result.stdout?.trim();
  if (result.status !== 0 || !/^[a-f0-9]{64}$/.test(token ?? '')) {
    throw new Error('無法讀取教室查分授權。請關閉後使用 --setup 重新設定。');
  }
  return token;
}

async function requestClassroom(token) {
  return fetch(upstream, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
}

async function setUp() {
  console.log('請貼上 TB301 專用授權碼並按 Enter。輸入內容會以星號顯示。');
  const result = spawnSync(powershell, [...settingsArgs, `
    $ErrorActionPreference = 'Stop'
    ${tokenPathScript}
    $secure = Read-Host 'TB301 classroom token (64 characters)' -AsSecureString
    $token = [System.Net.NetworkCredential]::new('', $secure).Password
    if ($token -cnotmatch '^[a-f0-9]{64}$') { exit 2 }
    try {
      $request = @{ Method = 'Post'; Uri = '${upstream}'; TimeoutSec = 20; Headers = @{ Authorization = "Bearer $token" }; ContentType = 'application/json'; Body = '{}' }
      Invoke-WebRequest -UseBasicParsing @request | Out-Null
    } catch {
      if ([int]$_.Exception.Response.StatusCode -eq 401) { exit 2 }
      exit 3
    }
    New-Item -ItemType Directory -Force -Path (Split-Path $tokenPath) | Out-Null
    $encrypted = ConvertFrom-SecureString -SecureString $secure
    Set-Content -LiteralPath $tokenPath -Value $encrypted
  `], { env: powershellEnv, stdio: 'inherit', shell: false });
  if (result.status === 2) throw new Error('授權碼不正確，請重新開啟程式再輸入。');
  if (result.status === 3) throw new Error('無法驗證授權，請確認網路連線後再試。');
  if (result.status !== 0) throw new Error('無法儲存教室查分授權。');
}

async function rankings(token) {
  if (demo) return JSON.parse(getAsset('demo.json', 'utf8'));
  const response = await requestClassroom(token);
  if (response.status === 401) return { error: '授權已失效，請老師重新設定。', status: 401 };
  if (!response.ok) throw new Error('Cloud Run lookup failed');
  return response.json();
}

function start(token) {
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    if (request.headers.host !== host || request.headers['sec-fetch-site'] === 'cross-site') {
      return response.writeHead(403).end();
    }
    if (request.method !== 'GET') return response.writeHead(405).end();

    const url = request.url;
    try {
      if (url === '/') {
        return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(getAsset('classroom.html', 'utf8'));
      }
      if (/^\/images\/(?:stage-(?:0[1-9]|1[0-8])|leaves|grass-left|grass-right)\.png$/.test(url)) {
        return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(getAsset(url.slice(1))));
      }
      if (url === '/rankings') {
        const result = await rankings(token);
        const body = demo ? { ...result, demo: true } : result;
        return response.writeHead(result.status ?? 200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
      }
      return response.writeHead(404).end();
    } catch {
      return response.writeHead(503).end();
    }
  });
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `${port} 已被使用。請關閉舊版查分程式後重試。` : '無法啟動教室查分。');
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`TB301 查分${demo ? '示範' : ''}已啟動。請保持此視窗開啟。\n${base}`);
    if (!process.argv.includes('--no-browser')) {
      const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', base], { stdio: 'ignore', windowsHide: true });
      browser.on('error', () => console.error(`請在瀏覽器開啟 ${base}`));
    }
  });
}

try {
  if (settingUp) await setUp();
  start(demo ? undefined : readToken());
} catch (error) {
  console.error(error.message);
  if (settingUp && process.stdin.isTTY) {
    console.log('按 Enter 關閉視窗。');
    await new Promise(resolve => process.stdin.once('data', resolve));
    process.stdin.pause();
  }
  process.exitCode = 1;
}
