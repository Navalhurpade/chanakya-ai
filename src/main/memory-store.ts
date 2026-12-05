import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  MemoryListInput,
  MemoryRecord,
  MemorySaveInput,
  MemoryType,
  MemoryUpdateInput,
} from '../shared/memory-contracts';

type MemoryRow = {
  id: string;
  type: MemoryType;
  content: string;
  source_conversation_id: string | null;
  project_id: string | null;
  confidence: number;
  created_at: string;
  updated_at: string;
};

type MemoryScope = 'all' | 'global' | 'project' | 'relevant';

export type MemorySearchOptions = {
  projectId?: string;
  scope?: MemoryScope;
  limit?: number;
};

export type MemorySaveResult = {
  memory: MemoryRecord;
  duplicate: boolean;
};

const MEMORY_SCHEMA_VERSION = 1;
const SEARCH_STOP_WORDS = new Set([
  'about',
  'after',
  'also',
  'and',
  'are',
  'because',
  'been',
  'before',
  'being',
  'but',
  'can',
  'could',
  'did',
  'does',
  'doing',
  'for',
  'from',
  'get',
  'has',
  'have',
  'help',
  'how',
  'into',
  'its',
  'just',
  'make',
  'more',
  'most',
  'need',
  'not',
  'please',
  'should',
  'some',
  'than',
  'that',
  'the',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'use',
  'using',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'will',
  'with',
  'would',
  'you',
  'your',
]);

const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:api[_ -]?key|access[_ -]?token|password|secret|credential)\s*[:=]\s*\S{8,}/i,
  /\bbearer\s+[A-Za-z0-9._~+/-]{20,}/i,
  /\b(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/i,
];

export class MemoryNotFoundError extends Error {
  constructor(id: string) {
    super(`Memory "${id}" was not found.`);
    this.name = 'MemoryNotFoundError';
  }
}

export class DuplicateMemoryError extends Error {
  constructor(existingId: string) {
    super(`Equivalent memory already exists as "${existingId}".`);
    this.name = 'DuplicateMemoryError';
  }
}

