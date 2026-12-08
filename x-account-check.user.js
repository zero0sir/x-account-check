// ==UserScript==
// @name X账号体检 v2 (干净版) - FF比・风格标签・时间线chip
// @namespace https://iki-homepage.ylf1022.workers.dev/
// @version 2.4.0
// @description 在 X 时间线和个人主页给账号贴 FF比与风格/内容标签。零额外请求、零外传、不碰 cookie，只收割页面自己已加载的响应数据。
// @author Rikka (for iki)
// @match https://x.com/*
// @match https://twitter.com/*
// @icon https://abs.twimg.com/favicons/twitter.3.ico
// @grant none
// @run-at document-start
// @noframes
// @license MIT
// ==/UserScript==

/*
* 灵感来源：x-ff-badge（by @Mllkwalkee）的「被动收割页面已加载响应」这一数据层思路。
* 本脚本为独立重写：未复制其代码，结构、存储格式、分类体系均为自研；
* 标签体系经外部审计（Neon）两轮设计后由本项目重定。
*
* 数据层做法：
* 1. 被动收割：包裹页面自身的 fetch / XMLHttpRequest，只读它已经请求回来的 X API 响应
* （/i/api/、/graphql/、/1.1/、/2/），递归提取其中的用户对象与推文对象。
* —— 时间线响应本身就带着每个作者的粉丝/关注数，所以时间线 chip 不需要逐个查接口。
* 2. 发帖形式用服务器字段判定，不猜 DOM：
* 转推 = retweeted_status_result / retweeted_status_id_str / 正文以 "RT @" 开头
* 引用 = is_quote_status / quoted_status_result；回复 = in_reply_to_status_id_str 等；其余 = 自发
* 3. 内容特征在收割当场算成计数（命中类别/带图/外链/字数），不存帖子原文。
* 4. 样本按用户攒存：每人最多 70 条，全体最多 1500 人，存 x.com 的 localStorage（仅本地，不外传）。
*
* 安全线（改任何功能都不许破）
* - 脚本自身不发起任何新请求；没有 @connect；不读/不导出 cookie、token。
* - 数据只进不出：收割到的数据只存本地 localStorage 并显示在页面上。
* - @grant none = 脚本直接在页面主世界运行，因此直接包裹 fetch/XHR，不注入 <script>（避开 CSP）。
* - 拿不到确切数据的（回关关系等）显示「不明」，不靠猜下结论；
* 内容分类是关键词/结构启发式，只作倾向提示，样本不足宁可不贴。
*
* 分类体系（v2.2，经 Neon 设计 + 本项目筛选）
* 按单一占比从上往下判定：转推为主（转推>=60%）→ 自发为主（自发>=60%）
* → 回复为主（回复>=55%）→ 引用为主（引用>=40%）→ 混合发言（不贴 chip，只在悬停显示占比）
* 样本 5–9 条：带「?」不带百分比；>=10 条：带百分比；<5 条：不贴形式标签。
* 最多贴 1 个，优先级：抽奖/福利 → 外链/引流 → 技术/开发 → ACG/游戏 → 图频为主
* 样本（自发+引用）15 条起在悬停里以「倾向」出现，20 条以上才贴 chip（抽奖/引流 15 条即可贴）。
* 「日常/随记」只进悬停不贴 chip；时政/引战/水军/营销号类标签不做（关键词分不清、贴错是扣帽子）。
* 新号 <=30 天，显示「新号·N天」；老号 >=10 年，显示「老号·N年」；中间不贴。
* 关注 >=2000 且 FF<0.5（大号不再误伤）。
* 0.2–5.0 灰色；<0.2 红色警戒；>=10 绿色强调。
* FF<0.25 且对方没回关你，或已确认的转推为主且 FF<0.6；帖子详情/回复串页（/status/）不调暗。
* 【自动攒样本】个人主页板里有按钮：点后脚本自动向下滚动本页（页面自己加载、脚本只收割），
* 攒满 70 条、连续无新增或滚满 40 轮自动停，停后回到页顶。仍是零主动请求。
*/

