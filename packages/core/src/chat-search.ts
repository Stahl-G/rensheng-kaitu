import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ChatDocument, listChatFiles, readChat } from "./chats.js";
import { KaituError } from "./errors.js";
import type { Workspace } from "./workspace.js";

const INDEX_FILE = ".kaitu/index.sqlite";

export interface ChatSearchResult {
  id: string;
  title: string;
  date: string;
  file: string;
  snippet: string;
}

interface IndexedFile {
  file: string;
  mtime: number;
  ctime: number;
  size: number;
}

export function openIndex(ws: Workspace): DatabaseSync {
  const path = ws.resolve(INDEX_FILE, { internal: true });
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chats USING fts5(
      file UNINDEXED, id UNINDEXED, title, date UNINDEXED, text, tokenize='trigram'
    );
    CREATE TABLE IF NOT EXISTS files (
      file TEXT PRIMARY KEY, mtime REAL NOT NULL, ctime REAL NOT NULL, size INTEGER NOT NULL
    );
  `);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch (closeError) {
      throw new AggregateError([error, closeError], "Index initialization and close failed");
    }
    throw error;
  }
}

function transaction(db: DatabaseSync, write: () => void): void {
  db.exec("BEGIN");
  try {
    write();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function indexDocument(db: DatabaseSync, ws: Workspace, document: ChatDocument): void {
  const { file, header, messages } = document;
  const stat = statSync(ws.resolve(file));
  db.prepare("DELETE FROM chats WHERE file = ?").run(file);
  db.prepare("INSERT INTO chats (file, id, title, date, text) VALUES (?, ?, ?, ?, ?)").run(
    file,
    header.id,
    header.title,
    header.created,
    messages.map((message) => message.text).join("\n"),
  );
  db.prepare("INSERT OR REPLACE INTO files (file, mtime, ctime, size) VALUES (?, ?, ?, ?)").run(
    file,
    stat.mtimeMs,
    stat.ctimeMs,
    stat.size,
  );
}

function syncIndex(db: DatabaseSync, ws: Workspace): void {
  const indexed = new Map(
    (db.prepare("SELECT * FROM files").all() as unknown as IndexedFile[]).map((row) => [row.file, row]),
  );
  transaction(db, () => {
    for (const file of listChatFiles(ws)) {
      const before = indexed.get(file);
      indexed.delete(file);
      const stat = statSync(ws.resolve(file));
      if (before?.mtime === stat.mtimeMs && before.ctime === stat.ctimeMs && before.size === stat.size) {
        continue;
      }
      indexDocument(db, ws, readChat(ws, file));
    }
    const unavailable = ws.unavailableFiles("chats");
    for (const file of indexed.keys()) {
      if (unavailable.some((path) => file === path || file.startsWith(`${path}/`))) continue;
      db.prepare("DELETE FROM chats WHERE file = ?").run(file);
      db.prepare("DELETE FROM files WHERE file = ?").run(file);
    }
  });
}

export function updateChatIndex(ws: Workspace, documents: ChatDocument[]): void {
  const db = openIndex(ws);
  try {
    transaction(db, () => {
      for (const document of documents) indexDocument(db, ws, document);
    });
  } finally {
    db.close();
  }
}

export function reindexChats(ws: Workspace): number {
  ws.assertDownloaded("chats");
  const db = openIndex(ws);
  try {
    const files = listChatFiles(ws);
    transaction(db, () => {
      db.exec("DELETE FROM chats; DELETE FROM files;");
      for (const file of files) indexDocument(db, ws, readChat(ws, file));
    });
    return files.length;
  } finally {
    db.close();
  }
}

const hanWordBoundary = /(?<=\p{Script=Han})\s+(?=\p{Script=Han})/u;
let chineseSegmenter: Intl.Segmenter | undefined;

function searchTerms(query: string): string[] {
  if (/^\p{Script=Han}{4,}$/u.test(query)) {
    chineseSegmenter ??= new Intl.Segmenter("zh", { granularity: "word" });
    return Array.from(chineseSegmenter.segment(query), (part) => part.segment);
  }
  return query.split(hanWordBoundary);
}

export function querySearchIndex(db: DatabaseSync, kind: "notes" | "chats", query: string, limit: number) {
  const table = kind === "notes" ? "notes" : "chats";
  const columns = table === "notes" ? "file, title, text" : "id, title, date, file, text";
  const tieBreak = table === "notes" ? "file" : "julianday(date) DESC, file";
  // Prefer existing literal-phrase matches. Use Chinese word boundaries when a
  // continuous phrase has no hits or the user entered separate Chinese words.
  let terms = query.split(hanWordBoundary);
  if (terms.every((term) => [...term].length >= 3)) {
    const phrase = terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(" AND ");
    const order = table === "notes" ? "rank" : `rank, ${tieBreak}`;
    const rows = db
      .prepare(`SELECT ${columns} FROM ${table} WHERE ${table} MATCH ? ORDER BY ${order} LIMIT ?`)
      .all(phrase, limit);
    if (rows.length || terms.length > 1) return rows;
    terms = searchTerms(query);
    if (terms.length === 1) return rows;
  }

  // Trigram MATCH cannot see one- or two-character words. Rank the complete
  // candidate set before taking the limit, with the title weighted as in chat search.
  const order = `ORDER BY relevance DESC, ${tieBreak} LIMIT ?`;
  if (terms.length === 1) {
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    return db
      .prepare(`SELECT ${columns},
        (length(lower(title)) - length(replace(lower(title), lower(?), ''))) * 3
          + length(lower(text)) - length(replace(lower(text), lower(?), '')) AS relevance
        FROM ${table}
        WHERE title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' ${order}`)
      .all(query, query, pattern, pattern, limit);
  }

  // Bind the word list once so a long segmented query does not grow the SQL expression tree.
  const words = JSON.stringify(terms);
  return db
    .prepare(`WITH words(word) AS (SELECT lower(value) FROM json_each(?))
      SELECT ${columns}, (SELECT sum(
        (length(lower(title)) - length(replace(lower(title), word, ''))) * 3
          + length(lower(text)) - length(replace(lower(text), word, ''))) FROM words) AS relevance
      FROM ${table} WHERE NOT EXISTS (
        SELECT 1 FROM words WHERE instr(lower(title), word) = 0 AND instr(lower(text), word) = 0
      ) ${order}`)
    .all(words, limit);
}