export function detectCurrentProjectId(startDirectory = process.cwd()) {
  let directory = path.resolve(startDirectory);

  while (true) {
    if (existsSync(path.join(directory, '.git'))) {
      return process.platform === 'win32' ? directory.toLowerCase() : directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export class MemoryStore {
  private readonly database: Database.Database;
  readonly currentProjectId: string | undefined;

  constructor(
    databasePath: string,
    currentProjectId = detectCurrentProjectId(),
  ) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.currentProjectId = currentProjectId;
    this.database = new Database(databasePath);
    try {
      this.database.pragma('journal_mode = WAL');
      this.database.pragma('busy_timeout = 5000');
      this.migrate();
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  close() {
    if (this.database.open) this.database.close();
  }

  search(
    query: string,
    { projectId, scope = 'all', limit = 5 }: MemorySearchOptions = {},
  ): MemoryRecord[] {
    const tokens = tokenizeQuery(query);
    if (!tokens.length) return [];

    const matchExpression = tokens
      .map((token) => `"${token.replaceAll('"', '""')}"`)
      .join(' OR ');
    const { clause, parameters } = this.getScopeFilter(scope, projectId);
    const rows = this.database
      .prepare(
        `SELECT m.*
         FROM memories_fts
         JOIN memories AS m ON m.rowid = memories_fts.rowid
         WHERE memories_fts MATCH ?${clause}
         ORDER BY bm25(memories_fts), m.updated_at DESC
         LIMIT ?`,
      )
      .all(matchExpression, ...parameters, limit) as MemoryRow[];

    return rows.map(toMemoryRecord);
  }

  list({
    query,
    scope = 'all',
    projectId,
    limit = 100,
  }: MemoryListInput): MemoryRecord[] {
    if (query) {
      return this.search(query, { projectId, scope, limit });
    }

    const { clause, parameters } = this.getScopeFilter(scope, projectId);
    const rows = this.database
      .prepare(
        `SELECT m.*
         FROM memories AS m
         WHERE 1 = 1${clause}
         ORDER BY m.updated_at DESC, m.created_at DESC
         LIMIT ?`,
      )
      .all(...parameters, limit) as MemoryRow[];
    return rows.map(toMemoryRecord);
  }

  save(
    input: MemorySaveInput,
    sourceConversationId: string | null = null,
  ): MemorySaveResult {
    if (containsLikelySecret(input.content)) {
      throw new Error(
        'Memory content appears to contain a credential or secret and was not saved.',
      );
    }

    const projectId = normalizeProjectId(input.projectId);
    const scopeKey = getScopeKey(projectId);
    const contentHash = getContentHash(input.content);
    const findDuplicate = this.database.prepare(
      `SELECT * FROM memories
       WHERE type = ? AND scope_key = ? AND content_hash = ?
       LIMIT 1`,
    );
    const existing = findDuplicate.get(input.type, scopeKey, contentHash) as
      | MemoryRow
      | undefined;
    if (existing) return { memory: toMemoryRecord(existing), duplicate: true };

    const now = new Date().toISOString();
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO memories (
          id, type, content, source_conversation_id, project_id, scope_key,
          confidence, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.type,
        input.content,
        sourceConversationId,
        projectId,
        scopeKey,
        input.confidence,
        contentHash,
        now,
        now,
      );

    const memory = this.get(id);
    if (!memory) throw new Error('The saved memory could not be reloaded.');
    return { memory, duplicate: false };
  }

  update(input: MemoryUpdateInput): MemoryRecord {
    const currentRow = this.database
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(input.id) as MemoryRow | undefined;
    if (!currentRow) throw new MemoryNotFoundError(input.id);

    const current = toMemoryRecord(currentRow);
    const nextType = input.type ?? current.type;
    const nextContent = input.content ?? current.content;
    const nextProjectId =
      input.projectId === undefined
        ? current.projectId
        : normalizeProjectId(input.projectId);
    if (containsLikelySecret(nextContent)) {
      throw new Error(
        'Memory content appears to contain a credential or secret and was not saved.',
      );
    }

    const scopeKey = getScopeKey(nextProjectId);
    const contentHash = getContentHash(nextContent);
    const duplicate = this.database
      .prepare(
        `SELECT id FROM memories
         WHERE type = ? AND scope_key = ? AND content_hash = ? AND id != ?
         LIMIT 1`,
      )
      .get(nextType, scopeKey, contentHash, input.id) as
      | { id: string }
      | undefined;
    if (duplicate) throw new DuplicateMemoryError(duplicate.id);

    this.database
      .prepare(
        `UPDATE memories
         SET type = ?, content = ?, project_id = ?, scope_key = ?,
             confidence = ?, content_hash = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextType,
        nextContent,
        nextProjectId,
        scopeKey,
        input.confidence ?? current.confidence,
        contentHash,
        new Date().toISOString(),
        input.id,
      );

    const updated = this.get(input.id);
    if (!updated) throw new MemoryNotFoundError(input.id);
    return updated;
  }

  delete(id: string) {
    const result = this.database
      .prepare('DELETE FROM memories WHERE id = ?')
      .run(id);
    if (result.changes === 0) throw new MemoryNotFoundError(id);
  }

  clearAll() {
    return this.database.transaction(() => {
      const { changes } = this.database.prepare('DELETE FROM memories').run();
      return changes;
    })();
  }

  get(id: string): MemoryRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(id) as MemoryRow | undefined;
    return row ? toMemoryRecord(row) : undefined;
  }

  private getScopeFilter(scope: MemoryScope, projectId?: string) {
    switch (scope) {
      case 'global':
        return { clause: ' AND m.project_id IS NULL', parameters: [] };
      case 'project':
        if (!projectId) {
          throw new Error(
            'A project ID is required for project-scoped search.',
          );
        }
        return {
          clause: ' AND m.project_id = ?',
          parameters: [normalizeProjectId(projectId)],
        };
      case 'relevant':
        return projectId
          ? {
              clause: ' AND (m.project_id IS NULL OR m.project_id = ?)',
              parameters: [normalizeProjectId(projectId)],
            }
          : { clause: ' AND m.project_id IS NULL', parameters: [] };
      case 'all':
        return { clause: '', parameters: [] };
    }
  }

  private migrate() {
    const version = this.database.pragma('user_version', {
      simple: true,
    }) as number;
    if (version > MEMORY_SCHEMA_VERSION) {
      throw new Error(
        `Memory database schema version ${version} is newer than supported version ${MEMORY_SCHEMA_VERSION}.`,
      );
    }
    if (version === MEMORY_SCHEMA_VERSION) return;

    this.database.transaction(() => {
      this.database.exec(`
        CREATE TABLE memories (
          rowid INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          type TEXT NOT NULL CHECK (type IN ('fact', 'preference', 'decision-experience')),
          content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 4000),
          source_conversation_id TEXT,
          project_id TEXT,
          scope_key TEXT NOT NULL,
          confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
          content_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (type, scope_key, content_hash)
        );

        CREATE INDEX memories_project_updated
          ON memories (project_id, updated_at DESC);
        CREATE INDEX memories_type_updated
          ON memories (type, updated_at DESC);

        CREATE VIRTUAL TABLE memories_fts USING fts5(
          content,
          content='memories',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );

        CREATE TRIGGER memories_after_insert AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts(rowid, content)
          VALUES (new.rowid, new.content);
        END;

        CREATE TRIGGER memories_after_delete AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content)
          VALUES ('delete', old.rowid, old.content);
        END;

        CREATE TRIGGER memories_after_update AFTER UPDATE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content)
          VALUES ('delete', old.rowid, old.content);
          INSERT INTO memories_fts(rowid, content)
          VALUES (new.rowid, new.content);
        END;
      `);
      this.database.pragma(`user_version = ${MEMORY_SCHEMA_VERSION}`);
    })();
  }
}

function toMemoryRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    type: row.type,
    content: row.content,
    sourceConversationId: row.source_conversation_id,
    projectId: row.project_id,
    confidence: row.confidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeProjectId(projectId: string | null | undefined) {
  if (!projectId) return null;
  const normalized = projectId.trim();
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function getScopeKey(projectId: string | null) {
  return projectId === null ? 'global' : `project:${projectId}`;
}

function getContentHash(content: string) {
  const normalized = content
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return createHash('sha256').update(normalized).digest('hex');
}

function containsLikelySecret(content: string) {
  return SECRET_PATTERNS.some((pattern) => pattern.test(content));
}

function tokenizeQuery(query: string) {
  const tokens = query
    .normalize('NFKC')
    .match(/[\p{L}\p{N}_]+/gu)
    ?.map((token) => token.toLowerCase())
    .filter((token) => token.length > 1 && !SEARCH_STOP_WORDS.has(token));
  return [...new Set(tokens ?? [])].slice(0, 24);
}
