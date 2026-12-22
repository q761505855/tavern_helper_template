/* eslint-disable @typescript-eslint/no-require-imports, import-x/no-nodejs-modules */
process.env.TS_NODE_COMPILER_OPTIONS = JSON.stringify({ module: 'CommonJS', moduleResolution: 'Node' });
require('ts-node/register/transpile-only');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { klona } = require('klona');
const { createPinia, defineStore, setActivePinia } = require('pinia');
const { computed, ref, watch } = require('vue');

let runtime;

Object.assign(globalThis, {
  _: require('lodash'),
  z: require('zod').z,
  klona,
  computed,
  defineStore,
  ref,
  watch,
  getScriptId: () => 'interaction-inserter-test',
  getChatCompletionModel: () => 'test-model',
  getVariables: ({ type }) => runtime.variables[type],
  updateVariablesWith: (updater, { type }) => {
    runtime.variables[type] = updater(runtime.variables[type]);
  },
  getChatMessages: () => runtime.messages,
  setChatMessages: async (messages, options) => {
    runtime.setCalls.push({ messages, options });
  },
  eventOn: () => ({ stop() {} }),
  generateRaw: async config => {
    runtime.requests.push(config);
    return '互动回复';
  },
  tavern_events: {
    CHATCOMPLETION_MODEL_CHANGED: 'chatcompletion_model_changed',
    MESSAGE_SENT: 'message_sent',
  },
  iframe_events: {
    STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'stream_token_received_incrementally',
    STREAM_TOKEN_RECEIVED_FULLY: 'stream_token_received_fully',
  },
  toastr: {
    success: message => runtime.successes.push(message),
    warning: message => runtime.warnings.push(message),
  },
});

const { useInteractionStore } = require('../src/interaction-inserter/store.ts');

