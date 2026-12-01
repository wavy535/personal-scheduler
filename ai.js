// Claude API 連携（メインプロセス側）。APIキーはレンダラーに渡さない。
const Anthropic = require('@anthropic-ai/sdk');
const AnthropicClient = Anthropic.default || Anthropic;

const MODEL = 'claude-opus-5-5';

function client(apiKey) {
  // キー未設定なら SDK の標準の解決順（ANTHROPIC_API_KEY 等）に任せる
  return apiKey ? new AnthropicClient({ apiKey }) : new AnthropicClient();
}

async function structured(apiKey, { system, prompt, schema, effort = 'low', maxTokens = 4000 }) {
  const res = await client(apiKey).beta.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort, format: { type: 'json_schema', schema } },
  });
  if (res.stop_reason === 'refusal') throw new Error('リクエストが受け付けられませんでした');
  if (res.stop_reason === 'max_tokens') throw new Error('応答が長すぎて途中で終了しました');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

function friendlyError(err) {
  if (err instanceof AnthropicClient.AuthenticationError) return 'APIキーが正しくありません（設定画面で確認してください）';
  if (err instanceof AnthropicClient.PermissionDeniedError) return 'このAPIキーではモデルを利用できません';
  if (err instanceof AnthropicClient.RateLimitError) return '利用上限に達しました。しばらくしてから再試行してください';
  if (err instanceof AnthropicClient.APIConnectionError) return 'Claude API に接続できません（オフライン時はローカルの再調整を使用します）';
  if (err instanceof AnthropicClient.APIError) return `Claude API エラー（${err.status}）`;
  return String(err && err.message ? err.message : err);
}

// ---- AIタスク再調整（FUNC-07） ----
const ADJUST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['assignments', 'message'],
  properties: {
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId', 'start', 'end'],
        properties: {
          taskId: { type: 'string' },
          start: { type: 'string', description: 'YYYY-MM-DDTHH:mm（ローカル時刻）' },
          end: { type: 'string', description: 'YYYY-MM-DDTHH:mm（ローカル時刻）' },
        },
      },
    },
    message: { type: 'string', description: 'ユーザーに見せる再調整の説明（2文以内）' },
  },
};

const TONE = { cheer: '前向きに励ます口調', logic: '理由を簡潔に示す論理的な口調', simple: '最小限の言葉で' };

async function readjust(apiKey, payload) {
  return structured(apiKey, {
    system:
      'あなたはスケジュール再調整エンジンです。作業が足りないタスクに対して、与えられた空き時間スロットの中だけに作業ブロックを割り当てます。' +
      '制約: 各ブロックは必ずいずれかの空きスロット内に完全に収めること。ブロック同士を重ねないこと。各タスクの締め切りより前に終えること。' +
      '1ブロックは最大で workMin 分、ブロックの間には breakMin 分以上の休憩を空けること。締め切りが早いタスク・優先度が高いタスクを先に、' +
      'できるだけ1日に詰め込みすぎないように配置してください。' +
      `message は ${TONE[payload.tone] || TONE.cheer} の日本語で、何をどこへ動かしたかを伝えてください。`,
    prompt: JSON.stringify(payload, null, 1),
    schema: ADJUST_SCHEMA,
    effort: 'medium',
    maxTokens: 8000,
  });
}

async function ping(apiKey) {
  const res = await client(apiKey).messages.create({
    model: MODEL,
    max_tokens: 64,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: '「接続OK」とだけ返してください。' }],
  });
  return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

module.exports = { readjust, ping, friendlyError, MODEL };
