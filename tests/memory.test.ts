import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import Database from 'better-sqlite3';
import { NODES, type ToolPermissionMode } from '../src/shared/chat-contracts';
import { getToolsForNode } from '../src/ai/tools';
import { MemoryStore } from '../src/main/memory-store';
import { createDesktopToolRuntime } from '../src/main/tool-runtime';

const stores: MemoryStore[] = [];
const tempDirectories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createStore(projectId?: string) {
  const directory = mkdtempSync(path.join(tmpdir(), 'chanakya-memory-'));
  tempDirectories.push(directory);
  const store = new MemoryStore(
    path.join(directory, 'memories.sqlite'),
    projectId,
  );
  stores.push(store);
  return { store, databasePath: path.join(directory, 'memories.sqlite') };
}

test('initializes FTS5 and saves, searches, updates, and deletes memories', () => {
  const { store } = createStore('project-alpha');
  const saved = store.save(
    {
      type: 'preference',
      content: 'Use TypeScript for desktop applications',
      confidence: 0.9,
    },
    'conversation-1',
  );

  assert.equal(saved.duplicate, false);
  assert.equal(saved.memory.sourceConversationId, 'conversation-1');
  assert.equal(store.search('TypeScript desktop').length, 1);

  const updated = store.update({
    id: saved.memory.id,
    content: 'Use Rust for embedded systems',
  });
  assert.ok(
    store.search('embedded systems').some((item) => item.id === updated.id),
  );
  assert.equal(store.search('TypeScript desktop').length, 0);

  store.delete(updated.id);
  assert.equal(store.search('embedded systems').length, 0);
  assert.throws(() => store.delete(updated.id), /was not found/);
});

test('persists memories and rebuilds searchable state after reopening', () => {
  const { store, databasePath } = createStore('project-alpha');
  const saved = store.save({
    type: 'fact',
    content: 'The application uses SQLite FTS5 memory search',
    confidence: 0.8,
  });
  store.close();

  const database = new Database(databasePath);
  assert.equal(database.pragma('user_version', { simple: true }), 1);
  database.close();

  const reopened = new MemoryStore(databasePath, 'project-alpha');
  stores.push(reopened);
  assert.equal(reopened.get(saved.memory.id)?.content, saved.memory.content);
  assert.equal(reopened.search('SQLite FTS5').length, 1);
});

test('searches global and matching project memories without leaking other projects', () => {
  const { store } = createStore('project-alpha');
  store.save({
    type: 'preference',
    content: 'Use TypeScript across projects',
    confidence: 0.8,
  });
  store.save({
    type: 'decision-experience',
    content: 'Alpha project uses TypeScript',
    projectId: 'project-alpha',
    confidence: 0.8,
  });
  store.save({
    type: 'decision-experience',
    content: 'Beta project uses TypeScript',
    projectId: 'project-beta',
    confidence: 0.8,
  });

  const alphaResults = store.search('TypeScript', {
    scope: 'relevant',
    projectId: 'project-alpha',
  });
  assert.equal(alphaResults.length, 2);
  assert.ok(
    alphaResults.every(
      (item) => item.projectId === null || item.projectId === 'project-alpha',
    ),
  );
  assert.equal(store.search('TypeScript', { scope: 'relevant' }).length, 1);
});

test('deduplicates equivalent content and never silently replaces conflicting memories', () => {
  const { store } = createStore();
  const first = store.save({
    type: 'preference',
    content: 'I prefer light mode',
    confidence: 0.8,
  });
  const duplicate = store.save({
    type: 'preference',
    content: '  I PREFER   light mode ',
    confidence: 0.6,
  });
  const conflict = store.save({
    type: 'preference',
    content: 'I prefer dark mode',
    confidence: 0.8,
  });

  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.memory.id, first.memory.id);
  assert.equal(conflict.duplicate, false);
  assert.equal(store.list({ scope: 'global', limit: 10 }).length, 2);
  assert.equal(store.get(first.memory.id)?.content, 'I prefer light mode');
});

