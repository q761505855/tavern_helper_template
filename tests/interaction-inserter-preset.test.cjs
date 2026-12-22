/* eslint-disable @typescript-eslint/no-require-imports, import-x/no-nodejs-modules */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');

const {
  buildWorldbookContent,
  buildInteractionMacros,
  convertPresetToOrderedPrompts,
  extractInteractionReplyContent,
  collectSendableInteractionHistory,
  sanitizeInteractionReplyContent,
  normalizePresetLike,
  parseInteractionPresetJson,
  stringifyInteractionPreset,
} = require('../src/interaction-inserter/preset.ts');

const defaultPresetJson = JSON.parse(readFileSync('tavern_sync/互动插入器预设/互动插入器预设.json', 'utf8'));
const DEFAULT_INTERACTION_PRESET = normalizePresetLike(defaultPresetJson);

const prompts = {
  scene: 'scene rules',
  private: 'private rules',
  remote: 'remote rules',
};

function tavernPreset(overrides = {}) {
  return {
    temperature: 1,
    stream_openai: true,
    prompts: [
      {
        identifier: 'main',
        name: '[ii_auto] Main Prompt',
        system_prompt: true,
        role: 'system',
        content: 'Main prompt',
      },
      { identifier: 'worldInfoBefore', name: 'World Info before', system_prompt: true, marker: true },
      { identifier: 'personaDescription', name: 'Persona Description', system_prompt: true, marker: true },
      { identifier: 'charDescription', name: 'Char Description', system_prompt: true, marker: true },
      {
        identifier: 'iiModePrompt',
        name: '[ii_auto] Interaction mode prompt',
        system_prompt: true,
        role: 'system',
        content: '{{ii_scene_prompt}}{{ii_private_prompt}}{{ii_remote_prompt}}',
      },
      {
        identifier: 'iiInteractionHistory',
        name: 'Interaction history',
        system_prompt: true,
        role: 'user',
        content: '',
      },
      {
        identifier: 'iiUserInput',
        name: 'User input',
        system_prompt: true,
        role: 'user',
        content: '',
      },
      {
        identifier: 'disabledPrompt',
        name: '[ii_auto] Disabled Prompt',
        system_prompt: true,
        role: 'system',
        content: 'must not appear',
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'worldInfoBefore', enabled: true },
          { identifier: 'personaDescription', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'iiModePrompt', enabled: true },
          { identifier: 'iiInteractionHistory', enabled: true },
          { identifier: 'iiUserInput', enabled: true },
          { identifier: 'disabledPrompt', enabled: false },
        ],
      },
    ],
    assistant_prefill: '',
    use_sysprompt: false,
    extensions: {},
    ...overrides,
  };
}

test('converts SillyTavern preset prompts using prompt_order identifiers', () => {
  const ordered = convertPresetToOrderedPrompts(tavernPreset(), {
    mode: 'private',
    prompts,
    contextPrompt: 'context rules',
    interactionHistory: [
      { role: 'user', content: 'User: hello' },
      { role: 'assistant', content: 'Assistant: hi' },
    ],
  });

  assert.deepEqual(ordered, [
    { role: 'system', content: 'Main prompt' },
    'world_info_before',
    'persona_description',
    'char_description',
    { role: 'system', content: 'private rules' },
    { role: 'user', content: 'User: hello' },
    { role: 'assistant', content: 'Assistant: hi' },
    'user_input',
  ]);
});

test('skips prompts disabled in SillyTavern prompt_order even when prompt content exists', () => {
  const ordered = convertPresetToOrderedPrompts(tavernPreset(), {
    mode: 'scene',
    prompts,
    contextPrompt: 'context rules',
    interactionHistory: [],
  });

  assert.equal(ordered.some(item => typeof item === 'object' && item.content === 'must not appear'), false);
});

