import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ZKLib from 'zklib-js';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

// Muat .env lokal secara ringan tanpa dependensi tambahan
const dir = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(dir, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const X100C_IP = process.env.X100C_IP || '192.168.18.201';
const X100C_PORT = Number(process.env.X100C_PORT || 4370);
const BRIDGE_HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 8787);
const BRIDGE_TOKEN = (process.env.BRIDGE_TOKEN || '').trim();

const wibLogStamp = () => `[${new Date(Date.now() + 7 * 3600_000).toISOString().replace('T', ' ').slice(0, 19)} WIB]`;
const rawLog = console.log.bind(console);
const rawWarn = console.warn.bind(console);
const rawErr = console.error.bind(console);
console.log = (...args) => rawLog(wibLogStamp(), ...args);
console.warn = (...args) => rawWarn(wibLogStamp(), ...args);
console.error = (...args) => rawErr(wibLogStamp(), ...args);

function corsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function readTextBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('Body terlalu besar.'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function readJsonBody(req) {
  return readTextBody(req).then((raw) => {
    if (!raw.trim()) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('JSON tidak valid.');
    }
  });
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function sendJson(res, status, body) {
  corsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function formatWibIso(rawTime) {
  const d = rawTime instanceof Date ? rawTime : new Date(rawTime);
  if (Number.isNaN(d.getTime())) return null;
  // zklib-js memakai new Date(y,m,d,h,m,s) sesuai timezone OS (di VPS biasanya UTC).
  // Ambil angka jam/tanggal dinding asli dari mesin lalu tafsirkan eksplisit sebagai +07:00 (WIB).
  const p = (n) => String(n).padStart(2, '0');
  const wib = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}+07:00`;
  return new Date(wib).toISOString();
}

function formatErr(err) {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const z = err;
    const inner = z.err instanceof Error ? `${z.err.code || ''} ${z.err.message}`.trim() : z.err ? JSON.stringify(z.err) : '';
    const cmd = z.command ? `[${z.command}] ` : '';
    if (inner) return `${cmd}${inner}`;
    return JSON.stringify(err);
  }
  return String(err);
}

function mapRows(rows, sinceIso) {
  // Default: kirim semua log agar selisih jam mesin tidak melewatkan absen (dedup ditangani Firestore).
  // Aktifkan STRICT_SINCE=true di .env bila ingin memfilter ketat berdasarkan ?since=.
  const strict = process.env.STRICT_SINCE === 'true';
  const sinceMs = strict && sinceIso ? Date.parse(sinceIso) : NaN;
  const logs = [];
  for (const r of rows) {
    const pin = r.deviceUserId ?? r.userSn ?? r.uid;
    const timestamp = formatWibIso(r.recordTime);
    if (pin == null || !timestamp) continue;
    if (!Number.isNaN(sinceMs) && Date.parse(timestamp) < sinceMs) continue;
    logs.push({
      pin: String(pin).trim(),
      timestamp,
      status: r.state ?? r.status ?? null,
      id: r.userSn != null ? `${r.userSn}_${Date.parse(timestamp)}` : null,
    });
  }
  return logs;
}

function patchZkClient(zk) {
  if (zk.zklibTcp && typeof zk.zklibTcp.requestData === 'function') {
    const origReq = zk.zklibTcp.requestData.bind(zk.zklibTcp);
    zk.zklibTcp.requestData = async (msg) => {
      let reply;
      try {
        reply = await origReq(msg);
      } catch {
        reply = undefined;
      }
      if (!reply || !Buffer.isBuffer(reply) || reply.length < 16) {
        const errBuf = Buffer.alloc(16);
        errBuf.writeUInt16LE(0x5050, 0);
        errBuf.writeUInt16LE(0x827d, 2);
        errBuf.writeUInt32LE(8, 4);
        errBuf.writeUInt16LE(2001, 8);
        return errBuf;
      }
      return reply;
    };
  }
  if (zk.zklibUdp && typeof zk.zklibUdp.requestData === 'function') {
    const origUdpReq = zk.zklibUdp.requestData.bind(zk.zklibUdp);
    zk.zklibUdp.requestData = async (msg) => {
      let reply;
      try {
        reply = await origUdpReq(msg);
      } catch {
        reply = undefined;
      }
      if (!reply || !Buffer.isBuffer(reply) || reply.length < 8) {
        const errBuf = Buffer.alloc(8);
        errBuf.writeUInt16LE(2001, 0);
        return errBuf;
      }
      return reply;
    };
  }
}

async function withDevice(fn) {
  const zk = new ZKLib(X100C_IP, X100C_PORT, 10000, 4000);
  patchZkClient(zk);
  let disabled = false;
  try {
    await zk.createSocket();
    try {
      await zk.disableDevice();
      disabled = true;
    } catch {
      // Sebagian firmware tidak wajib disableDevice
    }
    return await fn(zk);
  } finally {
    if (disabled) {
      try {
        await zk.enableDevice();
      } catch {
        // Abaikan error enableDevice
      }
    }
    try {
      await zk.disconnect();
    } catch {
      // Abaikan error saat menutup socket
    }
    try {
      if (zk.zklibUdp?.socket) await zk.zklibUdp.disconnect();
    } catch {
      // Abaikan error saat menutup socket UDP
    }
  }
}

async function fetchFromX100C(sinceIso) {
  return withDevice(async (zk) => {
    let info = null;
    try {
      info = await zk.getInfo();
      if (info.logCounts === 0) return { logs: [], info };
    } catch {
      // Lanjutkan jika firmware tidak mendukung getInfo
    }
    try {
      const res = await zk.getAttendances();
      return { logs: mapRows(Array.isArray(res?.data) ? res.data : [], sinceIso), info };
    } catch (tcpErr) {
      if (zk.connectionType === 'tcp' && zk.zklibUdp) {
        try {
          await zk.zklibUdp.createSocket();
          await zk.zklibUdp.connect();
          const resUdp = await zk.zklibUdp.getAttendances();
          return { logs: mapRows(Array.isArray(resUdp?.data) ? resUdp.data : [], sinceIso), info };
        } catch {
          throw tcpErr;
        }
      }
      throw tcpErr;
    }
  });
}

async function getDeviceInfo() {
  return withDevice(async (zk) => {
    const safe = async (p) => {
      try {
        return await p;
      } catch {
        return null;
      }
    };
    const [info, serialNumber, firmware, deviceName, time] = await Promise.all([
      safe(zk.getInfo()),
      safe(zk.getSerialNumber()),
      safe(zk.getFirmware()),
      safe(zk.getDeviceName()),
      safe(zk.getTime()),
    ]);
    return {
      device: deviceName || 'Solution X100C',
      serialNumber: serialNumber || null,
      firmware: firmware || null,
      userCounts: info?.userCounts ?? null,
      logCounts: info?.logCounts ?? null,
      logCapacity: info?.logCapacity ?? null,
      time: time instanceof Date ? time.toISOString() : time ?? null,
      supports: {
        attendancePull: true,
        userPull: true,
        userPush: true,
        userDelete: true,
        remoteEnroll: false,
      },
    };
  });
}

async function fetchUsersFromX100C() {
  return withDevice(async (zk) => {
    const res = await zk.getUsers();
    const rows = Array.isArray(res?.data) ? res.data : [];
    return rows.map((u) => ({
      uid: Number(u.uid),
      pin: String(u.userId ?? u.userid ?? u.uid).trim(),
      name: String(u.name ?? '').replace(/\0/g, '').trim(),
      role: Number(u.role ?? 0),
      cardno: String(u.cardno ?? '').replace(/\0/g, '').trim(),
    }));
  });
}

async function upsertUserOnX100C({ uid, pin, name, role = 0, cardno = 0 }) {
  const cleanPin = String(pin ?? '').trim();
  const cleanName = String(name ?? '').trim().slice(0, 24);
  if (!cleanPin || cleanPin.length > 9) throw new Error('PIN/ID mesin wajib diisi (maks. 9 karakter).');
  if (!cleanName) throw new Error('Nama pengguna wajib diisi.');

  return withDevice(async (zk) => {
    let targetUid = Number(uid);
    if (!Number.isInteger(targetUid) || targetUid <= 0) {
      const existing = await zk.getUsers().catch(() => ({ data: [] }));
      const rows = Array.isArray(existing?.data) ? existing.data : [];
      const found = rows.find((u) => String(u.userId ?? u.userid ?? '').trim() === cleanPin);
      if (found) {
        targetUid = Number(found.uid);
      } else {
        const used = new Set(rows.map((u) => Number(u.uid)));
        targetUid = 1;
        while (used.has(targetUid) && targetUid <= 3000) targetUid++;
      }
    }
    if (targetUid < 1 || targetUid > 3000) throw new Error('UID mesin penuh atau di luar rentang 1–3000.');
    await zk.setUser(targetUid, cleanPin, cleanName, '', Number(role) || 0, Number(cardno) || 0);
    return { uid: targetUid, pin: cleanPin, name: cleanName };
  });
}

async function deleteUserOnX100C(uid) {
  const targetUid = Number(uid);
  if (!Number.isInteger(targetUid) || targetUid < 1 || targetUid > 3000) {
    throw new Error('UID pengguna mesin tidak valid.');
  }
  return withDevice(async (zk) => {
    const buf = Buffer.alloc(2);
    buf.writeUInt16LE(targetUid, 0);
    await zk.executeCmd(18, buf); // CMD_DELETE_USER = 18
    return { uid: targetUid };
  });
}

const ADMS_CACHE_PATH = path.join(dir, 'adms-cache.json');
const admsState = {
  sn: '',
  lastSeenAt: null,
  cmdCounter: 1,
  cmdQueue: [],
  usersByPin: new Map(),
};
let admsCacheLoaded = false;

function loadAdmsCache() {
  if (admsCacheLoaded) return;
  admsCacheLoaded = true;
  try {
    if (!fs.existsSync(ADMS_CACHE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(ADMS_CACHE_PATH, 'utf8'));
    if (raw?.sn) admsState.sn = String(raw.sn);
    if (raw?.lastSeenAt) admsState.lastSeenAt = String(raw.lastSeenAt);
    if (Number.isInteger(raw?.cmdCounter)) admsState.cmdCounter = raw.cmdCounter;
    if (Array.isArray(raw?.cmdQueue)) {
      admsState.cmdQueue = raw.cmdQueue.filter((q) => !String(q?.cmd || '').startsWith('SET OPTION DateTime')).slice(-200);
    }
    if (Array.isArray(raw?.users)) {
      for (const u of raw.users) {
        if (u?.pin) admsState.usersByPin.set(String(u.pin), u);
      }
    }
  } catch {
    // Abaikan cache rusak
  }
}

function saveAdmsCache() {
  try {
    fs.writeFileSync(
      ADMS_CACHE_PATH,
      JSON.stringify({
        sn: admsState.sn,
        lastSeenAt: admsState.lastSeenAt,
        cmdCounter: admsState.cmdCounter,
        cmdQueue: admsState.cmdQueue.slice(-200),
        users: [...admsState.usersByPin.values()],
      }),
    );
  } catch {
    // Abaikan error tulis disk
  }
}

function isAdmsOnlyMode() {
  return Number(process.env.AUTO_SYNC_SECONDS ?? 30) <= 0;
}

function enqueueAdmsCmd(cmd) {
  loadAdmsCache();
  if (!admsState.cmdQueue.some((q) => q.cmd === cmd)) {
    admsState.cmdQueue.push({ id: ++admsState.cmdCounter, cmd, createdAt: Date.now() });
    saveAdmsCache();
  }
}

function parseAdmsOperLog(rawText) {
  loadAdmsCache();
  let updated = 0;
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('USER ') || t.startsWith('USERINFO ')) {
      const payload = t.replace(/^(USERINFO|USER)\s+/, '');
      const kv = {};
      for (const part of payload.split('\t')) {
        const eq = part.indexOf('=');
        if (eq > 0) kv[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
      const pin = String(kv.PIN || kv.Pin || '').trim();
      if (!pin) continue;
      const uid = Number(kv.UID || pin) || 0;
      const name = String(kv.Name || '').replace(/\0/g, '').trim();
      const role = Number(kv.Pri || 0) || 0;
      const cardno = String(kv.Card || '').replace(/\0/g, '').trim();
      admsState.usersByPin.set(pin, { uid, pin, name, role, cardno });
      updated++;
    }
  }
  if (updated > 0) saveAdmsCache();
  return updated;
}

function buildAdmsDeviceInfo() {
  loadAdmsCache();
  return {
    mode: 'ADMS',
    device: 'Solution X100C (ADMS)',
    serialNumber: admsState.sn || null,
    firmware: null,
    userCounts: admsState.usersByPin.size,
    logCounts: knownTapKeys.size,
    logCapacity: null,
    time: admsState.lastSeenAt,
    supports: {
      attendancePull: true,
      userPull: true,
      userPush: true,
      userDelete: true,
      remoteEnroll: false,
    },
  };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    corsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${BRIDGE_PORT}`);

  if (url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, target: `${X100C_IP}:${X100C_PORT}` });
  }

