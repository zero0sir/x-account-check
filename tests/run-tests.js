// X查成分 离线回归测试: 从 userscript 抽取纯逻辑函数在 Node 里跑
// 用法: node tests/run-tests.js  (改词表/规则/存储后必跑)
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'x-account-check.user.js'), 'utf8');

function extractFn(name) {
  const st = src.indexOf('function ' + name + '(');
  if (st < 0) throw new Error('fn not found: ' + name);
  let i = src.indexOf('{', st), d = 0, j = i;
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (!d) break; } }
  return src.slice(st, j + 1);
}
function extractConst(name) {
  const m = src.match(new RegExp('const ' + name + ' = ([^;]+);'));
  if (!m) throw new Error('const not found: ' + name);
  return `const ${name} = ${m[1]};`;
}
function extractVar(name) {
  const st = src.indexOf('const ' + name + ' = ');
  const en = src.indexOf('\n];', st);
  return src.slice(st, en + 3);
}

globalThis.localStorage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); } };
globalThis.userStore = new Map();
globalThis.nodeBudget = 0;
globalThis.aiResults = new Map();
globalThis._gm = {};
globalThis.GM_getValue = (k, d) => (k in globalThis._gm ? globalThis._gm[k] : d);
globalThis.GM_setValue = (k, v) => { globalThis._gm[k] = v; };

let code = 'function scheduleSave() {} function scheduleRender() {} const textCache = new Map(); const dirtyUsers = new Set(); function markDirty(k) { dirtyUsers.add(k); } let _prefsCache = null;\n';
const consts = ['STORAGE_KEY', 'FEATURE_VER', 'MAX_USERS', 'MAX_TWEETS_PER_USER', 'VALID_KINDS', 'SKIP_KEYS',
  'LOTTERY_WORDS', 'LURE_WORDS', 'MSG_HOSTS', 'TECH_HOSTS', 'TECH_STRONG', 'TECH_WEAK', 'ACG_HOSTS', 'ACG_STRONG', 'ACG_WEAK',
  'VRC_STRONG', 'VRC_WEAK', 'VRC_CORE_WEAK', 'DJ_STRONG', 'DJ_WEAK', 'PET_STRONG', 'PET_WEAK', 'PHOTO_STRONG', 'PHOTO_WEAK',
  'FIN_STRONG', 'FIN_WEAK', 'SPORT_STRONG', 'SPORT_WEAK', 'MOVIE_STRONG', 'MOVIE_WEAK', 'FOOD_STRONG', 'FOOD_WEAK', 'TRAVEL_STRONG', 'TRAVEL_WEAK',
  'TECH_STRONG_C', 'TECH_WEAK_C', 'ACG_STRONG_C', 'ACG_WEAK_C', 'VRC_STRONG_C', 'VRC_WEAK_C', 'VRC_CORE_C', 'DJ_STRONG_C', 'DJ_WEAK_C',
  'PET_STRONG_C', 'PET_WEAK_C', 'PHOTO_STRONG_C', 'PHOTO_WEAK_C', 'FIN_STRONG_C', 'FIN_WEAK_C', 'SPORT_STRONG_C', 'SPORT_WEAK_C', 'MOVIE_STRONG_C', 'MOVIE_WEAK_C', 'FOOD_STRONG_C', 'FOOD_WEAK_C', 'TRAVEL_STRONG_C', 'TRAVEL_WEAK_C',
  'CREATOR_ROLE_IDS', 'CONSUME_WORDS', 'PRODUCE_WORDS', 'CONSUME_C', 'PRODUCE_C', 'AI_CATEGORIES'];
for (const c of consts) code += extractConst(c) + '\n';
code += extractVar('VRC_ROLES') + '\n';
code += extractVar('CATEGORIES') + '\n';
code += 'for (const r of VRC_ROLES) { r.strongC = compileWords(r.strong); r.weakC = compileWords(r.weak); }\n';
for (const fn of ['escapeRegExp', 'compileWords', 'wordIn', 'countDistinctWords', 'normalizeRecord', 'serializeStore', 'serializeRecordValue',
  'getOrCreateRecord', 'upsertUserMeta', 'recordTweetSample', 'cmpTweetId', 'catBits', 'tweetFeatures', 'computeContent',
  'escapeHtml', 'parseAiJson', 'mergeRecord', 'aiFallbackLabel', 'xacPrefs', 'savePrefs']) code += extractFn(fn) + '\n';