test('falls back to prompts array order when prompt_order is missing', () => {
  const preset = tavernPreset({ prompt_order: [] });
  const ordered = convertPresetToOrderedPrompts(preset, {
    mode: 'scene',
    prompts,
    contextPrompt: 'context rules',
    interactionHistory: [],
  });

  assert.deepEqual(ordered.slice(0, 3), [{ role: 'system', content: 'Main prompt' }, 'world_info_before', 'persona_description']);
});

test('converts Tavern Helper preset objects returned by getPreset', () => {
  const ordered = convertPresetToOrderedPrompts(
    {
      prompts: [
        { id: 'main', name: '[ii_auto] Main Prompt', enabled: true, role: 'system', content: 'Main prompt' },
        {
          id: 'disabled',
          name: '[ii_auto] Disabled Prompt',
          enabled: false,
          role: 'system',
          content: 'must not appear',
        },
        {
          id: 'iiModePrompt',
          name: '[ii_auto] Mode Prompt',
          enabled: true,
          role: 'system',
          content: '{{ii_remote_prompt}}',
        },
        { id: 'iiInteractionHistory', name: 'Interaction history', enabled: true, role: 'user', content: '' },
        { id: 'iiUserInput', name: 'User input', enabled: true, role: 'user', content: '' },
      ],
      prompts_unused: [],
      extensions: {},
    },
    {
      mode: 'remote',
      prompts,
      contextPrompt: 'context rules',
      interactionHistory: [{ role: 'user', content: 'Alice: ping' }],
    },
  );

  assert.deepEqual(ordered, [
    { role: 'system', content: 'Main prompt' },
    { role: 'system', content: 'remote rules' },
    { role: 'user', content: 'Alice: ping' },
    'user_input',
  ]);
});

test('exports Tavern Helper preset objects as SillyTavern preset JSON', () => {
  const exported = JSON.parse(
    stringifyInteractionPreset({
      settings: { source: 'tavern-helper-internal' },
      prompts: [
        { id: 'main', name: 'Main Prompt', enabled: true, role: 'system', content: 'Main prompt' },
        { id: 'disabled', name: 'Disabled Prompt', enabled: false, role: 'system', content: 'must not appear' },
      ],
      prompts_unused: [{ id: 'unused', name: 'Unused Prompt', role: 'system', content: 'unused' }],
      extensions: {},
    }),
  );

  assert.equal('settings' in exported, false);
  assert.equal('prompts_unused' in exported, false);
  assert.equal(exported.prompts[0].identifier, 'main');
  assert.equal('id' in exported.prompts[0], false);
  assert.deepEqual(exported.prompt_order[0].order, [
    { identifier: 'main', enabled: true },
    { identifier: 'disabled', enabled: false },
  ]);
});

test('appends user_input when imported SillyTavern preset does not include interaction user input node', () => {
  const ordered = convertPresetToOrderedPrompts(
    tavernPreset({
      prompts: [
        {
          identifier: 'main',
          name: '[ii_auto] Main Prompt',
          system_prompt: true,
          role: 'system',
          content: 'Main prompt',
        },
      ],
      prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
    }),
    {
      mode: 'scene',
      prompts,
      contextPrompt: 'context rules',
      interactionHistory: [],
    },
  );

  assert.deepEqual(ordered, [{ role: 'system', content: 'Main prompt' }, 'user_input']);
});

test('falls back to injecting interaction history when an imported preset has no history node', () => {
  const ordered = convertPresetToOrderedPrompts(
    tavernPreset({
      prompts: [
        {
          identifier: 'main',
          name: '[ii_auto] Main Prompt',
          system_prompt: true,
          role: 'system',
          content: 'Main prompt',
        },
      ],
      prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
    }),
    {
      mode: 'scene',
      prompts,
      contextPrompt: 'context rules',
      interactionHistory: [{ role: 'user', content: '[当前互动]\nuser:之前的消息' }],
    },
  );

  assert.deepEqual(ordered, [
    { role: 'system', content: 'Main prompt' },
    { role: 'user', content: '[当前互动]\nuser:之前的消息' },
    'user_input',
  ]);
});

