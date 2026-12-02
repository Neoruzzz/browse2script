'use strict';

const fs = require('node:fs');
const path = require('node:path');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function writeFile(file, value, mode) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, value, mode ? { mode } : undefined);
}

function truncate(value, max) {
  const s = String(value ?? '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function slug(value, max = 80) {
  return String(value || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(-max) || 'item';
}

/** Never print a full credential in a report. */
function mask(value) {
  const s = String(value ?? '');
  if (!s) return '';
  if (s.length <= 8) return '***';
  return s.slice(0, 3) + '***' + s.slice(-2);
}

/** Turn an arbitrary label into a safe env var suffix. */
function envName(value) {
  return String(value || 'VALUE')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
    .slice(0, 60) || 'VALUE';
}

function nowIso() {
  return new Date().toISOString();
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

module.exports = {
  ensureDir,
  readJson,
  writeJson,
  writeFile,
  truncate,
  slug,
  mask,
  envName,
  nowIso,
  stamp,
};
