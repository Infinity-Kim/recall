'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Атомарная запись JSON: временный файл рядом + rename. */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** Прочитать JSON; при отсутствии файла - fallback, при ошибке разбора - {error}. */
function readJsonSafe(file, fallback = null) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { value: fallback, missing: true };
    return { value: fallback, error: e.message };
  }
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { value: fallback, error: `${path.basename(file)}: ${e.message}` };
  }
}

function listFiles(dir, ext = '.json') {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(ext) && !f.startsWith('.')).sort();
  } catch {
    return [];
  }
}

const DAY_MS = 86400000;

/** Локальная дата YYYY-MM-DD. */
function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfLocalDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** Разбор JSON-аргумента: строка JSON или путь к файлу. */
function parseJsonArg(arg, cwd = process.cwd()) {
  if (arg == null) throw new Error('нужен JSON или путь к JSON-файлу');
  const s = String(arg).trim();
  if (s.startsWith('{') || s.startsWith('[')) return JSON.parse(s);
  const file = path.resolve(cwd, s);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { writeJsonAtomic, readJsonSafe, listFiles, localDate, startOfLocalDay, parseJsonArg, DAY_MS };