test('[ii_auto] follows the active prompt_order toggle over prompt.enabled', () => {
  const ordered = convertPresetToOrderedPrompts(
    tavernPreset({
      prompts: [
        { identifier: 'on', name: '规则 [ii_auto]', enabled: false, role: 'system', content: 'enabled by order' },
        { identifier: 'off', name: '[ii_auto] 规则', enabled: true, role: 'system', content: 'disabled by order' },
        { identifier: 'unmarked', name: '普通规则', enabled: true, role: 'system', content: 'unmarked' },
        { identifier: 'contentOnly', name: '内容中的标签', role: 'system', content: '[ii_auto]' },
      ],
      prompt_order: [
        { character_id: 100000, order: [{ identifier: 'off', enabled: true }] },
        {
          character_id: 100001,
          order: [
            { identifier: 'personaDescription', enabled: true },
            { identifier: 'off', enabled: false },
            { identifier: 'on', enabled: true },
            { identifier: 'unmarked', enabled: true },
            { identifier: 'contentOnly', enabled: true },
          ],
        },
      ],
    }),
    { mode: 'scene', prompts, contextPrompt: '', interactionHistory: [] },
  );

  assert.deepEqual(ordered, ['persona_description', { role: 'system', content: 'enabled by order' }, 'user_input']);
});

test('[ii_auto] follows prompt.enabled when prompt_order is missing', () => {
  const ordered = convertPresetToOrderedPrompts(
    tavernPreset({
      prompts: [
        { identifier: 'off', name: '[ii_auto] 关闭', enabled: false, role: 'system', content: 'disabled' },
        { identifier: 'on', name: '[ii_auto] 开启', enabled: true, role: 'user', content: '{{ii_private_prompt}}' },
        { identifier: 'default', name: '[ii_auto] 默认', role: 'assistant', content: 'enabled by default' },
        { identifier: 'unmarked', name: '普通规则', enabled: true, role: 'system', content: 'unmarked' },
      ],
      prompt_order: [],
    }),
    { mode: 'private', prompts, contextPrompt: '', interactionHistory: [] },
  );

  assert.deepEqual(ordered, [
    { role: 'user', content: 'private rules' },
    { role: 'assistant', content: 'enabled by default' },
    'user_input',
  ]);
});

test('[ii_on] keeps its existing behavior alongside [ii_auto]', () => {
  const markedPrompts = [
    { identifier: 'force', name: '[ii_on] 规则', enabled: false, role: 'system', content: 'forced on' },
    { identifier: 'both', name: '[ii_on][ii_auto] 规则', enabled: false, role: 'system', content: 'both markers' },
    { identifier: 'unmarked', name: '普通规则', enabled: true, role: 'system', content: 'unmarked' },
  ];
  const options = { mode: 'scene', prompts, contextPrompt: '', interactionHistory: [] };
  const enabledOrdered = [
    { role: 'system', content: 'forced on' },
    { role: 'system', content: 'both markers' },
    'user_input',
  ];

  assert.deepEqual(
    convertPresetToOrderedPrompts(tavernPreset({ prompts: markedPrompts, prompt_order: [] }), options),
    enabledOrdered,
  );
  assert.deepEqual(
    convertPresetToOrderedPrompts(
      tavernPreset({
        prompts: markedPrompts,
        prompt_order: [
          {
            character_id: 100001,
            order: markedPrompts.map(prompt => ({ identifier: prompt.identifier, enabled: true })),
          },
        ],
      }),
      options,
    ),
    enabledOrdered,
  );
  assert.deepEqual(
    convertPresetToOrderedPrompts(
      tavernPreset({
        prompts: markedPrompts,
        prompt_order: [
          {
            character_id: 100001,
            order: markedPrompts.map(prompt => ({ identifier: prompt.identifier, enabled: false })),
          },
        ],
      }),
      options,
    ),
    ['user_input'],
  );
});