code += 'globalThis.__x = { tweetFeatures, computeContent, upsertUserMeta, getOrCreateRecord, recordTweetSample, escapeHtml, parseAiJson, mergeRecord, aiFallbackLabel, savePrefs, xacPrefs, userStore, aiResults };\n';
eval(code);
const X = globalThis.__x;

let pass = 0, fail = 0;
function eq(a, e, label) {
  if (JSON.stringify(a) === JSON.stringify(e)) pass++;
  else { fail++; console.log('FAIL', label, '| got', JSON.stringify(a), '| want', JSON.stringify(e)); }
}
function feed(handle, bio, posts) {
  X.upsertUserMeta(handle, { followersCount: 500, followingCount: 300, description: bio });
  posts.forEach((t, i) => {
    const f = X.tweetFeatures({ full_text: t, entities: { urls: [] } });
    const rec = X.getOrCreateRecord(handle.toLowerCase());
    rec.s.push(String(9000 + i)); rec.o.push({ id: String(9000 + i), k: 's', bits: f.bits, len: f.len, sm: f.sm, wm: f.wm });
  });
  return X.computeContent(X.userStore.get(handle.toLowerCase()));
}

// ---- 特征位 ----
eq(Boolean(X.tweetFeatures({ full_text: 'うちの柴犬が今日も可愛い', entities: { urls: [] } }).bits & 512), true, 'pet-bit');
eq(Boolean(X.tweetFeatures({ full_text: '今日の株取引、ビットコイン急騰', entities: { urls: [] } }).bits & 2048), true, 'fin-bit');
eq(Boolean(X.tweetFeatures({ full_text: '元気だよ(´・ω・`)ノ', entities: { urls: [] } }).bits & 32), false, 'kaomoji-no-tech');
eq(Boolean(X.tweetFeatures({ full_text: 'これ便利 `npm install x` した', entities: { urls: [] } }).bits & 32), true, 'code-pair-tech');
eq(Boolean(X.tweetFeatures({ full_text: '今日もお仕事がんばる', entities: { urls: [], hashtags: [{ text: 'プログラミング' }, { text: '駆け出しエンジニア' }] } }).bits & 32), true, 'hashtag-tech');

// ---- 子角色门 (v3.6 收紧) ----
eq(String(feed('photographer1', '写真垢です。ポートレート撮影依頼受付中', Array(20).fill('今日の撮影、写真を現像しました。レンズの描写が良い')).badge || '').startsWith('VRChat'), false, 'photographer-not-vrc');
eq(feed('photographer1', '写真垢です。ポートレート撮影依頼受付中', Array(20).fill('今日の撮影、写真を現像しました。レンズの描写が良い')).badge, '摄影/影像', 'photographer-photo');
eq(String(feed('devtool1', '插件作者、工具开发が趣味です', Array(20).fill('新しいプラグインを公開しました。githubで配布中、ドキュメントも更新')).badge || '').startsWith('VRChat'), false, 'devtool-not-vrc');
eq(feed('vrcmodel1', 'VRChatアバター制作してます', Array(20).fill('新しいアバターをboothで販売開始しました #VRChat 改変もした')).badge, 'VRChat·模型作者', 'vrc-model');

// ---- 泛类目竞争 (v3.7): ACG 命中率更高时赢过技术 ----
{
  const posts = [];
  for (let i = 0; i < 10; i++) posts.push('アニメとゲームの話、原神とブルアカ'); // acg
  for (let i = 0; i < 6; i++) posts.push('claude codeとmcpで開発'); // tech
  for (let i = 0; i < 4; i++) posts.push('今日は良い天気');
  eq(feed('mixcat1', '', posts).badge, 'ACG/游戏', 'competition-acg-wins');
}

// ---- 样本按 ID 保新淘汰 (v3.7) ----
{
  const h = 'evict1';
  X.upsertUserMeta(h, { followersCount: 1, followingCount: 1 });
  for (let id = 174; id >= 100; id--) X.recordTweetSample(h, String(id), 's', { bits: 0, len: 5, sm: 0, wm: 0 });
  const rec = X.userStore.get(h);
  eq(rec.o.length, 70, 'evict-window-70');
  eq(Math.min(...rec.o.map((it) => Number(it.id))), 105, 'evict-keeps-newest');
  X.recordTweetSample(h, '50', 's', { bits: 0, len: 5, sm: 0, wm: 0 });
  eq(rec.o.length, 70, 'evict-skip-older');
}