(function () {
'use strict';

// ---------- 常量 / 阈值 ----------
const STORAGE_KEY = 'xac_v2_stats_v1';
const MAX_USERS = 1500;
const MAX_TWEETS_PER_USER = 70;
const RT_HIGH = 0.60;
const SELF_HIGH = 0.60;
const REPLY_HIGH = 0.55;
const QUOTE_HIGH = 0.40;
const MASS_FOLLOW_THRESHOLD = 2000;
const MASS_FOLLOW_FF = 0.5;
const NEW_ACCOUNT_DAYS = 30;
const VETERAN_YEARS = 10;
const DIM_FF_THRESHOLD = 0.25;
const PANEL_ID = 'xac-panel';

// 内容特征位: 1=抽奖词 2=带图/视频 4=外链 8=引流词 16=短链/通讯域名 32=技术 64=ACG
const LOTTERY_WORDS = ['抽奖', '抽选', '转发抽', '关注并转发', '转发并关注', '抽選', 'プレゼント企画', 'リポストで応募', '拡散希望で抽選', 'giveaway', 'rt to win', 'retweet to win'];
const LURE_WORDS = ['进群', '加群', '电报群', '主页链接', '点击主页', '看主页', '详情见主页', '私信我', 'プロフから', 'プロフィールから', 'リンクは固定', '固定ツイートから', 'link in bio', 'linkinbio'];
const MSG_HOSTS = ['t.me', 'telegram.me', 'line.me', 'bit.ly', 'tinyurl.com', 'linktr.ee', 'discord.gg'];
// 内容词表 (v2.4, Neon 设计): 强词 1 个即命中; 弱词需一条里凑齐 2 个不同的; 英文词按单词边界匹配
const TECH_HOSTS = ['github.com', 'gitlab.com', 'arxiv.org', 'huggingface.co', 'zenn.dev', 'qiita.com', 'npmjs.com', 'pypi.org', 'stackoverflow.com', 'kaggle.com', 'cloudflare.com', 'vercel.com'];
const TECH_STRONG = ['claude', 'chatgpt', 'openai', 'anthropic', 'gemini', 'codex', 'cursor', 'copilot', 'antigravity', 'ollama', 'vllm', 'huggingface', 'mcp', 'rag', 'llm', '生成ai', '生成式ai', 'aiエージェント', 'ai agent', '智能体', '大模型', '微调', 'fine-tuning', 'github', 'gitlab', 'docker', 'kubernetes', 'k8s', 'cloudflare', 'vercel', 'supabase', 'typescript', 'golang', 'rust', 'python', 'nextjs', 'pytorch', 'terraform', 'linux', 'vscode', 'zenn', 'qiita', 'pull request', 'ci/cd', 'graphql', 'postgresql', 'redis', 'sqlite', 'tampermonkey', '油猴', 'デプロイ', 'リファクタリング', 'オープンソース', '开源', '架构', '编译器', '容器化'];
const TECH_WEAK = ['ai', 'api', 'sdk', 'cli', 'bug', 'debug', 'commit', 'deploy', 'server', 'cloud', 'database', 'sql', 'prompt', 'token', 'agent', 'bot', 'workflow', 'model', 'code', 'script', 'plugin', 'react', 'git', '実装', '開発', 'コード', 'バグ', '検証', '環境構築', '自動化', 'プロンプト', 'エージェント', 'モデル', 'スクリプト', 'プラグイン', 'サーバー', 'データベース', '编程', '代码', '数据库', '部署', '调试', '接口', '框架', '模型', '插件', '脚本', '提示词'];
const ACG_HOSTS = ['pixiv.net', 'booth.pm', 'skeb.jp', 'store.steampowered.com', 'dlsite.com', 'bilibili.com', 'fanbox.cc', 'twitch.tv', 'nicovideo.jp'];
const ACG_STRONG = ['原神', 'genshin', '崩壊スターレイル', '崩铁', '星穹铁道', '鸣潮', '绝区零', 'ブルーアーカイブ', '碧蓝档案', 'fgo', 'アークナイツ', '明日方舟', 'ポケモン', 'pokemon', '宝可梦', 'モンハン', '怪物猎人', 'steam', 'nintendo switch', 'ps5', 'playstation', 'xbox', 'hololive', 'にじさんじ', 'nijisanji', 'vtuber', 'pixiv', 'コミケ', '初音ミク', 'ボカロ', 'vocaloid', '番剧', '新番', '追番', '二次元', '聖地巡礼', '圣地巡礼', '同人誌', '同人志', 'フィギュア', '手办', 'ガンプラ', 'acg', 'galgame', 'mmorpg', 'roguelike', '肉鸽', '音ゲー', '音游', 'ソシャゲ', 'ガチャ', '抽卡', '課金', '氪金', '排位赛', '速通', 'rta', '画师', '同人'];
const ACG_WEAK = ['アニメ', 'anime', '漫画', 'manga', 'ゲーム', 'game', '游戏', '声優', '声优', 'cv', '推し', '配信', '実況', '攻略', '周回', '育成', 'コラボ', '联动', '作画', '立绘', 'コスプレ', 'cosplay', 'cos', '劇場版', 'bgm', 'ost', 'dlc', 'mod', 'boss', 'pvp', 'pve', 'rpg', 'fps', 'イラスト'];

// 词匹配: 纯 ASCII 词用单词边界正则 (防 mail→ai / rapid→api), 其余子串匹配
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function compileWords(words) {
return words.map((w) => /^[\x00-\x7F]+$/.test(w)
? { re: new RegExp('(?<![a-z0-9])' + escapeRegExp(w) + '(?![a-z0-9])') }
: { sub: w });
}
function wordIn(compiled, lower) { return compiled.some((c) => c.re? c.re.test(lower): lower.includes(c.sub)); }
function countDistinctWords(compiledList, lower) {
let n = 0;
for (const c of compiledList) if (c.re? c.re.test(lower): lower.includes(c.sub)) n++;
return n;
}
const TECH_STRONG_C = compileWords(TECH_STRONG);
const TECH_WEAK_C = compileWords(TECH_WEAK);
const ACG_STRONG_C = compileWords(ACG_STRONG);
const ACG_WEAK_C = compileWords(ACG_WEAK);

const RESERVED_PATHS = new Set([
'i', 'home', 'explore', 'notifications', 'messages', 'search', 'hashtag',
'compose', 'settings', 'tos', 'privacy', 'jobs', 'lists', 'communities',
'bookmarks', 'verified', 'intent', 'share', 'login', 'signup', 'premium',
]);

// ---------- 数据店：screen_name(lower) -> 记录 ----------
// f=粉丝数 fr=关注数 fb=对方回关你 fg=你关注了对方 ca=创建时间ms sc=总发帖数
// s/p/q/r = 各形式推文ID(后12位); o = 顺序队列 [{id,k,bits,len}]（bits/len 为内容特征，v2.2 新增）
const userStore = new Map();

const VALID_KINDS = new Set(['s', 'p', 'q', 'r']);
function normalizeRecord(val) {
const num = (x) => (typeof x === 'number' && Number.isFinite(x)? x: null);
const rec = {
f: num(val?.f), fr: num(val?.fr),
fb: typeof val?.fb === 'boolean'? val.fb: null,
fg: typeof val?.fg === 'boolean'? val.fg: null,
ca: (typeof val?.ca === 'number' && Number.isFinite(val.ca) && val.ca > 0 && val.ca < 8.64e15)? val.ca: null,
sc: num(val?.sc),
bt: val?.bt === true, ba: val?.ba === true,
s: [], p: [], q: [], r: [], o: [],
};
const seen = new Set();
const push = (id, k, bits, len) => {
if (!VALID_KINDS.has(k) || typeof id!== 'string' ||!id || seen.has(id)) return;
seen.add(id); rec[k].push(id);
rec.o.push({ id, k, bits: (typeof bits === 'number' && bits > 0)? bits: 0, len: (typeof len === 'number' && len > 0)? len: 0});
};
// v2.2 格式: o 是 "k+id:bits:len"; v2.1 格式: "k+id"; v2.0 格式: {id,k} 对象
if (Array.isArray(val?.o)) {
for (const it of val.o.slice(-MAX_TWEETS_PER_USER)) {
if (typeof it === 'string') {
const [head, b, l] = it.split(':');
push(head.slice(1), head[0], parseInt(b, 10) || 0, parseInt(l, 10) || 0);
} else if (it && typeof it === 'object') push(it.id, it.k, 0, 0);
}
}
if (rec.o.length === 0) { // 更旧格式兜底: 从 s/p/q/r 重建
for (const k of ['s', 'p', 'q', 'r']) if (Array.isArray(val?.[k])) for (const id of val[k]) push(id, k, 0, 0);
}
return rec;
}

try {
const raw = localStorage.getItem(STORAGE_KEY);
if (raw) {
const parsed = JSON.parse(raw);
if (Array.isArray(parsed)) {
for (const [k, v] of parsed) {
if (typeof k === 'string' && v && typeof v === 'object') userStore.set(k.toLowerCase(), normalizeRecord(v));
}
}
}
} catch (_) {}

function serializeStore(limit) {
return Array.from(userStore.entries()).slice(-limit).map(([k, v]) => [k, {
f: v.f, fr: v.fr, fb: v.fb, fg: v.fg, ca: v.ca, sc: v.sc, bt: v.bt || undefined, ba: v.ba || undefined,
o: v.o.map((it) => it.k + it.id + ((it.bits || it.len)? `:${it.bits || 0}:${it.len || 0}`: '')),
}]);
}
let saveTimer = null;
function scheduleSave() {
if (saveTimer) return;
saveTimer = setTimeout(() => {
saveTimer = null;
// 存不下(QuotaExceeded)时逐级减半人数重试, 不静默全丢
for (let limit = MAX_USERS; limit >= 200; limit = Math.floor(limit / 2)) {
try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeStore(limit))); return;} catch (_) {}
}
}, 2000);
}