test('rejects likely credentials, duplicate updates, and missing records', () => {
  const { store } = createStore();
  const original = store.save({
    type: 'fact',
    content: 'The service uses a local database',
    confidence: 0.8,
  });
  const other = store.save({
    type: 'fact',
    content: 'The service uses encrypted local storage',
    confidence: 0.8,
  });

  assert.throws(
    () =>
      store.save({
        type: 'fact',
        content: 'API_KEY=super-secret-value-123456',
        confidence: 0.8,
      }),
    /credential or secret/,
  );
  assert.throws(
    () =>
      store.update({ id: other.memory.id, content: original.memory.content }),
    /Equivalent memory already exists/,
  );
  assert.throws(
    () =>
      store.update({
        id: '00000000-0000-4000-8000-000000000000',
        content: 'Missing record',
      }),
    /was not found/,
  );
});

test('clears all rows and returns the number removed', () => {
  const { store } = createStore();
  store.save({ type: 'fact', content: 'Local fact', confidence: 0.8 });
  store.save({
    type: 'preference',
    content: 'Local preference',
    confidence: 0.8,
  });
  assert.equal(store.clearAll(), 2);
  assert.equal(store.list({ scope: 'all', limit: 100 }).length, 0);
  assert.equal(store.search('fact preference').length, 0);
});

test('retrieves a bounded relevant memory context with project scope', async () => {
  const { store } = createStore('project-alpha');
  store.save({
    type: 'preference',
    content: 'The user prefers TypeScript',
    confidence: 0.9,
  });
  store.save({
    type: 'decision-experience',
    content: 'This project uses SQLite',
    projectId: 'project-alpha',
    confidence: 0.8,
  });
  store.save({
    type: 'fact',
    content: 'The user enjoys hiking',
    confidence: 0.8,
  });
  const runtime = createDesktopToolRuntime(
    { execute: async () => ({ output: {} }), getEnvironmentInfo: () => ({}) },
    async () => {
      throw new Error('Search provider should not be used by memory tests.');
    },
    store,
  );
  const context = runtime.getConversationContext?.(
    'conversation-1',
    'How should I configure SQLite in this TypeScript project?',
  );

  assert.ok(context?.includes('The user prefers TypeScript'));
  assert.ok(context?.includes('This project uses SQLite'));
  assert.ok(!context?.includes('enjoys hiking'));
  assert.ok(context?.includes('Current project scope ID: project-alpha'));
});

test('limits memory mutation tools to Agent mode and write-enabled permission modes', () => {
  const buildTools = (node: string, permissionMode: ToolPermissionMode) =>
    getToolsForNode('chat', node as typeof NODES.executor, {
      runtime: { execute: async () => ({ output: {} }) },
      runId: 'run-id',
      conversationId: 'conversation-id',
      signal: new AbortController().signal,
      requestApproval: async () => 'approved',
      requestUserQuestions: async () => [],
      internetEnabled: false,
      getToolPermissionMode: () => permissionMode,
    });

  const askTools = buildTools(NODES.ask, 'allow-conversation');
  assert.ok('memory_search' in askTools);
  assert.ok(!('memory_save' in askTools));

  const readOnlyAgentTools = buildTools(NODES.executor, 'read-only');
  assert.ok('memory_search' in readOnlyAgentTools);
  assert.ok(!('memory_save' in readOnlyAgentTools));
  assert.ok(!('memory_update' in readOnlyAgentTools));
  assert.ok(!('memory_delete' in readOnlyAgentTools));

  const writableAgentTools = buildTools(NODES.executor, 'allow-conversation');
  assert.ok('memory_search' in writableAgentTools);
  assert.ok('memory_save' in writableAgentTools);
  assert.ok('memory_update' in writableAgentTools);
  assert.ok('memory_delete' in writableAgentTools);
});