test('mode prompt macros are mutually exclusive', () => {
  assert.deepEqual(buildInteractionMacros({ mode: 'remote', prompts, contextPrompt: 'context rules' }), {
    '{{ii_scene_prompt}}': '',
    '{{ii_private_prompt}}': '',
    '{{ii_remote_prompt}}': 'remote rules',
    '{{ii_context_prompt}}': 'context rules',
  });
});

test('expands worldbook insertion macros from template', () => {
  const content = buildWorldbookContent('Header\n{{ii_interaction_records}}\nFooter', '玩家：调查书架');

  assert.equal(content, 'Header\n玩家：调查书架\nFooter');
});

test('trims worldbook macro output without appending records outside the template', () => {
  const content = buildWorldbookContent('Before\n\n{{ii_interaction_records}}\n\n', 'AI：回应');

  assert.equal(content, 'Before\n\nAI：回应');
});

test('removes XML-style tagged blocks from interaction replies', () => {
  const content = sanitizeInteractionReplyContent(`女班长:
(担忧地看向你)“冷阳君……？”

<SomeCustomTag>
任何不该出现在互动回复里的结构化附加内容。
</SomeCustomTag>`);

  assert.equal(content, '女班长:\n(担忧地看向你)“冷阳君……？”');
});

test('extracts an optional think block without exposing it in the display body', () => {
  const { extractInteractionThinking, sanitizeInteractionReplyContent } = require('../src/interaction-inserter/preset.ts');
  const raw = '<think_lingxi>先整理上下文\n再决定回应</think_lingxi>\n<game>正文内容</game>';

  assert.equal(extractInteractionThinking(raw), '先整理上下文\n再决定回应');
  assert.equal(extractInteractionThinking('<think_nya~>变体思考</think_nya~>'), '变体思考');
  assert.equal(extractInteractionThinking('<game>没有思考</game>'), '');
  assert.equal(sanitizeInteractionReplyContent(raw), '正文内容');
});

test('matches game content outside a think block when think contains game examples', () => {
  const content = sanitizeInteractionReplyContent(
    '<think_lingxi>格式要求：正文包裹在<game></game>标签中。</think_lingxi>\n'
      + '<game>真正的正文</game>',
  );

  assert.equal(content, '真正的正文');
});

test('unwraps the primary game block while hiding trailing structured blocks', () => {
  const content = sanitizeInteractionReplyContent(
    '<game>工具正文</game>\n\n<summary>仅供模型吸收的摘要</summary>\n\n<options><option>选项</option></options>',
  );

  assert.equal(content, '工具正文');
});

test('unwraps a game block that follows a thinking block with non-word tag characters', () => {
  const content = sanitizeInteractionReplyContent(
    '<think_nya~>\n内心独白\n</think_nya~>\n<game>\n夜雨敲窗。\n</game>\n<summary>\n摘要\n</summary>\n<details><summary>留言</summary>\n喵\n</details>\n<options>\n<option>A</option>\n</options>',
  );

  assert.equal(content, '夜雨敲窗。');
});

test('keeps styled paragraphs and the dialogue following a line-leading span', () => {
  const raw = [
    '<think_lingxi>内部说明</think_lingxi>',
    '<game>',
    '<p style="color: #8BD6E9;">窗外下起雨来。',
    '</p>',
    '“我带了',
    '<span style="color: #ff7675; font-weight: bold;">两把伞',
    '</span>呢，分你一把。”',
    '',
    '“走吧。”',
    '</game>',
    '<summary>摘要</summary>',
  ].join('\n');

  const text = sanitizeInteractionReplyContent(raw);
  assert.match(text, /^窗外下起雨来。/);
  assert.match(text, /我带了\s*两把伞\s*呢，分你一把。/);
  assert.match(text, /“走吧。”$/);
  assert.doesNotMatch(text, /<|内部说明|摘要/);
});

test('keeps streamed formatted text before the span and body close', () => {
  const start = '<content>前文\n<span style="color: red;">强调';
  assert.equal(sanitizeInteractionReplyContent(start), '前文\n强调');
  assert.equal(sanitizeInteractionReplyContent(start + '</span>后文<br>下一行</content>'), '前文\n强调后文\n下一行');
});

