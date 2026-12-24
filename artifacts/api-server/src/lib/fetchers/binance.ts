/**
 * 币安 USDT-M 永续合约（U 本位永续）K 线数据源。
 *
 * 数据来源优先级：
 *   1. fapi.binance.com  —— 币安永续合约实时 REST（/fapi/v1/klines）
 *   2. data.binance.vision —— 币安官方公开数据归档
 *      data/futures/um/{monthly|daily}/klines/{SYMBOL}/{INTERVAL}/...
 *
 * 当 fapi 因网络/地域原因不可达时自动回退到官方归档，
 * 并把解析后的 K 线按文件缓存在 .cache/binance-um 下，避免重复下载。
 */
import axios from "axios";
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import type { Candle } from "../smc/types.js";
import { SMC_CONFIG } from "../smc/config.js";

const FAPI_BASE = "https://fapi.binance.com";
const ARCHIVE_BASE = "https://data.binance.vision/data/futures/um";
const FAPI_TIMEOUT_MS = 2_500;
const ARCHIVE_TIMEOUT_MS = 20_000;

/** fapi 失败后冷却时间（避免每次请求都等待超时） */
const FAPI_COOLDOWN_MS = 10 * 60_000;
let fapiDownUntil = 0;

const CACHE_DIR =
  process.env["BINANCE_CACHE_DIR"] ?? path.resolve(process.cwd(), ".cache", "binance-um");
const MEM_TTL_MS = 5 * 60_000;
/** 归档数据按天更新，缓存有效期可以长一些 */
const ARCHIVE_MEM_TTL_MS = 30 * 60_000;
/** 磁盘文件缓存有效期 */
const DISK_TTL_MS = 6 * 60 * 60_000;

interface MemEntry {
  candles: Candle[];
  expiresAt: number;
  source: "fapi" | "archive";
}

const memCache = new Map<string, MemEntry>();

export interface BinanceFetchResult {
  candles: Candle[];
  source: "fapi" | "archive";
  symbol: string;
  timeframe: string;
}

const TF_MINUTES: Record<string, number> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
  "1w": 10080,
};

const TF_TO_FAPI: Record<string, string> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d",
  "1w": "1w",
};

// ── ZIP 解压（只需处理单文件归档） ──────────────────────────────────────────

function extractCsvFromZip(buf: Buffer): Buffer {
  // 从末尾查找 End Of Central Directory
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("invalid zip: EOCD not found");

  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let p = cdOffset;

  for (let n = 0; n < cdCount; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;

    if (!name.toLowerCase().endsWith(".csv")) continue;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error("invalid zip: bad local header");
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
  }
  throw new Error("invalid zip: no csv entry");
}

// ── CSV / JSON 解析 ──────────────────────────────────────────────────────────

function parseCsvCandles(csv: string): Candle[] {
  const out: Candle[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // 跳过表头（open_time,open,...）
    if (!/^\d/.test(trimmed)) continue;
    const cols = trimmed.split(",");
    if (cols.length < 6) continue;
    let time = Number(cols[0]);
    if (!Number.isFinite(time)) continue;
    if (time > 1e12) time = Math.floor(time / 1000);
    const open = Number(cols[1]);
    const high = Number(cols[2]);
    const low = Number(cols[3]);
    const close = Number(cols[4]);
    const volume = Number(cols[5]);
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    out.push({ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 });
  }
  return out;
}