// ZKTeco / Solution X100-C ADMS Push SDK endpoints (mesin tidak mengirim Bearer header)
  if (url.pathname === '/iclock/cdata') {
    loadAdmsCache();
    const sn = url.searchParams.get('SN') || 'X100C';
    admsState.sn = sn;
    admsState.lastSeenAt = new Date().toISOString();
    if (req.method === 'GET') {
      if (admsState.usersByPin.size === 0) enqueueAdmsCmd('DATA QUERY USERINFO');
      else saveAdmsCache();
      const handshake = [
        `GET OPTION FROM: ${sn}`,
        'ATTLOGStamp=None',
        'OPERLOGStamp=0',
        'ATTPHOTOStamp=None',
        'ErrorDelay=30',
        'Delay=5',
        'TransTimes=00:00;14:05',
        'TransInterval=1',
        'TransFlag=TransData AttLog\tOpLog',
        'Realtime=1',
        'Encrypt=0',
      ].join('\n');
      return sendText(res, 200, `${handshake}\n`);
    }
    if (req.method === 'POST') {
      try {
        const table = (url.searchParams.get('table') || '').toUpperCase();
        const rawBody = await readTextBody(req);
        if (table === 'ATTLOG') {
          const parsed = parseAdmsAttLog(rawBody);
          // Jika tap real-time tunggal namun jam mesin melenceng >5 menit (mis. baterai CMOS lemah/DST), pakai jam server WIB
          if (parsed.length === 1) {
            const tapMs = Date.parse(parsed[0].timestamp);
            const nowMs = Date.now();
            if (!Number.isNaN(tapMs) && Math.abs(nowMs - tapMs) > 5 * 60_000) {
              const oldTs = parsed[0].timestamp;
              const serverIso = new Date(nowMs).toISOString();
              const wibClock = new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
              parsed[0].timestamp = serverIso;
              console.warn(`[ADMS ${sn}] Jam mesin melenceng (${oldTs}), otomatis pakai jam server (${wibClock} WIB / ${serverIso}).`);
            }
          }
          const fsDb = initFirestoreClient();
          if (fsDb && parsed.length > 0) {
            const deviceId = (process.env.DEVICE_ID || 'DEV-X100C-01').trim();
            const stats = await ingestLogsToFirestore(fsDb, deviceId, parsed, `ADMS ${sn}`);
            console.log(`[ADMS] SN=${sn}: ${parsed.length} diterima, +${stats.inserted} baru, ${stats.duplicates} duplikat`);
          }
          saveAdmsCache();
          return sendText(res, 200, `OK: ${parsed.length}\n`);
        }
        if (table === 'OPERLOG' || table === 'USERINFO') {
          const count = parseAdmsOperLog(rawBody);
          if (count > 0) console.log(`[ADMS] SN=${sn}: ${count} data pengguna disinkronkan via ${table}`);
          return sendText(res, 200, `OK: ${count}\n`);
        }
        saveAdmsCache();
        return sendText(res, 200, 'OK\n');
      } catch (err) {
        console.error('[ADMS] Error proses cdata:', formatErr(err));
        return sendText(res, 200, 'OK\n');
      }
    }
  }

  if (url.pathname === '/iclock/getrequest') {
    loadAdmsCache();
    const sn = url.searchParams.get('SN') || admsState.sn || 'X100C';
    admsState.sn = sn;
    admsState.lastSeenAt = new Date().toISOString();
    if (admsState.cmdQueue.length > 0) {
      const batch = admsState.cmdQueue.splice(0, 5);
      saveAdmsCache();
      const payload = batch.map((c) => `C:${c.id}:${c.cmd}`).join('\n');
      console.log(`[ADMS] Mengirim ${batch.length} perintah ke ${sn}: ${batch.map((c) => c.cmd.split('\t')[0]).join(', ')}`);
      return sendText(res, 200, `${payload}\n`);
    }
    saveAdmsCache();
    return sendText(res, 200, 'OK\n');
  }

  if (url.pathname === '/iclock/devicecmd') {
    loadAdmsCache();
    const sn = url.searchParams.get('SN') || admsState.sn || 'X100C';
    admsState.lastSeenAt = new Date().toISOString();
    const body = req.method === 'POST' ? await readTextBody(req).catch(() => '') : '';
    if (body.trim()) console.log(`[ADMS CMD ACK] SN=${sn}: ${body.trim().replace(/\r?\n/g, ' | ')}`);
    saveAdmsCache();
    return sendText(res, 200, 'OK\n');
  }

  if (BRIDGE_TOKEN) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${BRIDGE_TOKEN}`) {
      return sendJson(res, 401, { ok: false, error: 'Token tidak valid.' });
    }
  }

  if (url.pathname === '/device/info' && req.method === 'GET') {
    if (isAdmsOnlyMode()) {
      return sendJson(res, 200, { ok: true, ...buildAdmsDeviceInfo() });
    }
    try {
      const info = await getDeviceInfo();
      return sendJson(res, 200, { ok: true, ...info });
    } catch (err) {
      loadAdmsCache();
      if (admsState.lastSeenAt) return sendJson(res, 200, { ok: true, ...buildAdmsDeviceInfo() });
      return sendJson(res, 502, { ok: false, error: `Gagal membaca info Solution X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/users' && req.method === 'GET') {
    if (isAdmsOnlyMode()) {
      loadAdmsCache();
      enqueueAdmsCmd('DATA QUERY USERINFO');
      const users = [...admsState.usersByPin.values()];
      return sendJson(res, 200, { ok: true, mode: 'ADMS', count: users.length, users });
    }
    try {
      const users = await fetchUsersFromX100C();
      loadAdmsCache();
      for (const u of users) admsState.usersByPin.set(String(u.pin), u);
      saveAdmsCache();
      return sendJson(res, 200, { ok: true, count: users.length, users });
    } catch (err) {
      loadAdmsCache();
      if (admsState.lastSeenAt) {
        enqueueAdmsCmd('DATA QUERY USERINFO');
        const users = [...admsState.usersByPin.values()];
        return sendJson(res, 200, { ok: true, mode: 'ADMS', count: users.length, users });
      }
      return sendJson(res, 502, { ok: false, error: `Gagal membaca daftar pengguna X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/users' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const cleanPin = String(body.pin ?? '').trim();
      const cleanName = String(body.name ?? '').trim().slice(0, 24);
      const role = Number(body.role ?? 0) || 0;
      const cardno = String(body.cardno ?? '').trim();
      if (!cleanPin || cleanPin.length > 9) throw new Error('PIN/ID mesin wajib diisi (maks. 9 karakter).');
      if (!cleanName) throw new Error('Nama pengguna wajib diisi.');

      const enqueueUserAdms = () => {
        loadAdmsCache();
        enqueueAdmsCmd(`DATA UPDATE USERINFO PIN=${cleanPin}\tName=${cleanName}\tPri=${role}\tPasswd=\tCard=${cardno || '0'}\tGrp=1\tTZ=0000000100000000`);
        const user = { uid: Number(cleanPin) || 0, pin: cleanPin, name: cleanName, role, cardno };
        admsState.usersByPin.set(cleanPin, user);
        saveAdmsCache();
        return sendJson(res, 200, { ok: true, mode: 'ADMS', queued: true, user });
      };

      if (isAdmsOnlyMode()) return enqueueUserAdms();
      try {
        const user = await upsertUserOnX100C(body);
        return sendJson(res, 200, { ok: true, user });
      } catch (tcpErr) {
        loadAdmsCache();
        if (admsState.lastSeenAt) return enqueueUserAdms();
        throw tcpErr;
      }
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal menyimpan pengguna ke X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname.startsWith('/users/') && req.method === 'DELETE') {
    try {
      const uid = url.pathname.slice('/users/'.length);
      const enqueueDeleteAdms = () => {
        loadAdmsCache();
        const found = [...admsState.usersByPin.values()].find((u) => String(u.uid) === String(uid) || String(u.pin) === String(uid));
        const pin = found?.pin || String(uid).trim();
        enqueueAdmsCmd(`DATA DELETE USERINFO PIN=${pin}`);
        admsState.usersByPin.delete(pin);
        saveAdmsCache();
        return sendJson(res, 200, { ok: true, mode: 'ADMS', queued: true, uid: Number(uid) || uid });
      };

      if (isAdmsOnlyMode()) return enqueueDeleteAdms();
      try {
        const out = await deleteUserOnX100C(uid);
        return sendJson(res, 200, { ok: true, ...out });
      } catch (tcpErr) {
        loadAdmsCache();
        if (admsState.lastSeenAt) return enqueueDeleteAdms();
        throw tcpErr;
      }
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal menghapus pengguna di X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/telegram/test' && req.method === 'POST') {
    try {
      const fsDb = initFirestoreClient();
      if (!fsDb) {
        return sendJson(res, 400, { ok: false, error: 'Firestore Admin belum aktif di bridge VPS (serviceAccountKey.json belum ada).' });
      }
      const body = await readJsonBody(req);
      const kind = body.kind === 'morning' ? 'morning' : 'evening';
      const settingsSnap = await fsDb.collection('hr_settings').doc('main').get();
      const settings = settingsSnap.exists ? settingsSnap.data() : {};
      const tg = settings?.telegram || {};
      const chatId = String(body.chatId || tg.chatId || process.env.TELEGRAM_CHAT_ID || '').trim();
      const text = await buildDailyTelegramReport(fsDb, kind, settings);
      await sendTelegramMessage(text, chatId, { parse_mode: 'HTML' });
      return sendJson(res, 200, { ok: true, kind, chatId });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal mengirim laporan Telegram: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/telegram/broadcast' && req.method === 'POST') {
    try {
      const fsDb = initFirestoreClient();
      if (!fsDb) {
        return sendJson(res, 400, { ok: false, error: 'Firestore Admin belum aktif di bridge VPS (serviceAccountKey.json belum ada).' });
      }
      const body = await readJsonBody(req);
      const settings = await getCachedMainSettings(fsDb);
      const groupChatId = String(body.groupChatId || settings?.telegram?.chatId || process.env.TELEGRAM_CHAT_ID || '').trim();
      const stats = await broadcastTelegramAnnouncement(fsDb, {
        title: body.title,
        message: body.message,
        actorId: body.actorId || 'web:admin',
        actorName: body.actorName || 'Owner / HR',
        includeGroup: body.includeGroup !== false,
        groupChatId,
      });
      return sendJson(res, 200, { ok: true, ...stats });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal mengirim pengumuman Telegram: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/attendance/logs' && req.method === 'GET') {
    if (isAdmsOnlyMode()) {
      loadAdmsCache();
      enqueueAdmsCmd('DATA QUERY ATTLOG');
      return sendJson(res, 200, {
        ok: true,
        mode: 'ADMS',
        message: 'Mode ADMS aktif — log absensi dikirim otomatis real-time oleh mesin (perintah sinkronisasi ulang dikirim ke antrean mesin).',
        device: 'Solution X100C (ADMS)',
        userCounts: admsState.usersByPin.size,
        logCounts: knownTapKeys.size,
        count: 0,
        data: [],
      });
    }
    try {
      const since = url.searchParams.get('since') || undefined;
      const { logs, info } = await fetchFromX100C(since);
      const empty = logs.length === 0;
      return sendJson(res, 200, {
        ok: true,
        status: empty ? 'EMPTY' : 'OK',
        message: empty
          ? 'Terhubung ke Solution X100C, data absensi masih kosong (0 log).'
          : `Berhasil menarik ${logs.length} log absensi.`,
        device: 'Solution X100C',
        userCounts: info?.userCounts ?? null,
        logCounts: info?.logCounts ?? logs.length,
        count: logs.length,
        data: logs,
      });
    } catch (err) {
      const msg = formatErr(err);
      console.error(`[X100-C] Gagal tarik log (${X100C_IP}:${X100C_PORT}):`, msg);
      return sendJson(res, 502, {
        ok: false,
        error: `Gagal terhubung ke Solution X100C (${X100C_IP}:${X100C_PORT}): ${msg}`,
      });
    }
  }

  sendJson(res, 404, { ok: false, error: 'Endpoint tidak ditemukan. Gunakan GET /attendance/logs' });
});

server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
  console.log(`HOMYPACK Solution X100C Bridge aktif di http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
  console.log(`Target mesin: ${X100C_IP}:${X100C_PORT}`);
  console.log(`Endpoint:     GET http://localhost:${BRIDGE_PORT}/attendance/logs`);
  startFirestoreAutoSync();
});

// ---------------- Auto-Sync 24/7 ke Firestore (tanpa Cloud Functions) ----------------
const normPin = (s) => String(s ?? '').trim().replace(/^0+(?=\d)/, '');

function tsToMillis(v) {
  if (!v) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  const ms = Date.parse(String(v));
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Aturan 1 Telegram Chat ID = 1 karyawan:
 * Jika ada >1 karyawan aktif yang masih memiliki chatId yang sama,
 * hanya karyawan yang terakhir didaftarkan yang menerima laporan/notifikasi.
 */
function resolveLatestTelegramOwners(empList) {
  const winnerByChat = new Map();
  for (const emp of empList) {
    if (!emp || emp.active === false) continue;
    const chatId = String(emp.telegramChatId || '').trim();
    if (!chatId) continue;
    const score =
      tsToMillis(emp.telegramLinkedAt) ||
      tsToMillis(emp.updatedAt) ||
      tsToMillis(emp.createdAt) ||
      0;
    const prev = winnerByChat.get(chatId);
    const key = String(emp.code || emp.id || '');
    if (!prev || score > prev.score || (score === prev.score && key > prev.key)) {
      winnerByChat.set(chatId, { emp, score, key });
    }
  }
  const chatIdByEmpId = new Map();
  const empByChatId = new Map();
  for (const [chatId, { emp }] of winnerByChat.entries()) {
    chatIdByEmpId.set(emp.id, chatId);
    empByChatId.set(chatId, emp);
  }
  return { chatIdByEmpId, empByChatId };
}

function buildEventId(deviceId, fp, timestampIso, type, deviceEventId) {
  const clean = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '-');
  if (deviceEventId) return clean(`${deviceId}_E${deviceEventId}`);
  return clean(`${deviceId}_${fp}_${Math.floor(new Date(timestampIso).getTime() / 1000)}_${type}`);
}

function mapStatusToType(raw) {
  if (raw == null || raw === '') return 'PUNCH';
  const s = String(raw).trim().toUpperCase();
  // Status '0' di mesin Solution X100-C adalah mode default mesin saat karyawan tap jari tanpa menekan tombol Check-Out.
  // Simpan sebagai PUNCH agar sistem menentukan Masuk/Pulang otomatis berdasarkan Sesi Absensi.
  if (s === '0') return 'PUNCH';
  if (s === 'IN' || s === 'CHECKIN' || s === 'CLOCK_IN') return 'CLOCK_IN';
  if (s === '1' || s === 'OUT' || s === 'CHECKOUT' || s === 'CLOCK_OUT') return 'CLOCK_OUT';
  if (s === '4' || s === 'OT-IN' || s === 'OT_START') return 'OT_START';
  if (s === '5' || s === 'OT-OUT' || s === 'OT_END') return 'OT_END';
  return 'PUNCH';
}

function getCheckOutStartMin(schedule) {
  if (schedule?.sessions?.checkOutStart) {
    const [ch, cm] = String(schedule.sessions.checkOutStart).split(':').map(Number);
    if (!Number.isNaN(ch) && !Number.isNaN(cm)) return ch * 60 + cm;
  }
  const [sh, sm] = String(schedule?.startTime || '09:00').split(':').map(Number);
  const [eh, em] = String(schedule?.endTime || '21:00').split(':').map(Number);
  const startMin = (Number.isNaN(sh) ? 9 : sh) * 60 + (Number.isNaN(sm) ? 0 : sm);
  const endMin = (Number.isNaN(eh) ? 21 : eh) * 60 + (Number.isNaN(em) ? 0 : em);
  return Math.max(startMin + 60, endMin - 15);
}

function getStartMin(schedule) {
  const [sh, sm] = String(schedule?.startTime || '09:00').split(':').map(Number);
  return (Number.isNaN(sh) ? 9 : sh) * 60 + (Number.isNaN(sm) ? 0 : sm);
}

function resolveEmpSchedule(baseSchedule, emp) {
  const cin = String(emp?.customStartTime || '').trim();
  const cout = String(emp?.customEndTime || '').trim();
  if (!cin && !cout) return baseSchedule;
  return {
    ...baseSchedule,
    startTime: /^\d{2}:\d{2}$/.test(cin) ? cin : baseSchedule?.startTime || '09:00',
    endTime: /^\d{2}:\d{2}$/.test(cout) ? cout : baseSchedule?.endTime || '21:00',
    sessions: undefined,
  };
}

function effectivePunchType(l) {
  if (l?.source === 'DEVICE' && l?.type === 'CLOCK_IN') return 'PUNCH';
  return l?.type || 'PUNCH';
}

function initFirestoreClient() {
  const saSetting = (process.env.FIREBASE_SERVICE_ACCOUNT || './serviceAccountKey.json').trim();
  const saPath = path.isAbsolute(saSetting) ? saSetting : path.join(dir, saSetting);
  if (!fs.existsSync(saPath)) return null;
  if (!getApps().length) {
    const serviceAccount = JSON.parse(fs.readFileSync(saPath, 'utf8'));
    initializeApp({ credential: cert(serviceAccount) });
  }
  return getFirestore();
}

function getWibNow() {
  const d = new Date(Date.now() + 7 * 3600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    hhmm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    dow: d.getUTCDay(),
  };
}

function fmtWibTime(iso) {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const d = new Date(ms + 7 * 3600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function telegramRequest(token, method, payload, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload ?? {});
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${token}/${method}`,
        method: 'POST',
        family: 4,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw || '{}');
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && parsed.ok) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.description || `Telegram API HTTP ${res.statusCode}`));
            }
          } catch {
            reject(new Error(`Telegram API respon tidak valid (HTTP ${res.statusCode})`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Telegram API timeout')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function sendTelegramMessage(text, overrideChatId, extra = {}) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(overrideChatId || process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi di .env VPS.');
  if (!chatId) throw new Error('Chat ID Telegram belum diisi (di ERP Pengaturan atau .env VPS).');

  return telegramRequest(token, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
}

const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function fmtIndoDate(dateStr) {
  const ms = Date.parse(`${dateStr}T00:00:00+07:00`);
  if (Number.isNaN(ms)) return String(dateStr || '');
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const d = new Date(ms + 7 * 3600_000);
  return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function fmtOtStatusLabel(o) {
  if (o.status === 'PENDING') return 'Menunggu Persetujuan';
  if (o.status === 'REJECTED') return 'Ditolak';
  const sub = o.attendanceStatus || o.verification || '';
  if (sub === 'VERIFIED' || sub === 'COMPLETED') return 'Selesai & Terverifikasi';
  if (sub === 'IN_PROGRESS') return 'Sedang Berlangsung';
  return 'Disetujui';
}

async function broadcastTelegramAnnouncement(fsDb, { title = '', message = '', actorId = 'system', actorName = 'Owner / HR', includeGroup = true, groupChatId = '' }) {
  const cleanMsg = String(message || '').trim();
  const cleanTitle = String(title || '').trim();
  if (!cleanMsg) throw new Error('Isi pengumuman wajib diisi.');

  const { date, hhmm } = getWibNow();
  const { empInfoById } = await getCachedEmployeeMaps(fsDb);

  const uniqueChats = new Set();
  for (const info of empInfoById.values()) {
    const cid = String(info?.telegramChatId || '').trim();
    if (cid) uniqueChats.add(cid);
  }

  const header = cleanTitle ? `📢 <b>PENGUMUMAN — ${escHtml(cleanTitle)}</b>` : '📢 <b>PENGUMUMAN — HOMYPACK</b>';
  const payload = [
    header,
    '',
    escHtml(cleanMsg),
    '',
    `<i>Dikirim oleh ${escHtml(actorName)} · ${escHtml(fmtIndoDate(date))} ${escHtml(hhmm)} WIB</i>`,
  ].join('\n');

  let sent = 0;
  let failed = 0;
  for (const cid of uniqueChats) {
    try {
      await sendTelegramMessage(payload, cid, { parse_mode: 'HTML' });
      sent++;
    } catch (err) {
      failed++;
      console.error(`[Telegram] Gagal kirim pengumuman ke ${cid}:`, formatErr(err));
    }
    if (uniqueChats.size > 5) await new Promise((r) => setTimeout(r, 35));
  }

  let groupSent = false;
  const cleanGroup = String(groupChatId || '').trim();
  if (includeGroup && cleanGroup && !uniqueChats.has(cleanGroup)) {
    try {
      await sendTelegramMessage(payload, cleanGroup, { parse_mode: 'HTML' });
      groupSent = true;
    } catch (err) {
      console.error(`[Telegram] Gagal kirim pengumuman ke grup ${cleanGroup}:`, formatErr(err));
    }
  }

  await fsDb.collection('hr_audit_logs').add({
    at: FieldValue.serverTimestamp(),
    actorId: String(actorId),
    actorName: String(actorName),
    actorRole: 'OWNER',
    action: 'TELEGRAM_BROADCAST',
    entity: 'employees',
    entityId: 'broadcast',
    summary: `Broadcast pengumuman Telegram${cleanTitle ? ` "${cleanTitle}"` : ''}: terkirim ke ${sent}/${uniqueChats.size} karyawan${groupSent ? ' + Grup' : ''}`,
    meta: null,
  }).catch(() => undefined);

  return { totalRecipients: uniqueChats.size, sent, failed, groupSent };
}

async function broadcastApprovedLeaveToEmployees(fsDb, l, excludeChatIds = []) {
  const { empInfoById } = await getCachedEmployeeMaps(fsDb);
  const excluded = new Set(excludeChatIds.map((c) => String(c || '').trim()).filter(Boolean));
  const uniqueChats = new Set();
  for (const info of empInfoById.values()) {
    const cid = String(info?.telegramChatId || '').trim();
    if (cid && !excluded.has(cid)) uniqueChats.add(cid);
  }
  if (!uniqueChats.size) return { totalRecipients: 0, sent: 0, failed: 0 };

  const typeLabel =
    l.type === 'SAKIT' ? 'Sakit'
    : l.type === 'CUTI' ? 'Cuti'
    : 'Izin / Tidak Masuk';
  const range =
    l.endDate && l.endDate !== l.startDate
      ? `${fmtIndoDate(l.startDate)} s.d. ${fmtIndoDate(l.endDate)}`
      : fmtIndoDate(l.startDate);
  const payload = [
    '📢 <b>PENGUMUMAN KETIDAKHADIRAN</b>',
    '',
    `👤 <b>${escHtml(l.employeeName || 'Karyawan')}</b>`,
    `📌 Status: <b>${escHtml(typeLabel)}</b> (Disetujui)`,
    `📅 Tanggal: ${escHtml(range)} (${l.workingDays || 1} hari kerja)`,
    '',
    '<i>Info ini dikirim otomatis agar tim dapat menyesuaikan pekerjaan.</i>',
  ].join('\n');

  let sent = 0;
  let failed = 0;
  for (const cid of uniqueChats) {
    try {
      await sendTelegramMessage(payload, cid, { parse_mode: 'HTML' });
      sent++;
    } catch (err) {
      failed++;
      console.error(`[Telegram] Gagal broadcast ketidakhadiran ke ${cid}:`, formatErr(err));
    }
    if (uniqueChats.size > 5) await new Promise((r) => setTimeout(r, 35));
  }
  console.log(`[Telegram] Broadcast ${typeLabel} ${l.employeeName} terkirim ke ${sent}/${uniqueChats.size} karyawan.`);
  return { totalRecipients: uniqueChats.size, sent, failed };
}

async function buildDailyTelegramReport(fsDb, kind, settings) {
  const { date, hhmm, dow } = getWibNow();
  const tg = settings?.telegram || {};
  const includeAtt = tg.includeAttendance !== false;
  const includeOt = tg.includeOvertime !== false;
  const includeSat = tg.includeSaturdayReminder !== false;
  const cutoffHour = Number(settings?.dayCutoffHour ?? 5);
  const lateTol = Number(settings?.lateToleranceMinutes ?? 10);

  const dayStartUtcIso = new Date(Date.parse(`${date}T00:00:00+07:00`)).toISOString();
  const [empSnap, recSnap, logSnap, otSnap, leaveSnap, schSnap] = await Promise.all([
    fsDb.collection('employees').get(),
    fsDb.collection('attendance_records').where('date', '==', date).get(),
    fsDb.collection('attendance_logs').where('timestamp', '>=', dayStartUtcIso).get(),
    fsDb.collection('overtime_requests').where('date', '==', date).get(),
    fsDb.collection('leave_requests').where('endDate', '>=', date).get(),
    fsDb.collection('work_schedules').where('isDefault', '==', true).limit(1).get(),
  ]);

  const schedule = schSnap.empty ? { startTime: '09:00', endTime: '21:00', workDays: [1, 2, 3, 4, 5, 6] } : schSnap.docs[0].data();
  const activeEmps = empSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.startDate <= date && (e.endDate ? e.endDate >= date : e.active !== false));

  const fpToEmpId = new Map();
  for (const e of activeEmps) {
    if (e.fingerprintId) fpToEmpId.set(normPin(e.fingerprintId), e.id);
  }

  const recByEmp = new Map(recSnap.docs.map((d) => [d.data().employeeId, d.data()]));
  const leaveByEmp = new Map();
  for (const d of leaveSnap.docs) {
    const l = d.data();
    if (l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date) {
      leaveByEmp.set(l.employeeId, l);
    }
  }

  // Gabungkan tap mentah hari ini (agar laporan Telegram selalu akurat meski web belum dibuka/diproses ulang)
  const tapsByEmp = new Map();
  const [sh, sm] = String(schedule.startTime || '09:00').split(':').map(Number);
  const [eh, em] = String(schedule.endTime || '21:00').split(':').map(Number);
  const startMin = (sh || 9) * 60 + (sm || 0);
  const endMin = (eh || 21) * 60 + (em || 0);
  const checkOutStartMin = getCheckOutStartMin(schedule);
  const logs = logSnap.docs.map((d) => d.data()).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  for (const l of logs) {
    const empId = l.employeeId || fpToEmpId.get(normPin(l.fingerprintId));
    if (!empId) continue;
    const ms = Date.parse(l.timestamp);
    if (Number.isNaN(ms)) continue;
    const w = new Date(ms + 7 * 3600_000);
    if (w.toISOString().slice(0, 10) !== date || w.getUTCHours() < cutoffHour) continue;
    if (!tapsByEmp.has(empId)) tapsByEmp.set(empId, []);
    tapsByEmp.get(empId).push({ iso: l.timestamp, type: effectivePunchType(l), min: w.getUTCHours() * 60 + w.getUTCMinutes(), ms });
  }

  const title = kind === 'morning' ? 'Laporan Absensi Pagi' : 'Laporan Absensi Akhir Hari';
  const lines = [
    `📊 <b>${title} — HOMYPACK</b>`,
    `📅 ${escHtml(fmtIndoDate(date))} · Pukul <b>${escHtml(hhmm)} WIB</b>`,
    `👥 Total Karyawan Aktif: <b>${activeEmps.length} orang</b>`,
  ];

  if (includeAtt) {
    let hadir = 0;
    const lateList = [];
    const leaveList = [];
    const notOutList = [];
    const notInList = [];

    for (const e of activeEmps) {
      const r = recByEmp.get(e.id);
      const lv = leaveByEmp.get(e.id);
      const name = escHtml(e.fullName);
      if (lv) {
        leaveList.push(`${name} (${escHtml(lv.type)})`);
        continue;
      }

      const empSch = resolveEmpSchedule(schedule, e);
      const empStartMin = getStartMin(empSch);
      const empOutStartMin = getCheckOutStartMin(empSch);
      const empTaps = tapsByEmp.get(e.id) || [];
      let tapIn = null;
      let tapOut = null;
      if (empTaps.length > 0) {
        const expIn = empTaps.find((t) => t.type === 'CLOCK_IN');
        tapIn = expIn || empTaps[0];
        const expOut = [...empTaps].reverse().find((t) => t.type === 'CLOCK_OUT');
        if (expOut) {
          tapOut = expOut;
        } else {
          const firstOutWin = empTaps.find((t) => t.type === 'PUNCH' && t.min >= empOutStartMin);
          if (firstOutWin) tapOut = firstOutWin;
        }
      }

      const clockInIso = r?.clockIn || tapIn?.iso || null;
      const clockOutIso = r?.clockOut || tapOut?.iso || null;

      if (clockInIso) {
        hadir++;
        let lateMin = 0;
        if (r?.clockIn && r.status === 'LATE' && r.lateMinutes > 0) {
          lateMin = r.lateMinutes;
        } else if (tapIn) {
          const diff = tapIn.min - empStartMin;
          if (diff > lateTol) lateMin = diff;
        }
        if (lateMin > 0) lateList.push({ name, minutes: lateMin });
        if (!clockOutIso && kind === 'evening') notOutList.push(`${name} (masuk ${fmtWibTime(clockInIso)})`);
      } else {
        notInList.push(name);
      }
    }

    const absentLabel = kind === 'morning' ? 'Belum Absen Masuk' : 'Tidak Hadir';
    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');
    lines.push('');
    lines.push('🕒 <b>Ringkasan Kehadiran</b>');
    lines.push(`  ✅ Hadir: <b>${hadir} orang</b>`);
    lines.push(`  📝 Izin / Sakit / Cuti: <b>${leaveList.length} orang</b>`);
    lines.push(`  ${kind === 'morning' ? '⏳' : '❌'} ${absentLabel}: <b>${notInList.length} orang</b>`);

    if (lateList.length) {
      lateList.sort((a, b) => a.minutes - b.minutes || a.name.localeCompare(b.name));
      lines.push('');
      lines.push(`⏰ <b>Datang Terlambat (${lateList.length} orang)</b>`);
      for (const item of lateList) lines.push(`  • ${item.name} (terlambat ${item.minutes} menit)`);
    }
    if (leaveList.length) {
      lines.push('');
      lines.push(`📝 <b>Izin / Sakit / Cuti (${leaveList.length} orang)</b>`);
      for (const item of leaveList) lines.push(`  • ${item}`);
    }
    if (kind === 'evening' && notOutList.length) {
      lines.push('');
      lines.push(`🚪 <b>Belum Absen Pulang (${notOutList.length} orang)</b>`);
      for (const item of notOutList) lines.push(`  • ${item}`);
    }
    if (notInList.length && notInList.length <= 20) {
      lines.push('');
      lines.push(`${kind === 'morning' ? '⏳' : '❌'} <b>${absentLabel} (${notInList.length} orang)</b>`);
      for (const item of notInList) lines.push(`  • ${item}`);
    }
  }

  if (includeOt) {
    const ots = otSnap.docs.map((d) => d.data());
    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');
    lines.push('');
    lines.push('🌙 <b>Jadwal &amp; Catatan Lembur Hari Ini</b>');
    if (ots.length === 0) {
      lines.push('  • Tidak ada pengajuan lembur hari ini.');
    } else {
      for (const o of ots) {
        const st = fmtOtStatusLabel(o);
        const act = o.actualStart || o.actualEnd ? ` · aktual ${fmtWibTime(o.actualStart)}–${fmtWibTime(o.actualEnd)}` : '';
        lines.push(`  • <b>${escHtml(o.employeeName)}</b> (${escHtml(o.plannedStart)}–${escHtml(o.plannedEnd)}) — <i>${escHtml(st)}</i>${escHtml(act)}`);
      }
    }
  }

  if (includeSat && dow === 6 && kind === 'evening') {
    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');
    lines.push('💰 <b>Pengingat Sabtu:</b> Jangan lupa cek ulang absensi minggu ini dan proses gajian mingguan di ERP ya.');
  }

  return lines.join('\n');
}

async function verifyAttendanceDateFromTelegram(fsDb, date, actorId, actorName) {
  const { date: today, hhmm } = getWibNow();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Format tanggal tidak valid (gunakan YYYY-MM-DD).');
  if (date > today) throw new Error(`Tanggal ${date} belum berjalan — tidak dapat diverifikasi.`);

  const dayStartUtcIso = new Date(Date.parse(`${date}T00:00:00+07:00`)).toISOString();
  const [settings, schHol, empSnap, recSnap, logSnap, leaveSnap] = await Promise.all([
    getCachedMainSettings(fsDb),
    getCachedScheduleAndHolidays(fsDb),
    fsDb.collection('employees').get(),
    fsDb.collection('attendance_records').where('date', '==', date).get(),
    fsDb.collection('attendance_logs').where('timestamp', '>=', dayStartUtcIso).get(),
    fsDb.collection('leave_requests').where('endDate', '>=', date).get(),
  ]);

  const { schedule, holidays } = schHol;
  const cutoffHour = Number(settings?.dayCutoffHour ?? 5);
  const lateTol = Number(settings?.lateToleranceMinutes ?? 10);
  const workDays = schedule.workDays || [1, 2, 3, 4, 5, 6];
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const isHoliday = holidays.some((h) => h.date === date);
  const dayType = isHoliday ? 'HOLIDAY' : workDays.includes(dow) ? 'WORKDAY' : 'WEEKLY_REST';

  const [sh, sm] = String(schedule.startTime || '09:00').split(':').map(Number);
  const [eh, em] = String(schedule.endTime || '21:00').split(':').map(Number);
  const startMin = (sh || 9) * 60 + (sm || 0);
  const endMin = (eh || 21) * 60 + (em || 0);
  const checkOutStartMin = getCheckOutStartMin(schedule);
  const nowIso = new Date().toISOString();

  const activeEmps = empSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.startDate <= date && (e.endDate ? e.endDate >= date : e.active !== false));

  const recByEmp = new Map(recSnap.docs.map((d) => [d.data().employeeId, { id: d.id, ...d.data() }]));
  const leaveByEmp = new Map();
  for (const d of leaveSnap.docs) {
    const l = d.data();
    if (l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date) {
      leaveByEmp.set(l.employeeId, { id: d.id, ...l });
    }
  }

  const logsByEmp = new Map();
  for (const d of logSnap.docs) {
    const l = d.data();
    if (!l.employeeId) continue;
    const ms = Date.parse(l.timestamp);
    if (Number.isNaN(ms)) continue;
    const w = new Date(ms + 7 * 3600_000);
    if (w.toISOString().slice(0, 10) !== date || w.getUTCHours() < cutoffHour) continue;
    if (!logsByEmp.has(l.employeeId)) logsByEmp.set(l.employeeId, []);
    logsByEmp.get(l.employeeId).push({ ...l, type: effectivePunchType(l), min: w.getUTCHours() * 60 + w.getUTCMinutes() });
  }
  for (const arr of logsByEmp.values()) {
    arr.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  }

  const batch = fsDb.batch();
  let newlyVerified = 0;
  let alreadyVerified = 0;
  let hadir = 0;
  let late = 0;
  let incomplete = 0;
  let leaveCount = 0;
  let absent = 0;

  for (const emp of activeEmps) {
    const existing = recByEmp.get(emp.id);
    if (existing) {
      if (existing.status === 'PRESENT') hadir++;
      else if (existing.status === 'LATE') { hadir++; late++; }
      else if (existing.status === 'INCOMPLETE') { hadir++; incomplete++; }
      else if (existing.status === 'SICK' || existing.status === 'IZIN' || existing.status === 'CUTI') leaveCount++;
      else if (existing.status === 'ABSENT') absent++;

      if (!existing.verified) {
        batch.set(
          fsDb.collection('attendance_records').doc(existing.id),
          {
            verified: true,
            verifiedBy: `telegram:${actorId}`,
            verifiedByName: actorName,
            verifiedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
        newlyVerified++;
      } else {
        alreadyVerified++;
      }
      continue;
    }

    const lv = leaveByEmp.get(emp.id);
    const empLogs = logsByEmp.get(emp.id) || [];
    if (dayType !== 'WORKDAY' && !lv && empLogs.length === 0) continue;

    const empSch = resolveEmpSchedule(schedule, emp);
    const empStartMin = getStartMin(empSch);
    const empOutStartMin = getCheckOutStartMin(empSch);
    let clockIn = null;
    let clockOut = null;
    if (empLogs.length > 0) {
      const explicitIn = empLogs.find((t) => t.type === 'CLOCK_IN');
      clockIn = (explicitIn || empLogs[0]).timestamp;
      const explicitOut = [...empLogs].reverse().find((t) => t.type === 'CLOCK_OUT');
      if (explicitOut) {
        clockOut = explicitOut.timestamp;
      } else {
        const firstOutWin = empLogs.find((t) => t.type === 'PUNCH' && t.min >= empOutStartMin);
        if (firstOutWin) clockOut = firstOutWin.timestamp;
      }
    }

    let status = 'PENDING';
    let lateMinutes = 0;
    let workedMinutes = 0;
    if (lv && !clockIn) {
      status = lv.type === 'SAKIT' ? 'SICK' : lv.type === 'IZIN' ? 'IZIN' : 'CUTI';
      leaveCount++;
    } else if (!clockIn && !clockOut) {
      status = dayType === 'WORKDAY' ? 'ABSENT' : 'OFF';
      if (status === 'ABSENT') absent++;
    } else {
      const inW = new Date(Date.parse(clockIn) + 7 * 3600_000);
      const inMin = inW.getUTCHours() * 60 + inW.getUTCMinutes();
      lateMinutes = Math.max(0, inMin - empStartMin - lateTol) > 0 ? Math.max(0, inMin - empStartMin) : 0;
      if (!clockOut) {
        status = date < today ? 'INCOMPLETE' : lateMinutes > 0 ? 'LATE' : 'PRESENT';
        if (status === 'INCOMPLETE') incomplete++;
        else if (status === 'LATE') late++;
        hadir++;
      } else {
        workedMinutes = Math.max(0, Math.round((Date.parse(clockOut) - Date.parse(clockIn)) / 60_000));
        status = lateMinutes > 0 ? 'LATE' : 'PRESENT';
        if (status === 'LATE') late++;
        hadir++;
      }
    }

    const recId = `${emp.id}_${date}`;
    batch.set(
      fsDb.collection('attendance_records').doc(recId),
      {
        id: recId,
        employeeId: emp.id,
        employeeName: emp.fullName,
        departmentId: emp.departmentId || '',
        date,
        dayType,
        status,
        clockIn,
        clockOut,
        otStart: null,
        otEnd: null,
        lateMinutes,
        earlyLeaveMinutes: 0,
        workedMinutes,
        otMinutes: 0,
        leaveRequestId: lv?.id || null,
        correctionIds: [],
        logIds: empLogs.map((l) => l.id).filter(Boolean),
        verified: true,
        verifiedBy: `telegram:${actorId}`,
        verifiedByName: actorName,
        verifiedAt: FieldValue.serverTimestamp(),
        computedAt: nowIso,
      },
      { merge: true },
    );
    newlyVerified++;
  }

  if (newlyVerified > 0) {
    await batch.commit();
  }

  await fsDb.collection('hr_audit_logs').add({
    at: FieldValue.serverTimestamp(),
    actorId: `telegram:${actorId}`,
    actorName,
    actorRole: 'OWNER',
    action: 'ATTENDANCE_VERIFY',
    entity: 'attendance_records',
    entityId: date,
    summary: `Absensi ${date} diverifikasi via Telegram (${newlyVerified} baru diverifikasi, ${alreadyVerified} sudah terverifikasi, ${incomplete} belum tap pulang)`,
    meta: null,
  }).catch(() => undefined);

  return { date, hhmm, newlyVerified, alreadyVerified, total: newlyVerified + alreadyVerified, hadir, late, incomplete, leaveCount, absent };
}

const MAIN_SETTINGS_TTL_MS = 5 * 60_000;
let mainSettingsCache = null;
let mainSettingsFetchedAt = 0;

async function getCachedMainSettings(fsDb) {
  const now = Date.now();
  if (mainSettingsCache && now - mainSettingsFetchedAt < MAIN_SETTINGS_TTL_MS) return mainSettingsCache;
  const snap = await fsDb.collection('hr_settings').doc('main').get().catch(() => null);
  mainSettingsCache = snap?.exists ? snap.data() || {} : {};
  mainSettingsFetchedAt = now;
  return mainSettingsCache;
}

const SCH_HOL_TTL_MS = 10 * 60_000;
let schHolCache = null;
let schHolFetchedAt = 0;

async function getCachedScheduleAndHolidays(fsDb) {
  const now = Date.now();
  if (schHolCache && now - schHolFetchedAt < SCH_HOL_TTL_MS) return schHolCache;
  const [schSnap, holSnap] = await Promise.all([
    fsDb.collection('work_schedules').where('isDefault', '==', true).limit(1).get().catch(() => null),
    fsDb.collection('hr_settings').doc('holidays').get().catch(() => null),
  ]);
  const schedule = schSnap && !schSnap.empty ? schSnap.docs[0].data() : { startTime: '09:00', endTime: '21:00', workDays: [1, 2, 3, 4, 5, 6] };
  const holidays = holSnap?.exists ? (holSnap.data().items || []) : [];
  schHolCache = { schedule, holidays };
  schHolFetchedAt = now;
  return schHolCache;
}

function startTelegramScheduler(fsDb) {
  const sentMemory = new Set();

  const check = async () => {
    try {
      if (!String(process.env.TELEGRAM_BOT_TOKEN || '').trim()) return;
      const settings = await getCachedMainSettings(fsDb);
      const tg = settings.telegram;
      if (!tg || !tg.enabled) return;

      const { date, hhmm, dow } = getWibNow();
      const { schedule, holidays } = await getCachedScheduleAndHolidays(fsDb);
      if (!tg.includeHolidays) {
        const workDays = schedule.workDays || [1, 2, 3, 4, 5, 6];
        if (!workDays.includes(dow) || holidays.some((h) => h.date === date)) return;
      }

      const targets = [];
      if (tg.morningEnabled && tg.morningTime === hhmm) targets.push('morning');
      if (tg.eveningEnabled && tg.eveningTime === hhmm) targets.push('evening');
      const send07Prompt = hhmm === '07:00';

      const { empInfoById } = await getCachedEmployeeMaps(fsDb);
      const minToHhmmStr = (m) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(((m % 1440) + 1440) % 1440 % 60).padStart(2, '0')}`;
      const dueOutEmps = [];
      for (const [empId, info] of empInfoById.entries()) {
        if (!info.active || info.attendanceMethod !== 'TELEGRAM' || !info.telegramChatId) continue;
        const empOutMin = getCheckOutStartMin(resolveEmpSchedule(schedule, info));
        if (minToHhmmStr(empOutMin) === hhmm) dueOutEmps.push({ empId, info, empOutMin });
      }

      if (!targets.length && !send07Prompt && !dueOutEmps.length) return;

      const stateRef = fsDb.collection('hr_settings').doc('telegram_state');
      const stateSnap = await stateRef.get().catch(() => null);
      const stateData = stateSnap?.exists ? stateSnap.data() || {} : {};

      for (const kind of targets) {
        const key = `${date}_${kind}`;
        if (sentMemory.has(key) || stateData[key]) continue;
        sentMemory.add(key);
        const text = await buildDailyTelegramReport(fsDb, kind, settings);
        await sendTelegramMessage(text, tg.chatId, {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: `✅ Verifikasi Absensi (${date})`, callback_data: `mgr_att_ver:${date}` }]] },
        });
        await stateRef.set({ [key]: new Date().toISOString() }, { merge: true }).catch(() => undefined);
        console.log(`[Telegram] Laporan ${kind} (${date} ${hhmm} WIB) terkirim.`);
      }

      if (send07Prompt) {
        const promptKey = `${date}_tg_prompt_0700`;
        if (!sentMemory.has(promptKey) && !stateData[promptKey]) {
          sentMemory.add(promptKey);
          const lvSnap = await fsDb.collection('leave_requests').where('endDate', '>=', date).get().catch(() => null);
          const onLeaveIds = new Set(
            (lvSnap ? lvSnap.docs.map((d) => d.data()) : [])
              .filter((l) => l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date)
              .map((l) => l.employeeId),
          );
          let sent = 0;
          for (const [empId, info] of empInfoById.entries()) {
            if (!info.active || info.attendanceMethod !== 'TELEGRAM' || !info.telegramChatId || onLeaveIds.has(empId)) continue;
            const msg = [
              `☀️ <b>Selamat pagi, ${escHtml(info.name)}!</b>`,
              `📅 ${escHtml(fmtIndoDate(date))}`,
              '',
              'Silakan tekan tombol di bawah saat sudah tiba di tempat kerja untuk mencatat absen masuk:',
            ].join('\n');
            await sendTelegramMessage(msg, info.telegramChatId, {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: '🟢 Tap Absen Masuk Sekarang', callback_data: 'emp_tap:PUNCH' }]] },
            }).catch((e) => console.error(`[Telegram] Gagal kirim prompt 07:00 ke ${info.name}:`, formatErr(e)));
            sent++;
          }
          await stateRef.set({ [promptKey]: new Date().toISOString() }, { merge: true }).catch(() => undefined);
          if (sent > 0) console.log(`[Telegram] Prompt absen pagi 07:00 WIB terkirim ke ${sent} karyawan Telegram.`);
        }
      }

      if (dueOutEmps.length > 0) {
        const pendingOut = dueOutEmps.filter(({ empId }) => {
          const k = `${date}_tg_out_${empId}`;
          return !sentMemory.has(k) && !stateData[k];
        });
        if (pendingOut.length > 0) {
          const cutoffHour = Number(settings?.dayCutoffHour ?? 5);
          const dayStartUtcIso = new Date(Date.parse(`${date}T00:00:00+07:00`)).toISOString();
          const [recSnap, logSnap, lvSnap] = await Promise.all([
            fsDb.collection('attendance_records').where('date', '==', date).get().catch(() => null),
            fsDb.collection('attendance_logs').where('timestamp', '>=', dayStartUtcIso).get().catch(() => null),
            fsDb.collection('leave_requests').where('endDate', '>=', date).get().catch(() => null),
          ]);
          const recByEmp = new Map((recSnap ? recSnap.docs : []).map((d) => [d.data().employeeId, d.data()]));
          const onLeaveIds = new Set(
            (lvSnap ? lvSnap.docs.map((d) => d.data()) : [])
              .filter((l) => l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date)
              .map((l) => l.employeeId),
          );
          const logsByEmp = new Map();
          for (const d of (logSnap ? logSnap.docs : [])) {
            const l = d.data();
            if (!l.employeeId) continue;
            const ms = Date.parse(l.timestamp);
            if (Number.isNaN(ms)) continue;
            const w = new Date(ms + 7 * 3600_000);
            if (w.toISOString().slice(0, 10) !== date || w.getUTCHours() < cutoffHour) continue;
            if (!logsByEmp.has(l.employeeId)) logsByEmp.set(l.employeeId, []);
            logsByEmp.get(l.employeeId).push({ type: effectivePunchType(l), min: w.getUTCHours() * 60 + w.getUTCMinutes() });
          }

          const statePatch = {};
          let sentOut = 0;
          for (const { empId, info, empOutMin } of pendingOut) {
            const k = `${date}_tg_out_${empId}`;
            sentMemory.add(k);
            statePatch[k] = new Date().toISOString();
            if (onLeaveIds.has(empId)) continue;
            const rec = recByEmp.get(empId);
            const empLogs = logsByEmp.get(empId) || [];
            const hasIn = Boolean(rec?.clockIn) || empLogs.some((t) => t.type === 'CLOCK_IN' || (t.type === 'PUNCH' && t.min < empOutMin));
            const hasOut = Boolean(rec?.clockOut) || empLogs.some((t) => t.type === 'CLOCK_OUT' || (t.type === 'PUNCH' && t.min >= empOutMin));
            if (!hasIn || hasOut) continue;

            const msg = [
              `🕔 <b>Waktunya absen pulang, ${escHtml(info.name)}!</b>`,
              `📅 ${escHtml(fmtIndoDate(date))} · 🕒 ${escHtml(hhmm)} WIB`,
              '',
              'Sesi absen pulang sudah dibuka. Silakan tekan tombol di bawah untuk mencatat absen pulang:',
            ].join('\n');
            await sendTelegramMessage(msg, info.telegramChatId, {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: '🔵 Tap Absen Pulang Sekarang', callback_data: 'emp_tap:PUNCH' }]] },
            }).catch((e) => console.error(`[Telegram] Gagal kirim prompt pulang ke ${info.name}:`, formatErr(e)));
            sentOut++;
          }
          if (Object.keys(statePatch).length > 0) {
            await stateRef.set(statePatch, { merge: true }).catch(() => undefined);
          }
          if (sentOut > 0) console.log(`[Telegram] Prompt absen pulang (${hhmm} WIB) terkirim ke ${sentOut} karyawan Telegram.`);
        }
      }
    } catch (err) {
      console.error('[Telegram] Gagal kirim laporan terjadwal:', formatErr(err));
    }
  };
  setInterval(() => void check(), 30_000);
}