test('hides only the closed metadata block when normal text follows on the same line', () => {
  const raw = '正文\n<SomeCustomTag>附加信息</SomeCustomTag>还有正文';
  assert.equal(sanitizeInteractionReplyContent(raw), '正文\n还有正文');
});

test('shows streamed game content before the closing game tag arrives', () => {
  const content = sanitizeInteractionReplyContent('<think_nya~>\n内心独白\n</think_nya~>\n<game>\n夜雨敲窗，林照');

  assert.equal(content, '夜雨敲窗，林照');
});

test('unwraps a content block while hiding trailing structured blocks', () => {
  const content = sanitizeInteractionReplyContent(
    '<content>正文内容</content>\n\n<summary>仅供模型吸收的摘要</summary>\n\n<options><option>选项</option></options>',
  );

  assert.equal(content, '正文内容');
});

test('shows streamed content before the closing content tag arrives', () => {
  const content = sanitizeInteractionReplyContent('<think_nya~>\n内心独白\n</think_nya~>\n<content>\n夜雨敲窗，林照');

  assert.equal(content, '夜雨敲窗，林照');
});

test('removes a closed tagged block in the middle while keeping text after it', () => {
  const content = sanitizeInteractionReplyContent('正文一\n<think_nya~>噪音</think_nya~>\n正文二');

  assert.equal(content, '正文一\n\n正文二');
});

test('hides incomplete XML-style tagged blocks while streaming interaction replies', () => {
  const content = sanitizeInteractionReplyContent(`白娅:
(攥紧裙摆)“……”

<SomeCustomTag>
still streaming`);

  assert.equal(content, '白娅:\n(攥紧裙摆)“……”');
});

test('prefers content from game_content tool calls over an empty normal response', () => {
  const content = extractInteractionReplyContent({
    content: '',
    tool_calls: [
      {
        id: 'call_game_content',
        type: 'function',
        function: {
          name: 'game_content',
          arguments: JSON.stringify({ content: '<game>工具正文</game>' }),
        },
      },
    ],
  });

  assert.equal(content, '<game>工具正文</game>');
});

test('falls back to ordinary response content when no tool content exists', () => {
  assert.equal(extractInteractionReplyContent('普通文本回复'), '普通文本回复');
  assert.equal(extractInteractionReplyContent({ content: '普通对象回复', tool_calls: [] }), '普通对象回复');
});

test('supports tool arguments supplied as an object and ignores tools without content', () => {
  const content = extractInteractionReplyContent({
    content: '不应优先使用',
    tool_calls: [
      { function: { name: 'other_tool', arguments: JSON.stringify({ value: 1 }) } },
      { function: { name: 'game_content', arguments: { content: '对象参数正文' } } },
    ],
  });

  assert.equal(content, '对象参数正文');
});

test('collects only manually marked earlier pending interactions in creation order', () => {
  const sessions = [
    {
      id: 'current',
      createdAt: 300,
      merged: false,
      sendToContext: false,
      messages: [{ role: 'user', content: '执行操作' }],
    },
    {
      id: 'unmarked',
      createdAt: 100,
      merged: false,
      sendToContext: false,
      messages: [{ role: 'assistant', content: '不要带上' }],
    },
    {
      id: 'marked-later-than-current',
      createdAt: 400,
      merged: false,
      sendToContext: true,
      messages: [{ role: 'assistant', content: '未来互动' }],
    },
    {
      id: 'marked-second',
      createdAt: 200,
      merged: false,
      sendToContext: true,
      messages: [{ role: 'assistant', content: '角色B建议先谈判' }],
    },
    {
      id: 'marked-first',
      createdAt: 50,
      merged: false,
      sendToContext: true,
      messages: [{ role: 'user', content: '是否杀死角色A' }],
    },
    {
      id: 'merged',
      createdAt: 25,
      merged: true,
      sendToContext: true,
      messages: [{ role: 'assistant', content: '已合并不要带上' }],
    },
  ];

  const history = collectSendableInteractionHistory(sessions, sessions[0], {
    historyLimit: 20,
    labelMessage: message => `${message.role}:${message.content}`,
  });

  assert.deepEqual(history, [
    { role: 'system', content: '以下是玩家手动标记要带入本轮生成的待合并互动记录，按创建时间从早到晚排列。' },
    { role: 'user', content: '[前置互动 1]\nuser:是否杀死角色A' },
    { role: 'user', content: '[前置互动 2]\nassistant:角色B建议先谈判' },
    { role: 'user', content: '[当前互动]\nuser:执行操作' },
  ]);
});