function makeSession(id, merged) {
  return {
    id,
    mode: 'scene',
    title: id,
    messages: [{ id: `${id}-message`, role: 'user', content: '互动', createdAt: 1 }],
    merged,
    sendToContext: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

function createStore(message, savedReply) {
  runtime = {
    requests: [],
    messages: message === undefined ? [] : [{ message_id: 7, message }],
    setCalls: [],
    successes: [],
    warnings: [],
    variables: {
      script: {},
      chat: {
        interactionInserter: {
          characters: [],
          sessions: [makeSession('merged', true), makeSession('pending', false)],
          activeSessionId: 'merged',
        },
      },
    },
  };
  if (savedReply) runtime.variables.chat.interactionInserter.sessions[0].messages.push(savedReply);
  setActivePinia(createPinia());
  return useInteractionStore();
}

test('custom Gemini 3.8 Flash omits top_p without changing other models or the current API', async () => {
  const store = createStore();
  const api = store.settings.api;
  Object.assign(api, { mode: 'custom', model: 'gemini-3.8-flash', apiurl: 'https://example.com/v1' });
  store.draft = '测试';
  await store.sendMessage();
  assert.equal(runtime.requests[0].custom_api.top_p, 'unset');
  assert.equal(runtime.requests[0].custom_api.model, api.model);

  api.model = 'gemini-4-hydrogen';
  await store.retryLastUserMessage();
  assert.equal(runtime.requests[1].custom_api.top_p, undefined);

  api.mode = 'current';
  api.model = 'gemini-3.8-flash';
  await store.retryLastUserMessage();
  assert.equal(runtime.requests[2].custom_api, undefined);
});

test('custom API persists raw body inputs and sends typed YAML fields and a unique exclusion list', async () => {
  const store = createStore();
  const api = store.settings.api;
  assert.equal(api.includeBody, '');
  assert.equal(api.excludeBody, '');
  Object.assign(api, {
    mode: 'custom',
    apiurl: 'https://example.com/v1',
    key: 'test-key',
    includeBody: 'response_format:\n  type: json_object\ntop_k: 50\nflag: false',
    excludeBody: 'top_p, reasoning_effort，top_p\n seed\n',
  });
  store.persistSettings();
  assert.deepEqual(runtime.variables.script.interactionInserterSettings.api, api);
  store.draft = '测试';
  await store.sendMessage();
  const custom = runtime.requests[0].custom_api;
  assert.equal(custom.source, 'custom');
  assert.deepEqual(custom.custom_include_body, { response_format: { type: 'json_object' }, top_k: 50, flag: false });
  assert.deepEqual(custom.custom_exclude_body, ['top_p', 'reasoning_effort', 'seed']);
  assert.equal(custom.custom_include_headers.Authorization, 'Bearer test-key');

  store.settings.api.includeBody = '';
  store.settings.api.key = '';
  await store.retryLastUserMessage();
  assert.deepEqual(runtime.requests[1].custom_api.custom_include_body, {});
  assert.equal(runtime.requests[1].custom_api.custom_include_headers.Authorization, '');
  store.settings.api.excludeBody = '';
  await store.retryLastUserMessage();
  assert.equal(runtime.requests[2].custom_api.source, undefined);
});

test('invalid body YAML preserves the draft and previous reply and is ignored in current API mode', async () => {
  const store = createStore();
  store.settings.api.mode = 'custom';
  store.draft = '已有消息';
  await store.sendMessage();
  const before = JSON.stringify(store.activeSession.messages);
  store.draft = '保留草稿';
  for (const input of ['top_k: [', '- top_p', '50']) {
    store.settings.api.includeBody = input;
    assert.match(store.bodyParamsError, /YAML/);
    await store.sendMessage();
    await store.retryLastUserMessage();
    assert.equal(JSON.stringify(store.activeSession.messages), before);
    assert.equal(store.draft, '保留草稿');
    assert.equal(runtime.requests.length, 1);
  }
  store.settings.api.mode = 'current';
  assert.equal(store.bodyParamsError, undefined);
  await store.sendMessage();
  assert.equal(runtime.requests[1].custom_api, undefined);
});

test('cancel merge removes every current-message context and restores merged sessions to pending', async () => {
  const store = createStore(
    [
      '原正文',
      '<interaction_records_context>第一段</interaction_records_context>',
      '<interaction_records_context data-edited="yes">修改后的第二段</interaction_records_context>',
    ].join('\n\n'),
  );

  await store.cancelMessageMerge();

  assert.deepEqual(runtime.setCalls, [
    {
      messages: [{ message_id: 7, message: '原正文' }],
      options: { refresh: 'affected' },
    },
  ]);
  assert.deepEqual(
    store.state.sessions.map(session => ({ id: session.id, merged: session.merged })),
    [
      { id: 'merged', merged: false },
      { id: 'pending', merged: false },
    ],
  );
  assert.deepEqual(runtime.successes, ['已取消合并 2 段互动内容']);
});

test('cancel merge leaves session state untouched when the current message has no context block', async () => {
  const store = createStore('普通正文');

  await store.cancelMessageMerge();

  assert.deepEqual(runtime.setCalls, []);
  assert.equal(store.state.sessions[0].merged, true);
  assert.deepEqual(runtime.warnings, ['当前楼层没有已合并的互动内容']);
});

test('cancel merge warns without changing sessions when there is no current message', async () => {
  const store = createStore(undefined);

  await store.cancelMessageMerge();

  assert.deepEqual(runtime.setCalls, []);
  assert.equal(store.state.sessions[0].merged, true);
  assert.deepEqual(runtime.warnings, ['当前没有可取消合并的楼层消息']);
});

test('opening an old chat recovers truncated assistant text from the original reply', () => {
  const rawContent = '<game>前文\n<span style="color:red">重点</span>后文</game>';
  const store = createStore(undefined, { id: 'reply', role: 'assistant', content: '前文', rawContent, createdAt: 2 });
  const reply = store.activeSession.messages[1];
  assert.equal(store.messageContent(reply), '前文\n重点后文');
  assert.equal(reply.content, '前文\n重点后文');
  assert.equal(reply.rawContent, rawContent);
});

test('message editing exposes raw text but persists the processed body', () => {
  const store = createStore();
  const message = store.state.sessions[0].messages[0];
  message.content = '处理后的正文';
  message.rawContent = '<think>调试信息</think>\n<game>处理后的正文</game>\n<summary>摘要</summary>';

  store.startEditingMessage(message.id);
  assert.equal(store.editingMessageDraft, message.rawContent);
  store.saveEditingMessage();

  assert.equal(message.rawContent, '<think>调试信息</think>\n<game>处理后的正文</game>\n<summary>摘要</summary>');
  assert.equal(message.content, '处理后的正文');
});
