import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';

const execFileAsync = promisify(execFile);

const AUTHORIZE_ENDPOINT = 'https://oauth-login.platform.hicloud.com/oauth2/v3/authorize';
const TOKEN_ENDPOINT = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token';
const MUSIC_ENDPOINT = 'https://api-drcn.music.dbankcloud.cn';
const CLIENT_ID = '101444301';
const REDIRECT_URI = 'hms://redirect_uri';
const VAULT_AAD = Buffer.from('hwmusic-viva-session-v1', 'utf8');

export interface StoredHuaweiSession {
  token: string;
  snsUserID: string;
  expireTime: string;
  updatedAt?: string;
}

interface StoredNeteaseSession {
  uid: string;
  nickname: string;
  avatar_url: string;
  cookie: string;
}

interface StoredWebdavSession {
  endpoint: string;
  username: string;
  password: string;
  track_count?: number;
}

export interface ParsedLyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface ParsedLyricLine {
  timeMs: number;
  endMs: number;
  text: string;
  romanization?: string;
  translation?: string;
  words?: ParsedLyricWord[];
}

// ============================================================================
// Strict Byte- & Entry-Bounded LRU Cache (Zero Unbounded Growth)
// ============================================================================

class ByteBoundedLru<V> {
  private readonly map = new Map<string, { value: V; bytes: number; expiresAt: number }>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
    private readonly ttlMs: number
  ) {}

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, valueBytes: number): void {
    const weight = key.length + Math.max(32, valueBytes);
    if (weight > this.maxBytes) return;
    const prev = this.map.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.bytes);
      this.map.delete(key);
    }
    while (
      this.map.size > 0 &&
      (this.map.size >= this.maxEntries || this.totalBytes + weight > this.maxBytes)
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.bytes);
      this.map.delete(oldestKey);
    }
    this.totalBytes += weight;
    this.map.set(key, { value, bytes: weight, expiresAt: Date.now() + this.ttlMs });
  }

  deletePrefix(prefix: string): void {
    for (const [k, v] of this.map.entries()) {
      if (k.startsWith(prefix)) {
        this.totalBytes = Math.max(0, this.totalBytes - v.bytes);
        this.map.delete(k);
      }
    }
  }
}

// ============================================================================
// Shared Config Directory & FMS1 AES-256-GCM Vault Compatibility with Rust
// ============================================================================

function resolveConfigDir(): string {
  const home = os.homedir();
  const dotConfig = path.join(home, '.config', 'future-music');
  if (process.platform === 'win32') {
    if (fs.existsSync(dotConfig)) return dotConfig;
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'future-music');
  }
  if (process.env.XDG_CONFIG_HOME) {
    const xdgDir = path.join(process.env.XDG_CONFIG_HOME, 'future-music');
    if (fs.existsSync(xdgDir) || !fs.existsSync(dotConfig)) return xdgDir;
  }
  return dotConfig;
}

const CONFIG_DIR = resolveConfigDir();
const VAULT_KEY_FILE = path.join(CONFIG_DIR, '.vault.key');
const SESSION_FILE = path.join(CONFIG_DIR, 'huawei-session.json');
const NETEASE_SESSION_FILE = path.join(CONFIG_DIR, 'netease-session.json');
const WEBDAV_SESSION_FILE = path.join(CONFIG_DIR, 'webdav-session.json');
const DEV_SNAPSHOT_FILE = path.join(CONFIG_DIR, 'dev-library-snapshot.json');

function getOrCreateVaultKey(): Buffer {
  try {
    if (fs.existsSync(VAULT_KEY_FILE)) {
      const raw = fs.readFileSync(VAULT_KEY_FILE);
      if (raw.length === 32) return raw;
    }
  } catch {}
  const key = crypto.randomBytes(32);
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(VAULT_KEY_FILE, key, { mode: 0o600 });
  } catch {}
  return key;
}

function openVaultJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath);
    if (raw.length === 0 || raw.length > 512 * 1024) return null;
    if (raw.subarray(0, 4).toString('ascii') === 'FMS1') {
      if (raw.length < 32) return null;
      const key = getOrCreateVaultKey();
      const nonce = raw.subarray(4, 16);
      const body = raw.subarray(16, raw.length - 16);
      const tag = raw.subarray(raw.length - 16);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(VAULT_AAD);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(body), decipher.final()]);
      return JSON.parse(plain.toString('utf8')) as T;
    }
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    return null;
  }
}

function saveVaultJson(filePath: string, data: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const plain = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
    const key = getOrCreateVaultKey();
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(VAULT_AAD);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const packet = Buffer.concat([Buffer.from('FMS1', 'ascii'), nonce, encrypted, tag]);
    fs.writeFileSync(filePath, packet, { mode: 0o600 });
  } catch {}
}

function randomUrlSafe(bytes = 32): string {
  return crypto.randomBytes(Math.min(bytes, 512)).toString('base64url');
}

function sha256Base64Url(input: string): string {
  return crypto.createHash('sha256').update(input).digest('base64url');
}

function buildMusicDigestHeader(token: string): string {
  if (/[\r\n,]/.test(token)) {
    throw new Error('Invalid Huawei session token');
  }
  const nonce = randomUrlSafe(24);
  const created = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let header = `Digest username=app-music-baseline, nonce=${nonce}, created=${created}`;
  if (token) {
    header += `, token=${token}`;
  }
  return header;
}

export function isSafeHuaweiResourceUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    const host = u.hostname.toLowerCase();
    return ['.dbankcdn.cn', '.tingmall.com', '.kuke.com'].some(
      (suffix) => host.endsWith(suffix) && host.length > suffix.length
    );
  } catch {
    return false;
  }
}

function isSafeStreamProxyUrl(raw: string): boolean {
  if (isSafeHuaweiResourceUrl(raw)) return true;
  try {
    const u = new URL(raw);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) {
      return false;
    }
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'music.163.com' ||
      host.endsWith('.music.126.net') ||
      host.endsWith('.126.net')
    );
  } catch {
    return false;
  }
}

function loadPersistedSession(): StoredHuaweiSession | null {
  const raw = openVaultJson<Record<string, any>>(SESSION_FILE);
  if (!raw) return null;
  const token = String(raw.token || '').trim();
  const snsUserID = String(raw.snsUserID || raw.snsUserId || raw.sns_user_id || '').trim();
  const expireTime = String(raw.expireTime || raw.expire_time || '').trim();
  if (!token || !snsUserID) return null;
  return { token, snsUserID, expireTime, updatedAt: raw.updatedAt };
}

function isHuaweiSessionExpired(sess: StoredHuaweiSession): boolean {
  const exp = (sess.expireTime || '').trim();
  if (!exp) return false;
  if (/^\d{14}$/.test(exp)) {
    const iso = `${exp.slice(0, 4)}-${exp.slice(4, 6)}-${exp.slice(6, 8)}T${exp.slice(8, 10)}:${exp.slice(10, 12)}:${exp.slice(12, 14)}Z`;
    const ts = Date.parse(iso);
    if (Number.isFinite(ts)) return ts <= Date.now();
  }
  const ts = Date.parse(exp);
  return Number.isFinite(ts) ? ts <= Date.now() : false;
}

function savePersistedSession(session: StoredHuaweiSession): void {
  saveVaultJson(SESSION_FILE, session);
}

function loadNeteaseSession(): StoredNeteaseSession | null {
  const raw = openVaultJson<StoredNeteaseSession>(NETEASE_SESSION_FILE);
  if (!raw || !String(raw.uid || '').trim()) return null;
  return {
    uid: String(raw.uid).trim(),
    nickname: String(raw.nickname || '').trim(),
    avatar_url: String(raw.avatar_url || '').trim(),
    cookie: String(raw.cookie || '').trim(),
  };
}

function saveNeteaseSession(sess: StoredNeteaseSession): void {
  saveVaultJson(NETEASE_SESSION_FILE, sess);
}

function loadWebdavSession(): StoredWebdavSession | null {
  const raw = openVaultJson<StoredWebdavSession>(WEBDAV_SESSION_FILE);
  if (!raw || !String(raw.endpoint || '').trim()) return null;
  return {
    endpoint: String(raw.endpoint).trim(),
    username: String(raw.username || '').trim(),
    password: String(raw.password || ''),
    track_count: Number(raw.track_count) || 0,
  };
}

function saveWebdavSession(sess: StoredWebdavSession): void {
  saveVaultJson(WEBDAV_SESSION_FILE, sess);
}

// ============================================================================
// Huawei OAuth2 PKCE CDP Login Helper
// ============================================================================

async function findChromiumBinary(): Promise<string | null> {
  if (process.platform === 'darwin') {
    for (const p of [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]) {
      try {
        await fs.promises.access(p, fs.constants.X_OK);
        return p;
      } catch {}
    }
  } else if (process.platform === 'win32') {
    for (const p of [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ]) {
      try {
        await fs.promises.access(p, fs.constants.F_OK);
        return p;
      } catch {}
    }
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const { stdout } = await execFileAsync(cmd, [name]);
      const first = stdout.trim().split(/\r?\n/)[0]?.trim();
      if (first) return first;
    } catch {}
  }
  return null;
}

function isCallbackUrl(raw: string): boolean {
  if (!raw || raw.includes('#')) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol.toLowerCase() === 'hms:' &&
      u.hostname.toLowerCase() === 'redirect_uri' &&
      !u.username &&
      !u.password &&
      (u.pathname === '' || u.pathname === '/')
    );
  } catch {
    return false;
  }
}

