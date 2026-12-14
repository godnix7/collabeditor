import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDb (dir) {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'coderoom.db'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL,
      pass TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, settings TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS resets (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
      locked INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS members (
      room_id TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
      role TEXT NOT NULL, banned INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL, PRIMARY KEY (room_id, user_id));
    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, role TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (room_id TEXT PRIMARY KEY REFERENCES rooms ON DELETE CASCADE, state BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      label TEXT NOT NULL, author TEXT NOT NULL, files TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      user_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
      file_id TEXT NOT NULL, anchor TEXT NOT NULL, line INTEGER NOT NULL, parent INTEGER,
      user_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, text TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
  `)
  // Columns added after the first release.
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'ai_key')) db.exec('ALTER TABLE users ADD COLUMN ai_key TEXT')
  // Earlier colours failed contrast with white labels.
  db.exec("UPDATE users SET color = '#2f66c4' WHERE color = '#3b76d9'; UPDATE users SET color = '#0b7561' WHERE color = '#0e8a72';")
  // Small helpers so callers write SQL, not statement plumbing.
  db.get = (sql, ...args) => db.prepare(sql).get(...args)
  db.all = (sql, ...args) => db.prepare(sql).all(...args)
  db.run = (sql, ...args) => db.prepare(sql).run(...args)
  return db
}
