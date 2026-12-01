// Gemini API 連携（メインプロセス側）— 課題の収集（チェックリスト・文章からの抽出）を担当
const { GoogleGenAI, ApiError, createPartFromBase64 } = require('@google/genai');

const DEFAULT_MODEL = 'gemini-3.8-flash';

const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    subject: { type: 'string', description: '科目名（チェックリストの表記のまま）。科目が無い個人的なタスクは空文字' },
    title: { type: 'string', description: '課題名（チェックリストの表記のまま。科目名は含めない）' },
    deadline: { type: 'string', description: '本当の締切。ローカル時刻 YYYY-MM-DDTHH:mm。不明なら空文字' },
    lateDeadline: { type: 'string', description: '遅れ提出の受付期限（あれば）。YYYY-MM-DDTHH:mm、無ければ空文字' },
    status: { type: 'string', enum: ['未提出', '提出済み', '不明'] },
    estimateMin: { type: 'integer', description: '所要時間の見積もり（分、15分単位）' },
    notes: { type: 'string', description: '提出先や注意点など短いメモ。無ければ空文字' },
  },
  required: ['subject', 'title', 'deadline', 'lateDeadline', 'status', 'estimateMin', 'notes'],
};
const SCHEMA = {
  type: 'object',
  properties: { items: { type: 'array', items: ITEM_SCHEMA } },
  required: ['items'],
};

const RULES =
  '日付の相対表現（明日、来週金曜など）は現在日時を基準に具体的な日時に直してください。年が書かれていない日付は、現在日時以降で最も近い年とみなします。' +
  '時刻の指定がない締切は 23:59 とします。「00:00」締切は前日の 23:59 として扱ってください。' +
  '所要時間が書かれていない場合は内容から現実的に見積もってください（目安：小テスト30分、ワークシート60分、レポート・新聞180分、発表資料240分）。';

function client(apiKey) {
  // GEMINI_BASE_URL はテスト用（偽の API サーバーでの動作確認）
  return new GoogleGenAI({ apiKey, ...(process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: process.env.GEMINI_BASE_URL } } : {}) });
}

async function extract(apiKey, model, system, prompt, pdfs = []) {
  const contents = pdfs.length
    ? [{ role: 'user', parts: [{ text: prompt }, ...pdfs.flatMap((d) => [{ text: `--- 添付資料: ${d.name} ---` }, createPartFromBase64(d.base64, 'application/pdf')])] }]
    : prompt;
  const res = await client(apiKey).models.generateContent({
    model: model || DEFAULT_MODEL,
    contents,
    config: {
      systemInstruction: system,
      responseMimeType: 'application/json',
      responseJsonSchema: SCHEMA,
      temperature: 0,
    },
  });
  const text = res.text;
  if (!text) throw new Error('Gemini から空の応答が返りました（安全フィルタ等で止まった可能性があります）');
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.items)) throw new Error('Gemini の応答の形式が想定と違います');
  return data;
}

/** KITポータル（課題状況照会）・Moodle・課題チェックリストから課題を抽出 */
function extractKit(apiKey, { portalText, moodleText, checklistText, courses, rules, pdfs = [], now, weekday, model }) {
  const sections = [];
  if (rules) sections.push(`=== 本当の締切のルール（ユーザーが書いたもの。最優先）===\n${rules}`);
  if (portalText) sections.push(`=== 学修支援システム「課題状況照会」の画面テキスト ===\n${portalText}`);
  if (moodleText) sections.push(`=== Moodle の画面テキスト ===\n${moodleText}`);
  if (checklistText) sections.push(`=== 課題チェックリスト（Markdown、別の定期タスクが更新しているもの）===\n${checklistText}`);
  return extract(
    apiKey,
    model,
    'あなたは大学の課題管理システムの画面を読み取るアシスタントです。与えられた画面テキストから、提出物・小テストなどの課題を1件ずつ抽出してJSONで返します。' +
      '同じ課題が複数の資料に出てくる場合は1件にまとめてください。' +
      '課題状況照会の「提出状況」が提出済み・受付済み・登録済みなら status は「提出済み」、未提出なら「未提出」。Moodle の小テストで受験済み・評点ありのもの、課題で「提出済み」のものは「提出済み」。' +
      'チェックリストに [x] が付いた課題は「提出済み」。チェックリストに「本当の締切」が書かれている場合は、システムの提出終了日時より優先して deadline に入れ、システムの日時は lateDeadline に入れてください。' +
      '課題状況照会の「提出終了日時」は、科目によっては遅れ提出の受付期限で本当の締切ではありません。「本当の締切のルール」や添付資料（課題管理表・提出ルールなどのPDF）に締切が書かれている課題は、そちらを本当の締切として deadline に入れ、システムの日時を lateDeadline に入れてください。' +
      '優先順位は「本当の締切のルール」＞添付資料＞チェックリスト＞システムの日時です。' +
      '「自己点検」は含めないでください。メニューやお知らせ、表の見出しなど課題でない文字は無視してください。' +
      (courses ? `対象科目は次の科目だけです（これ以外の科目の課題は出力しない）：${courses}。` : '') +
      RULES,
    `現在日時: ${now}（${weekday}曜日）\n\n${sections.join('\n\n')}${pdfs.length ? `\n\n添付資料（PDF）が${pdfs.length}件あります。` : ''}`,
    pdfs,
  );
}

/** 自由な文章からタスクを抽出 */
function extractText(apiKey, { text, now, weekday, model }) {
  return extract(
    apiKey,
    model,
    'あなたはスケジュール管理アプリのタスク入力アシスタントです。ユーザーが書いた文章から、締切のある作業タスクを抽出してJSONで返します。' +
      '複数のタスクが含まれていれば分けてください。status はすべて「未提出」とします。' +
      RULES,
    `現在日時: ${now}（${weekday}曜日）\n\n入力:\n${text}`,
  );
}

async function ping(apiKey, model) {
  const res = await client(apiKey).models.generateContent({ model: model || DEFAULT_MODEL, contents: '「接続OK」とだけ返してください。' });
  return (res.text || '').trim();
}

function friendlyError(err) {
  if (err instanceof ApiError) {
    if (err.status === 400 && /API key/i.test(err.message)) return 'Gemini APIキーが正しくありません（設定画面で確認してください）';
    if (err.status === 401 || err.status === 403) return 'Gemini APIキーでこの操作が許可されていません';
    if (err.status === 404) return 'Gemini のモデル名が見つかりません（設定画面でモデル名を確認してください）';
    if (err.status === 429) return 'Gemini の利用上限に達しました。しばらくしてから再試行してください';
    if (err.status >= 500) return `Gemini 側のエラーです（${err.status}）。時間をおいて再試行してください`;
    return `Gemini API エラー（${err.status}）`;
  }
  if (err instanceof SyntaxError) return 'Gemini の応答を読み取れませんでした';
  if (err && /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(String(err.message || err))) return 'Gemini API に接続できません（ネットワークを確認してください）';
  return String(err && err.message ? err.message : err);
}

module.exports = { extractKit, extractText, ping, friendlyError, DEFAULT_MODEL };