const TELEGRAM_MENU_KEYBOARD = {
  keyboard: [
    [{ text: '/laporan' }, { text: '/pagi' }],
    [{ text: '/absensi' }, { text: '/lembur' }],
    [{ text: '/verifikasi' }, { text: '/pengumuman' }],
    [{ text: '/status' }, { text: '/help' }],
  ],
  resize_keyboard: true,
};

const EMPLOYEE_MENU_KEYBOARD = {
  keyboard: [
    [{ text: '/cekabsen' }, { text: '/menu' }],
    [{ text: '/ajukanlembur' }, { text: '/ajukanizin' }],
    [{ text: '/riwayatlembur' }, { text: '/riwayatizin' }],
  ],
  resize_keyboard: true,
};

const EMPLOYEE_TG_ATT_MENU_KEYBOARD = {
  keyboard: [
    [{ text: '/absen' }, { text: '/cekabsen' }, { text: '/menu' }],
    [{ text: '/ajukanlembur' }, { text: '/ajukanizin' }],
    [{ text: '/riwayatlembur' }, { text: '/riwayatizin' }],
  ],
  resize_keyboard: true,
};

function startTelegramBotListener(fsDb) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return;

  let offset = 0;
  let running = true;

  const isAllowedChat = (chatId, settings) => {
    const allowed = new Set(
      [
        process.env.TELEGRAM_CHAT_ID,
        ...(String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').split(',')),
        settings?.telegram?.chatId,
      ]
        .map((x) => String(x || '').trim())
        .filter(Boolean),
    );
    return allowed.has(String(chatId));
  };

  const tryAutoRegisterEmployee = async (chatId, inputText) => {
    const q = inputText.replace(/^\/daftar\s+/i, '').trim().toLowerCase();
    if (q.length < 2) {
      await sendTelegramMessage('Ketik nama depan, nama lengkap, atau ID karyawan Anda (contoh: Iwan atau HMP-0004).', String(chatId));
      return;
    }
    const empSnap = await fsDb.collection('employees').get();
    const active = empSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((e) => e.active !== false);

    const normQPin = normPin(q);
    let matches = active.filter(
      (e) =>
        String(e.code || '').toLowerCase() === q ||
        (normQPin && normPin(e.fingerprintId || '') === normQPin) ||
        String(e.fullName || '').trim().toLowerCase() === q,
    );
    if (matches.length === 0) {
      const firstMatches = active.filter((e) => String(e.fullName || '').trim().toLowerCase().split(/\s+/)[0] === q);
      matches = firstMatches.length > 0 ? firstMatches : active.filter((e) => String(e.fullName || '').toLowerCase().includes(q));
    }

    if (matches.length === 0) {
      await sendTelegramMessage(`Nama "${inputText.trim()}" tidak ditemukan di data karyawan aktif.\nCoba ketik nama lengkap atau ID karyawan Anda (contoh: HMP-0001).`, String(chatId));
      return;
    }
    if (matches.length > 1) {
      const list = matches.slice(0, 8).map((m) => `• ${m.fullName} (ketik: ${m.code})`).join('\n');
      await sendTelegramMessage(`Ditemukan ${matches.length} karyawan bernama "${inputText.trim()}". Ketik nama lengkap atau ID karyawan Anda:\n${list}`, String(chatId));
      return;
    }

    const emp = matches[0];
    const cleanChatId = String(chatId).trim();
    // 1 Chat ID = 1 karyawan: lepas tautan dari karyawan lama yang memakai chatId ini
    const prevOwners = empSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((e) => e.id !== emp.id && String(e.telegramChatId || '').trim() === cleanChatId);
    for (const prev of prevOwners) {
      await fsDb.collection('employees').doc(prev.id).set(
        { telegramChatId: null, telegramLinkedAt: null, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }

    await fsDb.collection('employees').doc(emp.id).set(
      {
        telegramChatId: cleanChatId,
        telegramLinkedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    empCache = null;
    await fsDb.collection('hr_audit_logs').add({
      at: FieldValue.serverTimestamp(),
      actorId: `telegram:${cleanChatId}`,
      actorName: emp.fullName || emp.code,
      actorRole: 'EMPLOYEE',
      action: 'TELEGRAM_SELF_LINK',
      entity: 'employees',
      entityId: emp.id,
      summary: prevOwners.length
        ? `Karyawan ${emp.fullName} (${emp.code}) menautkan Telegram Chat ID secara mandiri (menggantikan ${prevOwners.map((p) => p.fullName || p.code).join(', ')})`
        : `Karyawan ${emp.fullName} (${emp.code}) menautkan Telegram Chat ID secara mandiri via bot`,
      meta: null,
    }).catch(() => undefined);

    const movedNote = prevOwners.length
      ? `\nℹ️ Tautan lama (${prevOwners.map((p) => p.fullName || p.code).join(', ')}) otomatis dilepas (1 Chat ID = 1 karyawan).`
      : '';
    const kb = emp.attendanceMethod === 'TELEGRAM' ? EMPLOYEE_TG_ATT_MENU_KEYBOARD : EMPLOYEE_MENU_KEYBOARD;
    await sendTelegramMessage(
      `✅ Terdaftar! Halo ${emp.fullName} (${emp.code}).\nMulai sekarang notifikasi tap masuk, pulang, & lembur Anda akan dikirim ke Telegram ini.${movedNote}\n\nKetik /menu untuk membuka menu pengajuan & riwayat.`,
      cleanChatId,
      { reply_markup: kb },
    );
    console.log(`[TelegramBot] Auto-daftar: ${emp.fullName} (${emp.code}) → chatId=${cleanChatId}`);
  };

  const otDrafts = new Map();
  const leaveDrafts = new Map();

  const tgTapCooldown = new Map();

  const sendEmployeeMenu = async (chatId, emp) => {
    const canTgAbsen = emp.attendanceMethod === 'TELEGRAM';
    const text = [
      `👋 Halo <b>${escHtml(emp.fullName)}</b> (${escHtml(emp.code)}) — Menu Karyawan:`,
      '',
      ...(canTgAbsen ? ['• /absen — Tap absen masuk / pulang via Telegram'] : []),
      '• /cekabsen — Cek status absen masuk &amp; pulang hari ini',
      '• /ajukanlembur — Ajukan lembur (pilih jam &amp; keterangan)',
      '• /ajukanizin — Ajukan Izin, Sakit, atau Cuti',
      '• /riwayatlembur — Lihat riwayat pengajuan lembur Anda',
      '• /riwayatizin — Lihat riwayat izin, sakit, &amp; cuti Anda',
    ].join('\n');
    await sendTelegramMessage(text, String(chatId), {
      parse_mode: 'HTML',
      reply_markup: canTgAbsen ? EMPLOYEE_TG_ATT_MENU_KEYBOARD : EMPLOYEE_MENU_KEYBOARD,
    });
  };

  const findActiveApprovedOvertime = async (employeeId, nowIso) => {
    const { date } = getWibNow();
    const yesterday = addDaysStr(date, -1);
    const snap = await fsDb.collection('overtime_requests').where('employeeId', '==', employeeId).get().catch(() => null);
    if (!snap) return null;
    return snap.docs
      .map((d) => d.data())
      .find(
        (o) =>
          o.status === 'APPROVED' &&
          o.date >= yesterday &&
          o.overtimeSchedule &&
          nowIso >= o.overtimeSchedule.checkInStart &&
          nowIso <= o.overtimeSchedule.checkOutEnd,
      ) || null;
  };

  const sendTelegramTapPrompt = async (chatId, emp) => {
    if (emp.attendanceMethod !== 'TELEGRAM') {
      await sendTelegramMessage(
        '❌ Absensi Anda diatur menggunakan mesin fingerprint X100-C. Silakan tap jari di mesin.',
        String(chatId),
        { reply_markup: EMPLOYEE_MENU_KEYBOARD },
      );
      return;
    }
    const nowIso = new Date().toISOString();
    const { hhmm, date } = getWibNow();
    const [schHol, activeOt] = await Promise.all([
      getCachedScheduleAndHolidays(fsDb),
      findActiveApprovedOvertime(emp.id, nowIso),
    ]);
    const empSch = resolveEmpSchedule(schHol.schedule, emp);
    const outStartMin = getCheckOutStartMin(empSch);
    const w = new Date(Date.now() + 7 * 3600_000);
    const nowMin = w.getUTCHours() * 60 + w.getUTCMinutes();
    const isOutWin = nowMin >= outStartMin;
    const label = activeOt
      ? '🌙 Tap Absen Lembur Sekarang'
      : isOutWin
        ? '🔵 Tap Absen Pulang Sekarang'
        : '🟢 Tap Absen Masuk Sekarang';
    const otInfo = activeOt ? `\n🌙 Lembur aktif: <b>${escHtml(activeOt.requestNo)}</b> (${escHtml(activeOt.plannedStart)}–${escHtml(activeOt.plannedEnd)} WIB)` : '';
    await sendTelegramMessage(
      `📍 <b>Absensi Telegram — ${escHtml(emp.fullName)}</b>\n📅 ${escHtml(fmtIndoDate(date))} · 🕒 ${escHtml(hhmm)} WIB${otInfo}\n\nTekan tombol di bawah untuk mencatat absensi:`,
      String(chatId),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: label, callback_data: 'emp_tap:PUNCH' }]],
        },
      },
    );
  };

  const recordTelegramTap = async (chatId, emp) => {
    if (emp.attendanceMethod !== 'TELEGRAM') {
      await sendTelegramMessage('❌ Absensi Anda wajib menggunakan mesin fingerprint X100-C.', String(chatId));
      return;
    }
    const lastMs = tgTapCooldown.get(emp.id) || 0;
    if (Date.now() - lastMs < 60_000) {
      await sendTelegramMessage('⏳ Anda baru saja melakukan tap absen. Tunggu 1 menit sebelum tap lagi.', String(chatId));
      return;
    }
    tgTapCooldown.set(emp.id, Date.now());
    const nowIso = new Date().toISOString();
    const fp = normPin(emp.fingerprintId || emp.code);
    const id = buildEventId('TELEGRAM-BOT', fp, nowIso, 'PUNCH');
    await fsDb.collection('attendance_logs').doc(id).create({
      id,
      deviceId: 'TELEGRAM-BOT',
      fingerprintId: fp,
      employeeId: emp.id,
      type: 'PUNCH',
      timestamp: nowIso,
      source: 'API',
      rawStatus: 'TG',
      note: 'Absen via Telegram',
      createdBy: 'telegram-bot',
      receivedAt: FieldValue.serverTimestamp(),
    });
    const [schHol, activeOt] = await Promise.all([
      getCachedScheduleAndHolidays(fsDb),
      findActiveApprovedOvertime(emp.id, nowIso),
    ]);
    const empSch = resolveEmpSchedule(schHol.schedule, emp);
    const outStartMin = getCheckOutStartMin(empSch);
    const w = new Date(Date.parse(nowIso) + 7 * 3600_000);
    const tapMin = w.getUTCHours() * 60 + w.getUTCMinutes();
    const tapDate = w.toISOString().slice(0, 10);
    const tapHhmm = fmtWibTime(nowIso);
    const isOut = tapMin >= outStartMin;
    const msgLines = activeOt
      ? [
          '🌙 <b>Absen Lembur Telegram Tercatat</b>',
          '',
          `Halo <b>${escHtml(emp.fullName)}</b>, absen lembur Anda sudah tercatat.`,
          `📅 ${escHtml(fmtIndoDate(tapDate))}`,
          `🕒 Pukul <b>${escHtml(tapHhmm)} WIB</b>`,
          `📄 No. Lembur: <b>${escHtml(activeOt.requestNo)}</b>`,
        ]
      : [
          isOut ? '🔵 <b>Absen Pulang Telegram Tercatat</b>' : '🟢 <b>Absen Masuk Telegram Tercatat</b>',
          '',
          `Halo <b>${escHtml(emp.fullName)}</b>, ${isOut ? 'absen pulang' : 'absen masuk'} Anda sudah tercatat.`,
          `📅 ${escHtml(fmtIndoDate(tapDate))}`,
          `🕒 Pukul <b>${escHtml(tapHhmm)} WIB</b>`,
        ];
    await sendTelegramMessage(
      msgLines.join('\n'),
      String(chatId),
      { parse_mode: 'HTML', reply_markup: EMPLOYEE_TG_ATT_MENU_KEYBOARD },
    );
    console.log(`[TelegramAbsen] ${emp.fullName} (${emp.code}) tap ${activeOt ? `LEMBUR (${activeOt.requestNo})` : isOut ? 'PULANG' : 'MASUK'} pukul ${tapHhmm} WIB`);
  };

  const sendEmployeeAttendanceStatus = async (chatId, emp) => {
    const { date, hhmm } = getWibNow();
    const dayStartUtcIso = new Date(Date.parse(`${date}T00:00:00+07:00`)).toISOString();
    const [settings, schHol, recSnap, logSnap, leaveSnap] = await Promise.all([
      getCachedMainSettings(fsDb),
      getCachedScheduleAndHolidays(fsDb),
      fsDb.collection('attendance_records').where('employeeId', '==', emp.id).get().catch(() => null),
      fsDb.collection('attendance_logs').where('timestamp', '>=', dayStartUtcIso).get().catch(() => null),
      fsDb.collection('leave_requests').where('employeeId', '==', emp.id).get().catch(() => null),
    ]);

    const cutoffHour = Number(settings?.dayCutoffHour ?? 5);
    const { schedule } = schHol;
    const checkOutStartMin = getCheckOutStartMin(resolveEmpSchedule(schedule, emp));
    const rec = recSnap ? recSnap.docs.map((d) => d.data()).find((r) => r.date === date) || null : null;
    const lv = leaveSnap
      ? leaveSnap.docs
          .map((d) => d.data())
          .find((l) => l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date) || null
      : null;

    const empPin = normPin(emp.fingerprintId || '');
    const todayTaps = logSnap
      ? logSnap.docs
          .map((d) => d.data())
          .filter((l) => {
            const matchEmp = l.employeeId === emp.id || (!l.employeeId && empPin && normPin(l.fingerprintId) === empPin);
            if (!matchEmp) return false;
            const ms = Date.parse(l.timestamp);
            if (Number.isNaN(ms)) return false;
            const w = new Date(ms + 7 * 3600_000);
            return w.toISOString().slice(0, 10) === date && w.getUTCHours() >= cutoffHour;
          })
          .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
      : [];

    let clockIn = rec?.clockIn || null;
    let clockOut = rec?.clockOut || null;
    if (!clockIn && todayTaps.length > 0) {
      const explicitIn = todayTaps.find((t) => effectivePunchType(t) === 'CLOCK_IN');
      clockIn = (explicitIn || todayTaps[0]).timestamp;
    }
    if (!clockOut && todayTaps.length > 0) {
      const explicitOut = [...todayTaps].reverse().find((t) => effectivePunchType(t) === 'CLOCK_OUT');
      if (explicitOut) {
        clockOut = explicitOut.timestamp;
      } else {
        const firstOutWin = todayTaps.find((t) => {
          if (effectivePunchType(t) !== 'PUNCH') return false;
          const w = new Date(Date.parse(t.timestamp) + 7 * 3600_000);
          return w.getUTCHours() * 60 + w.getUTCMinutes() >= checkOutStartMin;
        });
        if (firstOutWin) clockOut = firstOutWin.timestamp;
      }
    }

    const lines = [
      '📋 <b>Status Absensi Hari Ini</b>',
      '',
      `👤 <b>${escHtml(emp.fullName)}</b> (${escHtml(emp.code)})`,
      `📅 ${escHtml(fmtIndoDate(date))} · Pukul <b>${escHtml(hhmm)} WIB</b>`,
      '',
    ];

    if (lv) {
      lines.push(`📝 Status: <b>${escHtml(lv.type)} (Disetujui)</b>`);
    } else {
      lines.push(
        clockIn
          ? `🟢 Absen Masuk: <b>Sudah (${escHtml(fmtWibTime(clockIn))} WIB)</b>`
          : '⏳ Absen Masuk: <b>Belum tercatat</b>',
      );
      lines.push(
        clockOut
          ? `🔵 Absen Pulang: <b>Sudah (${escHtml(fmtWibTime(clockOut))} WIB)</b>`
          : '⏳ Absen Pulang: <b>Belum tercatat</b>',
      );
      lines.push('');
      if (clockIn && clockOut) {
        lines.push('✅ Absensi Anda hari ini sudah lengkap. Terima kasih!');
      } else if (clockIn) {
        lines.push('ℹ️ Anda sudah absen masuk. Jangan lupa absen pulang saat selesai kerja ya.');
      } else {
        lines.push('ℹ️ Anda belum melakukan absen masuk hari ini.');
      }
    }

    await sendTelegramMessage(lines.join('\n'), String(chatId), {
      parse_mode: 'HTML',
      reply_markup: EMPLOYEE_MENU_KEYBOARD,
    });
  };

  const sendEmployeeOvertimeHistory = async (chatId, emp) => {
    const snap = await fsDb.collection('overtime_requests').where('employeeId', '==', emp.id).get();
    const list = snap.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.requestNo || '').localeCompare(String(a.requestNo || '')))
      .slice(0, 10);
    if (list.length === 0) {
      await sendTelegramMessage(`🕒 Riwayat Lembur — ${emp.fullName}\nBelum ada pengajuan lembur.`, String(chatId));
      return;
    }
    const lines = [`🕒 Riwayat Lembur (${list.length} terbaru) — ${emp.fullName}:`];
    for (const o of list) {
      const icon = o.status === 'APPROVED' ? '✅' : o.status === 'REJECTED' ? '❌' : '⏳';
      const att = o.attendanceStatus ? ` · ${o.attendanceStatus}` : '';
      const act = o.actualStart || o.actualEnd ? ` (aktual ${fmtWibTime(o.actualStart)}–${fmtWibTime(o.actualEnd)})` : '';
      lines.push(`${icon} ${o.date} · ${o.plannedStart}–${o.plannedEnd} [${o.status}${att}]${act}`);
    }
    await sendTelegramMessage(lines.join('\n'), String(chatId));
  };

  const sendEmployeeLeaveHistory = async (chatId, emp) => {
    const snap = await fsDb.collection('leave_requests').where('employeeId', '==', emp.id).get();
    const list = snap.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')))
      .slice(0, 10);
    if (list.length === 0) {
      await sendTelegramMessage(`📄 Riwayat Izin/Sakit/Cuti — ${emp.fullName}\nBelum ada pengajuan.`, String(chatId));
      return;
    }
    const lines = [`📄 Riwayat Izin/Sakit/Cuti (${list.length} terbaru) — ${emp.fullName}:`];
    for (const l of list) {
      const icon = l.status === 'APPROVED' ? '✅' : l.status === 'REJECTED' ? '❌' : '⏳';
      const range = l.endDate && l.endDate !== l.startDate ? `${l.startDate} s.d. ${l.endDate}` : l.startDate;
      lines.push(`${icon} ${l.type} · ${range} (${l.workingDays || 1} hr) [${l.status}]`);
    }
    await sendTelegramMessage(lines.join('\n'), String(chatId));
  };

  const startLeaveWizard = async (chatId) => {
    const emp = await findEmpByChatId(chatId);
    if (!emp) {
      await sendTelegramMessage(
        'Akun Telegram Anda belum tertaut ke data karyawan.\nKetik nama depan/lengkap Anda dulu (contoh: Iwan) untuk mendaftar.',
        String(chatId),
      );
      return;
    }
    otDrafts.delete(String(chatId));
    leaveDrafts.set(String(chatId), { step: 'TYPE', emp, type: 'IZIN', startDate: '', endDate: '' });
    await sendTelegramMessage(
      `📋 Pengajuan Izin / Sakit / Cuti — ${emp.fullName} (${emp.code})\nPilih kategori pengajuan:`,
      String(chatId),
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🤒 Sakit', callback_data: 'lv_type:SAKIT' },
              { text: '📝 Izin', callback_data: 'lv_type:IZIN' },
              { text: '🌴 Cuti', callback_data: 'lv_type:CUTI' },
            ],
            [{ text: '❌ Batal', callback_data: 'lv_cancel' }],
          ],
        },
      },
    );
  };

  const submitLeaveDraft = async (chatId, draft, reason) => {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) {
      await sendTelegramMessage('Keterangan/alasan minimal 5 karakter. Silakan ketik ulang:', String(chatId));
      return;
    }
    const id = `LV-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();
    const subMap = { SAKIT: 'SAKIT_TANPA_SURAT', IZIN: 'IZIN_PRIBADI', CUTI: 'CUTI_TAHUNAN' };
    let workingDays = 0;
    let cur = draft.startDate;
    while (cur <= draft.endDate && workingDays < 31) {
      const dow = new Date(`${cur}T00:00:00Z`).getUTCDay();
      if (dow !== 0) workingDays++;
      cur = addDaysStr(cur, 1);
    }
    if (workingDays <= 0) workingDays = 1;

    await fsDb.collection('leave_requests').doc(id).set({
      id,
      employeeId: draft.emp.id,
      employeeName: draft.emp.fullName,
      departmentId: draft.emp.departmentId || '',
      type: draft.type,
      subType: subMap[draft.type] || 'IZIN_PRIBADI',
      startDate: draft.startDate,
      endDate: draft.endDate,
      workingDays,
      reason: cleanReason,
      attachmentUrl: null,
      attachmentName: null,
      requestedBy: `telegram:${chatId}`,
      requestedByName: draft.emp.fullName,
      requestedByRole: 'EMPLOYEE',
      status: 'PENDING',
      history: [{ at: nowIso, by: `telegram:${chatId}`, byName: draft.emp.fullName, role: 'EMPLOYEE', action: 'REQUESTED', note: cleanReason }],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await fsDb.collection('hr_audit_logs').add({
      at: FieldValue.serverTimestamp(),
      actorId: `telegram:${chatId}`,
      actorName: draft.emp.fullName,
      actorRole: 'EMPLOYEE',
      action: 'LEAVE_REQUEST',
      entity: 'leave_requests',
      entityId: id,
      summary: `Pengajuan ${draft.type} ${draft.emp.fullName} (${draft.startDate}–${draft.endDate}) via Telegram: ${cleanReason}`,
      meta: null,
    }).catch(() => undefined);

    leaveDrafts.delete(String(chatId));
    const range = draft.endDate !== draft.startDate ? `${draft.startDate} s.d. ${draft.endDate}` : draft.startDate;
    await sendTelegramMessage(
      `✅ Pengajuan ${draft.type} terkirim!\n👤 ${draft.emp.fullName}\n📅 ${range} (${workingDays} hari kerja)\n💬 ${cleanReason}\n\nMenunggu persetujuan HR/Owner.`,
      String(chatId),
    );
  };

  const findEmpByChatId = async (chatId) => {
    const cleanChatId = String(chatId || '').trim();
    if (!cleanChatId) return null;
    const snap = await fsDb.collection('employees').where('telegramChatId', '==', cleanChatId).get();
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return resolveLatestTelegramOwners(rows).empByChatId.get(cleanChatId) || null;
  };

  const addDaysStr = (dateStr, n) => {
    const ms = Date.parse(`${dateStr}T00:00:00Z`) + n * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  };

  const hhmmToMin = (t) => {
    const [h, m] = String(t).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };

  const startOtWizard = async (chatId) => {
    const emp = await findEmpByChatId(chatId);
    if (!emp) {
      await sendTelegramMessage(
        'Akun Telegram Anda belum tertaut ke data karyawan.\nKetik nama depan/lengkap Anda dulu (contoh: Iwan) untuk mendaftar, lalu ketik /ajukanlembur lagi.',
        String(chatId),
      );
      return;
    }
    const today = getWibNow().date;
    const tomorrow = addDaysStr(today, 1);
    otDrafts.set(String(chatId), { step: 'DATE', emp, date: today, plannedStart: '', plannedEnd: '' });
    await sendTelegramMessage(
      `📝 Pengajuan Lembur — ${emp.fullName} (${emp.code})\nPilih tanggal lembur:`,
      String(chatId),
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: `📅 Hari Ini (${today})`, callback_data: `ot_date:${today}` },
              { text: `📅 Besok (${tomorrow})`, callback_data: `ot_date:${tomorrow}` },
            ],
            [{ text: '❌ Batal', callback_data: 'ot_cancel' }],
          ],
        },
      },
    );
  };

  const submitOtDraft = async (chatId, draft, reason) => {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) {
      await sendTelegramMessage('Keterangan/alasan lembur minimal 5 karakter. Silakan ketik ulang:', String(chatId));
      return;
    }
    const s = hhmmToMin(draft.plannedStart);
    const e = hhmmToMin(draft.plannedEnd);
    const plannedMinutes = e > s ? e - s : e + 1440 - s;
    const id = `OT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const requestNo = `OT-${draft.date.replace(/-/g, '')}-${String(Math.floor(Math.random() * 900) + 100)}`;
    const nowIso = new Date().toISOString();

    await fsDb.collection('overtime_requests').doc(id).set({
      id,
      requestNo,
      employeeId: draft.emp.id,
      employeeName: draft.emp.fullName,
      departmentId: draft.emp.departmentId || '',
      date: draft.date,
      plannedStart: draft.plannedStart,
      plannedEnd: draft.plannedEnd,
      plannedMinutes,
      reason: cleanReason,
      requestedBy: `telegram:${chatId}`,
      requestedByName: draft.emp.fullName,
      requestedByRole: 'EMPLOYEE',
      status: 'PENDING',
      verification: 'NONE',
      payrollRunId: null,
      history: [{ at: nowIso, by: `telegram:${chatId}`, byName: draft.emp.fullName, role: 'EMPLOYEE', action: 'REQUESTED', note: cleanReason }],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await fsDb.collection('hr_audit_logs').add({
      at: FieldValue.serverTimestamp(),
      actorId: `telegram:${chatId}`,
      actorName: draft.emp.fullName,
      actorRole: 'EMPLOYEE',
      action: 'OVERTIME_REQUEST',
      entity: 'overtime_requests',
      entityId: id,
      summary: `Lembur ${draft.emp.fullName} ${draft.date} ${draft.plannedStart}–${draft.plannedEnd} diajukan via Telegram (${requestNo})`,
      meta: null,
    }).catch(() => undefined);

    otDrafts.delete(String(chatId));
    await sendTelegramMessage(
      `✅ Pengajuan lembur terkirim (${requestNo})!\n👤 ${draft.emp.fullName}\n📅 ${draft.date} · ${draft.plannedStart}–${draft.plannedEnd}\n💬 ${cleanReason}\n\nMenunggu persetujuan Owner.`,
      String(chatId),
    );
  };

  const handleCallbackQuery = async (cb) => {
    const cbId = cb?.id;
    const chatId = cb?.message?.chat?.id;
    const messageId = cb?.message?.message_id;
    const data = String(cb?.data || '');
    const actorName = [cb?.from?.first_name, cb?.from?.last_name].filter(Boolean).join(' ') || cb?.from?.username || 'Owner/HR';
    const actorId = String(cb?.from?.id || chatId || '');
    if (cbId) {
      await telegramRequest(token, 'answerCallbackQuery', { callback_query_id: cbId }).catch(() => undefined);
    }
    if (!chatId) return;

    // Keputusan 2-arah dari Grup Owner/HR: Setujui / Tolak Lembur & Izin/Sakit/Cuti
    if (data.startsWith('mgr_')) {
      const settingsSnap = await fsDb.collection('hr_settings').doc('main').get().catch(() => null);
      const settings = settingsSnap?.exists ? settingsSnap.data() || {} : {};
      if (!isAllowedChat(chatId, settings)) {
        await sendTelegramMessage('⛔ Anda tidak memiliki izin untuk menyetujui/menolak pengajuan.', String(chatId));
        return;
      }

      const [actionKey, docId] = data.split(':');
      const nowIso = new Date().toISOString();
      const clearButtons = () =>
        messageId
          ? telegramRequest(token, 'editMessageReplyMarkup', {
              chat_id: chatId,
              message_id: messageId,
              reply_markup: { inline_keyboard: [] },
            }).catch(() => undefined)
          : Promise.resolve();

      if (actionKey === 'mgr_ot_app' || actionKey === 'mgr_ot_rej') {
        const ref = fsDb.collection('overtime_requests').doc(docId);
        const snap = await ref.get();
        if (!snap.exists) {
          await sendTelegramMessage('Pengajuan lembur tidak ditemukan.', String(chatId));
          return;
        }
        const req = snap.data();
        if (req.status !== 'PENDING') {
          await clearButtons();
          await sendTelegramMessage(`ℹ️ Pengajuan ${req.requestNo} sudah berstatus ${req.status}.`, String(chatId));
          return;
        }
        const approved = actionKey === 'mgr_ot_app';
        const decision = approved ? 'APPROVED' : 'REJECTED';
        let overtimeSchedule = null;
        if (approved) {
          const startIso = new Date(`${req.date}T${req.plannedStart}:00+07:00`).toISOString();
          const startMs = Date.parse(startIso);
          const endDate = hhmmToMin(req.plannedEnd) > hhmmToMin(req.plannedStart) ? req.date : addDaysStr(req.date, 1);
          const endIso = new Date(`${endDate}T${req.plannedEnd}:00+07:00`).toISOString();
          const endMs = Date.parse(endIso);
          overtimeSchedule = {
            date: req.date,
            checkInStart: startIso,
            checkInEnd: new Date(startMs + 30 * 60_000 + 59_000).toISOString(),
            checkOutStart: new Date(endMs + 60_000).toISOString(),
            checkOutEnd: new Date(endMs + 360 * 60_000).toISOString(),
          };
        }
        const note = approved ? 'Disetujui via Telegram' : 'Ditolak via Telegram';
        await ref.set(
          {
            status: decision,
            decidedBy: `telegram:${actorId}`,
            decidedByName: actorName,
            decidedAt: nowIso,
            decisionNote: note,
            verification: approved ? 'AWAITING' : 'NONE',
            overtimeSchedule,
            attendanceStatus: approved ? 'MENUNGGU_ABSENSI' : null,
            attendanceNote: approved ? 'Jadwal absensi lembur aktif setelah persetujuan Owner.' : null,
            history: [...(req.history || []), { at: nowIso, by: `telegram:${actorId}`, byName: actorName, role: 'OWNER', action: decision, note }],
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
        await fsDb.collection('hr_audit_logs').add({
          at: FieldValue.serverTimestamp(),
          actorId: `telegram:${actorId}`,
          actorName,
          actorRole: 'OWNER',
          action: `OVERTIME_${decision}`,
          entity: 'overtime_requests',
          entityId: docId,
          summary: `Lembur ${req.employeeName} ${req.date} (${req.requestNo}) ${approved ? 'disetujui' : 'ditolak'} via Telegram`,
          meta: null,
        }).catch(() => undefined);
        await clearButtons();
        return;
      }

      if (actionKey === 'mgr_lv_app' || actionKey === 'mgr_lv_rej') {
        const ref = fsDb.collection('leave_requests').doc(docId);
        const snap = await ref.get();
        if (!snap.exists) {
          await sendTelegramMessage('Pengajuan izin/cuti tidak ditemukan.', String(chatId));
          return;
        }
        const req = snap.data();
        if (req.status !== 'PENDING') {
          await clearButtons();
          await sendTelegramMessage(`ℹ️ Pengajuan ${req.type} ${req.employeeName} sudah berstatus ${req.status}.`, String(chatId));
          return;
        }
        const approved = actionKey === 'mgr_lv_app';
        const decision = approved ? 'APPROVED' : 'REJECTED';
        const note = approved ? 'Disetujui via Telegram' : 'Ditolak via Telegram';
        const paidDays = approved && req.type === 'CUTI' ? (req.workingDays || 1) : 0;
        await ref.set(
          {
            status: decision,
            decidedBy: `telegram:${actorId}`,
            decidedByName: actorName,
            decidedAt: nowIso,
            decisionNote: note,
            paidDays,
            history: [...(req.history || []), { at: nowIso, by: `telegram:${actorId}`, byName: actorName, role: 'OWNER', action: decision, note }],
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
        await fsDb.collection('hr_audit_logs').add({
          at: FieldValue.serverTimestamp(),
          actorId: `telegram:${actorId}`,
          actorName,
          actorRole: 'OWNER',
          action: `LEAVE_${decision}`,
          entity: 'leave_requests',
          entityId: docId,
          summary: `Pengajuan ${req.type} ${req.employeeName} (${req.startDate}–${req.endDate}) ${approved ? 'disetujui' : 'ditolak'} via Telegram`,
          meta: null,
        }).catch(() => undefined);
        await clearButtons();
        return;
      }

      if (actionKey === 'mgr_att_ver') {
        const targetDate = docId || getWibNow().date;
        try {
          const res = await verifyAttendanceDateFromTelegram(fsDb, targetDate, actorId, actorName);
          await clearButtons();
          const lines = [
            '✅ <b>Absensi Berhasil Diverifikasi</b>',
            '',
            `📅 ${escHtml(fmtIndoDate(res.date))}`,
            `👤 Diverifikasi oleh: <b>${escHtml(actorName)}</b> (${escHtml(res.hhmm)} WIB)`,
            '',
            `  • Baru diverifikasi: <b>${res.newlyVerified} orang</b>`,
            `  • Sudah terverifikasi sebelumnya: <b>${res.alreadyVerified} orang</b>`,
            `  • Hadir: <b>${res.hadir}</b> · Terlambat: <b>${res.late}</b> · Izin/Sakit/Cuti: <b>${res.leaveCount}</b> · Tidak Hadir: <b>${res.absent}</b>`,
          ];
          if (res.incomplete > 0) {
            lines.push(`  ⚠️ Belum tap pulang: <b>${res.incomplete} orang</b>`);
          }
          await sendTelegramMessage(lines.join('\n'), String(chatId), { parse_mode: 'HTML' });
        } catch (err) {
          await sendTelegramMessage(`⚠️ Gagal verifikasi absensi ${targetDate}: ${formatErr(err)}`, String(chatId));
        }
        return;
      }
    }

    if (data.startsWith('lv_')) {
      if (data === 'lv_cancel') {
        leaveDrafts.delete(String(chatId));
        await sendTelegramMessage('❌ Pengajuan izin/sakit/cuti dibatalkan.', String(chatId));
        return;
      }
      const lDraft = leaveDrafts.get(String(chatId));
      if (!lDraft) {
        await sendTelegramMessage('Sesi pengajuan sudah habis. Ketik /ajukanizin untuk mulai lagi.', String(chatId));
        return;
      }
      if (data.startsWith('lv_type:')) {
        lDraft.type = data.slice('lv_type:'.length);
        lDraft.step = 'START';
        leaveDrafts.set(String(chatId), lDraft);
        const today = getWibNow().date;
        const tomorrow = addDaysStr(today, 1);
        await sendTelegramMessage(
          `📋 Kategori: ${lDraft.type}\nPilih tanggal mulai (atau ketik manual format YYYY-MM-DD):`,
          String(chatId),
          {
            reply_markup: {
              inline_keyboard: [
                [
                  { text: `📅 Hari Ini (${today})`, callback_data: `lv_start:${today}` },
                  { text: `📅 Besok (${tomorrow})`, callback_data: `lv_start:${tomorrow}` },
                ],
                [{ text: '❌ Batal', callback_data: 'lv_cancel' }],
              ],
            },
          },
        );
        return;
      }
      if (data.startsWith('lv_start:')) {
        lDraft.startDate = data.slice('lv_start:'.length);
        lDraft.step = 'DAYS';
        leaveDrafts.set(String(chatId), lDraft);
        await sendTelegramMessage(
          `📅 Mulai: ${lDraft.startDate}\nPilih durasi (atau ketik tanggal selesai YYYY-MM-DD):`,
          String(chatId),
          {
            reply_markup: {
              inline_keyboard: [
                [
                  { text: '1 Hari', callback_data: 'lv_days:1' },
                  { text: '2 Hari', callback_data: 'lv_days:2' },
                  { text: '3 Hari', callback_data: 'lv_days:3' },
                ],
                [{ text: '❌ Batal', callback_data: 'lv_cancel' }],
              ],
            },
          },
        );
        return;
      }
      if (data.startsWith('lv_days:')) {
        const days = Math.max(1, Number(data.slice('lv_days:'.length)) || 1);
        lDraft.endDate = addDaysStr(lDraft.startDate, days - 1);
        lDraft.step = 'REASON';
        leaveDrafts.set(String(chatId), lDraft);
        await sendTelegramMessage(
          `📅 Tanggal: ${lDraft.startDate}${days > 1 ? ` s.d. ${lDraft.endDate}` : ''}\nSekarang **ketik keterangan / alasan** Anda (min. 5 huruf):`,
          String(chatId),
        );
        return;
      }
    }

    if (data === 'emp_tap:PUNCH') {
      const emp = await findEmpByChatId(chatId);
      if (!emp) {
        await sendTelegramMessage('Akun Telegram Anda belum tertaut.', String(chatId));
        return;
      }
      await recordTelegramTap(chatId, emp);
      return;
    }

    if (!data.startsWith('ot_')) return;

    if (data === 'ot_cancel') {
      otDrafts.delete(String(chatId));
      await sendTelegramMessage('❌ Pengajuan lembur dibatalkan.', String(chatId));
      return;
    }

    const draft = otDrafts.get(String(chatId));
    if (!draft) {
      await sendTelegramMessage('Sesi pengajuan sudah habis. Ketik /ajukanlembur untuk mulai lagi.', String(chatId));
      return;
    }

    if (data.startsWith('ot_date:')) {
      draft.date = data.slice('ot_date:'.length);
      draft.step = 'START';
      otDrafts.set(String(chatId), draft);
      await sendTelegramMessage(
        `📅 Tanggal: ${draft.date}\nPilih **jam mulai** lembur (WIB, 24 jam):`,
        String(chatId),
        {
          reply_markup: {
            inline_keyboard: [
              ['18:00', '19:00', '20:00', '21:00', '22:00'].map((t) => ({ text: t, callback_data: `ot_start:${t}` })),
              [{ text: '❌ Batal', callback_data: 'ot_cancel' }],
            ],
          },
        },
      );
      return;
    }

    if (data.startsWith('ot_start:')) {
      draft.plannedStart = data.slice('ot_start:'.length);
      draft.step = 'END';
      otDrafts.set(String(chatId), draft);
      await sendTelegramMessage(
        `📅 Tanggal: ${draft.date} · Mulai: ${draft.plannedStart} WIB\nPilih **jam selesai** lembur (atau ketik manual mis. 22:30):`,
        String(chatId),
        {
          reply_markup: {
            inline_keyboard: [
              ['21:00', '22:00', '23:00', '23:59'].map((t) => ({ text: t, callback_data: `ot_end:${t}` })),
              ['00:00', '01:00', '02:00', '03:00'].map((t) => ({ text: t, callback_data: `ot_end:${t}` })),
              [{ text: '❌ Batal', callback_data: 'ot_cancel' }],
            ],
          },
        },
      );
      return;
    }

    if (data.startsWith('ot_end:')) {
      draft.plannedEnd = data.slice('ot_end:'.length);
      draft.step = 'REASON';
      otDrafts.set(String(chatId), draft);
      await sendTelegramMessage(
        `🕒 Jadwal: ${draft.date} · ${draft.plannedStart}–${draft.plannedEnd} WIB\nSekarang **ketik keterangan / alasan lembur** Anda (min. 5 huruf):`,
        String(chatId),
      );
    }
  };

  const handleMessage = async (msg) => {
    const chatId = msg?.chat?.id;
    const chatType = msg?.chat?.type;
    const rawText = String(msg?.text || '').trim();
    if (!chatId || !rawText) return;

    const isCmd = rawText.startsWith('/');
    const cmd = isCmd ? rawText.split(/\s+/)[0].split('@')[0].toLowerCase() : '';

    if (cmd === '/id') {
      await sendTelegramMessage(`🆔 Chat ID Telegram Anda: ${chatId}`, String(chatId));
      return;
    }

    if (cmd === '/batal') {
      const a = otDrafts.delete(String(chatId));
      const b = leaveDrafts.delete(String(chatId));
      if (a || b) {
        await sendTelegramMessage('❌ Pengajuan dibatalkan.', String(chatId));
      }
      return;
    }

    if (cmd === '/ajukanlembur' && chatType === 'private') {
      leaveDrafts.delete(String(chatId));
      await startOtWizard(chatId);
      return;
    }

    if (cmd === '/ajukanizin' && chatType === 'private') {
      await startLeaveWizard(chatId);
      return;
    }

    if ((cmd === '/absen' || cmd === '/cekabsen' || cmd === '/absensaya' || cmd === '/riwayatlembur' || cmd === '/riwayatizin') && chatType === 'private') {
      const emp = await findEmpByChatId(chatId);
      if (!emp) {
        await sendTelegramMessage('Akun Telegram Anda belum tertaut. Ketik nama depan Anda untuk mendaftar.', String(chatId));
        return;
      }
      if (cmd === '/absen') await sendTelegramTapPrompt(chatId, emp);
      else if (cmd === '/cekabsen' || cmd === '/absensaya') await sendEmployeeAttendanceStatus(chatId, emp);
      else if (cmd === '/riwayatlembur') await sendEmployeeOvertimeHistory(chatId, emp);
      else await sendEmployeeLeaveHistory(chatId, emp);
      return;
    }

    // Lanjutkan input keterangan / tanggal / jam manual pada wizard /ajukanlembur atau /ajukanizin
    const lDraft = chatType === 'private' ? leaveDrafts.get(String(chatId)) : null;
    if (lDraft && !isCmd) {
      if (lDraft.step === 'START' && /^\d{4}-\d{2}-\d{2}$/.test(rawText)) {
        lDraft.startDate = rawText;
        lDraft.step = 'DAYS';
        leaveDrafts.set(String(chatId), lDraft);
        await sendTelegramMessage(`📅 Mulai: ${lDraft.startDate}\nKetik tanggal selesai (YYYY-MM-DD) atau pilih durasi:`, String(chatId), {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '1 Hari', callback_data: 'lv_days:1' },
                { text: '2 Hari', callback_data: 'lv_days:2' },
                { text: '3 Hari', callback_data: 'lv_days:3' },
              ],
            ],
          },
        });
        return;
      }
      if (lDraft.step === 'DAYS' && /^\d{4}-\d{2}-\d{2}$/.test(rawText) && rawText >= lDraft.startDate) {
        lDraft.endDate = rawText;
        lDraft.step = 'REASON';
        leaveDrafts.set(String(chatId), lDraft);
        await sendTelegramMessage(`📅 Tanggal: ${lDraft.startDate} s.d. ${lDraft.endDate}\nSekarang **ketik keterangan / alasan** Anda (min. 5 huruf):`, String(chatId));
        return;
      }
      if (lDraft.step === 'REASON') {
        await submitLeaveDraft(chatId, lDraft, rawText);
        return;
      }
    }

    // Lanjutkan input keterangan / jam manual pada wizard /ajukanlembur
    const draft = chatType === 'private' ? otDrafts.get(String(chatId)) : null;
    if (draft && !isCmd) {
      if (draft.step === 'END' && /^([01]\d|2[0-3]):[0-5]\d$/.test(rawText)) {
        draft.plannedEnd = rawText;
        draft.step = 'REASON';
        otDrafts.set(String(chatId), draft);
        await sendTelegramMessage(
          `🕒 Jadwal: ${draft.date} · ${draft.plannedStart}–${draft.plannedEnd} WIB\nSekarang **ketik keterangan / alasan lembur** Anda (min. 5 huruf):`,
          String(chatId),
        );
        return;
      }
      if (draft.step === 'REASON') {
        await submitOtDraft(chatId, draft, rawText);
        return;
      }
    }

    if (cmd === '/daftar' && chatType === 'private') {
      await tryAutoRegisterEmployee(chatId, rawText);
      return;
    }

    const settings = await getCachedMainSettings(fsDb);
    if (!isAllowedChat(chatId, settings)) {
      if (chatType === 'private') {
        const emp = await findEmpByChatId(chatId);
        if (cmd === '/start' || cmd === '/menu' || cmd === '/help') {
          if (emp) {
            await sendEmployeeMenu(chatId, emp);
          } else {
            await sendTelegramMessage('👋 Halo! Untuk mengaktifkan notifikasi absensi & menu pengajuan, silakan ketik nama depan / nama lengkap Anda (contoh: Iwan).', String(chatId));
          }
        } else if (!isCmd) {
          await tryAutoRegisterEmployee(chatId, rawText);
        }
      }
      return;
    }

    if (!isCmd) return;

    if (cmd === '/start' || cmd === '/menu' || cmd === '/help') {
      const help = [
        '🤖 HOMYPACK ERP Bot — Daftar Perintah:',
        '• /laporan atau /rekap — Laporan lengkap hari ini',
        '• /pagi — Laporan absensi pagi ini',
        '• /absensi atau /hadir — Ringkasan kehadiran saat ini',
        '• /lembur — Status lembur hari ini',
        '• /verifikasi — Verifikasi absensi hari ini / kemarin',
        '• /pengumuman <pesan> — Broadcast pengumuman ke semua karyawan',
        '• /status — Cek koneksi Bridge VPS & mesin X100-C',
      ].join('\n');
      await sendTelegramMessage(help, String(chatId), { reply_markup: TELEGRAM_MENU_KEYBOARD });
      return;
    }

    if (cmd === '/pengumuman' || cmd === '/broadcast') {
      const msgText = rawText.replace(/^\/(pengumuman|broadcast)\s*/i, '').trim();
      if (!msgText) {
        await sendTelegramMessage(
          '📢 <b>Kirim Pengumuman ke Semua Karyawan</b>\n\nKetik isi pengumuman setelah perintah, contoh:\n<code>/pengumuman Besok masuk kerja pukul 08.00 WIB.</code>',
          String(chatId),
          { parse_mode: 'HTML' },
        );
        return;
      }
      const actorName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || msg.from?.username || 'Owner/HR';
      const actorId = String(msg.from?.id || chatId || '');
      const groupId = String(settings?.telegram?.chatId || process.env.TELEGRAM_CHAT_ID || '').trim();
      const includeGroup = Boolean(groupId && String(chatId) !== groupId);
      try {
        const res = await broadcastTelegramAnnouncement(fsDb, {
          message: msgText,
          actorId: `telegram:${actorId}`,
          actorName,
          includeGroup,
          groupChatId: groupId,
        });
        await sendTelegramMessage(
          `✅ <b>Pengumuman Terkirim</b>\n\n👥 Terkirim ke <b>${res.sent}</b> dari <b>${res.totalRecipients}</b> karyawan${res.groupSent ? ' + Grup Owner' : ''}${res.failed > 0 ? ` (${res.failed} gagal)` : ''}.`,
          String(chatId),
          { parse_mode: 'HTML' },
        );
      } catch (err) {
        await sendTelegramMessage(`⚠️ Gagal kirim pengumuman: ${formatErr(err)}`, String(chatId));
      }
      return;
    }

    if (cmd === '/verifikasi') {
      const arg = rawText.replace(/^\/verifikasi\s*/i, '').trim();
      const today = getWibNow().date;
      if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) {
        const actorName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || msg.from?.username || 'Owner/HR';
        const actorId = String(msg.from?.id || chatId || '');
        try {
          const res = await verifyAttendanceDateFromTelegram(fsDb, arg, actorId, actorName);
          await sendTelegramMessage(
            [
              '✅ <b>Absensi Berhasil Diverifikasi</b>',
              '',
              `📅 ${escHtml(fmtIndoDate(res.date))}`,
              `👤 Diverifikasi oleh: <b>${escHtml(actorName)}</b> (${escHtml(res.hhmm)} WIB)`,
              `• Baru diverifikasi: <b>${res.newlyVerified}</b> · Sudah sebelumnya: <b>${res.alreadyVerified}</b>`,
              `• Hadir: <b>${res.hadir}</b> · Terlambat: <b>${res.late}</b> · Izin/Sakit/Cuti: <b>${res.leaveCount}</b> · Tidak Hadir: <b>${res.absent}</b>`,
            ].join('\n'),
            String(chatId),
            { parse_mode: 'HTML' },
          );
        } catch (err) {
          await sendTelegramMessage(`⚠️ Gagal verifikasi absensi ${arg}: ${formatErr(err)}`, String(chatId));
        }
        return;
      }
      const yesterday = addDaysStr(today, -1);
      await sendTelegramMessage(
        `📋 <b>Verifikasi Absensi via Telegram</b>\n\nPilih tanggal absensi yang ingin diverifikasi (atau ketik <code>/verifikasi YYYY-MM-DD</code>):`,
        String(chatId),
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: `✅ Hari Ini (${today})`, callback_data: `mgr_att_ver:${today}` }],
              [{ text: `📅 Kemarin (${yesterday})`, callback_data: `mgr_att_ver:${yesterday}` }],
            ],
          },
        },
      );
      return;
    }

    if (cmd === '/laporan' || cmd === '/rekap') {
      const { date } = getWibNow();
      const text = await buildDailyTelegramReport(fsDb, 'evening', settings);
      await sendTelegramMessage(text, String(chatId), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: `✅ Verifikasi Absensi (${date})`, callback_data: `mgr_att_ver:${date}` }]] },
      });
      return;
    }

    if (cmd === '/pagi') {
      const { date } = getWibNow();
      const text = await buildDailyTelegramReport(fsDb, 'morning', settings);
      await sendTelegramMessage(text, String(chatId), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: `✅ Verifikasi Absensi (${date})`, callback_data: `mgr_att_ver:${date}` }]] },
      });
      return;
    }

    if (cmd === '/absensi' || cmd === '/hadir') {
      const { date } = getWibNow();
      const tg = settings.telegram || {};
      const text = await buildDailyTelegramReport(fsDb, 'evening', {
        ...settings,
        telegram: { ...tg, includeAttendance: true, includeOvertime: false, includeSaturdayReminder: false },
      });
      await sendTelegramMessage(text, String(chatId), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: `✅ Verifikasi Absensi (${date})`, callback_data: `mgr_att_ver:${date}` }]] },
      });
      return;
    }

    if (cmd === '/lembur') {
      const tg = settings.telegram || {};
      const text = await buildDailyTelegramReport(fsDb, 'evening', {
        ...settings,
        telegram: { ...tg, includeAttendance: false, includeOvertime: true, includeSaturdayReminder: false },
      });
      await sendTelegramMessage(text, String(chatId), { parse_mode: 'HTML' });
      return;
    }

    if (cmd === '/status') {
      const { date, hhmm } = getWibNow();
      let deviceLine = '';
      if (isAdmsOnlyMode()) {
        loadAdmsCache();
        const lastWib = admsState.lastSeenAt ? `${fmtWibTime(admsState.lastSeenAt)} WIB` : 'belum ada kontak';
        deviceLine = admsState.lastSeenAt
          ? `✅ Mesin X100-C aktif via ADMS (${admsState.sn || 'X100C'}) · kontak terakhir ${lastWib} · ${admsState.usersByPin.size} user, antrean perintah: ${admsState.cmdQueue.length}.`
          : '⏳ Mode ADMS aktif — menunggu mesin X100-C menghubungi VPS.';
      } else {
        try {
          const info = await getDeviceInfo();
          deviceLine = `✅ Mesin X100-C terhubung (${X100C_IP}:${X100C_PORT}) · ${info.userCount} user, ${info.logCount} log.`;
        } catch (err) {
          deviceLine = `⚠️ Mesin X100-C (${X100C_IP}:${X100C_PORT}) gagal dijangkau: ${formatErr(err)}`;
        }
      }
      await sendTelegramMessage(
        `🖥️ Status Bridge VPS: Online\n🕒 Waktu server (WIB): ${date} ${hhmm}\n${deviceLine}`,
        String(chatId),
      );
    }
  };

  const poll = async () => {
    while (running) {
      try {
        const data = await telegramRequest(
          token,
          'getUpdates',
          { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
          35_000,
        );
        if (Array.isArray(data.result)) {
          for (const upd of data.result) {
            offset = Math.max(offset, Number(upd.update_id) + 1);
            if (upd.callback_query) {
              await handleCallbackQuery(upd.callback_query).catch((err) => console.error('[TelegramBot] Error callback:', formatErr(err)));
            } else if (upd.message) {
              await handleMessage(upd.message).catch((err) => console.error('[TelegramBot] Error balas perintah:', formatErr(err)));
            }
          }
        }
      } catch (err) {
        console.error('[TelegramBot] Polling error:', formatErr(err));
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  };

  console.log('[TelegramBot] Listener perintah manual aktif (/laporan, /pagi, /absensi, /lembur, /status).');
  void poll();
}

async function getTelegramConfig(fsDb) {
  if (!String(process.env.TELEGRAM_BOT_TOKEN || '').trim()) return null;
  const settings = await getCachedMainSettings(fsDb);
  const tg = settings.telegram || {};
  if (!tg.enabled) return null;
  return { settings, tg };
}

async function notifyNewTaps(fsDb, insertedLogs, empInfoById) {
  try {
    const cfg = await getTelegramConfig(fsDb);
    if (!cfg || cfg.tg.notifyTap === false || !insertedLogs.length) return;
    if (insertedLogs.length > 15) return; // Hindari spam ke karyawan saat backfill/sinkronisasi massal

    const { schedule: sch } = await getCachedScheduleAndHolidays(fsDb);
    const checkOutStartMin = getCheckOutStartMin(sch);
    const todayDate = getWibNow().date;
    const yesterday = new Date(Date.parse(`${todayDate}T00:00:00+07:00`) - 86_400_000 + 7 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const otSnap = await fsDb.collection('overtime_requests').where('date', '>=', yesterday).get().catch(() => null);
    const approvedOts = otSnap ? otSnap.docs.map((d) => d.data()).filter((o) => o.status === 'APPROVED') : [];

    for (const l of insertedLogs) {
      const emp = l.employeeId ? empInfoById.get(l.employeeId) : null;
      const empChatId = String(emp?.telegramChatId || '').trim();
      if (!empChatId) continue; // Notifikasi tap dikirim ke Telegram pribadi karyawan, bukan ke Owner

      const name = emp?.name || `PIN ${l.fingerprintId}`;
      const ms = Date.parse(l.timestamp);
      const w = new Date(ms + 7 * 3600_000);
      const tapDate = w.toISOString().slice(0, 10);
      const tapMin = w.getUTCHours() * 60 + w.getUTCMinutes();
      const tapHhmm = fmtWibTime(l.timestamp);

      const matchedOt = approvedOts.find((o) => {
        if (o.employeeId !== l.employeeId || !o.overtimeSchedule) return false;
        return l.timestamp >= o.overtimeSchedule.checkInStart && l.timestamp <= o.overtimeSchedule.checkOutEnd;
      });

      const dateLabel = fmtIndoDate(tapDate);
      let msg = '';
      if (matchedOt) {
        msg = [
          '🌙 <b>Absen Lembur Tercatat</b>',
          '',
          `Halo <b>${escHtml(name)}</b>, absen lembur Anda sudah tercatat.`,
          `📅 ${escHtml(dateLabel)}`,
          `🕒 Pukul <b>${escHtml(tapHhmm)} WIB</b>`,
          `📄 No. Lembur: <b>${escHtml(matchedOt.requestNo)}</b>`,
        ].join('\n');
      } else {
        const empOutStartMin = getCheckOutStartMin(resolveEmpSchedule(sch, emp));
        const isOut = l.type === 'CLOCK_OUT' || (l.type !== 'CLOCK_IN' && tapMin >= empOutStartMin);
        msg = [
          isOut ? '🔵 <b>Absen Pulang Tercatat</b>' : '🟢 <b>Absen Masuk Tercatat</b>',
          '',
          `Halo <b>${escHtml(name)}</b>, ${isOut ? 'absen pulang' : 'absen masuk'} Anda sudah tercatat.`,
          `📅 ${escHtml(dateLabel)}`,
          `🕒 Pukul <b>${escHtml(tapHhmm)} WIB</b>`,
          '',
          isOut ? 'Terima kasih atas kerja kerasnya hari ini. Hati-hati di jalan! 🙏' : 'Selamat bekerja dan semangat hari ini! 💪',
        ].join('\n');
      }

      await sendTelegramMessage(msg, empChatId, { parse_mode: 'HTML' }).catch((e) =>
        console.error(`[Telegram] Gagal kirim notifikasi tap ke ${name}:`, formatErr(e)),
      );
    }
  } catch (err) {
    console.error('[Telegram] Gagal kirim notifikasi tap:', formatErr(err));
  }
}

function startRealtimeTelegramNotifiers(fsDb) {
  if (!String(process.env.TELEGRAM_BOT_TOKEN || '').trim()) return;
  const idrFmt = (n) => `Rp ${Math.round(Number(n) || 0).toLocaleString('id-ID')}`;
  const getEmpChatId = async (empId) => {
    if (!empId) return '';
    const { empInfoById } = await getCachedEmployeeMaps(fsDb);
    return empInfoById.get(empId)?.telegramChatId || '';
  };

  const daysAgoIso = (n) => new Date(Date.now() - n * 86_400_000 + 7 * 3600_000).toISOString().slice(0, 10);
  const cut14 = daysAgoIso(14);
  const cut45 = daysAgoIso(45);

  // 1. Watcher Pengajuan & Keputusan Lembur (hanya 14 hari terakhir ke depan agar hemat kuota)
  let otReady = false;
  const otPrev = new Map();
  fsDb.collection('overtime_requests').where('date', '>=', cut14).onSnapshot(
    async (snap) => {
      if (!otReady) {
        for (const d of snap.docs) otPrev.set(d.id, d.data());
        otReady = true;
        return;
      }
      const cfg = await getTelegramConfig(fsDb);
      for (const ch of snap.docChanges()) {
        const o = ch.doc.data();
        const prev = otPrev.get(ch.doc.id);
        otPrev.set(ch.doc.id, o);
        const notifyGroup = Boolean(cfg && cfg.tg.notifyOvertime !== false);

        if (ch.type === 'added') {
          if (notifyGroup) {
            const extra =
              o.status === 'PENDING'
                ? {
                    reply_markup: {
                      inline_keyboard: [
                        [
                          { text: '✅ Setujui Lembur', callback_data: `mgr_ot_app:${o.id}` },
                          { text: '❌ Tolak Lembur', callback_data: `mgr_ot_rej:${o.id}` },
                        ],
                      ],
                    },
                  }
                : {};
            await sendTelegramMessage(
              `📝 Pengajuan Lembur Baru (${o.requestNo})\n👤 ${o.employeeName}\n📅 ${o.date} · ${o.plannedStart}–${o.plannedEnd}\n💬 ${o.reason}`,
              cfg.tg.chatId,
              extra,
            ).catch(() => undefined);
          }
        } else if (ch.type === 'modified' && prev) {
          if (prev.status === 'PENDING' && (o.status === 'APPROVED' || o.status === 'REJECTED')) {
            const approved = o.status === 'APPROVED';
            const icon = approved ? '✅' : '❌';
            const verb = approved ? 'Disetujui Owner' : 'Ditolak Owner';
            if (notifyGroup) {
              await sendTelegramMessage(
                `${icon} Lembur ${verb} (${o.requestNo})\n👤 ${o.employeeName}\n📅 ${o.date} · ${o.plannedStart}–${o.plannedEnd}`,
                cfg.tg.chatId,
              ).catch(() => undefined);
            }
            const { empInfoById } = await getCachedEmployeeMaps(fsDb);
            const empInfo = empInfoById.get(o.employeeId);
            const empChatId = String(empInfo?.telegramChatId || '').trim();
            if (empChatId) {
              const isTgEmp = empInfo?.attendanceMethod === 'TELEGRAM';
              const noteLine = o.decisionNote ? `\n💬 ${approved ? 'Catatan' : 'Alasan'}: ${o.decisionNote}` : '';
              const nextLine = approved
                ? isTgEmp
                  ? '\n\nSilakan tap masuk & pulang lembur lewat tombol di bawah atau perintah /absen.'
                  : '\n\nSilakan lakukan tap masuk & pulang lembur sesuai jadwal.'
                : '';
              const extra = approved && isTgEmp
                ? { reply_markup: { inline_keyboard: [[{ text: '🌙 Tap Absen Lembur', callback_data: 'emp_tap:PUNCH' }]] } }
                : undefined;
              await sendTelegramMessage(
                `${icon} Pengajuan Lembur Anda ${verb} (${o.requestNo})\n📅 ${o.date} · ${o.plannedStart}–${o.plannedEnd} WIB${noteLine}${nextLine}`,
                empChatId,
                extra,
              ).catch(() => undefined);
            }
          } else if (prev.verification !== 'VERIFIED' && o.verification === 'VERIFIED') {
            if (notifyGroup) {
              await sendTelegramMessage(
                `🛡️ Lembur Terverifikasi (${o.requestNo})\n👤 ${o.employeeName}\n📅 ${o.date} · ${o.verifiedMinutes ?? o.actualMinutes ?? 0} menit masuk payroll`,
                cfg.tg.chatId,
              ).catch(() => undefined);
            }
            const empChatId = await getEmpChatId(o.employeeId);
            if (empChatId) {
              await sendTelegramMessage(
                `🛡️ Lembur Anda Terverifikasi (${o.requestNo})\n📅 ${o.date} · ${o.verifiedMinutes ?? o.actualMinutes ?? 0} menit masuk perhitungan payroll.`,
                empChatId,
              ).catch(() => undefined);
            }
          }
        }
      }
    },
    (err) => console.error('[Telegram] Watcher lembur error:', formatErr(err)),
  );

  // 2. Watcher Pengajuan & Keputusan Izin / Sakit / Cuti (hanya 14 hari terakhir ke depan)
  let lvReady = false;
  const lvPrev = new Map();
  fsDb.collection('leave_requests').where('endDate', '>=', cut14).onSnapshot(
    async (snap) => {
      if (!lvReady) {
        for (const d of snap.docs) lvPrev.set(d.id, d.data());
        lvReady = true;
        return;
      }
      const cfg = await getTelegramConfig(fsDb);
      for (const ch of snap.docChanges()) {
        const l = ch.doc.data();
        const prev = lvPrev.get(ch.doc.id);
        lvPrev.set(ch.doc.id, l);
        const notifyGroup = Boolean(cfg && cfg.tg.notifyLeave !== false);
        const range = l.endDate && l.endDate !== l.startDate ? `${l.startDate} s.d. ${l.endDate}` : l.startDate;

        if (ch.type === 'added') {
          if (notifyGroup) {
            const extra =
              l.status === 'PENDING'
                ? {
                    reply_markup: {
                      inline_keyboard: [
                        [
                          { text: '✅ Setujui', callback_data: `mgr_lv_app:${l.id}` },
                          { text: '❌ Tolak', callback_data: `mgr_lv_rej:${l.id}` },
                        ],
                      ],
                    },
                  }
                : {};
            await sendTelegramMessage(
              `📋 Pengajuan ${l.type} Baru\n👤 ${l.employeeName}\n📅 ${range} (${l.workingDays || 1} hari kerja)\n💬 ${l.reason}`,
              cfg.tg.chatId,
              extra,
            ).catch(() => undefined);
          }
          if (l.status === 'APPROVED' && cfg?.tg?.broadcastLeaveToEmployees !== false) {
            const empChatId = await getEmpChatId(l.employeeId);
            void broadcastApprovedLeaveToEmployees(fsDb, l, [empChatId, notifyGroup ? cfg?.tg?.chatId : '']);
          }
        } else if (ch.type === 'modified' && prev && prev.status === 'PENDING' && (l.status === 'APPROVED' || l.status === 'REJECTED')) {
          const approved = l.status === 'APPROVED';
          const icon = approved ? '✅' : '❌';
          const verb = approved ? 'Disetujui' : 'Ditolak';
          if (notifyGroup) {
            await sendTelegramMessage(
              `${icon} Pengajuan ${l.type} ${verb}\n👤 ${l.employeeName}\n📅 ${range}`,
              cfg.tg.chatId,
            ).catch(() => undefined);
          }
          const empChatId = await getEmpChatId(l.employeeId);
          if (empChatId) {
            const noteLine = l.decisionNote ? `\n💬 ${approved ? 'Catatan' : 'Alasan'}: ${l.decisionNote}` : '';
            await sendTelegramMessage(
              `${icon} Pengajuan ${l.type} Anda ${verb}\n📅 ${range} (${l.workingDays || 1} hari kerja)${noteLine}`,
              empChatId,
            ).catch(() => undefined);
          }
          if (approved && cfg?.tg?.broadcastLeaveToEmployees !== false) {
            void broadcastApprovedLeaveToEmployees(fsDb, l, [empChatId, notifyGroup ? cfg?.tg?.chatId : '']);
          }
        }
      }
    },
    (err) => console.error('[Telegram] Watcher izin error:', formatErr(err)),
  );

  // 3. Watcher Status Gajian / Payroll (hanya 45 hari terakhir ke depan)
  let prReady = false;
  const prPrev = new Map();
  fsDb.collection('payroll_runs').where('periodEnd', '>=', cut45).onSnapshot(
    async (snap) => {
      if (!prReady) {
        for (const d of snap.docs) prPrev.set(d.id, d.data());
        prReady = true;
        return;
      }
      const cfg = await getTelegramConfig(fsDb);
      for (const ch of snap.docChanges()) {
        const r = ch.doc.data();
        const prev = prPrev.get(ch.doc.id);
        prPrev.set(ch.doc.id, r);
        if (!cfg || cfg.tg.notifyPayroll === false) continue;
        if (prev?.status === r.status) continue;

        if (r.status === 'REVIEW') {
          await sendTelegramMessage(
            `📨 Payroll Diajukan ke Owner (${r.id})\n📅 ${r.periodStart} s.d. ${r.periodEnd}\n👥 ${r.employeeCount} karyawan · Total Neto ${idrFmt(r.totalNet)}`,
            cfg.tg.chatId,
          ).catch(() => undefined);
        } else if (r.status === 'APPROVED') {
          await sendTelegramMessage(
            `🔒 Payroll Disetujui & Terkunci (${r.id})\n📅 ${r.periodStart} s.d. ${r.periodEnd}\n👥 ${r.employeeCount} karyawan · Total Neto ${idrFmt(r.totalNet)}`,
            cfg.tg.chatId,
          ).catch(() => undefined);
        } else if (r.status === 'PAID') {
          await sendTelegramMessage(
            `💸 Gajian / Payroll Dibayar (${r.id})\n📅 ${r.periodStart} s.d. ${r.periodEnd}\n👥 ${r.employeeCount} karyawan · Total Neto ${idrFmt(r.totalNet)}\n🏦 Metode: ${r.paymentMethod || '-'}${r.paymentRef ? ` (${r.paymentRef})` : ''}`,
            cfg.tg.chatId,
          ).catch(() => undefined);
        }
      }
    },
    (err) => console.error('[Telegram] Watcher payroll error:', formatErr(err)),
  );

  console.log('[Telegram] Notifikasi real-time aktif (tap mesin, lembur, izin/cuti, gajian).');
}

function parseAdmsAttLog(rawText) {
  const out = [];
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    if (parts.length < 2) continue;
    const pin = String(parts[0] || '').trim();
    const dt = String(parts[1] || '').trim(); // "YYYY-MM-DD HH:MM:SS"
    if (!pin || !/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(dt)) continue;
    const timestamp = new Date(`${dt.slice(0, 10)}T${dt.slice(11, 19)}+07:00`).toISOString();
    const status = parts[2] != null && parts[2] !== '' ? String(parts[2]).trim() : null;
    out.push({ pin, timestamp, status, id: null });
  }
  return out;
}

const SYNC_CACHE_PATH = path.join(dir, '.sync-cache.json');
const knownTapKeys = new Set();
let knownTapLoadedMinIso = null;
let syncCacheInitialized = false;
let empCache = null;
let empCacheAt = 0;
const EMP_CACHE_TTL_MS = 3 * 60_000;

function loadSyncCacheFromDisk() {
  if (syncCacheInitialized) return;
  syncCacheInitialized = true;
  try {
    if (!fs.existsSync(SYNC_CACHE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(SYNC_CACHE_PATH, 'utf8'));
    if (raw && typeof raw.minLoadedIso === 'string') knownTapLoadedMinIso = raw.minLoadedIso;
    if (Array.isArray(raw?.keys)) {
      for (const k of raw.keys) {
        if (typeof k === 'string' && k) knownTapKeys.add(k);
      }
    }
  } catch {
    // Abaikan cache rusak
  }
}

function saveSyncCacheToDisk() {
  try {
    const keys = knownTapKeys.size > 30_000 ? [...knownTapKeys].slice(-30_000) : [...knownTapKeys];
    fs.writeFileSync(SYNC_CACHE_PATH, JSON.stringify({ minLoadedIso: knownTapLoadedMinIso, keys }));
  } catch {
    // Abaikan kegagalan tulis disk
  }
}

async function getCachedEmployeeMaps(fsDb) {
  const nowMs = Date.now();
  if (empCache && nowMs - empCacheAt < EMP_CACHE_TTL_MS) return empCache;
  const empSnap = await fsDb.collection('employees').get();
  const empRows = empSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const { chatIdByEmpId } = resolveLatestTelegramOwners(empRows);
  const fpMap = new Map();
  const empInfoById = new Map();
  for (const e of empRows) {
    empInfoById.set(e.id, {
      name: e.fullName || e.code || e.id,
      active: e.active !== false,
      telegramChatId: chatIdByEmpId.get(e.id) || '',
      attendanceMethod: e.attendanceMethod === 'TELEGRAM' ? 'TELEGRAM' : 'DEVICE',
      customStartTime: e.customStartTime || null,
      customEndTime: e.customEndTime || null,
    });
    if (e.fingerprintId && (e.active || !fpMap.has(normPin(e.fingerprintId)))) {
      fpMap.set(normPin(e.fingerprintId), e.id);
    }
  }
  empCache = { fpMap, empInfoById };
  empCacheAt = nowMs;
  return empCache;
}

async function ingestLogsToFirestore(fsDb, deviceId, logs, tag = 'AutoSync') {
  loadSyncCacheFromDisk();
  const timestamps = logs.map((l) => Date.parse(l.timestamp)).filter((n) => !Number.isNaN(n));
  let cacheDirty = false;
  if (timestamps.length > 0) {
    const minMs = Math.min(...timestamps) - 86_400_000;
    const minIso = new Date(minMs).toISOString().slice(0, 10);
    // Hanya query attendance_logs ke Firestore jika belum pernah dimuat (atau ada rentang tanggal lebih lama)
    if (knownTapLoadedMinIso === null || minIso < knownTapLoadedMinIso) {
      const existSnap = await fsDb.collection('attendance_logs').where('timestamp', '>=', minIso).get().catch(() => null);
      if (existSnap) {
        for (const d of existSnap.docs) {
          const row = d.data();
          const sec = Math.floor(Date.parse(row.timestamp) / 1000);
          if (!Number.isNaN(sec)) knownTapKeys.add(`${normPin(row.fingerprintId)}|${sec}`);
        }
        knownTapLoadedMinIso = minIso;
        cacheDirty = true;
      }
    }
  }

  // Saring duplikat di memori dulu sebelum baca employees atau tulis ke Firestore
  let duplicates = 0;
  const pendingLogs = [];
  for (const l of logs) {
    const fp = normPin(l.pin);
    if (!fp) continue;
    const sec = Math.floor(Date.parse(l.timestamp) / 1000);
    const tapKey = !Number.isNaN(sec) ? `${fp}|${sec}` : '';
    if (tapKey && knownTapKeys.has(tapKey)) {
      duplicates++;
      continue;
    }
    pendingLogs.push({ ...l, fp, tapKey });
  }

  if (pendingLogs.length === 0) {
    if (cacheDirty) saveSyncCacheToDisk();
    return { inserted: 0, duplicates, unmapped: 0 };
  }

  const { fpMap, empInfoById } = await getCachedEmployeeMaps(fsDb);

  let inserted = 0;
  let unmapped = 0;
  const insertedLogs = [];
  for (const l of pendingLogs) {
    const fp = l.fp;
    const tapKey = l.tapKey;
    const type = mapStatusToType(l.status);
    const empId = fpMap.get(fp) ?? null;
    const id = buildEventId(deviceId, fp, l.timestamp, type, l.id);
    try {
      await fsDb.collection('attendance_logs').doc(id).create({
        id,
        deviceId,
        fingerprintId: fp,
        employeeId: empId,
        type,
        timestamp: l.timestamp,
        source: 'DEVICE',
        rawStatus: l.status ?? null,
        note: null,
        createdBy: 'x100c-vps-bridge',
        receivedAt: FieldValue.serverTimestamp(),
      });
      if (tapKey) {
        knownTapKeys.add(tapKey);
        cacheDirty = true;
      }
      inserted++;
      insertedLogs.push({ id, fingerprintId: fp, employeeId: empId, type, timestamp: l.timestamp });
      if (!empId) unmapped++;
    } catch (err) {
      if (err && (err.code === 6 || String(err.message).includes('ALREADY_EXISTS'))) {
        if (tapKey) {
          knownTapKeys.add(tapKey);
          cacheDirty = true;
        }
        duplicates++;
      } else {
        throw err;
      }
    }
  }
  if (cacheDirty) saveSyncCacheToDisk();

  if (inserted > 0) {
    console.log(`[${tag}] +${inserted} log baru disimpan ke Firestore (${duplicates} duplikat, ${unmapped} belum terpetakan).`);
    void notifyNewTaps(fsDb, insertedLogs, empInfoById);
    const devRef = fsDb.collection('fingerprint_devices').doc(deviceId);
    const devSnap = await devRef.get().catch(() => null);
    if (devSnap && !devSnap.exists) {
      await devRef.set({
        id: deviceId,
        name: 'Solution X100-C (VPS)',
        brand: 'Solution X100-C',
        location: 'Kantor / Pabrik',
        adapter: 'X100C',
        endpoint: '',
        serialNumber: null,
        active: true,
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: `${inserted} baru, ${duplicates} duplikat (${tag})`,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => undefined);
    } else {
      await devRef.set(
        {
          lastSyncAt: new Date().toISOString(),
          lastSyncSummary: `${inserted} baru, ${duplicates} duplikat (${tag})`,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      ).catch(() => undefined);
    }
    await fsDb.collection('hr_audit_logs').add({
      at: FieldValue.serverTimestamp(),
      actorId: 'x100c-vps-bridge',
      actorName: 'Bridge VPS X100-C',
      actorRole: 'SYSTEM',
      action: 'FINGERPRINT_INGEST',
      entity: 'attendance_logs',
      entityId: deviceId,
      summary: `${tag}: ${logs.length} dibaca, ${inserted} baru, ${duplicates} duplikat, ${unmapped} belum terpetakan`,
      meta: null,
    }).catch(() => undefined);
  }
  return { inserted, duplicates, unmapped };
}

function startFirestoreAutoSync() {
  const intervalSec = Number(process.env.AUTO_SYNC_SECONDS ?? 30);
  const fsDb = initFirestoreClient();
  if (!fsDb) {
    console.log('[AutoSync] Nonaktif (taruh serviceAccountKey.json di folder bridge untuk mengaktifkan sinkronisasi 24/7 ke Firestore).');
    return;
  }
  startTelegramScheduler(fsDb);
  startTelegramBotListener(fsDb);
  startRealtimeTelegramNotifiers(fsDb);
  if (!intervalSec || intervalSec <= 0) return;

  const deviceId = (process.env.DEVICE_ID || 'DEV-X100C-01').trim();
  let running = false;

  const syncOnce = async () => {
    if (running) return;
    running = true;
    try {
      const { logs } = await fetchFromX100C();
      if (!logs.length) return;
      await ingestLogsToFirestore(fsDb, deviceId, logs, 'AutoSync');
    } catch (err) {
      console.error('[AutoSync] Gagal sinkron ke Firestore:', formatErr(err));
    } finally {
      running = false;
    }
  };

  console.log(`[AutoSync] Aktif setiap ${intervalSec} detik → Firestore (deviceId=${deviceId})`);
  void syncOnce();
  setInterval(() => void syncOnce(), intervalSec * 1000);
}