export function excerpt(text: string, query: string): string {
  const normalized = text.replace(/\s+/gu, " ");
  const folded = normalized.toLowerCase();
  let at = folded.indexOf(query.toLowerCase());
  if (at < 0) {
    for (const term of searchTerms(query)) {
      at = folded.indexOf(term.toLowerCase());
      if (at >= 0) break;
    }
  }
  const start = Math.max(0, at - 35);
  const end = Math.min(normalized.length, start + 140);
  return `${start ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

export function searchChats(ws: Workspace, query: string, opts: { limit?: number } = {}): ChatSearchResult[] {
  const term = query.trim();
  if (!term) return [];
  const limit = opts.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new KaituError("检索条数必须是正整数", "INVALID_INPUT");
  }
  const db = openIndex(ws);
  try {
    syncIndex(db, ws);
    const rows = querySearchIndex(db, "chats", term, limit);
    const unavailable = ws.unavailableFiles("chats");
    return rows
      .filter(
        (row) => !unavailable.some((file) => row.file === file || String(row.file).startsWith(`${file}/`)),
      )
      .map((row) => ({
        id: row.id as string,
        title: row.title as string,
        date: row.date as string,
        file: row.file as string,
        snippet: excerpt(`${row.title}\n${row.text}`, term),
      }));
  } finally {
    db.close();
  }
}
