import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIntegrationIndicators,
  detectIntegrationKey,
  getKnownIntegration,
  splitIntegrationIndicators,
} from '../src/components/tool-integration-activity';
import type {
  ToolActivity,
  ToolGroupActivity,
} from '../src/shared/chat-contracts';

function groupActivity(
  overrides: Partial<ToolGroupActivity> = {},
): ToolGroupActivity {
  return {
    groupId: 'gmail',
    pluginName: 'Google Workspace',
    displayName: 'Gmail',
    status: 'loading',
    ...overrides,
  };
}

function toolActivity(overrides: Partial<ToolActivity> = {}): ToolActivity {
  return {
    toolCallId: 'call-1',
    toolName: 'mcp_00000000000000000000000000000000_search_m_deadbeefdeadbeef',
    status: 'running',
    input: '{}',
    ...overrides,
  };
}

test('detects integration keys from group and tool identifiers', () => {
  assert.equal(detectIntegrationKey('gmail'), 'gmail');
  assert.equal(
    detectIntegrationKey('Gmail Search', 'Google Workspace'),
    'gmail',
  );
  assert.equal(detectIntegrationKey('google-drive'), 'google-drive');
  assert.equal(
    detectIntegrationKey('Google Calendar', 'Google Workspace'),
    'google-calendar',
  );
  assert.equal(detectIntegrationKey('github'), 'github');
  assert.equal(detectIntegrationKey('slack_post_message'), 'slack');
  assert.equal(detectIntegrationKey('notion_search'), 'notion');
  assert.equal(detectIntegrationKey('search_web'), undefined);
  assert.equal(detectIntegrationKey('terminal'), undefined);
});

test('groups multiple tool groups of the same plugin under one indicator', () => {
  const indicators = buildIntegrationIndicators(
    [
      groupActivity({
        groupId: 'gmail-search',
        displayName: 'Gmail Search',
        status: 'loading',
      }),
      groupActivity({
        groupId: 'gmail-read',
        displayName: 'Gmail Read',
        status: 'loaded',
      }),
      groupActivity({
        groupId: 'google-drive',
        displayName: 'Google Drive',
        status: 'loaded',
      }),
    ],
    [],
  );

  assert.equal(indicators.length, 2);
  const gmail = indicators.find((indicator) => indicator.key === 'gmail');
  assert.ok(gmail);
  assert.equal(gmail.displayName, 'Gmail');
  assert.equal(gmail.pluginName, 'Google Workspace');
  assert.equal(gmail.status, 'loading');
  assert.ok(indicators.some((indicator) => indicator.key === 'google-drive'));

  const settled = buildIntegrationIndicators(
    [
      groupActivity({
        groupId: 'gmail-search',
        displayName: 'Gmail Search',
        status: 'loaded',
      }),
      groupActivity({
        groupId: 'gmail-read',
        displayName: 'Gmail Read',
        status: 'loaded',
      }),
    ],
    [],
  );
  assert.equal(settled.length, 1);
  assert.equal(settled[0].key, 'gmail');
  assert.equal(settled[0].status, 'idle');
});

test('tracks loading, active, complete, error and unavailable states', () => {
  const loading = buildIntegrationIndicators(
    [groupActivity({ status: 'loading' })],
    [],
  );
  assert.equal(loading[0].status, 'loading');

  const active = buildIntegrationIndicators(
    [groupActivity({ status: 'loaded' })],
    [toolActivity({ status: 'running', groupId: 'gmail' })],
  );
  assert.equal(active[0].status, 'active');

  const complete = buildIntegrationIndicators(
    [groupActivity({ status: 'loaded' })],
    [toolActivity({ status: 'complete', groupId: 'gmail' })],
  );
  assert.equal(complete[0].status, 'complete');

  const failed = buildIntegrationIndicators(
    [],
    [toolActivity({ status: 'error', groupId: 'gmail', error: 'boom' })],
  );
  assert.equal(failed[0].status, 'error');

  const unavailable = buildIntegrationIndicators(
    [groupActivity({ status: 'unavailable' })],
    [],
  );
  assert.equal(unavailable[0].status, 'unavailable');
});

test('an execution in progress wins over a previously failed execution', () => {
  const indicators = buildIntegrationIndicators(
    [],
    [
      toolActivity({
        toolCallId: 'call-1',
        status: 'error',
        groupId: 'gmail',
        error: 'failed',
      }),
      toolActivity({
        toolCallId: 'call-2',
        status: 'running',
        groupId: 'gmail',
      }),
    ],
  );

  assert.equal(indicators.length, 1);
  assert.equal(indicators[0].status, 'active');
  assert.equal(indicators[0].toolCount, 2);
});