function getOrCreateRecord(screenName) {
const key = screenName.toLowerCase();
let rec = userStore.get(key);
if (rec) userStore.delete(key); // LRU：摸过的挪到最后
else rec = { f: null, fr: null, fb: null, fg: null, ca: null, sc: null, bt: false, ba: false, s: [], p: [], q: [], r: [], o: []};
userStore.set(key, rec);
while (userStore.size > MAX_USERS) userStore.delete(userStore.keys().next().value);
return rec;
}

function upsertUserMeta(screenName, meta) {
const rec = getOrCreateRecord(screenName);
if (typeof meta.followers === 'number') rec.f = meta.followers;
if (typeof meta.following === 'number') rec.fr = meta.following;
if (typeof meta.followedBy === 'boolean') rec.fb = meta.followedBy;
if (typeof meta.followingThem === 'boolean') rec.fg = meta.followingThem;
if (typeof meta.createdAtMs === 'number' &&!Number.isNaN(meta.createdAtMs)) rec.ca = meta.createdAtMs;
if (typeof meta.statuses === 'number') rec.sc = meta.statuses;
if (typeof meta.bioTech === 'boolean') rec.bt = meta.bioTech;
if (typeof meta.bioAcg === 'boolean') rec.ba = meta.bioAcg;
scheduleSave();
}

function recordTweetSample(screenName, rawTweetId, kind, feats) {
const shortId = String(rawTweetId).slice(-12);
if (!shortId) return;
const rec = getOrCreateRecord(screenName);
if (rec.s.includes(shortId) || rec.p.includes(shortId) || rec.q.includes(shortId) || rec.r.includes(shortId)) return;
rec[kind].push(shortId);
rec.o.push({ id: shortId, k: kind, bits: feats?.bits || 0, len: feats?.len || 0});
while (rec.o.length > MAX_TWEETS_PER_USER) {
const oldest = rec.o.shift();
const arrRef = oldest && rec[oldest.k];
if (Array.isArray(arrRef)) {
const idx = arrRef.indexOf(oldest.id);
if (idx!== -1) arrRef.splice(idx, 1);
}
}
scheduleSave();
}