async function captureHuaweiOAuthViaCDP(authorizeUrl: string): Promise<string> {
  const binary = await findChromiumBinary();
  if (!binary) {
    throw new Error('未检测到本机 Chrome / Chromium / Edge 浏览器');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'future-hw-auth-'));
  const args = [
    `--user-data-dir=${tmpDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-extensions',
    '--window-size=520,700',
    `--app=${authorizeUrl}`,
  ];

  const proc = spawn(binary, args, { stdio: 'ignore' });
  let spawnError: Error | null = null;
  proc.on('error', (err) => {
    spawnError = err;
  });

  const removeTmpDir = () => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  };

  const cleanup = () => {
    if (proc.exitCode === null) {
      proc.once('exit', removeTmpDir);
      try {
        proc.kill('SIGTERM');
      } catch {}
      setTimeout(removeTmpDir, 1500).unref();
    } else {
      removeTmpDir();
    }
  };

  try {
    let port = '';
    const startWait = Date.now();
    while (Date.now() - startWait < 12000) {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error('登录窗口已关闭');
      const portFile = path.join(tmpDir, 'DevToolsActivePort');
      if (fs.existsSync(portFile)) {
        const content = fs.readFileSync(portFile, 'utf-8').trim();
        const firstLine = content.split('\n')[0]?.trim();
        if (firstLine && /^\d+$/.test(firstLine)) {
          port = firstLine;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!port) throw new Error('等待浏览器调试端口超时');

    let wsUrl = '';
    const startTarget = Date.now();
    while (Date.now() - startTarget < 10000) {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error('登录窗口已关闭');
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const targets = (await res.json()) as Array<{
            type: string;
            url: string;
            webSocketDebuggerUrl?: string;
          }>;
          const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (pageTarget?.webSocketDebuggerUrl) {
            wsUrl = pageTarget.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!wsUrl) throw new Error('未找到登录页面调试目标');

    return await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      let msgId = 1;
      let settled = false;

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        proc.off('exit', onProcExit);
        cb();
      };

      const overallTimer = setTimeout(() => {
        finish(() => {
          try {
            ws.close();
          } catch {}
          reject(new Error('华为登录超时，请重试'));
        });
      }, 5 * 60 * 1000);

      const sendCmd = (method: string, params: Record<string, unknown> = {}) => {
        const id = msgId++;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id, method, params }));
        }
        return id;
      };

      const onProcExit = () => {
        finish(() => reject(new Error('用户关闭了华为登录窗口')));
      };
      proc.once('exit', onProcExit);

      ws.addEventListener('open', () => {
        sendCmd('Page.enable');
        sendCmd('Network.enable');
        sendCmd('Fetch.enable', {
          patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }],
        });
      });

      ws.addEventListener('message', (ev) => {
        try {
          const data = JSON.parse(String(ev.data));
          const method = data.method as string | undefined;
          const params = data.params || {};

          if (method === 'Fetch.requestPaused') {
            const headers = (params.responseHeaders || []) as Array<{
              name: string;
              value: string;
            }>;
            for (const h of headers) {
              if (h.name.toLowerCase() === 'location' && isCallbackUrl(h.value)) {
                finish(() => {
                  ws.close();
                  resolve(h.value);
                });
                return;
              }
            }
            if (params.request?.url && isCallbackUrl(params.request.url)) {
              finish(() => {
                ws.close();
                resolve(params.request.url);
              });
              return;
            }
            if (params.requestId) {
              sendCmd('Fetch.continueRequest', { requestId: params.requestId });
            }
          }

          const candidateUrl =
            params.url || params.request?.url || params.redirectResponse?.headers?.location || '';
          if (typeof candidateUrl === 'string' && isCallbackUrl(candidateUrl)) {
            finish(() => {
              ws.close();
              resolve(candidateUrl);
            });
          }
        } catch {}
      });

      ws.addEventListener('close', () => {
        finish(() => reject(new Error('登录页面已关闭')));
      });

      ws.addEventListener('error', () => {
        finish(() => reject(new Error('浏览器 CDP 连接异常断开')));
      });
    });
  } finally {
    cleanup();
  }
}

async function exchangeCodeForSession(code: string, verifier: string): Promise<StoredHuaweiSession> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code,
    code_verifier: verifier,
  });

  const tokenRes = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!tokenRes.ok) {
    throw new Error(`OAuth 令牌兑换失败 (HTTP ${tokenRes.status})`);
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    throw new Error('响应缺少华为账号 access_token');
  }

  const loginexRes = await fetch(
    `${MUSIC_ENDPOINT}/music-odpapp-service/v5/service/userinfo/loginex`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: buildMusicDigestHeader(''),
      },
      body: JSON.stringify({ accessToken: tokenData.access_token }),
    }
  );

  if (!loginexRes.ok) {
    throw new Error(`音乐 loginex 会话兑换失败 (HTTP ${loginexRes.status})`);
  }

  const loginexData = (await loginexRes.json()) as {
    result?: { resultCode?: string };
    token?: string;
    snsUserID?: string;
    expireTime?: string;
  };

  if (
    loginexData.result?.resultCode !== '000000' ||
    !loginexData.token ||
    !loginexData.snsUserID
  ) {
    throw new Error(
      `华为音乐 loginex 拒绝访问 (resultCode=${loginexData.result?.resultCode || 'unknown'})`
    );
  }

  const session: StoredHuaweiSession = {
    token: loginexData.token,
    snsUserID: loginexData.snsUserID,
    expireTime: loginexData.expireTime || '',
    updatedAt: new Date().toISOString(),
  };

  savePersistedSession(session);
  return session;
}

// ============================================================================
// Production Lyric Parsers: HMRC, NetEase YRC, & LRC
// ============================================================================

function stripWordMarkers(text: string): string {
  return text.replace(/<\d+,\d+>/g, '').replace(/\s+/g, ' ').trim();
}

function hasHan(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

export function parseHMRC(raw: string): ParsedLyricLine[] {
  const out: ParsedLyricLine[] = [];
  const rows = raw.replace(/\r\n/g, '\n').split('\n');

  for (let line of rows) {
    line = line.trim();
    if (
      !line ||
      line.startsWith('[ti:') ||
      line.startsWith('[ar:') ||
      line.startsWith('[al:') ||
      line.startsWith('[by:') ||
      line.startsWith('[offset:') ||
      !line.startsWith('[')
    ) {
      continue;
    }
    const endBracket = line.indexOf(']');
    if (endBracket < 0) continue;
    const pairParts = line.slice(1, endBracket).split(',');
    if (pairParts.length !== 2) continue;
    const lineStartMs = parseFloat(pairParts[0]);
    const lineDurationMs = parseFloat(pairParts[1]);
    if (!Number.isFinite(lineStartMs) || !Number.isFinite(lineDurationMs)) continue;

    let rest = line.slice(endBracket + 1);
    let romanization: string | undefined;
    let translation: string | undefined;

    const caretIdx = rest.indexOf('^');
    if (caretIdx >= 0) {
      const tail = stripWordMarkers(rest.slice(caretIdx + 1));
      rest = rest.slice(0, caretIdx);
      const bodyPlain = stripWordMarkers(rest);
      if (tail) {
        if (hasHan(tail) && !hasHan(bodyPlain)) {
          translation = tail;
        } else {
          romanization = tail;
        }
      }
    }

    const words: ParsedLyricWord[] = [];
    let fullText = '';
    const wordRegex = /<(\d+),(\d+)>([^<]*)/g;
    let match: RegExpExecArray | null;
    while ((match = wordRegex.exec(rest)) !== null) {
      const offsetMs = parseFloat(match[1]);
      const durMs = parseFloat(match[2]);
      const chunk = match[3];
      if (!chunk) continue;
      words.push({
        text: chunk,
        startMs: Math.round(lineStartMs + offsetMs),
        endMs: Math.round(lineStartMs + offsetMs + Math.max(15, durMs)),
      });
      fullText += chunk;
    }

    for (let i = 0; i < words.length - 1; i++) {
      if (words[i].endMs > words[i + 1].startMs) {
        words[i].endMs = Math.max(words[i].startMs + 10, words[i + 1].startMs);
      }
    }

    const body = (fullText || stripWordMarkers(rest)).trim();
    if (!body) continue;

    out.push({
      timeMs: Math.round(lineStartMs),
      endMs: Math.round(lineStartMs + Math.max(1500, lineDurationMs)),
      text: body,
      romanization,
      translation,
      words: words.length > 0 ? words : undefined,
    });
  }

  for (let i = 0; i < out.length - 1; i++) {
    if (out[i].endMs > out[i + 1].timeMs) {
      out[i].endMs = out[i + 1].timeMs;
    }
  }
  return out;
}

function parseNeteaseYRC(raw: string): ParsedLyricLine[] {
  const out: ParsedLyricLine[] = [];
  for (const row of raw.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = row.trim();
    if (!trimmed.startsWith('[')) continue;
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx < 0) continue;
    const headerParts = trimmed.slice(1, closeIdx).split(',');
    if (headerParts.length < 2) continue;
    const lineStart = Number.parseInt(headerParts[0], 10);
    const lineDur = Number.parseInt(headerParts[1], 10);
    if (!Number.isFinite(lineStart) || !Number.isFinite(lineDur)) continue;

    const rest = trimmed.slice(closeIdx + 1);
    const tagRe = /\((\d+),(\d+),\d+\)/g;
    const tags: Array<{ start: number; dur: number; textStart: number; tagStart: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(rest)) !== null) {
      tags.push({
        start: Number.parseInt(m[1], 10),
        dur: Number.parseInt(m[2], 10),
        tagStart: m.index,
        textStart: m.index + m[0].length,
      });
    }
    const words: ParsedLyricWord[] = [];
    let fullText = '';
    for (let i = 0; i < tags.length; i++) {
      const endIdx = i + 1 < tags.length ? tags[i + 1].tagStart : rest.length;
      const chunk = rest.slice(tags[i].textStart, endIdx);
      if (!chunk) continue;
      fullText += chunk;
      words.push({
        text: chunk,
        startMs: tags[i].start,
        endMs: tags[i].start + Math.max(15, tags[i].dur),
      });
    }
    const clean = fullText.trim();
    if (!clean) continue;
    out.push({
      timeMs: lineStart,
      endMs: lineStart + Math.max(1000, lineDur),
      text: clean,
      words: words.length > 0 ? words : undefined,
    });
  }
  return out;
}

export function parseLRC(raw: string): ParsedLyricLine[] {
  const temp: Array<{
    timeMs: number;
    text: string;
    romanization?: string;
    translation?: string;
  }> = [];
  const rows = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const timeTagGlobal = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  for (const row of rows) {
    const trimmed = row.trim();
    if (!trimmed) continue;
    const matches = [...trimmed.matchAll(timeTagGlobal)];
    if (matches.length === 0) continue;
    let text = trimmed.replace(timeTagGlobal, '').trim();
    if (!text || /^(\/\/|作词|作曲|编曲|制作人)/.test(text)) continue;

    let romanization: string | undefined;
    let translation: string | undefined;
    const caretIdx = text.indexOf('^');
    if (caretIdx >= 0) {
      const tail = stripWordMarkers(text.slice(caretIdx + 1));
      text = text.slice(0, caretIdx).trim();
      if (tail) {
        if (hasHan(tail) && !hasHan(text)) {
          translation = tail;
        } else {
          romanization = tail;
        }
      }
    }
    if (!text) continue;

    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const fracRaw = m[3] || '0';
      const ms =
        fracRaw.length === 1
          ? parseInt(fracRaw, 10) * 100
          : fracRaw.length === 2
            ? parseInt(fracRaw, 10) * 10
            : parseInt(fracRaw.slice(0, 3), 10);
      const totalMs = min * 60_000 + sec * 1000 + ms;
      temp.push({ timeMs: totalMs, text, romanization, translation });
    }
  }

  temp.sort((a, b) => a.timeMs - b.timeMs);

  const merged: ParsedLyricLine[] = [];
  for (const item of temp) {
    const prev = merged[merged.length - 1];
    const isCredits = /written by|作词|作曲|编曲/i.test(item.text);
    if (
      prev &&
      Math.abs(prev.timeMs - item.timeMs) <= 80 &&
      prev.text !== item.text &&
      !isCredits
    ) {
      if (!prev.translation) prev.translation = item.text;
      if (!prev.romanization && item.romanization) prev.romanization = item.romanization;
    } else {
      merged.push({
        timeMs: item.timeMs,
        endMs: item.timeMs + 5000,
        text: item.text,
        romanization: item.romanization,
        translation: item.translation,
      });
    }
  }

  for (let i = 0; i < merged.length - 1; i++) {
    merged[i].endMs = Math.max(merged[i].timeMs + 800, merged[i + 1].timeMs);
  }
  return merged;
}

function mergeTranslations(
  baseLines: ParsedLyricLine[],
  plainLines: ParsedLyricLine[],
  field: 'translation' | 'romanization' = 'translation'
): ParsedLyricLine[] {
  if (plainLines.length === 0) return baseLines;
  const normalizeText = (s: string) => s.replace(/[\s\p{P}]/gu, '').toLowerCase();
  const normalizedPlain = plainLines.map((p) => ({
    line: p,
    norm: normalizeText(p.text),
  }));

  let j = 0;
  return baseLines.map((line, i) => {
    if (line[field]) return line;
    const normLine = normalizeText(line.text);
    while (
      j + 1 < normalizedPlain.length &&
      Math.abs(normalizedPlain[j + 1].line.timeMs - line.timeMs) <=
        Math.abs(normalizedPlain[j].line.timeMs - line.timeMs) &&
      normalizedPlain[j].line.timeMs < line.timeMs
    ) {
      j++;
    }
    const cand = normalizedPlain[j];
    if (!cand) return line;
    const diff = Math.abs(cand.line.timeMs - line.timeMs);
    const nextLineCloser =
      i + 1 < baseLines.length &&
      Math.abs(cand.line.timeMs - baseLines[i + 1].timeMs) < diff;
    if (diff <= 1200 && !nextLineCloser && cand.norm !== normLine && cand.norm !== '') {
      j++;
      return { ...line, [field]: cand.line.text };
    }
    return line;
  });
}

function urlPathEndsWithHmrc(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.toLowerCase().endsWith('.hmrc');
  } catch {
    return rawUrl.split('?')[0].toLowerCase().endsWith('.hmrc');
  }
}

function extractLyricUrlsFromPlayData(playData: Record<string, any>): {
  lrcUrl: string;
  hmrcUrl: string;
  inlineText: string;
} {
  let lrcUrl = '';
  let hmrcUrl = '';
  let inlineText = '';

  const parseBlock = (block: any) => {
    if (!block) return;
    let obj = block;
    if (typeof block === 'string') {
      try {
        obj = JSON.parse(block);
      } catch {
        if (isSafeHuaweiResourceUrl(block)) {
          if (urlPathEndsWithHmrc(block)) hmrcUrl = hmrcUrl || block;
          else lrcUrl = lrcUrl || block;
        } else if (block.startsWith('[') && block.length <= 512 * 1024) {
          inlineText = inlineText || block;
        }
        return;
      }
    }
    if (typeof obj === 'object' && obj !== null) {
      if (typeof obj.wordByWordLyric === 'string' && isSafeHuaweiResourceUrl(obj.wordByWordLyric)) {
        hmrcUrl = hmrcUrl || obj.wordByWordLyric;
      }
      if (typeof obj.lineByLineLyric === 'string' && isSafeHuaweiResourceUrl(obj.lineByLineLyric)) {
        lrcUrl = lrcUrl || obj.lineByLineLyric;
      }
      if (typeof obj.lyricAddress === 'string' && isSafeHuaweiResourceUrl(obj.lyricAddress)) {
        lrcUrl = lrcUrl || obj.lyricAddress;
      }
      if (obj.lyrics) parseBlock(obj.lyrics);
    }
  };

  parseBlock(playData.lyrics);
  parseBlock(playData.songInfo?.lyrics);
  parseBlock(playData.lyricAddress);
  parseBlock(playData.contentExInfo);
  parseBlock(playData.songInfo?.contentExInfo);

  return { lrcUrl, hmrcUrl, inlineText };
}

function formatListenCount(rawTimes: number): string {
  if (rawTimes >= 10_000) return `${(rawTimes / 10_000).toFixed(1)}万`;
  if (rawTimes > 0) return String(Math.round(rawTimes));
  return '热门';
}

function normalizeProviderTrack(item: Record<string, any>) {
  const id = String(item.contentID || item.contentId || item.songCode || '').trim();
  const title = String(item.contentName || item.songName || '').trim();
  if (!id || !title) return null;

  const artists: string[] = [];
  if (Array.isArray(item.artistNamePairs)) {
    for (const pair of item.artistNamePairs) {
      const name = String(pair?.artistName || pair?.name || '').trim();
      if (name) artists.push(name);
    }
  }
  if (artists.length === 0) {
    const rawArtist = String(item.artistName || item.singerName || '未知艺人').trim();
    rawArtist
      .split(/[\/、&,;]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((a) => artists.push(a));
  }
  if (artists.length === 0) artists.push('未知艺人');

  const album = String(
    item.albumName || item.albumNamePair?.albumName || item.albumNamePair?.name || '华为音乐单曲'
  ).trim();

  const candidates = [
    item.picture?.smallImgURL,
    item.picture?.middleImgURL,
    item.picture?.bigImgURL,
    item.coverUrl,
    item.cover,
  ];
  let coverUrl = '';
  for (const c of candidates) {
    if (typeof c === 'string' && isSafeHuaweiResourceUrl(c)) {
      coverUrl = c
        .replace('music_cover_1000x1000.', 'music_cover_300x300.')
        .replace('music_cover_500x500.', 'music_cover_300x300.');
      break;
    }
  }

  const durNum = Number(item.duration);
  const durationSeconds = Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : 230;

  return {
    id: `hw_${id}`,
    sourceTrackId: id,
    source: 'huawei',
    title,
    artists,
    album,
    durationSeconds,
    coverUrl,
  };
}

function sanitizeNeteaseCover(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/^http:\/\//, 'https://');
  if (!trimmed) return '';
  if (trimmed.includes('126.net') && !trimmed.includes('param=')) {
    return trimmed.includes('?') ? `${trimmed}&param=300y300` : `${trimmed}?param=300y300`;
  }
  return trimmed;
}

function normalizeNeteaseTrack(item: Record<string, any>) {
  const id = String(item?.id ?? '').trim();
  const title = String(item?.name ?? '').trim();
  if (!id || !title) return null;

  const rawAr = Array.isArray(item.ar)
    ? item.ar
    : Array.isArray(item.artists)
      ? item.artists
      : [];
  const artists = rawAr
    .map((a: any) => String(a?.name || '').trim())
    .filter(Boolean);
  if (artists.length === 0) artists.push('未知歌手');

  const albumObj = item.al || item.album || {};
  const album = String(albumObj?.name || '网易云音乐').trim();
  const coverUrl = sanitizeNeteaseCover(albumObj?.picUrl || item.picUrl || '');
  const durMs = Number(item.dt ?? item.duration ?? 225_000);
  const durationSeconds = Math.max(1, Math.round((Number.isFinite(durMs) ? durMs : 225_000) / 1000));
  const fee = Number(item.fee ?? item.privilege?.fee ?? 0) || 0;
  const isVip = fee === 1 || fee === 4;
  const isTrial =
    isVip ||
    Boolean(item.freeTrialInfo) ||
    Boolean(item.privilege?.freeTrialPrivilege?.resConsumable);

  return {
    id: `ncm_${id}`,
    sourceTrackId: id,
    source: 'netease',
    title,
    artists,
    album,
    durationSeconds,
    coverUrl,
    fee,
    isVip,
    isTrial,
    access: isVip ? 'preview' : 'full',
  };
}

const LOCAL_AUDIO_EXTS = new Set([
  '.flac',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.opus',
  '.aiff',
  '.aif',
  '.ape',
  '.wv',
]);

async function readJsonBody(req: any, maxBytes = 4 * 1024 * 1024): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('请求体过大');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function parseByteRange(rangeHeader: string, total: number): { start: number; end: number } | null {
  if (total <= 0) return null;
  const spec = rangeHeader.trim().replace(/^bytes=/i, '').trim();
  if (!spec || spec.includes(',')) return null;
  const dashIdx = spec.indexOf('-');
  if (dashIdx < 0) return null;
  const startRaw = spec.slice(0, dashIdx).trim();
  const endRaw = spec.slice(dashIdx + 1).trim();

  if (startRaw === '') {
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const start = Math.max(0, total - suffix);
    return { start, end: total - 1 };
  }

  const start = Number.parseInt(startRaw, 10);
  if (!Number.isFinite(start) || start < 0 || start >= total) return null;
  const end = endRaw === '' ? total - 1 : Math.min(total - 1, Number.parseInt(endRaw, 10));
  if (!Number.isFinite(end) || start > end) return null;
  return { start, end };
}

function isAllowedWebdavUrl(rawUrl: string, configuredEndpoint: string): boolean {
  try {
    const target = new URL(rawUrl);
    const base = new URL(configuredEndpoint);
    if (target.protocol !== base.protocol) return false;
    if (target.hostname.toLowerCase() !== base.hostname.toLowerCase()) return false;
    if ((target.port || '') !== (base.port || '')) return false;
    const basePrefix = decodeURIComponent(base.pathname).replace(/\/+$/, '');
    const targetPath = decodeURIComponent(target.pathname);
    return !basePrefix || targetPath === basePrefix || targetPath.startsWith(`${basePrefix}/`);
  } catch {
    return false;
  }
}

function parsePropfindXml(xml: string, baseUrl: URL) {
  const out: Array<{ fullUrl: string; decodedPath: string; isDir: boolean; sizeBytes: number }> = [];
  const basePathNorm = decodeURIComponent(baseUrl.pathname).replace(/\/+$/, '');
  const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let m: RegExpExecArray | null;
  while ((m = responseRe.exec(xml)) !== null) {
    const block = m[1];
    const hrefMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i);
    if (!hrefMatch) continue;
    const rawHref = hrefMatch[1].trim();
    if (!rawHref) continue;
    const isCollection =
      /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(block) ||
      /unix-directory/i.test(block) ||
      rawHref.endsWith('/');
    const lenMatch = block.match(
      /<(?:[a-zA-Z0-9_-]+:)?getcontentlength\b[^>]*>\s*(\d+)\s*<\//i
    );
    const sizeBytes = lenMatch ? Number.parseInt(lenMatch[1], 10) || 0 : 0;

    try {
      const u = /^https?:\/\//i.test(rawHref) ? new URL(rawHref) : new URL(rawHref, baseUrl);
      u.protocol = baseUrl.protocol;
      u.host = baseUrl.host;
      if (isCollection && !u.pathname.endsWith('/')) u.pathname = `${u.pathname}/`;
      const decodedPath = decodeURIComponent(u.pathname);
      const itemNorm = decodedPath.replace(/\/+$/, '');
      if (
        itemNorm !== basePathNorm &&
        (!basePathNorm || itemNorm.startsWith(`${basePathNorm}/`))
      ) {
        out.push({ fullUrl: u.toString(), decodedPath, isDir: isCollection, sizeBytes });
      }
    } catch {}
  }
  return out;
}

const PROPFIND_MINIMAL_BODY = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:resourcetype/>
    <D:getcontentlength/>
    <D:getcontenttype/>
    <D:displayname/>
  </D:prop>
</D:propfind>`;

function foldTitleKey(text: string): string {
  return text
    .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, ' ')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '');
}