test('parses and preserves real SillyTavern preset shape', () => {
  const preset = parseInteractionPresetJson(JSON.stringify(tavernPreset({ custom_top_level: true })));

  assert.equal(preset.custom_top_level, true);
  assert.ok(Array.isArray(preset.prompts));
  assert.ok(Array.isArray(preset.prompt_order));
  assert.equal(preset.prompts[0].identifier, 'main');
  assert.equal('settings' in preset, false);
  assert.equal('prompts_unused' in preset, false);
});

test('default interaction preset is exportable as SillyTavern preset JSON', () => {
  assert.ok(Array.isArray(DEFAULT_INTERACTION_PRESET.prompts));
  assert.ok(Array.isArray(DEFAULT_INTERACTION_PRESET.prompt_order));
  assert.deepEqual(DEFAULT_INTERACTION_PRESET.prompt_order, defaultPresetJson.prompt_order);
  assert.ok(
    DEFAULT_INTERACTION_PRESET.prompts.some(
      prompt => prompt.extra?.interactionInserter?.type === 'interaction_history',
    ),
  );
  assert.ok(DEFAULT_INTERACTION_PRESET.prompts.some(prompt => prompt.extra?.interactionInserter?.type === 'user_input'));
  assert.equal('settings' in DEFAULT_INTERACTION_PRESET, false);
  assert.equal('prompts_unused' in DEFAULT_INTERACTION_PRESET, false);
});

test('default interaction preset uses Chinese prompt text and names', () => {
  const serialized = JSON.stringify(DEFAULT_INTERACTION_PRESET);
  const englishDefaults = [
    'Main Prompt',
    'Auxiliary Prompt',
    'Post-History Instructions',
    'Interaction Inserter',
    'Write your next reply',
    'Start a new Chat',
    'Continue your last message',
    'Enhance Definitions',
    'Default (none)',
  ];

  for (const text of englishDefaults) {
    assert.equal(serialized.includes(text), false, `${text} should not appear in the default preset`);
  }
});

test('default interaction preset is tailored to interaction inserter generation', () => {
  const preset = DEFAULT_INTERACTION_PRESET;
  const order = preset.prompt_order[0].order.filter(entry => entry.enabled !== false).map(entry => entry.identifier);
  const mainPrompt = preset.prompts.find(prompt => prompt.identifier === 'main');
  const corePrompt = preset.prompts.find(prompt => prompt.name === '✅互动插入器核心规则');
  const modePrompt = preset.prompts.find(prompt => prompt.name === '互动插入器：当前模式提示词');
  const historyPrompt = preset.prompts.find(prompt => prompt.extra?.interactionInserter?.type === 'interaction_history');
  const inputPrompt = preset.prompts.find(prompt => prompt.extra?.interactionInserter?.type === 'user_input');
  const inputIndex = order.indexOf(inputPrompt.identifier);

  assert.ok(order.includes(modePrompt.identifier));
  assert.ok(order.includes(historyPrompt.identifier));
  assert.ok(order.includes(inputPrompt.identifier));
  assert.ok(inputIndex > order.indexOf(historyPrompt.identifier));
  assert.ok(inputIndex > order.indexOf(corePrompt.identifier));
  assert.match(mainPrompt.content, /互动插入器|轻量互动|主剧情/);
  assert.equal(modePrompt.content, '{{ii_scene_prompt}}{{ii_private_prompt}}{{ii_remote_prompt}}');
});