// ---------- 内容特征提取（收割当场算，不存原文） ----------
function tweetFeatures(legacy) {
const text = typeof legacy.full_text === 'string'? legacy.full_text: '';
const lower = text.toLowerCase();
let bits = 0;
if (LOTTERY_WORDS.some((w) => lower.includes(w))) bits |= 1;
const mediaCount = legacy.extended_entities?.media?.length || legacy.entities?.media?.length || 0;
if (mediaCount > 0) bits |= 2;
let hasExt = false, hasMsg = false, techDomain = false, acgDomain = false;
const urls = Array.isArray(legacy.entities?.urls)? legacy.entities.urls: [];
for (const u of urls) {
const eu = (u?.expanded_url || '').toLowerCase();
if (!eu) continue;
const host = eu.replace(/^https?:\/\//, '').split('/')[0];
if (!host || /(^|\.)(x\.com|twitter\.com|t\.co)$/.test(host)) continue;
hasExt = true;
if (MSG_HOSTS.some((h) => host === h || host.endsWith('.' + h))) hasMsg = true;
if (TECH_HOSTS.some((h) => host === h || host.endsWith('.' + h))) techDomain = true;
if (ACG_HOSTS.some((h) => host === h || host.endsWith('.' + h))) acgDomain = true;
}
if (hasExt) bits |= 4;
if (LURE_WORDS.some((w) => lower.includes(w))) bits |= 8;
if (hasMsg) bits |= 16;
if (techDomain || wordIn(TECH_STRONG_C, lower) || countDistinctWords(TECH_WEAK_C, lower) >= 2 || text.includes('`')) bits |= 32;
if (acgDomain || wordIn(ACG_STRONG_C, lower) || countDistinctWords(ACG_WEAK_C, lower) >= 2) bits |= 64;
const len = text.replace(/https?:\/\/\S+/g, '').replace(/@\w+/g, '').trim().length;
return { bits, len};
}

// ---------- 1. 被动收割：递归解析 X API 响应 ----------
function extractScreenNameFromUser(userObj) {
if (!userObj || typeof userObj!== 'object') return null;
const name = userObj.core?.screen_name?? userObj.legacy?.screen_name??
(typeof userObj.screen_name === 'string'? userObj.screen_name: null);
return typeof name === 'string' && name.length > 0? name: null;
}

let nodeBudget = 0;
const SKIP_KEYS = new Set(['entities', 'extended_entities', 'media', 'clientEventInfo', 'feedbackInfo', 'card', 'unified_card', 'edit_control', 'views', 'quick_promote_eligibility', 'birdwatch_pivot']);

function harvestUser(node) {
const userScreenName = extractScreenNameFromUser(node);
if (!userScreenName) return;
const followers = node.legacy?.followers_count?? node.relationship_counts?.followers?? node.followers_count;
const following = node.legacy?.friends_count?? node.relationship_counts?.following?? node.relationship_counts?.friends?? node.friends_count;
const hasCounts = typeof followers === 'number' && typeof following === 'number';
const followedBy = typeof node.relationship_perspectives?.followed_by === 'boolean'
? node.relationship_perspectives.followed_by
: typeof node.legacy?.followed_by === 'boolean'? node.legacy.followed_by: null;
const followingThem = typeof node.relationship_perspectives?.following === 'boolean'
? node.relationship_perspectives.following
: typeof node.legacy?.following === 'boolean'? node.legacy.following: null;
const createdRaw = node.core?.created_at?? node.legacy?.created_at;
const createdMs = typeof createdRaw === 'string'? Date.parse(createdRaw): NaN;
const statuses = typeof node.legacy?.statuses_count === 'number'? node.legacy.statuses_count: undefined;
// bio 信号: 只存「命中技术/ACG」两个标记, 不存简介原文。bio 只当助推器, 不单独定标签。
let bioTech, bioAcg;
const desc = node.legacy?.description;
if (typeof desc === 'string') {
const dl = desc.toLowerCase();
let dTech = false, dAcg = false;
const dUrls = Array.isArray(node.legacy?.entities?.description?.urls)? node.legacy.entities.description.urls: [];
for (const u of dUrls) {
const host = (u?.expanded_url || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
if (!host) continue;
if (TECH_HOSTS.some((h) => host === h || host.endsWith('.' + h))) dTech = true;
if (ACG_HOSTS.some((h) => host === h || host.endsWith('.' + h))) dAcg = true;
}
bioTech = dTech || wordIn(TECH_STRONG_C, dl) || countDistinctWords(TECH_WEAK_C, dl) >= 2;
bioAcg = dAcg || wordIn(ACG_STRONG_C, dl) || countDistinctWords(ACG_WEAK_C, dl) >= 2;
}
if (hasCounts || followedBy!== null || followingThem!== null ||!Number.isNaN(createdMs) || statuses!== undefined || bioTech!== undefined) {
upsertUserMeta(userScreenName, {
followers: hasCounts? followers: undefined,
following: hasCounts? following: undefined,
followedBy, followingThem,
createdAtMs: createdMs,
statuses,
bioTech, bioAcg,
});
}
}

function isUserObject(node) {
if (node.__typename === 'User' || node.__typename === 'UserWithVisibilityResults') return true;
if (node.relationship_perspectives || node.relationship_counts) return true;
if (node.legacy && 'followers_count' in node.legacy && 'screen_name' in node.legacy) return true;
if ('followers_count' in node && 'screen_name' in node) return true; // legacy 本体
return false;
}

function extractFromJson(node, visited, inEmbedded) {
if (!node || typeof node!== 'object') return;
if (nodeBudget-- <= 0) return;
visited = visited || new WeakSet();
if (visited.has(node)) return;
visited.add(node);
if (node.promotedMetadata) return; // 广告跳过

// 用户对象: 先收割资料, 再继续往下走——主页时间线 (UserTweets) 的推文就挂在
// data.user.result.timeline_v2 下面, 在这里 return 会把整个主页的帖子全部漏掉 (v2.3.1 修复)。
// 只跳过 core/legacy 两个纯资料子树省节点预算, 其余继续遍历。
if (node.__typename === 'UserWithVisibilityResults' && node.user) {
harvestUser(node.user);
extractFromJson(node.user, visited, inEmbedded);
return;
}
if (isUserObject(node)) {
harvestUser(node);
for (const key in node) {
if (!Object.prototype.hasOwnProperty.call(node, key) || SKIP_KEYS.has(key) || key === 'core' || key === 'legacy') continue;
const childEmbedded = inEmbedded || key === 'quoted_status_result' || key === 'retweeted_status_result';
extractFromJson(node[key], visited, childEmbedded);
}
return;
}

// 推文对象 (被引用/转推的内嵌推文只收作者资料, 不计入任何人的风格样本)
const tweetNode = node.__typename === 'TweetWithVisibilityResults' && node.tweet? node.tweet: node;
const legacy = tweetNode.legacy;
const tweetId = tweetNode.rest_id || legacy?.id_str;
const authorResult = tweetNode.core?.user_results?.result?? tweetNode.user_results?.result;
const authorObj = authorResult?.__typename === 'UserWithVisibilityResults' && authorResult.user? authorResult.user: authorResult;
const authorName = extractScreenNameFromUser(authorObj);
if (!inEmbedded && tweetId && legacy && authorName && typeof legacy.full_text === 'string') {
const isRT = Boolean(legacy.retweeted_status_result || legacy.retweeted_status_id_str || legacy.full_text.startsWith('RT @'));
const isQuote =!isRT && Boolean(legacy.is_quote_status || tweetNode.quoted_status_result);
const isReply =!isRT &&!isQuote && Boolean(legacy.in_reply_to_status_id_str || legacy.in_reply_to_user_id_str);
recordTweetSample(authorName, tweetId, isRT? 'r': isQuote? 'q': isReply? 'p': 's', tweetFeatures(legacy));
}

if (Array.isArray(node)) {
for (const item of node) extractFromJson(item, visited, inEmbedded);
} else {
for (const key in node) {
if (!Object.prototype.hasOwnProperty.call(node, key) || SKIP_KEYS.has(key)) continue;
const childEmbedded = inEmbedded || key === 'quoted_status_result' || key === 'retweeted_status_result';
extractFromJson(node[key], visited, childEmbedded);
}
}
}

function scanPayload(data) {
nodeBudget = 30000; // 单个响应最多走 3 万个节点，防超大响应卡页面
try { extractFromJson(data);} catch (_) {}
scheduleRender();
}

function isXApiUrl(url) {
if (!url || typeof url!== 'string') return false;
try {
const u = new URL(url, location.origin);
if (!/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) return false;
return u.pathname.startsWith('/i/api/') || u.pathname.includes('/graphql/') || u.pathname.startsWith('/1.1/') || u.pathname.startsWith('/2/');
} catch (_) { return false;}
}

// 直接包裹（主世界运行，无注入、无 postMessage）
const xhrUrls = new WeakMap();
const origOpen = XMLHttpRequest.prototype.open;
const origSend = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.open = function (method, url,...rest) {
try { xhrUrls.set(this, typeof url === 'string'? url: (url? String(url): ''));} catch (_) {}
return origOpen.call(this, method, url,...rest);
};
XMLHttpRequest.prototype.send = function (...args) {
if (isXApiUrl(xhrUrls.get(this))) {
this.addEventListener('load', function () {
try {
if (this.status < 200 || this.status >= 300) return;
if (!((this.getResponseHeader('content-type') || '').includes('json'))) return;
if ((this.responseType === '' || this.responseType === 'text') && this.responseText) scanPayload(JSON.parse(this.responseText));
else if (this.responseType === 'json' && this.response) scanPayload(this.response);
} catch (_) {}
}, { once: true});
}
return origSend.apply(this, args);
};

const origFetch = window.fetch;
if (typeof origFetch === 'function') {
window.fetch = async function (...args) {
const res = await origFetch.apply(this, args);
try {
const a0 = args[0];
const url = res.url || (typeof a0 === 'string'? a0: a0 instanceof URL? a0.href: (a0?.url || ''));
const ct = res.headers?.get('content-type') || '';
if (isXApiUrl(url) && res.ok && ct.includes('json')) res.clone().json().then(scanPayload).catch(() => {});
} catch (_) {}
return res;
};
}

// ---------- 2. 计算：FF、形式、内容、标签 ----------
function formatFF(followers, following) {
if (following === 0) return followers === 0? '0.00': '∞';
const r = followers / following;
if (r >= 1000) return (r / 1000).toFixed(1) + 'k';
if (r >= 100) return String(Math.round(r));
if (r >= 10) return r.toFixed(1);
return r.toFixed(2);
}

// FF 徽章配色: 0.2–5.0 灰; <0.2 红; >=10 绿
function ffColor(followers, following) {
if (following === 0) return followers > 0? '#16a34a': 'hsl(215,12%,46%)';
const r = followers / following;
if (r < 0.2) return '#dc2626';
if (r >= 10) return '#16a34a';
return 'hsl(215,12%,46%)';
}

function computeStyle(rec) {
const n = rec.s.length + rec.p.length + rec.q.length + rec.r.length;
if (n === 0) return null;
const sR = rec.s.length / n, pR = rec.p.length / n, qR = rec.q.length / n, rR = rec.r.length / n;
let typeName = '混合发言', focus = null;
if (rR >= RT_HIGH) { typeName = '转推为主'; focus = rR;}
else if (sR >= SELF_HIGH) { typeName = '自发为主'; focus = sR;}
else if (pR >= REPLY_HIGH) { typeName = '回复为主'; focus = pR;}
else if (qR >= QUOTE_HIGH) { typeName = '引用为主'; focus = qR;}
const colors = { '转推为主': '#7c3aed', '自发为主': '#1d4ed8', '回复为主': '#0e7490', '引用为主': '#be185d', '混合发言': '#64748b'};
if (n < 5) return { typeName, label: '', color: colors[typeName], tentative: true, insufficient: true, hidden: true, allTotal: n, focusPct: focus === null? null: Math.round(focus * 100), sR, pR, qR, rR};
const tentative = n < 10;
let label;
if (typeName === '混合发言') label = '混合发言';
else if (tentative) label = typeName + '?';
else label = `${typeName} ${Math.round(focus * 100)}%`;
return { typeName, label, color: colors[typeName], tentative, insufficient: false, hidden: typeName === '混合发言', allTotal: n, focusPct: focus === null? null: Math.round(focus * 100), sR, pR, qR, rR};
}

function computeContent(rec) {
const n = rec.o.length;
let m = 0, lot = 0, ext = 0, lure = 0, msg = 0, tech = 0, acg = 0, med = 0, lenSum = 0;
for (const it of rec.o) {
if (it.bits & 1) lot++;
if (it.k === 's' || it.k === 'q') {
m++;
if (it.bits & 2) med++;
if (it.bits & 4) ext++;
if (it.bits & 8) lure++;
if (it.bits & 16) msg++;
if (it.bits & 32) tech++;
if (it.bits & 64) acg++;
lenSum += it.len || 0;
}
}
const colors = { '抽奖/福利': '#dc2626', '外链/引流': '#ea580c', '技术/开发': '#0369a1', 'ACG/游戏': '#db2777', '图频为主': '#7c3aed'};
let badge = null, tendency = null;
if (n >= 15 && lot >= 5 && lot / n >= 0.30) badge = '抽奖/福利';
else if (m >= 15 && ext / m >= 0.5 && (lure / m >= 0.2 || msg / m >= 0.3)) badge = '外链/引流';
else {
// 技术/ACG 分档 (v2.4): 比例+绝对数双条件; bio 命中同类时门槛放宽, 但 bio 不单独定标签
const tier = (hits, bioHit) => {
if (m <= 0 || hits <= 0) return null;
const rate = hits / m;
if (bioHit) {
if (m >= 12 && hits >= 3 && rate >= 0.15) return 'badge';
if (m >= 8 && hits >= 2 && rate >= 0.08) return 'tendency';
return null;
}
if (m >= 15 && hits >= 5 && rate >= 0.25) return 'badge';
if (m >= 10 && hits >= 3 && rate >= 0.15) return 'tendency';
return null;
};
const picTier = (m >= 20 && med / m >= 0.65 && lenSum / m <= 40)? 'badge'
: (m >= 15 && med / m >= 0.65 && lenSum / m <= 40)? 'tendency': null;
const cands = [
['技术/开发', tier(tech, rec.bt)],
['ACG/游戏', tier(acg, rec.ba)],
['图频为主', picTier],
];
const hitBadge = cands.find((c) => c[1] === 'badge');
const hitTend = cands.find((c) => c[1] === 'tendency');
if (hitBadge) badge = hitBadge[0];
else if (hitTend) tendency = hitTend[0];
}
if (!badge &&!tendency && m >= 25 && n > 0 && rec.s.length / n >= 0.6 && ext / m <= 0.1) tendency = '日常/随记';
return { badge, tendency, color: badge? colors[badge]: '#64748b', m, n};
}

function ageInfo(rec) {
if (typeof rec.ca!== 'number') return null;
const ageDays = Math.max(0, Math.floor((Date.now() - rec.ca) / 86400000));
return { ageDays, ageYears: ageDays / 365.25};
}

function buildTooltip(handle, rec, style, content) {
const lines = ['@' + handle];
if (typeof rec.fb === 'boolean') {
let t = rec.fb? '🟢 对方已回关你（头像亮环）': '⚪ 对方没有回关你';
if (rec.fb && rec.fg) t += ' · 互关';
else if (!rec.fb && rec.fg) t += ' · 你单向关注';
lines.push(t);
}
if (typeof rec.f === 'number' && typeof rec.fr === 'number') {
lines.push(`📊 FF比: ${formatFF(rec.f, rec.fr)}（粉丝 ${rec.f.toLocaleString()} / 关注 ${rec.fr.toLocaleString()}）`);
}
const n = style? style.allTotal: 0;
if (style &&!style.insufficient) {
const pct = (x) => Math.round(x * 100) + '%';
lines.push(`📝 形式: ${style.typeName}${style.tentative? '（暂定）': ''}（样本${n}条: 自发${pct(style.sR)} / 回复${pct(style.pR)} / 引用${pct(style.qR)} / 转推${pct(style.rR)}）`);
} else if (n > 0) {
lines.push(`📝 形式: 样本不足（${n}/5，多刷一会儿他的帖子）`);
}
if (content && content.badge) lines.push(`🏷 内容: ${content.badge}（样本${content.m}条自发/引用帖估算）`);
else if (content && content.tendency) lines.push(`🏷 内容倾向: ${content.tendency}（样本偏少或仅作参考，估算）`);
const ai = ageInfo(rec);
if (ai && typeof rec.sc === 'number' && ai.ageDays > 0 && n >= 10) {
const freq = rec.sc / ai.ageDays;
const rRatio = n > 0? rec.r.length / n: 0;
if (freq >= 30 && rRatio >= 0.7) lines.push(`⚠ 高频转发: 日均发帖约 ${freq.toFixed(0)} 条且转推占 ${Math.round(rRatio * 100)}%`);
}
if (ai && typeof rec.ca === 'number') {
const d = new Date(rec.ca);
const ymd = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
const ageTxt = ai.ageYears >= 1? `约${Math.floor(ai.ageYears)}年 · ${ai.ageDays.toLocaleString()}天前`: `${ai.ageDays}天前`;
lines.push(`📅 创建: ${ymd}（${ageTxt}）`);
}
return lines.join('\n');
}

// ---------- 3. 悬浮提示 ----------
let tooltipEl = null;
function ensureTooltip() {
if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
if (!document.body) return null;
tooltipEl = document.createElement('div');
tooltipEl.className = 'xac-tooltip';
tooltipEl.style.cssText = 'position:fixed;z-index:9999;display:none;max-width:360px;white-space:pre-line;'
+ 'background:#0f172a;color:#e2e8f0;border:1px solid rgba(148,163,184,.4);border-radius:10px;'
+ 'padding:8px 10px;font-size:12px;line-height:1.55;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.35);';
document.body.appendChild(tooltipEl);
window.addEventListener('scroll', hideTooltip, { passive: true});
return tooltipEl;
}
function showTooltip(e, text) {
const el = ensureTooltip();
if (!el ||!text) return;
el.textContent = text;
el.style.display = 'block';
positionTooltip(e);
}
function positionTooltip(e) {
if (!tooltipEl || tooltipEl.style.display === 'none') return;
const rect = tooltipEl.getBoundingClientRect();
let left = e.clientX + 12, top = e.clientY + 12;
if (left + rect.width > window.innerWidth - 8) left = Math.max(8, e.clientX - rect.width - 12);
if (top + rect.height > window.innerHeight - 8) top = Math.max(8, e.clientY - rect.height - 12);
tooltipEl.style.left = left + 'px';
tooltipEl.style.top = top + 'px';
}
function hideTooltip() { if (tooltipEl) tooltipEl.style.display = 'none';}
function bindTooltip(el) {
if (el.dataset.xacTipBound === '1') return;
el.dataset.xacTipBound = '1';
el.addEventListener('mouseenter', (e) => showTooltip(e, el.dataset.tooltip || ''));
el.addEventListener('mousemove', positionTooltip);
el.addEventListener('mouseleave', hideTooltip);
}

// ---------- 4. chip 渲染（时间线 + 主页 + 关注列表） ----------
const hostContainers = new WeakMap();
const containerOwners = new WeakMap();

function getSelfScreenName() {
const link = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
const m = (link?.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
if (m) return m[1].toLowerCase();
const sw = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
const av = sw?.querySelector('[data-testid^="UserAvatar-Container-"]');
const raw = (av?.getAttribute('data-testid') || '').replace('UserAvatar-Container-', '');
return /^[A-Za-z0-9_]{1,15}$/.test(raw) && raw!== 'unknown'? raw.toLowerCase(): null;
}

function findScreenNameInBlock(block) {
for (const a of block.querySelectorAll('a[href^="/"]')) {
if (a.querySelector('[data-testid^="UserAvatar"], img')) continue;
const m = (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
if (m &&!RESERVED_PATHS.has(m[1].toLowerCase())) return m[1];
}
for (const s of block.querySelectorAll('span')) {
const m = (s.textContent || '').trim().match(/^@([A-Za-z0-9_]{1,15})$/);
if (m) return m[1];
}
return null;
}

function isVerticalContainer(el) {
if (!el || el.nodeType!== 1) return false;
const cs = getComputedStyle(el);
if (cs.display === 'block' || cs.display === 'flow-root') return true;
return (cs.display === 'flex' || cs.display === 'inline-flex') && cs.flexDirection === 'column';
}

// 找到「用户名上方」那一行：向上找最近的纵向容器，把 chip 行插在用户名块之前
function resolveAboveInsertion(block, boundaryEl) {
if (block.tagName === 'A' && block.parentElement) {
return { targetRow: block.parentElement, beforeNode: block, stacked: true};
}
if (isVerticalContainer(block)) {
const first = Array.from(block.children).find((el) =>!el.classList.contains('xac-container')) || block.firstChild;
return { targetRow: block, beforeNode: first, stacked: false};
}
let child = block, parent = block.parentElement, depth = 0;
while (parent && depth < 4) {
if (isVerticalContainer(parent)) return { targetRow: parent, beforeNode: child, stacked: false};
if (parent === boundaryEl) break;
child = parent; parent = parent.parentElement; depth++;
}
return { targetRow: block, beforeNode: block.firstChild, stacked: true};
}

function collectTargets() {
const targets = [];
document.querySelectorAll('[data-testid="User-Name"], [data-testid="UserName"]').forEach((block) => {
const screenName = findScreenNameInBlock(block);
if (!screenName) return;
const article = block.closest('article[data-testid="tweet"]');
const cell =!article? block.closest('[data-testid="UserCell"]'): null;
const boundary = article || cell || block.parentElement?.parentElement || null;
const ins = resolveAboveInsertion(block, boundary);
targets.push({ host: block, screenName, targetRow: ins.targetRow, beforeNode: ins.beforeNode, stacked: ins.stacked, dimCard: article && article.querySelector('[data-testid="User-Name"]') === block? article: cell});
});
document.querySelectorAll('[data-testid="UserCell"]').forEach((cell) => {
if (cell.querySelector('[data-testid="User-Name"]')) return;
for (const a of cell.querySelectorAll('a[href^="/"]')) {
if (a.querySelector('[data-testid^="UserAvatar"], img')) continue;
const m = (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
if (m &&!RESERVED_PATHS.has(m[1].toLowerCase())) {
const ins = resolveAboveInsertion(a, cell);
targets.push({ host: cell, screenName: m[1], targetRow: ins.targetRow, beforeNode: ins.beforeNode, stacked: ins.stacked, dimCard: cell});
break;
}
}
});
return targets;
}

function badgeSpan(text, bg, extra) {
const s = document.createElement('span');
s.textContent = text;
s.style.cssText = 'display:inline-block;padding:0 7px;margin:0 4px 2px 0;border-radius:999px;'
+ `background:${bg};color:#fff;font-size:11px;line-height:17px;font-weight:600;white-space:nowrap;` + (extra || '');
return s;
}

function renderAvatarRings(selfName) {
document.querySelectorAll('[data-testid^="UserAvatar-Container-"]').forEach((av) => {
if (av.closest('[data-testid="SideNav_AccountSwitcher_Button"], header[role="banner"]')) return;
const raw = (av.getAttribute('data-testid') || '').replace('UserAvatar-Container-', '');
let handle = /^[A-Za-z0-9_]{1,15}$/.test(raw) && raw!== 'unknown'? raw: null;
if (!handle) {
const m = (av.closest('a[href^="/"]')?.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
if (m &&!RESERVED_PATHS.has(m[1].toLowerCase())) handle = m[1];
}
if (!handle) return;
const key = handle.toLowerCase();
const rec = userStore.get(key);
if (rec) {
av.dataset.tooltip = buildTooltip(handle, rec, computeStyle(rec), computeContent(rec));
bindTooltip(av);
}
const lit = rec && key!== selfName && rec.fb === true;
if (lit) {
if (av.dataset.xacRing!== key) {
if (!av.dataset.xacRing) {
av.dataset.xacPrevShadow = av.style.boxShadow || '';
av.dataset.xacPrevRadius = av.style.borderRadius || '';
}
av.dataset.xacRing = key;
av.style.boxShadow = 'inset 0 0 0 3px #22c55e';
if (!av.style.borderRadius) av.style.borderRadius = '9999px';
}
} else if (av.dataset.xacRing) {
av.style.boxShadow = av.dataset.xacPrevShadow || '';
av.style.borderRadius = av.dataset.xacPrevRadius || '';
delete av.dataset.xacRing;
delete av.dataset.xacPrevShadow;
delete av.dataset.xacPrevRadius;
}
});
}

function setDim(el, dim) {
if (!el) return;
if (dim) {
if (el.dataset.xacDim!== '1') {
el.dataset.xacPrevOpacity = el.style.opacity || '';
el.dataset.xacDim = '1';
}
el.style.opacity = '0.5';
} else if (el.dataset.xacDim === '1') {
el.style.opacity = el.dataset.xacPrevOpacity || '';
delete el.dataset.xacDim;
delete el.dataset.xacPrevOpacity;
}
}

function renderBadges() {
if (userStore.size === 0) { renderProfilePanel(null); return;}
const selfName = getSelfScreenName();
const noDimPage = /\/status\/\d+/.test(location.pathname); // 帖子详情/回复串页不调暗
renderAvatarRings(selfName);

for (const t of collectTargets()) {
const key = t.screenName.toLowerCase();
const rec = userStore.get(key);
// 关注列表里有「回关」小标志时补记 fb
if (rec && rec.fb === null) {
const root = t.host.closest('[data-testid="UserCell"], [data-testid="UserName"]') || t.host;
if (root.querySelector('[data-testid="userFollowIndicator"]')) { rec.fb = true; scheduleSave();}
}
if (!rec) { removeContainer(t.host); setDim(t.dimCard, false); continue;}

const isSelf = selfName === key;
const hasFF = typeof rec.f === 'number' && typeof rec.fr === 'number';
const ffRatio = hasFF? (rec.fr === 0? (rec.f === 0? 0: 999): rec.f / rec.fr): null;
const style = computeStyle(rec);
const content = computeContent(rec);
const ai = ageInfo(rec);
const isMass = hasFF && rec.fr >= MASS_FOLLOW_THRESHOLD && ffRatio < MASS_FOLLOW_FF;
const isNew = ai && ai.ageDays <= NEW_ACCOUNT_DAYS;
const isVeteran = ai && Math.floor(ai.ageYears) >= VETERAN_YEARS;
const isOneway =!isSelf && rec.fg === true && rec.fb === false;

// 调暗（详情页豁免）
if (t.dimCard) {
let dim = false;
if (!noDimPage &&!isSelf && rec.fb!== true && hasFF) {
if (ffRatio < DIM_FF_THRESHOLD) dim = true;
if (style &&!style.tentative && style.typeName === '转推为主' && ffRatio < 0.6) dim = true;
}
setDim(t.dimCard, dim);
}

const styleVisible = style &&!style.hidden;
if (!hasFF &&!styleVisible &&!content.badge &&!isMass &&!isNew &&!isVeteran &&!isOneway) { removeContainer(t.host); setDim(t.dimCard, false); continue;}

const ffLabel = hasFF? 'FF' + formatFF(rec.f, rec.fr): '';
const sig = [key, ffLabel, styleVisible? style.label: '', content.badge || '', isMass? 'm': '', isNew? 'n' + ai.ageDays: '', isVeteran? 'v' + Math.floor(ai.ageYears): '', isOneway? 'o': '', rec.fb].join('|');
let container = hostContainers.get(t.host);
if (container &&!container.isConnected) container = null;
if (container && container.dataset.sig === sig && container.parentElement === t.targetRow) {
container.dataset.tooltip = buildTooltip(t.screenName, rec, style, content);
continue;
}
if (!container) {
container = document.createElement('div');
container.className = 'xac-container';
container.style.cssText = 'display:block;line-height:1;margin:0 0 1px 0;';
bindTooltip(container);
hostContainers.set(t.host, container);
containerOwners.set(container, t.host);
}
if (container.parentElement!== t.targetRow) {
const ref = t.beforeNode && t.beforeNode.parentElement === t.targetRow && t.beforeNode!== container? t.beforeNode: null;
t.targetRow.insertBefore(container, ref);
}
container.dataset.sig = sig;
container.dataset.tooltip = buildTooltip(t.screenName, rec, style, content);
container.textContent = '';
if (hasFF) container.appendChild(badgeSpan(ffLabel, ffColor(rec.f, rec.fr)));
if (styleVisible) container.appendChild(badgeSpan(style.label, style.color, style.tentative? 'opacity:.75;': ''));
if (content.badge) container.appendChild(badgeSpan(content.badge, content.color));
if (isMass) container.appendChild(badgeSpan('关注过多', '#be123c'));
if (isOneway) container.appendChild(badgeSpan('单向关注', '#b45309'));
if (isNew) container.appendChild(badgeSpan(ai.ageDays < 1? '新号·<1天': `新号·${ai.ageDays}天`, '#0369a1'));
if (isVeteran) container.appendChild(badgeSpan(`老号·${Math.floor(ai.ageYears)}年`, '#a16207'));
}
// 清理孤儿 chip
document.querySelectorAll('.xac-container').forEach((el) => {
const owner = containerOwners.get(el);
if (!owner ||!owner.isConnected) el.remove();
});
renderProfilePanel(selfName);
}

function removeContainer(host) {
const c = hostContainers.get(host);
if (c && c.isConnected) c.remove();
hostContainers.delete(host);
}

// ---------- 4.5 自动攒样本（主页自动滚动，页面自己加载、脚本只收割） ----------
let autoHarvest = null;
function sampleTotal(key) {
const rec = userStore.get(key);
return rec? rec.s.length + rec.p.length + rec.q.length + rec.r.length: 0;
}
function stopAutoHarvest(backToTop) {
if (autoHarvest) { clearInterval(autoHarvest.timer); autoHarvest = null; }
if (backToTop) window.scrollTo(0, 0);
scheduleRender();
}
function startAutoHarvest(handle) {
stopAutoHarvest(false);
const key = handle.toLowerCase();
autoHarvest = { handle: key, rounds: 0, stale: 0, last: sampleTotal(key), timer: null };
autoHarvest.timer = setInterval(() => {
if (!autoHarvest) return;
const cur = getProfileHandle();
if (!cur || cur.toLowerCase() !== autoHarvest.handle) { stopAutoHarvest(false); return; }
window.scrollBy(0, Math.floor(window.innerHeight * 0.9));
autoHarvest.rounds++;
const now = sampleTotal(autoHarvest.handle);
if (now === autoHarvest.last) autoHarvest.stale++; else { autoHarvest.stale = 0; autoHarvest.last = now; }
if (now >= MAX_TWEETS_PER_USER || autoHarvest.stale >= 4 || autoHarvest.rounds >= 40) stopAutoHarvest(true);
scheduleRender();
}, 900);
scheduleRender();
}

// ---------- 5. 个人主页详细面板（用店里数据，比 v1 的 DOM 版准） ----------
function getProfileHandle() {
const parts = location.pathname.split('/').filter(Boolean);
if (parts.length === 0) return null;
if (parts.length >= 2 && !['with_replies', 'highlights', 'articles', 'media', 'likes', 'following', 'followers', 'verified_followers'].includes(parts[1].toLowerCase())) return null;
let handle;
try { handle = decodeURIComponent(parts[0]);} catch (_) { return null;}
if (RESERVED_PATHS.has(handle.toLowerCase()) ||!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
const col = document.querySelector('[data-testid="primaryColumn"]') || document;
const nameEl = col.querySelector('[data-testid="UserName"]');
if (!nameEl ||!new RegExp('@' + handle + '(?![A-Za-z0-9_])', 'i').test(nameEl.textContent || '')) return null;
return handle;
}

let lastPanelHtml = '';
function renderProfilePanel(selfName) {
const handle = getProfileHandle();
const old = document.getElementById(PANEL_ID);
if (!handle) { if (old) old.remove(); lastPanelHtml = ''; return;}
const rec = userStore.get(handle.toLowerCase());
if (!rec) { if (old) old.remove(); lastPanelHtml = ''; return;}
const style = computeStyle(rec);
const content = computeContent(rec);
const ai = ageInfo(rec);
const hasFF = typeof rec.f === 'number' && typeof rec.fr === 'number';
const ffTxt = hasFF? formatFF(rec.f, rec.fr): '-';
const countsTxt = hasFF? `粉丝 ${rec.f.toLocaleString()} / 关注 ${rec.fr.toLocaleString()}`: '粉丝/关注数还没收割到（在本页停留或刷新一下）';
const relTxt = typeof rec.fb === 'boolean'? (rec.fb? '对方已回关你' + (rec.fg? ' · 互关': ''): '对方没有回关你' + (rec.fg? ' · 你单向关注': '')): '回关关系：不明（不靠猜显示）';
const styleTxt = style? (style.insufficient? `样本不足（${style.allTotal}/5）`: `${style.label}（样本${style.allTotal}条: 自发${rec.s.length} / 回复${rec.p.length} / 引用${rec.q.length} / 转推${rec.r.length}）`): '暂无样本（多刷一会儿这个人的帖子就会有）';
const contentTxt = content.badge? `${content.badge}（估算，样本${content.m}条）`: content.tendency? `倾向 ${content.tendency}（估算，仅供参考）`: '暂无明显倾向';
let createdTxt = '不明';
if (typeof rec.ca === 'number' && ai) {
const d = new Date(rec.ca);
createdTxt = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}（约 ${(ai.ageDays / 365.25).toFixed(1)} 年 · ${ai.ageDays.toLocaleString()} 天前）`;
}
const chips = [];
if (hasFF) chips.push(`FF ${ffTxt}`);
if (style &&!style.hidden) chips.push(style.label);
if (content.badge) chips.push(content.badge);
if (hasFF && rec.fr >= MASS_FOLLOW_THRESHOLD && rec.f / rec.fr < MASS_FOLLOW_FF) chips.push('关注过多');
if (ai && ai.ageDays <= NEW_ACCOUNT_DAYS) chips.push(ai.ageDays < 1? '新号·<1天': `新号·${ai.ageDays}天`);
if (ai && Math.floor(ai.ageYears) >= VETERAN_YEARS) chips.push(`老号·${Math.floor(ai.ageYears)}年`);
const sampleN = style? style.allTotal: 0;
const harvesting = autoHarvest && autoHarvest.handle === handle.toLowerCase();
const btnStyle = 'display:inline-block;margin-top:8px;padding:4px 12px;border-radius:999px;border:1px solid rgba(128,128,128,.5);background:rgba(128,128,128,.12);font-size:12px;cursor:pointer;color:inherit;';
const btnHtml = harvesting
? `<button id="xac-harvest-btn" style="${btnStyle}">⏹ 停止攒样本（已攒 ${sampleN}/70 条）</button>`
: sampleN >= MAX_TWEETS_PER_USER
? `<div style="margin-top:8px;font-size:12px;opacity:.65;">样本已满（70 条），分类已按全量样本计算</div>`
: `<button id="xac-harvest-btn" style="${btnStyle}">▶ 自动攒样本（当前 ${sampleN} 条 · 点后自动向下滚动本页）</button>`;
const html = `<div style="font-size:13px;line-height:1.6;">`
+ `<div style="margin-bottom:4px;">${chips.map((c) => `<span style="display:inline-block;padding:1px 8px;margin:0 4px 4px 0;border-radius:999px;background:#334155;color:#fff;font-size:12px;line-height:18px;">${c}</span>`).join('')}</div>`
+ `<div style="border:1px solid rgba(128,128,128,.35);border-radius:12px;padding:10px 12px;background:rgba(128,128,128,.06);">`
+ `<div>@${handle} · X账号体检 v2</div><div>◯ ${relTxt}</div>`
+ `<div>📊 FF比: ${ffTxt}（${countsTxt}）</div><div>📝 形式: ${styleTxt}</div><div>🏷 内容: ${contentTxt}</div><div>📅 创建: ${createdTxt}</div>`
+ `<div style="opacity:.65;font-size:11px;">数据来源：本页及浏览过程中 X 自己返回的响应，本地攒存，无外部发送。内容分类为本地关键词估算，仅供参考。</div>${btnHtml}</div></div>`;
// 插入到粉丝/关注数那一行的外层下方 (只在主列里找, 防标签页误爆)
const col = document.querySelector('[data-testid="primaryColumn"]') || document;
let anchor = null;
col.querySelectorAll('a[href]').forEach((a) => {
const href = a.getAttribute('href') || '';
if (new RegExp('^/' + handle + '/(following|followers|verified_followers)$', 'i').test(href) &&!anchor) anchor = a;
});
const row = anchor?.closest('div')?.parentElement;
const nameEl = col.querySelector('[data-testid="UserName"]');
const after = row || nameEl;
if (html === lastPanelHtml && old && old.previousElementSibling === after) return;
lastPanelHtml = html;
if (!after ||!after.parentElement) return;
if (old) {
old.innerHTML = html;
if (old.previousElementSibling!== after) after.insertAdjacentElement('afterend', old);
return;
}
const panel = document.createElement('div');
panel.id = PANEL_ID;
panel.style.marginTop = '8px';
panel.innerHTML = html;
after.insertAdjacentElement('afterend', panel);
const hvBtn = document.getElementById('xac-harvest-btn');
if (hvBtn) hvBtn.onclick = () => { if (autoHarvest) stopAutoHarvest(false); else startAutoHarvest(handle); };
}

// ---------- 6. 调度与观察 ----------
let renderTimer = null;
function scheduleRender() {
if (renderTimer!== null) return;
renderTimer = setTimeout(() => { renderTimer = null; try { renderBadges();} catch (e) { console.warn('[XAC]', e);}}, 150);
}

function init() {
try { if (window.__INITIAL_STATE__) scanPayload(window.__INITIAL_STATE__);} catch (_) {}
const mo = new MutationObserver((mutations) => {
for (const m of mutations) {
const t = m.target;
if (t && t.nodeType === 1 && (t.classList?.contains('xac-container') || t.classList?.contains('xac-tooltip') || t.id === PANEL_ID)) continue;
if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
const isOwn = (n) => n.nodeType === 1 && (n.classList?.contains('xac-container') || n.classList?.contains('xac-tooltip') || n.id === PANEL_ID);
const changed = [...m.addedNodes,...m.removedNodes];
if (changed.length > 0 && changed.every(isOwn)) continue;
}
scheduleRender();
break;
}
});
mo.observe(document.documentElement, { childList: true, subtree: true});
scheduleRender();
}

if (document.documentElement) init();
else window.addEventListener('DOMContentLoaded', init, { once: true});
})();