test('loaded clears the loading state for the same group', () => {
  const indicators = buildIntegrationIndicators(
    [groupActivity({ status: 'loading' }), groupActivity({ status: 'loaded' })],
    [],
  );

  assert.equal(indicators.length, 1);
  assert.equal(indicators[0].status, 'idle');
});

test('attributes executions by tool name when metadata is absent', () => {
  const indicators = buildIntegrationIndicators(
    [],
    [
      toolActivity({ toolName: 'gmail_send_email', status: 'running' }),
      toolActivity({
        toolCallId: 'call-2',
        toolName: 'gmail_get_message',
        status: 'complete',
      }),
    ],
  );

  assert.equal(indicators.length, 1);
  assert.equal(indicators[0].key, 'gmail');
  assert.equal(indicators[0].status, 'active');
  assert.equal(indicators[0].toolCount, 2);
});

test('attributes opaque MCP tool ids to the only loaded integration', () => {
  const indicators = buildIntegrationIndicators(
    [groupActivity({ status: 'loaded' })],
    [toolActivity({ status: 'running' })],
  );

  assert.equal(indicators.length, 1);
  assert.equal(indicators[0].key, 'gmail');
  assert.equal(indicators[0].status, 'active');
});

test('does not guess which integration an opaque MCP tool belongs to', () => {
  const indicators = buildIntegrationIndicators(
    [
      groupActivity({ groupId: 'gmail', status: 'loaded' }),
      groupActivity({
        groupId: 'google-drive',
        displayName: 'Google Drive',
        status: 'loaded',
      }),
    ],
    [toolActivity({ status: 'running' })],
  );

  assert.equal(indicators.length, 2);
  assert.ok(indicators.every((indicator) => indicator.status !== 'active'));
});

test('native tools never produce integration indicators', () => {
  const indicators = buildIntegrationIndicators(
    [],
    [
      toolActivity({ toolName: 'terminal', status: 'running' }),
      toolActivity({
        toolCallId: 'call-2',
        toolName: 'read_file',
        status: 'complete',
      }),
    ],
  );

  assert.deepEqual(indicators, []);
});

test('shows at most three indicators and reports the overflow count', () => {
  const indicators = buildIntegrationIndicators(
    [
      groupActivity({ groupId: 'gmail', status: 'loaded' }),
      groupActivity({
        groupId: 'google-drive',
        displayName: 'Google Drive',
        status: 'loaded',
      }),
      groupActivity({
        groupId: 'google-calendar',
        displayName: 'Google Calendar',
        status: 'loading',
      }),
      groupActivity({
        groupId: 'github',
        displayName: 'GitHub',
        status: 'loaded',
      }),
      groupActivity({
        groupId: 'slack',
        displayName: 'Slack',
        status: 'loaded',
      }),
    ],
    [],
  );

  assert.equal(indicators.length, 5);
  const { visible, overflow } = splitIntegrationIndicators(indicators, 3);
  assert.equal(visible.length, 3);
  assert.equal(overflow.length, 2);
  // Loading activity is prioritised over idle integrations.
  assert.equal(visible[0].key, 'google-calendar');
});

test('orders active integrations before idle ones and keeps first-seen order for ties', () => {
  const indicators = buildIntegrationIndicators(
    [
      groupActivity({ groupId: 'gmail', status: 'loaded' }),
      groupActivity({
        groupId: 'google-drive',
        displayName: 'Google Drive',
        status: 'loaded',
      }),
    ],
    [toolActivity({ status: 'running', groupId: 'google-drive' })],
  );

  assert.deepEqual(
    indicators.map((indicator) => indicator.key),
    ['google-drive', 'gmail'],
  );
});

test('exposes known integration labels and tolerates a zero limit', () => {
  assert.equal(getKnownIntegration('gmail')?.displayName, 'Gmail');
  assert.equal(getKnownIntegration('unknown'), undefined);

  const indicators = buildIntegrationIndicators(
    [groupActivity({ status: 'loaded' })],
    [],
  );
  const { visible, overflow } = splitIntegrationIndicators(indicators, 0);
  assert.equal(visible.length, 0);
  assert.equal(overflow.length, 1);
});