export function huaweiDevBridgePlugin(): Plugin {
  const pendingLogins = new Map<string, { verifier: string; createdAt: number }>();
  const allowedLocalRoots = new Set<string>();
  const jsonCache = new ByteBoundedLru<string>(96, 6 * 1024 * 1024, 90_000);
  const lyricCache = new ByteBoundedLru<ParsedLyricLine[]>(128, 6 * 1024 * 1024, 15 * 60_000);

  // Bounded index of authorized Local + WebDAV tracks for dev-mode NetEase VIP fallback
  const authorizedTracksIndex = new Map<
    string,
    {
      source: 'local' | 'webdav';
      sourceTrackId: string;
      title: string;
      artists: string[];
      quality: 'lossless' | 'hires' | 'standard';
      streamUrl: string;
    }
  >();

  const indexAuthorizedTrack = (entry: {
    source: 'local' | 'webdav';
    sourceTrackId: string;
    title: string;
    artists: string[];
    quality: 'lossless' | 'hires' | 'standard';
    streamUrl: string;
  }) => {
    const key = foldTitleKey(entry.title);
    if (!key) return;
    if (authorizedTracksIndex.size >= 4000) {
      const oldest = authorizedTracksIndex.keys().next().value;
      if (oldest !== undefined) authorizedTracksIndex.delete(oldest);
    }
    const existing = authorizedTracksIndex.get(key);
    if (!existing || entry.source === 'local') {
      authorizedTracksIndex.set(key, entry);
    }
  };

  interface DevSnapshot {
    tracks: Array<Record<string, any>>;
    playlists: Array<Record<string, any>>;
  }

  const loadDevSnapshot = (): DevSnapshot => {
    try {
      if (fs.existsSync(DEV_SNAPSHOT_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(DEV_SNAPSHOT_FILE, 'utf8'));
        return {
          tracks: Array.isArray(parsed?.tracks) ? parsed.tracks.slice(0, 3000) : [],
          playlists: Array.isArray(parsed?.playlists) ? parsed.playlists.slice(0, 200) : [],
        };
      }
    } catch {}
    return { tracks: [], playlists: [] };
  };

  const saveDevSnapshot = (snap: DevSnapshot) => {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        DEV_SNAPSHOT_FILE,
        JSON.stringify(
          {
            tracks: snap.tracks.slice(0, 3000),
            playlists: snap.playlists.slice(0, 200),
          },
          null,
          2
        ),
        { mode: 0o600 }
      );
    } catch {}
  };

  try {
    const defaultMusic = path.resolve(os.homedir(), 'Music');
    if (fs.existsSync(defaultMusic)) {
      allowedLocalRoots.add(fs.realpathSync(defaultMusic));
    }
  } catch {}

  const registerAllowedRoot = (dirPath: string) => {
    try {
      const real = fs.realpathSync(dirPath);
      if (allowedLocalRoots.size >= 64 && !allowedLocalRoots.has(real)) {
        const first = allowedLocalRoots.values().next().value;
        if (first) allowedLocalRoots.delete(first);
      }
      allowedLocalRoots.add(real);
    } catch {}
  };

  const isAllowedLocalPath = async (rawPath: string): Promise<string | null> => {
    try {
      const real = await fs.promises.realpath(rawPath);
      const ext = path.extname(real).toLowerCase();
      if (!LOCAL_AUDIO_EXTS.has(ext)) return null;
      for (const root of allowedLocalRoots) {
        const rel = path.relative(root, real);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
          return real;
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  const loadLocalSidecarLyrics = async (audioRealPath: string): Promise<ParsedLyricLine[]> => {
    const cached = lyricCache.get(`loc:${audioRealPath}`);
    if (cached) return cached;
    const dir = path.dirname(audioRealPath);
    const stem = path.basename(audioRealPath, path.extname(audioRealPath));
    for (const ext of ['hmrc', 'HMRC', 'yrc', 'YRC', 'lrc', 'LRC']) {
      const candidate = path.join(dir, `${stem}.${ext}`);
      try {
        const st = await fs.promises.stat(candidate);
        if (!st.isFile() || st.size === 0 || st.size > 512 * 1024) continue;
        const raw = await fs.promises.readFile(candidate, 'utf8');
        const lowerExt = ext.toLowerCase();
        const lines =
          lowerExt === 'hmrc'
            ? parseHMRC(raw)
            : lowerExt === 'yrc'
              ? parseNeteaseYRC(raw)
              : parseLRC(raw);
        if (lines.length > 0) {
          lyricCache.set(`loc:${audioRealPath}`, lines, raw.length * 2);
          return lines;
        }
      } catch {}
    }
    return [];
  };

  const fetchNeteaseLyrics = async (songId: string): Promise<ParsedLyricLine[]> => {
    if (!songId) return [];
    const cached = lyricCache.get(`ncm:${songId}`);
    if (cached) return cached;
    try {
      const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1&rv=-1&yv=1`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(3000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://music.163.com/',
        },
      });
      if (!res.ok) return [];
      const data = (await res.json()) as any;
      const yrcRaw = String(data?.yrc?.lyric || '');
      const lrcRaw = String(data?.lrc?.lyric || '');
      const tlyricRaw = String(data?.tlyric?.lyric || '');
      const romaRaw = String(data?.romalrc?.lyric || '');

      let lines = yrcRaw.trim() ? parseNeteaseYRC(yrcRaw) : [];
      if (lines.length === 0 && lrcRaw.trim()) lines = parseLRC(lrcRaw);
      if (tlyricRaw.trim()) lines = mergeTranslations(lines, parseLRC(tlyricRaw), 'translation');
      if (romaRaw.trim()) lines = mergeTranslations(lines, parseLRC(romaRaw), 'romanization');
      if (lines.length > 0) {
        lyricCache.set(`ncm:${songId}`, lines, JSON.stringify(lines).length);
      }
      return lines;
    } catch {
      return [];
    }
  };

  const resolveHuaweiInternal = async (
    sess: StoredHuaweiSession,
    params: {
      contentCode?: string;
      title?: string;
      artist?: string;
      quality?: string;
      skipLyrics?: boolean;
    }
  ): Promise<{ status: number; payload: Record<string, any> }> => {
    let targetCode = String(params.contentCode || '')
      .trim()
      .replace(/^hw_track_/, '')
      .replace(/^hw_/, '');

    if (
      !targetCode ||
      targetCode.startsWith('loc_') ||
      targetCode.startsWith('local_') ||
      targetCode.startsWith('webdav_') ||
      targetCode.startsWith('ncm_')
    ) {
      targetCode = '';
      const q = `${params.title || ''} ${params.artist || ''}`.trim();
      if (q) {
        const sRes = await fetch(`${MUSIC_ENDPOINT}/music-search-service/v10/service/fuzzysearch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: buildMusicDigestHeader(''),
          },
          body: JSON.stringify({
            contentType: '1',
            correct: '1',
            queryWord: q,
            start: '0',
            limit: '5',
          }),
        });
        if (sRes.ok) {
          const sData = (await sRes.json()) as any;
          const top = sData?.songSimpleInfos?.[0];
          if (top) {
            targetCode = String(top.contentID || top.contentId || top.songCode || '').trim();
          }
        }
      }
    }

    if (!targetCode) {
      return { status: 404, payload: { ok: false, error: '未找到对应的华为音乐曲目 ID' } };
    }

    const tryResolveQuality = async (qCode: string) => {
      const playRes = await fetch(
        `${MUSIC_ENDPOINT}/music-play-service/v3/service/file/bycontentcode`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: buildMusicDigestHeader(sess.token),
          },
          body: JSON.stringify({
            contentCode: targetCode,
            contentType: '1',
            qualityType: qCode,
          }),
        }
      );
      if (!playRes.ok) {
        return { result: { resultCode: `HTTP_${playRes.status}` } } as Record<string, any>;
      }
      return (await playRes.json()) as Record<string, any>;
    };

    const qCodes =
      params.quality === 'hires'
        ? ['4', '3', '1']
        : params.quality === 'standard'
          ? ['1']
          : ['3', '1'];
    let playData: Record<string, any> = {};
    let fileUrl = '';
    for (const qc of qCodes) {
      playData = await tryResolveQuality(qc);
      const candidate = String(playData?.fileURL || '').trim();
      if (isSafeHuaweiResourceUrl(candidate)) {
        fileUrl = candidate;
        break;
      }
    }

    if (!fileUrl) {
      return {
        status: 404,
        payload: {
          ok: false,
          error: '当前歌曲暂无可播流或需会员权限',
          rawCode: playData?.result?.resultCode,
        },
      };
    }

    let parsedLyrics: ParsedLyricLine[] = [];
    if (!params.skipLyrics) {
      const cached = lyricCache.get(`hw:${targetCode}`);
      if (cached) {
        parsedLyrics = cached;
      } else {
        const { lrcUrl, hmrcUrl, inlineText } = extractLyricUrlsFromPlayData(playData);
        const [hmrcText, lrcText] = await Promise.all([
          hmrcUrl
            ? fetch(hmrcUrl, { signal: AbortSignal.timeout(2000) })
                .then((r) => (r.ok ? r.text() : ''))
                .catch(() => '')
            : Promise.resolve(''),
          lrcUrl
            ? fetch(lrcUrl, { signal: AbortSignal.timeout(2000) })
                .then((r) => (r.ok ? r.text() : ''))
                .catch(() => '')
            : Promise.resolve(''),
        ]);
        if (hmrcText) parsedLyrics = parseHMRC(hmrcText);
        if (lrcText) {
          const plainLines = parseLRC(lrcText);
          parsedLyrics =
            parsedLyrics.length === 0 ? plainLines : mergeTranslations(parsedLyrics, plainLines);
        }
        if (parsedLyrics.length === 0 && inlineText) parsedLyrics = parseLRC(inlineText);
        if (parsedLyrics.length > 0) {
          lyricCache.set(`hw:${targetCode}`, parsedLyrics, JSON.stringify(parsedLyrics).length);
        }
      }
    }

    const rawDuration = Number(playData?.songInfo?.duration);
    const durationSeconds =
      Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : undefined;
    const playQ = Number(playData?.playQuality || playData?.qualityType || 1);
    const lowerUrl = fileUrl.toLowerCase();
    const isHires = playQ >= 4 || lowerUrl.includes('hires') || lowerUrl.includes('24bit');
    const isLossless = isHires || playQ === 3 || lowerUrl.includes('.flac');
    const isPreview = lowerUrl.includes('/preview/');

    return {
      status: 200,
      payload: {
        ok: true,
        contentCode: targetCode,
        streamUrl: `/api/huawei/stream?url=${encodeURIComponent(fileUrl)}`,
        rawStreamUrl: fileUrl,
        isPreview,
        quality: isHires ? 'hires' : isLossless ? 'lossless' : 'standard',
        formatLabel: isPreview
          ? '华为试听片段'
          : isHires
            ? '24-bit Hi-Res FLAC'
            : isLossless
              ? '无损 FLAC'
              : '320k MP3',
        resolvedSource: 'huawei',
        durationSeconds,
        lyrics: parsedLyrics,
      },
    };
  };

  return {
    name: 'huawei-dev-bridge',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const urlObj = new URL(req.url || '/', 'http://localhost');
        if (!urlObj.pathname.startsWith('/api/')) {
          return next();
        }

        try {
          if (req.method === 'OPTIONS') {
            res.statusCode = 200;
            res.setHeader('Access-Control-Allow-Origin', 'http://localhost:1420');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
            res.end();
            return;
          }

          // ==================================================================
          // A. Chunked Audio Stream Proxies with Safe Redirects & HTTP 206 Range
          // ==================================================================
          if (
            urlObj.pathname === '/api/huawei/stream' &&
            (req.method === 'GET' || req.method === 'HEAD')
          ) {
            const targetUrl = urlObj.searchParams.get('url') || '';
            if (!isSafeStreamProxyUrl(targetUrl)) {
              res.statusCode = 403;
              res.end('Forbidden stream host');
              return;
            }

            const controller = new AbortController();
            req.on('close', () => controller.abort());

            const upstreamHeaders: Record<string, string> = {
              'User-Agent': 'HuaweiMusicDesktop/1.1',
            };
            if (req.headers.range) {
              upstreamHeaders['Range'] = String(req.headers.range);
            }

            let currentUrl = targetUrl;
            let upstream: Response | null = null;
            for (let hop = 0; hop < 4; hop++) {
              if (!isSafeStreamProxyUrl(currentUrl)) {
                res.statusCode = 403;
                res.end('Forbidden redirect host');
                return;
              }
              const r = await fetch(currentUrl, {
                method: req.method,
                headers: upstreamHeaders,
                redirect: 'manual',
                signal: controller.signal,
              });
              if (r.status >= 300 && r.status < 400) {
                const loc = r.headers.get('location');
                if (!loc) break;
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
              }
              upstream = r;
              break;
            }
            if (!upstream) {
              res.statusCode = 502;
              res.end('Upstream redirect failed');
              return;
            }

            res.statusCode = upstream.status;
            res.setHeader('Access-Control-Allow-Origin', 'http://localhost:1420');
            res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

            const rawCt = upstream.headers.get('content-type') || 'application/octet-stream';
            const contentType =
              rawCt.includes('x-flac') || currentUrl.toLowerCase().includes('.flac')
                ? 'audio/flac'
                : rawCt;
            res.setHeader('Content-Type', contentType);

            const contentLength = upstream.headers.get('content-length');
            if (contentLength) res.setHeader('Content-Length', contentLength);
            const contentRange = upstream.headers.get('content-range');
            if (contentRange) res.setHeader('Content-Range', contentRange);

            if (req.method === 'HEAD' || !upstream.body) {
              res.end();
              return;
            }

            const nodeStream = Readable.fromWeb(upstream.body as any);
            const cleanupStream = () => {
              if (!nodeStream.destroyed) nodeStream.destroy();
            };
            req.on('close', cleanupStream);
            nodeStream.on('error', () => {
              if (!res.writableEnded) res.destroy();
            });
            res.on('error', cleanupStream);
            nodeStream.pipe(res);
            return;
          }

          if (
            urlObj.pathname === '/api/webdav/stream' &&
            (req.method === 'GET' || req.method === 'HEAD')
          ) {
            const davSess = loadWebdavSession();
            if (!davSess) {
              res.statusCode = 401;
              res.end('WebDAV not connected');
              return;
            }
            const targetUrl = urlObj.searchParams.get('url') || '';
            if (!isAllowedWebdavUrl(targetUrl, davSess.endpoint)) {
              res.statusCode = 403;
              res.end('WebDAV URL origin mismatch');
              return;
            }

            const controller = new AbortController();
            req.on('close', () => controller.abort());

            const headers: Record<string, string> = {
              'User-Agent': 'FutureMusicPlayer-WebDAV/1.1',
            };
            if (davSess.username) {
              const basic = Buffer.from(`${davSess.username}:${davSess.password}`).toString('base64');
              headers['Authorization'] = `Basic ${basic}`;
            }
            if (req.headers.range) {
              headers['Range'] = String(req.headers.range);
            }

            let currentUrl = targetUrl;
            let upstream: Response | null = null;
            for (let hop = 0; hop < 4; hop++) {
              if (!isAllowedWebdavUrl(currentUrl, davSess.endpoint)) {
                res.statusCode = 403;
                res.end('Forbidden WebDAV redirect');
                return;
              }
              const r = await fetch(currentUrl, {
                method: req.method,
                headers,
                redirect: 'manual',
                signal: controller.signal,
              });
              if (r.status >= 300 && r.status < 400) {
                const loc = r.headers.get('location');
                if (!loc) break;
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
              }
              upstream = r;
              break;
            }
            if (!upstream) {
              res.statusCode = 502;
              res.end('WebDAV upstream failed');
              return;
            }

            res.statusCode = upstream.status;
            res.setHeader('Access-Control-Allow-Origin', 'http://localhost:1420');
            res.setHeader('Accept-Ranges', 'bytes');

            const lower = currentUrl.toLowerCase();
            const rawCt = upstream.headers.get('content-type') || 'application/octet-stream';
            const ct = lower.includes('.flac')
              ? 'audio/flac'
              : lower.includes('.wav')
                ? 'audio/wav'
                : lower.includes('.mp3')
                  ? 'audio/mpeg'
                  : lower.includes('.m4a')
                    ? 'audio/mp4'
                    : rawCt;
            res.setHeader('Content-Type', ct);
            const cl = upstream.headers.get('content-length');
            if (cl) res.setHeader('Content-Length', cl);
            const cr = upstream.headers.get('content-range');
            if (cr) res.setHeader('Content-Range', cr);

            if (req.method === 'HEAD' || !upstream.body) {
              res.end();
              return;
            }

            const nodeStream = Readable.fromWeb(upstream.body as any);
            const cleanup = () => {
              if (!nodeStream.destroyed) nodeStream.destroy();
            };
            req.on('close', cleanup);
            nodeStream.on('error', () => {
              if (!res.writableEnded) res.destroy();
            });
            res.on('error', cleanup);
            nodeStream.pipe(res);
            return;
          }

          // ==================================================================
          // B. Local Audio File Streamer (64 KiB Chunks & RFC 7233 Range 206)
          // ==================================================================
          if (
            urlObj.pathname === '/api/local/stream' &&
            (req.method === 'GET' || req.method === 'HEAD')
          ) {
            const filePath = urlObj.searchParams.get('path') || '';
            const resolved = await isAllowedLocalPath(filePath);
            if (!resolved) {
              res.statusCode = 403;
              res.end('Forbidden local path');
              return;
            }
            const stat = await fs.promises.stat(resolved).catch(() => null);
            if (!stat || !stat.isFile()) {
              res.statusCode = 404;
              res.end('File Not Found');
              return;
            }
            const ext = path.extname(resolved).toLowerCase();
            const mimeMap: Record<string, string> = {
              '.flac': 'audio/flac',
              '.mp3': 'audio/mpeg',
              '.wav': 'audio/wav',
              '.m4a': 'audio/mp4',
              '.ogg': 'audio/ogg',
              '.opus': 'audio/ogg',
              '.aac': 'audio/aac',
            };
            res.setHeader('Access-Control-Allow-Origin', 'http://localhost:1420');
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Type', mimeMap[ext] || 'audio/flac');

            const range = req.headers.range;
            if (range) {
              const parsedRange = parseByteRange(range, stat.size);
              if (!parsedRange) {
                res.statusCode = 416;
                res.setHeader('Content-Range', `bytes */${stat.size}`);
                res.end();
                return;
              }
              const { start, end } = parsedRange;
              res.statusCode = 206;
              res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
              res.setHeader('Content-Length', String(end - start + 1));
              if (req.method === 'HEAD') {
                res.end();
                return;
              }
              const readStream = fs.createReadStream(resolved, {
                start,
                end,
                highWaterMark: 64 * 1024,
              });
              req.on('close', () => readStream.destroy());
              readStream.on('error', () => {
                if (!res.writableEnded) res.destroy();
              });
              res.on('error', () => readStream.destroy());
              readStream.pipe(res);
            } else {
              res.statusCode = 200;
              res.setHeader('Content-Length', String(stat.size));
              if (req.method === 'HEAD') {
                res.end();
                return;
              }
              const readStream = fs.createReadStream(resolved, { highWaterMark: 64 * 1024 });
              req.on('close', () => readStream.destroy());
              readStream.on('error', () => {
                if (!res.writableEnded) res.destroy();
              });
              res.on('error', () => readStream.destroy());
              readStream.pipe(res);
            }
            return;
          }

          // All JSON API endpoints below
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          // ==================================================================
          // C. Huawei Music VIP Endpoints
          // ==================================================================
          if (urlObj.pathname === '/api/huawei/status' && req.method === 'GET') {
            const sess = loadPersistedSession();
            if (sess && isHuaweiSessionExpired(sess)) {
              res.end(JSON.stringify({ loggedIn: false, expired: true }));
              return;
            }
            res.end(
              JSON.stringify({
                loggedIn: Boolean(sess),
                snsUserID: sess?.snsUserID || null,
                snsUserId: sess?.snsUserID || null,
                expireTime: sess?.expireTime || null,
                updatedAt: sess?.updatedAt || null,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/huawei/logout' && req.method === 'POST') {
            try {
              if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
            } catch {}
            jsonCache.deletePrefix('hw:');
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (urlObj.pathname === '/api/huawei/login-popup' && req.method === 'POST') {
            const now = Date.now();
            for (const [k, v] of pendingLogins.entries()) {
              if (now - v.createdAt > 10 * 60 * 1000) pendingLogins.delete(k);
            }

            const verifier = randomUrlSafe(48);
            const state = randomUrlSafe(32);
            pendingLogins.set(state, { verifier, createdAt: now });
            const challenge = sha256Base64Url(verifier);

            const params = new URLSearchParams({
              client_id: CLIENT_ID,
              redirect_uri: REDIRECT_URI,
              response_type: 'code',
              access_type: 'offline',
              scope: 'openid',
              state,
              code_challenge: challenge,
              code_challenge_method: 'S256',
              countryCode: 'cn',
              ui_locales: 'zh-cn',
            });

            const authorizeUrl = `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
            let callbackRaw = '';
            try {
              callbackRaw = await captureHuaweiOAuthViaCDP(authorizeUrl);
            } catch (err) {
              pendingLogins.delete(state);
              throw err;
            }
            const cbUrl = new URL(callbackRaw);
            const gotState = cbUrl.searchParams.get('state') || '';
            const gotCode = cbUrl.searchParams.get('code') || '';
            const entry = pendingLogins.get(gotState);
            pendingLogins.delete(gotState);

            if (!entry || gotState !== state || !gotCode) {
              throw new Error('OAuth 回调 state 不匹配或缺少授权码');
            }

            const session = await exchangeCodeForSession(gotCode, entry.verifier);
            res.end(
              JSON.stringify({
                ok: true,
                snsUserID: session.snsUserID,
                snsUserId: session.snsUserID,
                expireTime: session.expireTime,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/huawei/sync' && req.method === 'POST') {
            const sess = loadPersistedSession();
            if (!sess || isHuaweiSessionExpired(sess)) {
              res.statusCode = 401;
              res.end(JSON.stringify({ ok: false, error: '尚未登录华为账号或会话已过期' }));
              return;
            }

            const favTracks: Array<NonNullable<ReturnType<typeof normalizeProviderTrack>>> = [];
            const seenIds = new Set<string>();
            let start = 0;
            const limit = 50;

            while (start < 2000) {
              const favRes = await fetch(
                `${MUSIC_ENDPOINT}/music-userbehavior-service/v3/service/favorite/simple/all`,
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: buildMusicDigestHeader(sess.token),
                  },
                  body: JSON.stringify({
                    targetSnsUserID: sess.snsUserID,
                    start,
                    limit,
                    contentTypes: [1],
                  }),
                }
              );

              if (!favRes.ok) {
                res.statusCode = 401;
                res.end(
                  JSON.stringify({
                    ok: false,
                    error: `华为会话验证失败 (HTTP ${favRes.status})`,
                  })
                );
                return;
              }
              const favData = (await favRes.json()) as {
                result?: { resultCode?: string };
                favoriteInfos?: Array<Record<string, any>>;
              };
              if (favData.result?.resultCode !== '000000') {
                res.statusCode = 401;
                res.end(
                  JSON.stringify({
                    ok: false,
                    error: `华为账号会话已过期或授权失效 (${favData.result?.resultCode || 'unknown'})`,
                  })
                );
                return;
              }

              const items = favData.favoriteInfos || [];
              let addedInPage = 0;
              for (const item of items) {
                const norm = normalizeProviderTrack(item);
                if (!norm || seenIds.has(norm.sourceTrackId)) continue;
                seenIds.add(norm.sourceTrackId);
                addedInPage++;
                favTracks.push(norm);
              }
              if (items.length < limit || addedInPage === 0) break;
              start += items.length;
            }

            const playlists: Array<Record<string, unknown>> = [];
            const plRes = await fetch(
              `${MUSIC_ENDPOINT}/music-userbehavior-service/v3/service/favorite/simple/all`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: buildMusicDigestHeader(sess.token),
                },
                body: JSON.stringify({
                  targetSnsUserID: sess.snsUserID,
                  start: 0,
                  limit: 60,
                  contentTypes: [4, 5, 7],
                }),
              }
            );

            if (plRes.ok) {
              const plData = (await plRes.json()) as {
                favoriteInfos?: Array<Record<string, any>>;
              };
              const validPlItems = (plData.favoriteInfos || []).filter(
                (p) => String(p.contentID || '').trim() && String(p.contentName || '').trim()
              );

              const fetchOnePlaylist = async (p: Record<string, any>) => {
                const pid = String(p.contentID || '').trim();
                const pname = String(p.contentName || '').trim();
                const cType = Number(p.contentType);
                const plItems: Array<NonNullable<ReturnType<typeof normalizeProviderTrack>>> = [];
                try {
                  if (cType !== 4) {
                    const detailRes = await fetch(
                      `${MUSIC_ENDPOINT}/music-userbehavior-service/v1/service/playlist/detail/all?${new URLSearchParams(
                        { playListID: pid, start: '0', limit: '100' }
                      ).toString()}`,
                      {
                        method: 'GET',
                        headers: { Authorization: buildMusicDigestHeader(sess.token) },
                      }
                    );
                    if (detailRes.ok) {
                      const detailData = (await detailRes.json()) as any;
                      for (const item of detailData?.playListInfoEx?.playListSongInfoList || []) {
                        const norm = normalizeProviderTrack(item);
                        if (norm) plItems.push(norm);
                      }
                    }
                  } else {
                    const detailRes = await fetch(
                      `${MUSIC_ENDPOINT}/music-operation-service/v2/service/musiclist/detail/bymusiclistid`,
                      {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: buildMusicDigestHeader(''),
                        },
                        body: JSON.stringify({
                          musicListID: pid,
                          copyrightSwitch: '1',
                          start: 0,
                          limit: '100',
                        }),
                      }
                    );
                    if (detailRes.ok) {
                      const detailData = (await detailRes.json()) as any;
                      for (const item of detailData?.musicListInfoEx?.songSimpleInfos || []) {
                        const norm = normalizeProviderTrack(item);
                        if (norm) plItems.push(norm);
                      }
                    }
                  }
                } catch {}
                return { p, pid, pname, plItems };
              };

              const BATCH = 5;
              for (let i = 0; i < validPlItems.length; i += BATCH) {
                const batchRes = await Promise.all(
                  validPlItems.slice(i, i + BATCH).map(fetchOnePlaylist)
                );
                for (const { p, pid, pname, plItems } of batchRes) {
                  const plTrackIds: string[] = [];
                  for (const norm of plItems) {
                    plTrackIds.push(norm.id);
                    if (!seenIds.has(norm.sourceTrackId)) {
                      seenIds.add(norm.sourceTrackId);
                      favTracks.push(norm);
                    }
                  }
                  let coverUrl = '';
                  for (const c of [
                    p.picture?.bigImgURL,
                    p.picture?.middleImgURL,
                    p.picture?.smallImgURL,
                  ]) {
                    if (typeof c === 'string' && isSafeHuaweiResourceUrl(c)) {
                      coverUrl = c;
                      break;
                    }
                  }
                  playlists.push({
                    id: `pl_hw_${pid}`,
                    sourcePlaylistId: pid,
                    kind: 'imported',
                    source: 'huawei',
                    name: pname,
                    description: String(p.listDesc || '来自华为音乐账号云端歌单'),
                    coverUrl: coverUrl || favTracks[0]?.coverUrl || '',
                    trackCount: Number(p.totalCount) || plTrackIds.length,
                    trackIds: plTrackIds,
                  });
                }
              }
            }

            res.end(
              JSON.stringify({
                ok: true,
                snsUserID: sess.snsUserID,
                snsUserId: sess.snsUserID,
                tracks: favTracks,
                playlists,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/huawei/resolve' && req.method === 'POST') {
            const sess = loadPersistedSession();
            if (!sess || isHuaweiSessionExpired(sess)) {
              res.statusCode = 401;
              res.end(JSON.stringify({ ok: false, error: '尚未登录华为账号' }));
              return;
            }
            const body = await readJsonBody(req);
            const { status, payload } = await resolveHuaweiInternal(sess, body);
            res.statusCode = status;
            res.end(JSON.stringify(payload));
            return;
          }

          if (urlObj.pathname === '/api/huawei/search' && req.method === 'POST') {
            const { query } = await readJsonBody(req);
            const q = String(query || '').trim();
            if (!q) {
              res.end(JSON.stringify({ ok: true, tracks: [] }));
              return;
            }
            const cacheKey = `hw:search:${q}`;
            const cached = jsonCache.get(cacheKey);
            if (cached) {
              res.end(cached);
              return;
            }

            const searchRes = await fetch(
              `${MUSIC_ENDPOINT}/music-search-service/v10/service/fuzzysearch`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: buildMusicDigestHeader(''),
                },
                body: JSON.stringify({
                  contentType: '1',
                  correct: '1',
                  queryWord: q,
                  start: '0',
                  limit: '30',
                }),
              }
            );

            const searchData = (await searchRes.json()) as {
              songSimpleInfos?: Array<Record<string, any>>;
            };
            const tracks = (searchData.songSimpleInfos || [])
              .map((item) => normalizeProviderTrack(item))
              .filter(Boolean);
            const out = JSON.stringify({ ok: true, tracks });
            jsonCache.set(cacheKey, out, out.length);
            res.end(out);
            return;
          }

          if (urlObj.pathname === '/api/huawei/recommendations' && req.method === 'POST') {
            const body = await readJsonBody(req).catch(() => ({}));
            const q = String(body?.query || '').trim() || '华语精选';
            const cacheKey = `hw:rec:${q}`;
            const cached = jsonCache.get(cacheKey);
            if (cached) {
              res.end(cached);
              return;
            }

            const rRes = await fetch(
              `${MUSIC_ENDPOINT}/music-search-service/v10/service/fuzzysearch`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: buildMusicDigestHeader(''),
                },
                body: JSON.stringify({
                  contentType: '4',
                  correct: '1',
                  queryWord: q,
                  start: '0',
                  limit: '10',
                }),
              }
            );
            const rData = (await rRes.json().catch(() => ({}))) as any;
            const playlists = [];
            for (const p of rData?.musicListSimpleInfos || []) {
              const pid = String(p.contentID || p.musicListID || '').trim();
              const title = String(p.contentName || p.musicListName || '').trim();
              if (!pid || !title) continue;
              let coverUrl = '';
              for (const k of ['middleImgURL', 'bigImgURL', 'smallImgURL']) {
                const u = p?.picture?.[k];
                if (typeof u === 'string' && isSafeHuaweiResourceUrl(u)) {
                  coverUrl = u;
                  break;
                }
              }
              playlists.push({
                id: `pl_hw_${pid}`,
                sourcePlaylistId: pid,
                title,
                description: String(p.description || p.listDesc || '华为音乐官方精选无损歌单')
                  .replace(/<br>/g, ' ')
                  .trim(),
                coverUrl,
                trackCount: Number(p.totalCount || p.playNum) || 30,
                playCount: formatListenCount(Number(p.times) || 1_280_000),
              });
            }
            const out = JSON.stringify({ ok: true, playlists });
            if (playlists.length > 0) jsonCache.set(cacheKey, out, out.length);
            res.end(out);
            return;
          }

          if (urlObj.pathname === '/api/huawei/playlist/detail' && req.method === 'POST') {
            const { playlistId } = await readJsonBody(req);
            const rawId = String(playlistId || '')
              .trim()
              .replace(/^pl_hw_/, '')
              .replace(/^pl_/, '');
            if (!rawId) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'missing playlistId' }));
              return;
            }
            const cacheKey = `hw:pl:${rawId}`;
            const cached = jsonCache.get(cacheKey);
            if (cached) {
              res.end(cached);
              return;
            }

            const dRes = await fetch(
              `${MUSIC_ENDPOINT}/music-operation-service/v2/service/musiclist/detail/bymusiclistid`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: buildMusicDigestHeader(''),
                },
                body: JSON.stringify({
                  musicListID: rawId,
                  copyrightSwitch: '1',
                  start: 0,
                  limit: '100',
                }),
              }
            );
            const detail = (await dRes.json().catch(() => ({}))) as any;
            const info = detail?.musicListInfoEx || {};
            const tracks = [];
            const seen = new Set<string>();
            for (const item of info?.songSimpleInfos || []) {
              const norm = normalizeProviderTrack(item);
              if (norm && !seen.has(norm.sourceTrackId)) {
                seen.add(norm.sourceTrackId);
                tracks.push(norm);
              }
            }
            let coverUrl = '';
            for (const k of ['middleImgURL', 'bigImgURL', 'smallImgURL']) {
              const u = info?.picture?.[k];
              if (typeof u === 'string' && isSafeHuaweiResourceUrl(u)) {
                coverUrl = u;
                break;
              }
            }
            const out = JSON.stringify({
              ok: true,
              playlistId: `pl_hw_${rawId}`,
              sourcePlaylistId: rawId,
              name: String(info.musicListName || info.contentName || '').trim(),
              description: String(info.listDesc || info.description || '')
                .replace(/<br>/g, ' ')
                .trim(),
              coverUrl,
              tracks,
            });
            if (tracks.length > 0) jsonCache.set(cacheKey, out, out.length);
            res.end(out);
            return;
          }

          if (urlObj.pathname === '/api/huawei/favorite' && req.method === 'POST') {
            const { contentCode, favorite } = await readJsonBody(req);
            const sess = loadPersistedSession();
            if (!sess) {
              res.end(JSON.stringify({ ok: true, localOnly: true }));
              return;
            }
            const stripped = String(contentCode || '')
              .replace(/^hw_track_/, '')
              .replace(/^hw_/, '');
            if (/^(ncm_|local_|webdav_)/.test(stripped)) {
              res.end(JSON.stringify({ ok: true, localOnly: true }));
              return;
            }
            const action = favorite ? 'create' : 'delete';
            const writeRes = await fetch(
              `${MUSIC_ENDPOINT}/music-userbehavior-service/v1/service/favorite/${action}`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: buildMusicDigestHeader(sess.token),
                },
                body: JSON.stringify({ contentType: '1', contentID: stripped }),
              }
            );
            const writeData = (await writeRes.json().catch(() => ({}))) as any;
            res.end(
              JSON.stringify({
                ok: true,
                cloudSynced: writeData?.result?.resultCode === '000000',
                resultCode: writeData?.result?.resultCode,
              })
            );
            return;
          }

          // ==================================================================
          // D. Policy-Compliant NetEase Guest (Zero-Login) Mode & Official QR
          // ==================================================================
          if (urlObj.pathname === '/api/netease/status' && req.method === 'GET') {
            const sess = loadNeteaseSession();
            if (sess) {
              res.end(
                JSON.stringify({
                  loggedIn: true,
                  guestMode: !sess.cookie,
                  uid: sess.uid,
                  nickname: sess.nickname,
                  avatarUrl: sess.avatar_url,
                  hasCookie: Boolean(sess.cookie),
                })
              );
            } else {
              res.end(JSON.stringify({ loggedIn: false, guestMode: true }));
            }
            return;
          }

          if (urlObj.pathname === '/api/netease/logout' && req.method === 'POST') {
            try {
              if (fs.existsSync(NETEASE_SESSION_FILE)) fs.unlinkSync(NETEASE_SESSION_FILE);
            } catch {}
            jsonCache.deletePrefix('ncm:');
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          const neteaseHeaders = (cookie?: string): Record<string, string> => {
            const h: Record<string, string> = {
              'User-Agent':
                'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              Referer: 'https://music.163.com/',
            };
            if (cookie) h['Cookie'] = cookie;
            return h;
          };

          if (urlObj.pathname === '/api/netease/search' && req.method === 'POST') {
            const { query } = await readJsonBody(req);
            const q = String(query || '').trim();
            if (!q) {
              res.end(JSON.stringify({ ok: true, tracks: [] }));
              return;
            }
            const cacheKey = `ncm:search:${q}`;
            const cached = jsonCache.get(cacheKey);
            if (cached) {
              res.end(cached);
              return;
            }

            const sess = loadNeteaseSession();
            const sRes = await fetch(
              `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&offset=0&limit=30`,
              { headers: neteaseHeaders(sess?.cookie) }
            );
            const sData = (await sRes.json().catch(() => ({}))) as any;
            const tracks = (sData?.result?.songs || [])
              .map((s: any) => normalizeNeteaseTrack(s))
              .filter(Boolean);
            const out = JSON.stringify({ ok: true, tracks });
            jsonCache.set(cacheKey, out, out.length);
            res.end(out);
            return;
          }

          if (urlObj.pathname === '/api/netease/recommendations' && req.method === 'POST') {
            const cacheKey = 'ncm:rec:default';
            const cached = jsonCache.get(cacheKey);
            if (cached) {
              res.end(cached);
              return;
            }
            const sess = loadNeteaseSession();
            const rRes = await fetch(
              'https://music.163.com/api/personalized/playlist?limit=10',
              { headers: neteaseHeaders(sess?.cookie) }
            );
            const rData = (await rRes.json().catch(() => ({}))) as any;
            const playlists = [];
            for (const p of rData?.result || []) {
              const pid = String(p?.id ?? '').trim();
              const title = String(p?.name ?? '').trim();
              if (!pid || !title) continue;
              playlists.push({
                id: `pl_ncm_${pid}`,
                sourcePlaylistId: pid,
                source: 'netease',
                title,
                description: String(p.copywriter || '网易云音乐官方推荐歌单').trim(),
                coverUrl: sanitizeNeteaseCover(p.picUrl || p.coverImgUrl || ''),
                trackCount: Number(p.trackCount) || 30,
                playCount: formatListenCount(Number(p.playCount) || 500_000),
              });
            }
            const out = JSON.stringify({ ok: true, playlists });
            if (playlists.length > 0) jsonCache.set(cacheKey, out, out.length);
            res.end(out);
            return;
          }

          const fetchNeteasePlaylistDetailInternal = async (rawPlaylistId: string) => {
            const rawId = rawPlaylistId.trim().replace(/^pl_ncm_/, '').replace(/^pl_/, '');
            if (!rawId) throw new Error('missing playlistId');
            const sess = loadNeteaseSession();
            const form = new URLSearchParams({ id: rawId, n: '100', s: '0' });
            const dRes = await fetch('https://music.163.com/api/v6/playlist/detail', {
              method: 'POST',
              headers: {
                ...neteaseHeaders(sess?.cookie),
                'Content-Type': 'application/x-www-form-urlencoded',
              },
              body: form.toString(),
            });
            const detail = (await dRes.json().catch(() => ({}))) as any;
            const pl = detail?.playlist || {};
            const tracks: Array<NonNullable<ReturnType<typeof normalizeNeteaseTrack>>> = [];
            const seen = new Set<string>();
            for (const item of pl?.tracks || []) {
              const norm = normalizeNeteaseTrack(item);
              if (norm && !seen.has(norm.sourceTrackId)) {
                seen.add(norm.sourceTrackId);
                tracks.push(norm);
              }
            }
            const missingIds = (pl?.trackIds || [])
              .slice(0, 120)
              .map((t: any) => String(t?.id ?? ''))
              .filter((id: string) => id && !seen.has(id));
            if (missingIds.length > 0) {
              const cPayload = JSON.stringify(
                missingIds.map((id: string) => ({ id: Number(id) || 0 }))
              );
              const sRes = await fetch('https://music.163.com/api/v3/song/detail', {
                method: 'POST',
                headers: {
                  ...neteaseHeaders(sess?.cookie),
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({ c: cPayload }).toString(),
              });
              const sDetail = (await sRes.json().catch(() => ({}))) as any;
              for (const s of sDetail?.songs || []) {
                const norm = normalizeNeteaseTrack(s);
                if (norm && !seen.has(norm.sourceTrackId)) {
                  seen.add(norm.sourceTrackId);
                  tracks.push(norm);
                }
              }
            }
            return {
              ok: true,
              playlistId: `pl_ncm_${rawId}`,
              sourcePlaylistId: rawId,
              source: 'netease',
              name: String(pl?.name || '网易云歌单').trim(),
              description: String(pl?.description || '来自网易云音乐歌单')
                .replace(/\n/g, ' ')
                .trim(),
              coverUrl: sanitizeNeteaseCover(pl?.coverImgUrl || pl?.picUrl || ''),
              tracks,
            };
          };

          if (urlObj.pathname === '/api/netease/playlist/detail' && req.method === 'POST') {
            const { playlistId } = await readJsonBody(req);
            const result = await fetchNeteasePlaylistDetailInternal(String(playlistId || ''));
            res.end(JSON.stringify(result));
            return;
          }

          if (urlObj.pathname === '/api/netease/sync' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const existing = loadNeteaseSession();
            const rawInput = String(body.playlistId || body.uid || existing?.uid || '').trim();
            const cookie = String(body.cookie || existing?.cookie || '').trim();
            if (!rawInput) {
              res.statusCode = 400;
              res.end(
                JSON.stringify({
                  ok: false,
                  error: '请输入网易云数字 UID、昵称或公开歌单链接（无需登录即可同步）',
                })
              );
              return;
            }

            // Direct public playlist ID/URL sync in Guest Mode
            const directPlMatch =
              body.playlistId ||
              rawInput.startsWith('playlist:') ||
              rawInput.startsWith('pl_ncm_') ||
              rawInput.includes('playlist');
            if (directPlMatch) {
              const idMatch = rawInput.match(/id=(\d+)/)?.[1] || rawInput.replace(/\D+/g, '');
              if (!idMatch) {
                res.statusCode = 400;
                res.end(JSON.stringify({ ok: false, error: '无效的网易云公开歌单 ID' }));
                return;
              }
              const det = await fetchNeteasePlaylistDetailInternal(idMatch);
              const trackIds = det.tracks.map((t) => t.id);
              res.end(
                JSON.stringify({
                  ok: true,
                  guestMode: !cookie,
                  uid: existing?.uid || `guest_pl_${idMatch}`,
                  nickname: existing?.nickname || `访客歌单 · ${det.name}`,
                  avatarUrl: det.coverUrl,
                  tracks: [],
                  playlists: [
                    {
                      id: `pl_ncm_${idMatch}`,
                      sourcePlaylistId: idMatch,
                      source: 'netease',
                      name: det.name,
                      description: det.description,
                      coverUrl: det.coverUrl,
                      trackCount: trackIds.length,
                      trackIds,
                      tracks: det.tracks,
                    },
                  ],
                })
              );
              return;
            }

            let uid = /^\d+$/.test(rawInput)
              ? rawInput
              : rawInput.match(/id=(\d+)/)?.[1] || '';
            if (!uid) {
              const uRes = await fetch(
                `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(rawInput)}&type=1002&offset=0&limit=5`,
                { headers: neteaseHeaders() }
              );
              const uData = (await uRes.json().catch(() => ({}))) as any;
              const users = uData?.result?.userprofiles || [];
              const hit =
                users.find(
                  (u: any) =>
                    String(u?.nickname || '')
                      .trim()
                      .toLowerCase() === rawInput.toLowerCase()
                ) || users[0];
              uid = String(hit?.userId ?? '').trim();
            }
            if (!uid) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: `未找到用户「${rawInput}」` }));
              return;
            }

            const pRes = await fetch(
              `https://music.163.com/api/user/playlist?uid=${encodeURIComponent(uid)}&limit=20&offset=0`,
              { headers: neteaseHeaders(cookie) }
            );
            const pData = (await pRes.json().catch(() => ({}))) as any;
            const plArr = Array.isArray(pData?.playlist) ? pData.playlist : [];
            if (plArr.length === 0) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: '该 UID 下暂无公开歌单' }));
              return;
            }

            const creator = plArr[0]?.creator || {};
            const nickname = String(creator.nickname || `UID ${uid}`).trim();
            const avatarUrl = sanitizeNeteaseCover(creator.avatarUrl || '');
            saveNeteaseSession({ uid, nickname, avatar_url: avatarUrl, cookie });

            const slice = plArr.slice(0, 10);
            const details = await Promise.all(
              slice.map((p: any, idx: number) =>
                idx < 4
                  ? fetchNeteasePlaylistDetailInternal(String(p.id)).catch(() => null)
                  : Promise.resolve(null)
              )
            );

            const favTracks: any[] = [];
            const playlists: any[] = [];
            slice.forEach((p: any, idx: number) => {
              const pid = String(p.id || '');
              const det = details[idx];
              const plTracks = det?.tracks || [];
              const trackIds = plTracks.map((t) => t.id);
              if (idx === 0) favTracks.push(...plTracks);
              playlists.push({
                id: `pl_ncm_${pid}`,
                sourcePlaylistId: pid,
                source: 'netease',
                name: String(p.name || '网易云歌单').trim(),
                description: String(p.description || '来自网易云音乐公开歌单')
                  .replace(/\n/g, ' ')
                  .trim(),
                coverUrl: sanitizeNeteaseCover(p.coverImgUrl || p.picUrl || ''),
                trackCount: Math.max(Number(p.trackCount) || 0, trackIds.length),
                trackIds,
                tracks: plTracks,
              });
            });

            res.end(
              JSON.stringify({
                ok: true,
                guestMode: !cookie,
                uid,
                nickname,
                avatarUrl,
                tracks: favTracks,
                playlists,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/netease/resolve' && req.method === 'POST') {
            const body = await readJsonBody(req);
            let songId = String(body.contentCode || body.sourceTrackId || '')
              .trim()
              .replace(/^ncm_/, '');
            const title = String(body.title || '').trim();
            const artist = String(body.artist || '').trim();

            if (!songId || !/^\d+$/.test(songId)) {
              const q = `${title} ${artist}`.trim();
              if (q) {
                const sRes = await fetch(
                  `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&offset=0&limit=5`,
                  { headers: neteaseHeaders() }
                );
                const sData = (await sRes.json().catch(() => ({}))) as any;
                const first = sData?.result?.songs?.[0];
                if (first?.id) songId = String(first.id);
              }
            }

            const sess = loadNeteaseSession();
            const [ncmLyrics, streamInfo] = await Promise.all([
              fetchNeteaseLyrics(songId),
              (async () => {
                if (!songId) return { url: '', isTrial: false, fee: 0 };
                try {
                  const u = `https://music.163.com/api/song/enhance/player/url?ids=%5B${encodeURIComponent(songId)}%5D&br=320000`;
                  const r = await fetch(u, { headers: neteaseHeaders(sess?.cookie) });
                  const d = (await r.json()) as any;
                  const first = d?.data?.[0];
                  const rawUrl = String(first?.url || '').trim();
                  const fee = Number(first?.fee ?? 0) || 0;
                  const isTrial = Boolean(first?.freeTrialInfo);
                  return {
                    url: isSafeStreamProxyUrl(rawUrl) ? rawUrl : '',
                    isTrial,
                    fee,
                  };
                } catch {
                  return { url: '', isTrial: false, fee: 0 };
                }
              })(),
            ]);

            // 1. Free public track (or user's own official VIP session): stream directly
            if (streamInfo.url && !streamInfo.isTrial) {
              const isFlac = streamInfo.url.toLowerCase().includes('.flac');
              res.end(
                JSON.stringify({
                  ok: true,
                  contentCode: songId,
                  streamUrl: `/api/huawei/stream?url=${encodeURIComponent(streamInfo.url)}`,
                  rawStreamUrl: streamInfo.url,
                  quality: isFlac ? 'lossless' : 'standard',
                  formatLabel: isFlac ? '网易云无损 FLAC' : '网易云 320k MP3',
                  fee: streamInfo.fee,
                  isVip: streamInfo.fee === 1 || streamInfo.fee === 4,
                  isTrial: false,
                  isPreview: false,
                  resolvedSource: 'netease',
                  resolvedBy: 'netease',
                  lyrics: ncmLyrics,
                })
              );
              return;
            }

            // 2. Policy-compliant authorized fallback: Local -> WebDAV -> Huawei Music VIP
            if (title) {
              const matchedAuth = authorizedTracksIndex.get(foldTitleKey(title));
              if (matchedAuth) {
                const fallbackLyrics =
                  ncmLyrics.length > 0
                    ? ncmLyrics
                    : matchedAuth.source === 'local'
                      ? await loadLocalSidecarLyrics(matchedAuth.sourceTrackId)
                      : [];
                res.end(
                  JSON.stringify({
                    ok: true,
                    contentCode: matchedAuth.sourceTrackId,
                    streamUrl: matchedAuth.streamUrl,
                    quality: matchedAuth.quality,
                    formatLabel:
                      matchedAuth.source === 'local'
                        ? '本地无损 · 音源回退'
                        : 'WebDAV 无损 · 音源回退',
                    fee: streamInfo.fee,
                    isVip: true,
                    isTrial: false,
                    isPreview: false,
                    fallbackFrom: 'netease',
                    resolvedSource: matchedAuth.source,
                    resolvedBy:
                      matchedAuth.source === 'local' ? 'local_fallback' : 'webdav_fallback',
                    lyrics: fallbackLyrics,
                  })
                );
                return;
              }

              const hwSess = loadPersistedSession();
              if (hwSess && !isHuaweiSessionExpired(hwSess)) {
                const ncmHasWordLyrics = ncmLyrics.some((l) => (l.words?.length || 0) > 0);
                const hwRes = await resolveHuaweiInternal(hwSess, {
                  contentCode: '',
                  title,
                  artist,
                  quality: body.quality || 'lossless',
                  skipLyrics: ncmHasWordLyrics,
                });
                if (hwRes.status === 200 && (!hwRes.payload.isPreview || !streamInfo.url)) {
                  const payload = {
                    ...hwRes.payload,
                    fee: streamInfo.fee,
                    isVip: true,
                    isTrial: Boolean(hwRes.payload.isPreview),
                    fallbackFrom: 'netease',
                    resolvedSource: 'huawei',
                    resolvedBy: 'huawei_unblock',
                    formatLabel: hwRes.payload.isPreview
                      ? '华为试听片段'
                      : hwRes.payload.quality === 'hires'
                        ? '华为 24-bit 无损回退 · FLAC'
                        : '华为无损点亮 · FLAC',
                    lyrics:
                      ncmLyrics.length > 0 &&
                      (ncmHasWordLyrics || !(hwRes.payload.lyrics?.length > 0))
                        ? ncmLyrics
                        : hwRes.payload.lyrics,
                  };
                  res.end(JSON.stringify(payload));
                  return;
                }
              }
            }

            if (streamInfo.url) {
              res.end(
                JSON.stringify({
                  ok: true,
                  contentCode: songId,
                  streamUrl: `/api/huawei/stream?url=${encodeURIComponent(streamInfo.url)}`,
                  rawStreamUrl: streamInfo.url,
                  quality: 'standard',
                  formatLabel: '网易云试听片段',
                  fee: streamInfo.fee,
                  isVip: true,
                  isTrial: true,
                  isPreview: true,
                  resolvedSource: 'netease',
                  resolvedBy: 'netease',
                  lyrics: ncmLyrics,
                })
              );
              return;
            }

            res.statusCode = 404;
            res.end(
              JSON.stringify({
                ok: false,
                isVip: true,
                error:
                  '该网易云曲目为 VIP 专享，连接已授权的华为音乐 VIP、WebDAV 或本地无损曲库后可自动回退播放全曲',
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/netease/qr/create' && req.method === 'POST') {
            const kRes = await fetch(
              'https://music.163.com/api/login/qrcode/unikey?type=1',
              { headers: neteaseHeaders() }
            );
            const kData = (await kRes.json().catch(() => ({}))) as any;
            const unikey = String(kData?.unikey || '').trim();
            if (!unikey) {
              res.statusCode = 500;
              res.end(JSON.stringify({ ok: false, error: '无法从网易云获取扫码 unikey' }));
              return;
            }
            const qrUrl = `https://music.163.com/login?codekey=${encodeURIComponent(unikey)}`;
            res.end(JSON.stringify({ ok: true, unikey, qrUrl, qrSvg: '' }));
            return;
          }

          if (urlObj.pathname === '/api/netease/qr/poll' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const key = String(body.unikey || body.key || '').trim();
            if (!key) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'missing unikey' }));
              return;
            }
            const pRes = await fetch(
              `https://music.163.com/api/login/qrcode/client/login?type=1&key=${encodeURIComponent(key)}`,
              { headers: neteaseHeaders() }
            );
            const setCookies: string[] =
              typeof (pRes.headers as any).getSetCookie === 'function'
                ? (pRes.headers as any).getSetCookie()
                : [];
            const cookiePairs = new Map<string, string>();
            for (const c of setCookies) {
              const pair = c.split(';')[0]?.trim();
              const eq = pair?.indexOf('=') ?? -1;
              if (eq > 0) {
                const cname = pair.slice(0, eq).trim();
                const cval = pair.slice(eq + 1).trim();
                if (cval && !/max-age=0/i.test(c)) cookiePairs.set(cname, cval);
              }
            }
            const cookieHeader = [...cookiePairs.entries()]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
            const data = (await pRes.json().catch(() => ({}))) as any;
            const code = Number(data?.code || 0);
            if (code === 803 && cookieHeader) {
              const accRes = await fetch('https://music.163.com/api/nuser/account/get', {
                headers: neteaseHeaders(cookieHeader),
              });
              const acc = (await accRes.json().catch(() => ({}))) as any;
              const uid = String(acc?.profile?.userId || '').trim();
              const nickname = String(
                acc?.profile?.nickname || data?.nickname || body.nickname || uid
              ).trim();
              const avatarUrl = sanitizeNeteaseCover(
                acc?.profile?.avatarUrl || data?.avatarUrl || ''
              );
              if (uid) {
                saveNeteaseSession({ uid, nickname, avatar_url: avatarUrl, cookie: cookieHeader });
                res.end(
                  JSON.stringify({
                    ok: true,
                    code: 803,
                    uid,
                    nickname,
                    avatarUrl,
                    hasCookie: true,
                  })
                );
                return;
              }
            }
            res.end(
              JSON.stringify({
                ok: true,
                code,
                message: String(data?.message || ''),
                nickname: String(data?.nickname || ''),
                avatarUrl: sanitizeNeteaseCover(data?.avatarUrl || ''),
              })
            );
            return;
          }

          // ==================================================================
          // E. WebDAV PROPFIND Discovery & Resolve Endpoints
          // ==================================================================
          if (urlObj.pathname === '/api/webdav/status' && req.method === 'GET') {
            const sess = loadWebdavSession();
            if (sess) {
              res.end(
                JSON.stringify({
                  loggedIn: true,
                  endpoint: sess.endpoint,
                  username: sess.username,
                  trackCount: sess.track_count || 0,
                })
              );
            } else {
              res.end(JSON.stringify({ loggedIn: false }));
            }
            return;
          }

          if (urlObj.pathname === '/api/webdav/logout' && req.method === 'POST') {
            try {
              if (fs.existsSync(WEBDAV_SESSION_FILE)) fs.unlinkSync(WEBDAV_SESSION_FILE);
            } catch {}
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (urlObj.pathname === '/api/webdav/sync' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const saved = loadWebdavSession();
            let endpoint = String(body.endpoint || saved?.endpoint || '').trim();
            if (!endpoint) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: '请填写 WebDAV 服务器地址' }));
              return;
            }
            if (!/^https?:\/\//i.test(endpoint)) endpoint = `http://${endpoint}`;
            if (!endpoint.endsWith('/')) endpoint += '/';
            const username = String(body.username ?? saved?.username ?? '').trim();
            const password = String(body.password || saved?.password || '');

            const propfindOne = async (dirUrl: string) => {
              const parsedBase = new URL(dirUrl);
              const headers: Record<string, string> = {
                Depth: '1',
                'Content-Type': 'application/xml; charset=utf-8',
                'User-Agent': 'FutureMusicPlayer-WebDAV/1.1',
              };
              if (username) {
                headers['Authorization'] =
                  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
              }
              let r = await fetch(dirUrl, {
                method: 'PROPFIND',
                headers,
                body: PROPFIND_MINIMAL_BODY,
                signal: AbortSignal.timeout(12_000),
              });
              if (r.status === 400 || r.status === 415) {
                delete headers['Content-Type'];
                r = await fetch(dirUrl, {
                  method: 'PROPFIND',
                  headers,
                  signal: AbortSignal.timeout(12_000),
                });
              }
              if (r.status === 401 || r.status === 403) {
                throw new Error('WebDAV 认证失败 (401/403)，请检查用户名与密码');
              }
              if (r.status >= 400) {
                throw new Error(`WebDAV PROPFIND 返回 HTTP ${r.status}`);
              }
              const xml = await r.text();
              return parsePropfindXml(xml.slice(0, 4 * 1024 * 1024), parsedBase);
            };

            const visited = new Set<string>([endpoint]);
            const queue: Array<{ url: string; depth: number }> = [{ url: endpoint, depth: 0 }];
            const audioFiles: Array<{
              fullUrl: string;
              decodedPath: string;
              sizeBytes: number;
            }> = [];

            while (queue.length > 0 && audioFiles.length < 1500 && visited.size < 80) {
              const batch = queue.splice(0, 5);
              const results = await Promise.allSettled(
                batch.map(async (b) => ({ depth: b.depth, items: await propfindOne(b.url) }))
              );
              for (let i = 0; i < results.length; i++) {
                const r = results[i];
                if (r.status === 'rejected') {
                  if (batch[i].depth === 0 && audioFiles.length === 0) throw r.reason;
                  continue;
                }
                for (const item of r.value.items) {
                  if (item.isDir) {
                    if (r.value.depth < 4 && !visited.has(item.fullUrl)) {
                      visited.add(item.fullUrl);
                      queue.push({ url: item.fullUrl, depth: r.value.depth + 1 });
                    }
                  } else {
                    const ext = path.extname(item.decodedPath).toLowerCase();
                    if (LOCAL_AUDIO_EXTS.has(ext) || ext === '.dsf') {
                      audioFiles.push(item);
                    }
                  }
                }
              }
            }

            const tracks = audioFiles.map((file) => {
              const ext = path.extname(file.decodedPath).toLowerCase().slice(1);
              const stem = path.basename(file.decodedPath, path.extname(file.decodedPath)).trim();
              const parentDir = path.basename(path.dirname(file.decodedPath));
              const album =
                parentDir && !['dav', 'music', 'Music', '/'].includes(parentDir)
                  ? parentDir
                  : 'WebDAV 云盘专辑';
              let artist = 'WebDAV 典藏';
              let title = stem;
              if (stem.includes(' - ')) {
                const idx = stem.indexOf(' - ');
                artist = stem.slice(0, idx).trim();
                title = stem.slice(idx + 3).trim();
              }
              const isLossless = ['flac', 'wav', 'ape', 'dsf', 'aiff', 'aif', 'wv'].includes(ext);
              const quality: 'lossless' | 'hires' | 'standard' =
                ext === 'dsf' || file.sizeBytes > 45_000_000
                  ? 'hires'
                  : isLossless
                    ? 'lossless'
                    : 'standard';
              const streamUrl = `/api/webdav/stream?url=${encodeURIComponent(file.fullUrl)}`;
              const hash = crypto
                .createHash('sha256')
                .update(`webdav\0${file.fullUrl}`)
                .digest('hex')
                .slice(0, 24);
              indexAuthorizedTrack({
                source: 'webdav',
                sourceTrackId: file.fullUrl,
                title,
                artists: [artist],
                quality,
                streamUrl,
              });
              return {
                id: `webdav_trk_${hash}`,
                source: 'webdav',
                sourceTrackId: file.fullUrl,
                title,
                artists: [artist],
                album,
                durationSeconds:
                  file.sizeBytes > 0
                    ? Math.min(900, Math.max(60, Math.round(file.sizeBytes / (isLossless ? 115_000 : 40_000))))
                    : 235,
                coverUrl: '',
                isFavorite: false,
                quality,
                formatLabel: `WebDAV ${ext.toUpperCase()}`,
                streamUrl,
              };
            });

            saveWebdavSession({ endpoint, username, password, track_count: tracks.length });
            const playlist = {
              id: 'pl_webdav_root',
              kind: 'imported',
              source: 'webdav',
              sourcePlaylistId: endpoint,
              name: 'WebDAV · 云盘无损曲库',
              description: `来自 ${endpoint} 的 WebDAV 远程无损曲库`,
              coverUrl: '',
              trackCount: tracks.length,
              trackIds: tracks.map((t) => t.id),
            };

            res.end(
              JSON.stringify({
                ok: true,
                endpoint,
                username,
                tracks,
                playlists: [playlist],
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/webdav/resolve' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const rawUrl = String(body.contentCode || body.url || '').trim();
            const sess = loadWebdavSession();
            if (!sess || !rawUrl || !isAllowedWebdavUrl(rawUrl, sess.endpoint)) {
              res.statusCode = 404;
              res.end(JSON.stringify({ ok: false, error: 'WebDAV 曲目未挂载或 URL 不匹配' }));
              return;
            }
            const isLossless = /\.(flac|wav|ape|dsf|aiff|wv)(\?|$)/i.test(rawUrl);
            res.end(
              JSON.stringify({
                ok: true,
                contentCode: rawUrl,
                streamUrl: `/api/webdav/stream?url=${encodeURIComponent(rawUrl)}`,
                quality: isLossless ? 'lossless' : 'standard',
                formatLabel: isLossless ? 'WebDAV 无损直出' : 'WebDAV 原盘流',
                isPreview: false,
                resolvedSource: 'webdav',
                lyrics: [],
              })
            );
            return;
          }

          // ==================================================================
          // F. Local Music Folder Scanner (with .lrc Sidecar Detection) & Snapshot
          // ==================================================================
          if (urlObj.pathname === '/api/local/scan' && req.method === 'POST') {
            const { folderPath } = await readJsonBody(req);
            const targetDir = folderPath
              ? path.resolve(String(folderPath).replace(/^~/, os.homedir()))
              : path.join(os.homedir(), 'Music');

            registerAllowedRoot(targetDir);
            const foundTracks: Array<Record<string, any>> = [];

            let hydratedSidecars = 0;
            const walkAsync = async (dir: string, depth = 0): Promise<void> => {
              if (depth > 6 || foundTracks.length >= 5000) return;
              let entries: fs.Dirent[] = [];
              try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
              } catch {
                return;
              }
              const namesLower = new Set(entries.map((e) => e.name.toLowerCase()));
              for (const entry of entries) {
                if (foundTracks.length >= 5000) break;
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                  await walkAsync(fullPath, depth + 1);
                } else if (entry.isFile()) {
                  const ext = path.extname(entry.name).toLowerCase();
                  if (!LOCAL_AUDIO_EXTS.has(ext)) continue;
                  const base = path.basename(entry.name, ext);
                  const baseLower = base.toLowerCase();
                  const hasSidecarLrc =
                    namesLower.has(`${baseLower}.lrc`) ||
                    namesLower.has(`${baseLower}.hmrc`) ||
                    namesLower.has(`${baseLower}.yrc`);

                  let sidecarLyrics: ParsedLyricLine[] | undefined;
                  if (hasSidecarLrc && hydratedSidecars < 128) {
                    const parsed = await loadLocalSidecarLyrics(fullPath);
                    if (parsed.length > 0) {
                      hydratedSidecars++;
                      sidecarLyrics = parsed;
                    }
                  }

                  let artist = '本地音乐人';
                  let title = base;
                  if (base.includes(' - ')) {
                    const parts = base.split(' - ');
                    artist = parts[0].trim();
                    title = parts.slice(1).join(' - ').trim();
                  }
                  const isLossless = [
                    '.flac',
                    '.wav',
                    '.aiff',
                    '.aif',
                    '.ape',
                    '.wv',
                  ].includes(ext);
                  const quality: 'lossless' | 'standard' = isLossless ? 'lossless' : 'standard';
                  const streamUrl = `/api/local/stream?path=${encodeURIComponent(fullPath)}`;
                  indexAuthorizedTrack({
                    source: 'local',
                    sourceTrackId: fullPath,
                    title,
                    artists: [artist],
                    quality,
                    streamUrl,
                  });
                  foundTracks.push({
                    id: `local_${fullPath}`,
                    sourceTrackId: fullPath,
                    title,
                    artists: [artist],
                    album: path.basename(path.dirname(fullPath)) || '本地无损专辑',
                    durationSeconds: 240,
                    hasSidecarLrc,
                    lyrics: sidecarLyrics,
                    quality,
                    formatLabel: `本地 ${ext.slice(1).toUpperCase()}`,
                    streamUrl,
                  });
                }
              }
            };

            await walkAsync(targetDir);
            res.end(
              JSON.stringify({
                ok: true,
                scannedDir: targetDir,
                tracks: foundTracks,
              })
            );
            return;
          }

          if (
            (urlObj.pathname === '/api/local/resolve' && req.method === 'POST') ||
            (urlObj.pathname === '/api/local/lyrics' && req.method === 'GET')
          ) {
            const rawPath =
              req.method === 'GET'
                ? urlObj.searchParams.get('path') || ''
                : String((await readJsonBody(req)).path || '');
            const resolved = await isAllowedLocalPath(rawPath.replace(/^local_/, ''));
            if (!resolved) {
              res.statusCode = 403;
              res.end(JSON.stringify({ ok: false, error: 'Forbidden local path' }));
              return;
            }
            const lyrics = await loadLocalSidecarLyrics(resolved);
            res.end(
              JSON.stringify({
                ok: true,
                contentCode: resolved,
                streamUrl: `/api/local/stream?path=${encodeURIComponent(resolved)}`,
                hasSidecarLrc: lyrics.length > 0,
                lyrics,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/library/snapshot' && req.method === 'GET') {
            const snap = loadDevSnapshot();
            res.end(
              JSON.stringify({
                ok: true,
                tracks: snap.tracks,
                playlists: snap.playlists,
              })
            );
            return;
          }

          if (urlObj.pathname === '/api/library/playlist' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const id = String(body.id || '').trim();
            const name = String(body.name || '').trim();
            if (!id || !name) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'missing id or name' }));
              return;
            }
            const snap = loadDevSnapshot();
            const trackIds = Array.isArray(body.trackIds) ? body.trackIds.map(String) : [];
            const nextPl = {
              id,
              kind: 'local',
              name,
              description: String(body.description || ''),
              trackCount: trackIds.length,
              trackIds,
            };
            const idx = snap.playlists.findIndex((p) => p.id === id);
            if (idx >= 0) snap.playlists[idx] = nextPl;
            else snap.playlists.unshift(nextPl);
            saveDevSnapshot(snap);
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (urlObj.pathname === '/api/library/playlist/rename' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const id = String(body.id || '').trim();
            const name = String(body.name || '').trim();
            const snap = loadDevSnapshot();
            const pl = snap.playlists.find((p) => p.id === id);
            if (pl && name) {
              pl.name = name;
              pl.description = String(body.description ?? pl.description ?? '');
              saveDevSnapshot(snap);
            }
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (urlObj.pathname === '/api/library/playlist/delete' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const id = String(body.id || '').trim();
            const snap = loadDevSnapshot();
            snap.playlists = snap.playlists.filter((p) => p.id !== id);
            saveDevSnapshot(snap);
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Not Found' }));
        } catch (err: any) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      });
    },
  };
}