function parseFapiKlines(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return [];
  const now = Date.now();
  const out: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTime = Number(row[0]);
    const closeTime = Number(row[6] ?? openTime);
    // 只保留已收盘 K 线，排除正在形成的当前 K 线
    if (closeTime > now) continue;
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    out.push({
      time: Math.floor(openTime / 1000),
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return out;
}

// ── fapi 实时接口 ────────────────────────────────────────────────────────────

async function fetchFromFapi(symbol: string, interval: string, limit: number): Promise<Candle[]> {
  const url = `${FAPI_BASE}/fapi/v1/klines`;
  const res = await axios.get(url, {
    params: { symbol, interval, limit },
    timeout: FAPI_TIMEOUT_MS,
  });
  return parseFapiKlines(res.data);
}

// ── 官方归档（data.binance.vision） ──────────────────────────────────────────

function utcDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addUtcDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

/** 已完结的最近 UTC 日期（默认取昨天，给归档发布留出时间） */
function latestArchiveDay(): Date {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(todayUtc - 86_400_000);
}

/** 拉取单个归档文件（带磁盘缓存），失败返回 null */
async function fetchArchiveFile(
  symbol: string,
  interval: string,
  kind: "monthly" | "daily",
  period: string,
): Promise<Candle[] | null> {
  const fileName = `${symbol}-${interval}-${period}.csv`;
  const dir = path.join(CACHE_DIR, symbol, interval);
  const filePath = path.join(dir, fileName);
  const immutable = kind === "monthly";

  try {
    const stat = fs.statSync(filePath);
    const age = Date.now() - stat.mtimeMs;
    if (immutable || age < DISK_TTL_MS) {
      const csv = fs.readFileSync(filePath, "utf8");
      const candles = parseCsvCandles(csv);
      if (candles.length > 0) return candles;
    }
  } catch {
    // 缓存不存在 —— 继续下载
  }

  const url = `${ARCHIVE_BASE}/${kind}/klines/${symbol}/${interval}/${symbol}-${interval}-${period}.zip`;
  try {
    const res = await axios.get<ArrayBuffer>(url, {
      responseType: "arraybuffer",
      timeout: ARCHIVE_TIMEOUT_MS,
    });
    const csv = extractCsvFromZip(Buffer.from(res.data)).toString("utf8");
    const candles = parseCsvCandles(csv);
    if (candles.length === 0) return null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, csv, "utf8");
    } catch {
      // 磁盘缓存写入失败不影响响应
    }
    return candles;
  } catch {
    return null;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 从官方归档加载指定周期的 K 线（最多 limit 根）。
 * 规则：完整历史月份用 monthly 归档，本月用 daily 归档补齐。
 */
async function fetchFromArchive(symbol: string, timeframe: string, limit: number): Promise<Candle[]> {
  if (timeframe === "1w") {
    // 归档没有 1w，用日线本地聚合（最多约 220 周）
    const daily = await fetchFromArchive(symbol, "1d", 220 * 7 + 30);
    return aggregateWeekly(daily).slice(-limit);
  }

  const interval = TF_TO_FAPI[timeframe];
  const minutes = TF_MINUTES[timeframe];
  if (!interval || !minutes) throw new Error(`Unsupported timeframe: ${timeframe}`);

  // 多取两天缓冲，避免某天归档尚未发布导致数量不足
  const needDays = Math.ceil((limit * minutes) / 1440) + 3;
  const end = latestArchiveDay();
  const start = addUtcDays(end, -(needDays - 1));

  const monthlyPeriods: string[] = [];
  const dailyPeriods: string[] = [];

  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  while (cursor.getTime() <= end.getTime()) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth();
    const monthStart = new Date(Date.UTC(y, m, 1));
    const nextMonth = new Date(Date.UTC(y, m + 1, 1));
    const monthEnd = new Date(nextMonth.getTime() - 86_400_000);
    const isFullMonth = monthStart.getTime() >= start.getTime() && monthEnd.getTime() <= end.getTime();
    if (isFullMonth) {
      monthlyPeriods.push(`${y}-${String(m + 1).padStart(2, "0")}`);
    } else {
      let d = new Date(Math.max(monthStart.getTime(), start.getTime()));
      const last = new Date(Math.min(monthEnd.getTime(), end.getTime()));
      while (d.getTime() <= last.getTime()) {
        dailyPeriods.push(utcDateStr(d));
        d = addUtcDays(d, 1);
      }
    }
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  const tasks: Array<Promise<Candle[] | null>> = [
    ...monthlyPeriods.map((p) => fetchArchiveFile(symbol, interval, "monthly", p)),
    ...dailyPeriods.map((p) => fetchArchiveFile(symbol, interval, "daily", p)),
  ];
  const chunks = await mapLimit(tasks, 6, (p) => p);
  const byTime = new Map<number, Candle>();
  for (const chunk of chunks) {
    if (!chunk) continue;
    for (const c of chunk) byTime.set(c.time, c);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-limit);
}

function aggregateWeekly(daily: Candle[]): Candle[] {
  const byWeek = new Map<number, Candle>();
  for (const c of daily) {
    const dayIdx = Math.floor(c.time / 86_400);
    // 1970-01-01 是周四，周一相对偏移 3 天
    const weekStart = (dayIdx - ((dayIdx + 3) % 7)) * 86_400;
    const cur = byWeek.get(weekStart);
    if (!cur) {
      byWeek.set(weekStart, {
        time: weekStart,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    }
  }
  const weeks = [...byWeek.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  // 去掉最后一根尚未收盘的周线
  const lastDailyTime = daily[daily.length - 1]?.time ?? 0;
  const lastWeek = weeks[weeks.length - 1];
  if (lastWeek && lastWeek.time + 7 * 86_400 > lastDailyTime + 86_400) {
    weeks.pop();
  }
  return weeks;
}

// ── 对外接口 ────────────────────────────────────────────────────────────────

async function fetchKlines(
  symbol: string,
  timeframe: string,
  limit: number,
): Promise<BinanceFetchResult> {
  const sym = symbol.toUpperCase();
  const tf = timeframe in TF_TO_FAPI ? timeframe : "4h";
  const key = `${sym}|${tf}|${limit}`;

  const cached = memCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return { candles: cached.candles, source: cached.source, symbol: sym, timeframe: tf };
  }

  let candles: Candle[] = [];
  let source: "fapi" | "archive" = "fapi";

  if (Date.now() >= fapiDownUntil) {
    try {
      candles = await fetchFromFapi(sym, TF_TO_FAPI[tf], limit);
    } catch {
      fapiDownUntil = Date.now() + FAPI_COOLDOWN_MS;
      candles = [];
    }
  }

  if (candles.length === 0) {
    source = "archive";
    try {
      candles = await fetchFromArchive(sym, tf, limit);
    } catch (err) {
      throw new Error(
        `Binance USDT-M 永续数据获取失败（fapi 不可达且归档回退失败）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  candles = candles.slice(-limit);
  memCache.set(key, {
    candles,
    source,
    expiresAt: Date.now() + (source === "fapi" ? MEM_TTL_MS : ARCHIVE_MEM_TTL_MS),
  });
  return { candles, source, symbol: sym, timeframe: tf };
}

/** 带数据来源信息的结果 —— 供诊断/验证脚本使用 */
export async function fetchBinanceFuturesCandlesWithSource(
  symbol: string,
  timeframe: string,
): Promise<BinanceFetchResult> {
  return fetchKlines(symbol, timeframe, SMC_CONFIG.maxCandles);
}

/** 显式指定根数的抓取接口 —— 供长周期回测（如全年 5m）使用 */
export async function fetchBinanceFuturesCandlesWithLimit(
  symbol: string,
  timeframe: string,
  limit: number,
): Promise<BinanceFetchResult> {
  return fetchKlines(symbol, timeframe, limit);
}

export async function fetchBinanceCandles(symbol: string, timeframe: string): Promise<Candle[]> {
  const res = await fetchKlines(symbol, timeframe, SMC_CONFIG.maxCandles);
  return res.candles;
}

export async function fetchBinanceDailyCandles(symbol: string): Promise<Candle[]> {
  const res = await fetchKlines(symbol, "1d", SMC_CONFIG.maxDailyCandles);
  return res.candles;
}