// ---- XSS 转义 / AI 解析 ----
eq(X.escapeHtml('<img src=x onerror="a">&"'), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&quot;', 'escape-html');
{
  const pj = X.parseAiJson('<think>思考 {"primary":"x"}</think>{"primary":"技术/开发","secondary":["这是一个非常非常长的副类别名称啊啊啊"],"summary":"开源工具作者","confidence":"high","reason":"r"}');
  eq(pj && pj.primary, '技术/开发', 'think-strip');
  eq(pj && pj.secondary[0].length <= 16, true, 'secondary-capped');
}
globalThis.aiResults.set('dog', { primary: '生活/日常', secondary: ['宠物分享'], summary: '萌宠博主' });
eq(X.aiFallbackLabel('dog'), '宠物分享', 'fallback-secondary');
globalThis.aiResults.set('x1', { primary: '其他/信息不足', secondary: [], summary: '' });
eq(X.aiFallbackLabel('x1'), null, 'fallback-null');
globalThis.aiResults.set('lowc', { primary: 'VRChat/虚拟社交', secondary: ['模型作者'], summary: 'VRC模型作者', confidence: 'low' });
eq(X.aiFallbackLabel('lowc'), null, 'fallback-low-confidence-blocked');

// ---- 跨标签合并 (v3.7) ----
{
  const mine = { f: 10, fr: 5, fb: null, fg: null, ca: null, sc: null, bt: false, ba: false, bv: false, bd: false, bn: false, bpe: false, bph: false, bfi: false, bsp: false, rb: {}, s: ['100'], p: [], q: [], r: [], o: [{ id: '100', k: 's', bits: 32, len: 5, sm: 0, wm: 0 }] };
  const theirsRaw = { f: 12, fr: 5, o: ['s200:64:5:0:0'] };
  const merged = X.mergeRecord(mine, theirsRaw);
  eq(merged.o.length, 2, 'merge-union');
  eq(merged.f, 10, 'merge-mine-wins');
}

// ---- 兴趣包 (v3.8): 默认关, 开启后生效 ----
{
  const foodPosts = Array(20).fill('今日のランチ、ラーメンが美味しい。自炊のレシピも公開');
  eq(feed('foodie1', 'グルメ垢です', foodPosts).badge, null, 'pack-off-by-default');
  X.savePrefs({ dim: true, packs: { food: true } });
  eq(feed('foodie1', 'グルメ垢です', foodPosts).badge, '美食/料理', 'pack-on-food');
  X.savePrefs({ dim: true, packs: {} });
}

// ---- 告知号创作者 (v2.7.1 回归) ----
{
  const h = 'dukilab';
  X.upsertUserMeta(h, { followersCount: 800, followingCount: 100, description: '告知用アカウント' });
  const rec = X.getOrCreateRecord(h);
  rec.bv = true; rec.bn = true; // harvestUser 对含 VRChat/告知用 的 bio 算出的标记
  const f = X.tweetFeatures({ full_text: '麻雀アセット「○○」をリリースしました。boothリンクはリプライに', entities: { urls: [] } });
  for (let i = 0; i < 12; i++) { rec.s.push(String(8000 + i)); rec.o.push({ id: String(8000 + i), k: 's', bits: f.bits, len: f.len, sm: f.sm, wm: f.wm }); }
  eq(X.computeContent(rec).badge, 'VRChat·机关/插件', 'duki-notice-creator');
}

// ---- 自动识别偏好 (v3.9) ----
{
  X.savePrefs({ dim: true, packs: {}, autoAi: true });
  eq(X.xacPrefs().autoAi, true, 'pref-autoai-on');
  X.savePrefs({ dim: true, packs: {}, autoAi: false });
  eq(X.xacPrefs().autoAi, false, 'pref-autoai-off');
}

// ---- secondary 生造词过滤 (v3.10.1) ----
{
  const pj = X.parseAiJson(JSON.stringify({ primary: '生活/日常', secondary: ['VRC_みみみみ', '摄影'], summary: '日常分享', confidence: 'medium', reason: 'x' }));
  eq(JSON.stringify(pj.secondary), JSON.stringify(['摄影']), 'secondary-junk-filtered');
  globalThis.aiResults.set('junk', { primary: '生活/日常', secondary: ['abc_def'], summary: '日常', confidence: 'high' });
  eq(X.aiFallbackLabel('junk'), '生活/日常', 'fallback-junk-secondary-ignored');
}

console.log(`TESTS PASS ${pass} FAIL ${fail}`);
process.exit(fail ? 1 : 0);
