// ==UserScript==
// @name X Account Check (Clean) - FF比・风格判定
// @namespace https://iki-homepage.ylf1022.workers.dev/
// @version 1.0.1
// @description 在 X 个人主页显示 FF比、号龄和发帖风格面板。零外传，只用 X 页面已加载的数据。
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
*
* 1. 外部送信ゼロ: このスクリプト自身は fetch / XHR を一切発行しない。
* @connect も書いていない。@grant none。
* 2. Cookie / token の読み取り・書き出しは一切しない。document.cookie に触らない。
* 3. データ源は2つだけ:
* a) ページが既に表示している DOM（フォロー数・フォロワー数・参加年月・表示中のポスト）
* b) ページ自身が既に発行した GraphQL レスポンスの「受動的な傍受」
* - ページ本体の fetch / XMLHttpRequest をラップし、レスポンスのコピーを読むだけ。
* - 新しいリクエストは作らない。URL・ヘッダー・認証情報には触らない。
* - 対象は UserByScreenName / UserByRestId などプロフィール取得レスポンスのみ。
* これにより正確な作成日時 (created_at) が、追加リクエストなしで得られる。
* b) が取れない環境では a) にフォールバックする（作成日は年月までになる）。
* 4. SPA遷移に対応: URL変化と MutationObserver で再描画する。
*
* (v1, ここを変えれば挙動が変わる)
* FF比 = フォロワー数 / フォロー中数 (フォロー中 0 の場合は FF比 = フォロワー数として扱い、その旨注記)
*
* - 古参: 号齢 >= 5年 (1825日)
* - 超古参: 号齢 >= 10年 (3650日) ※古参より優先表示
* - 新参: 号齢 < 1年 (365日)
* - 大量フォロー: フォロー中 >= 2000 かつ FF比 < 0.5
* - フォロー過多: (大量フォローでない場合) フォロー中 >= 1000 かつ FF比 < 0.5
* - フォロワー過多型 / 人気型: FF比 >= 10
* - 発信型: サンプルポスト中、通常ポスト比率 >= 70% かつ リプライ比率 < 10%
* - 引リツ中心: 引用ポスト比率 >= 30%
* - リプ中心: リプライ比率 >= 40%
* - RT中心: リポスト比率 >= 40%
* スタイル判定は「現在DOMに表示されている、本人のポスト」だけを数える。
* スクロールで読み込まれた分だけ母数が増える。プロフィール全体の統計ではない。
* サンプルが 5件未満のときはスタイルタグを出さず「サンプル不足」と表示する。
*
*
* - タイムライン上の全ユーザーへのチップ表示 (v2検討、下記参照)
* - フォローされているか否か (相手が自分をフォローしているか) の正確な判定
* → DOM / 既存レスポンスだけでは確実に取れない場面が多いため、取れた時だけ表示し、推測で出さない。
*
*
* タイムラインの article DOM には表示名・@ID・アバターしかなく、フォロワー数は含まれない。
* 全員分チップを出すにはユーザーごとに UserByScreenName 等を追加で叩く必要があり、
* 20件表示すれば最大20リクエスト増える。XのGraphQLにはレート制限があり、
* スクロールで際限なく増えると本人のアカウントへの制限リスクが上がる。
* よって v1 では実装しない。やるなら「ホバー/クリックした1人だけ取得 + 長期キャッシュ」
* のオプトイン方式が現実的。それでも追加リクエストである点は変わらないので、要・本人の判断。
*/

(function () {
'use strict';

const PANEL_ID = 'xac-panel';
const STORE_KEY = '__xac_user_cache__';

// ---------- (b) ページ自身のレスポンスを受動傍受する ----------
// メインワールドに小さなフックを注入し、postMessage でこのスクリプトへ渡す。
// フックはレスポンスを読むだけで、リクエストは変更しない。
function injectPassiveHook() {
const code = `
(() => {
if (window.__xacHooked) return; window.__xacHooked = true;
const TARGET = /UserByScreenName|UserByRestId|UserTweets|ProfileSpotlightsQuery/;
const send = (obj) => {
try { window.postMessage({ __xac: true, payload: obj}, location.origin);} catch(e) {}
};
const scan = (data) => {
try {
const u = data && data.data && data.data.user && data.data.user.result;
if (!u) return;
const legacy = u.legacy || {};
const core = u.core || {};
const loc = u.location || {};
const rel = u.relationship_perspectives || {};
send({
screen_name: legacy.screen_name || core.screen_name || '',
name: legacy.name || core.name || '',
created_at: legacy.created_at || core.created_at || '',
followers_count: legacy.followers_count,
friends_count: legacy.friends_count,
statuses_count: legacy.statuses_count,
followed_by: rel.followed_by,
following: rel.following
});
} catch(e) {}
};
const origFetch = window.fetch;
if (origFetch) {
window.fetch = async function(...args) {
const res = await origFetch.apply(this, args);
try {
const url = (args[0] && args[0].url) || String(args[0] || '');
if (TARGET.test(url)) {
res.clone().json().then(scan).catch(()=>{});
}
} catch(e) {}
return res;
};
}
const origOpen = XMLHttpRequest.prototype.open;
const origSend = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.open = function(method, url) {
this.__xacUrl = String(url || '');
return origOpen.apply(this, arguments);
};
XMLHttpRequest.prototype.send = function() {
if (this.__xacUrl && TARGET.test(this.__xacUrl)) {
this.addEventListener('load', function() {
try { scan(JSON.parse(this.responseText));} catch(e) {}
});
}
return origSend.apply(this, arguments);
};
})();
`;
const s = document.createElement('script');
s.textContent = code;
(document.documentElement || document.head).appendChild(s);
s.remove();
}

const cache = {}; // screen_name(lower) -> intercepted user object
window.addEventListener('message', (ev) => {
if (ev.origin!== location.origin) return;
const d = ev.data;
if (!d ||!d.__xac ||!d.payload ||!d.payload.screen_name) return;
cache[d.payload.screen_name.toLowerCase()] = d.payload;
scheduleRender();
});

// document-start で注入する。DOM構築後にも保険で再試行する。
try { injectPassiveHook();} catch (e) {}
document.addEventListener('DOMContentLoaded', () => { try { injectPassiveHook();} catch (e) {}});

// ---------- ユーティリティ ----------
function parseCount(text) {
if (!text) return null;
let t = String(text).replace(/,/g, '').replace(/\s/g, '').trim();
// 例: 3.2万 / 1.5億 / 12K / 3.4M / 3721
const m = t.match(/([\d.]+)\s*(万|億|K|M|B)?/i);
if (!m) return null;
let n = parseFloat(m[1]);
if (isNaN(n)) return null;
const unit = (m[2] || '').toUpperCase();
if (m[2] === '万') n *= 10000;
else if (m[2] === '億') n *= 100000000;
else if (unit === 'K') n *= 1000;
else if (unit === 'M') n *= 1000000;
else if (unit === 'B') n *= 1000000000;
return Math.round(n);
}

function fmt(n) {
if (n === null || n === undefined) return '-';
return n.toLocaleString('ja-JP');
}

function getProfileHandle() {
// プロフィールページ判定: /<handle> または /<handle>/with_replies 等
// 予約パスは除外する
const reserved = new Set(['home','explore','notifications','messages','i','settings','search','compose','intent','share','login','signup','bookmarks','lists','communities','premium','jobs','spaces']);
const parts = location.pathname.split('/').filter(Boolean);
if (parts.length === 0) return null;
const handle = decodeURIComponent(parts[0]);
if (reserved.has(handle.toLowerCase())) return null;
if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
// プロフィール特有の要素がある時だけ対象にする
if (!document.querySelector('[data-testid="UserName"]')) return null;
return handle;
}

function parseDomCounts(handle) {
// フォロー中 / フォロワーのリンクから数を読む
// href が /<handle>/following, /<handle>/followers, /<handle>/verified_followers
let following = null, followers = null;
document.querySelectorAll('a[href]').forEach((a) => {
const href = a.getAttribute('href') || '';
const txt = a.textContent || '';
if (new RegExp('^/' + handle + '/following$', 'i').test(href)) {
following = parseCount(txt);
}
if (new RegExp('^/' + handle + '/(followers|verified_followers)$', 'i').test(href)) {
// verified_followers がある場合は通常 followers が無い事がある。最初に取れた方を優先しつつ上書きしない
const v = parseCount(txt);
if (v!== null && followers === null) followers = v;
}
});
return { following, followers};
}

function parseDomJoined() {
// 「2016年8月から利用しています」「Joined August 2016」「2016年8月加入」等を探す
const spans = document.querySelectorAll('span');
for (const sp of spans) {
const t = (sp.textContent || '').trim();
let m = t.match(/(\d{4})年(\d{1,2})月から/);
if (m) return new Date(parseInt(m[1]), parseInt(m[2]) - 1, 1);
m = t.match(/Joined\s+([A-Za-z]+)\s+(\d{4})/i);
if (m) {
const d = new Date(m[1] + ' 1, ' + m[2]);
if (!isNaN(d)) return d;
}
m = t.match(/(\d{4})年(\d{1,2})月加入/);
if (m) return new Date(parseInt(m[1]), parseInt(m[2]) - 1, 1);
}
return null;
}

function countVisiblePosts(handle) {
// 現在表示中の article から、本人のポストだけ分類する
const counts = { total: 0, normal: 0, quote: 0, reply: 0, repost: 0};
const seen = new Set();
document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
// リポスト判定: 上部のソーシャルコンテキスト
const textAll = art.textContent || '';
const isRepost = /リポスト|reposted|转推|Reposted/i.test(textAll.slice(0, 120)) &&
!!art.querySelector('[data-testid="socialContext"]');
// 著者判定: 記事内のプロフィールリンク
const userLinks = art.querySelectorAll('a[href^="/"]');
let author = null;
// 最初のユーザー名リンクを著者とみなす（User-Name ブロック）
const nameBlock = art.querySelector('[data-testid="User-Name"]');
if (nameBlock) {
const a = nameBlock.querySelector('a[href^="/"]');
if (a) author = (a.getAttribute('href') || '').split('/').filter(Boolean)[0];
}
if (!author) return;
// 固定表示などの重複を簡易排除: 記事のステータスリンクをキーにする
const statusLink = art.querySelector('a[href*="/status/"]');
const key = statusLink? statusLink.getAttribute('href'): author + ':' + textAll.slice(0, 40);
if (seen.has(key)) return;
seen.add(key);

if (isRepost) {
// リポストは「本人がRTした他人の投稿」なので著者が本人でなくても数える対象にする場合があるが、
// v1では分かりやすさ優先で、本人のタイムラインに流れているRTとして数える
// ただし著者が明らかに別人の通常投稿はRT文脈がある時だけRT扱い
counts.total++; counts.repost++;
return;
}
if (author.toLowerCase()!== handle.toLowerCase()) return;

// 返信判定
const isReply = /返信先|Replying to|回复|返信する/.test(textAll) &&
!!art.innerHTML.match(/Replying to|返信先/);
// 引用判定: 引用カード（リンク付きの埋め込みツイート）があるか
let isQuote = false;
const quoteCandidates = art.querySelectorAll('div[role="link"], a[href*="/status/"]');
// 引用は通常、本文の下に枠付きカードがあり、その中に別ユーザーの User-Name 相当が入る簡易判定は難しいため、
// 「引用」テキスト構造ではなく、ネストした tweet 相当ブロックの有無で判定する
// 保守的に: カード内にアバター+ユーザー名がある埋め込みがある場合のみ
quoteCandidates.forEach((el) => {
if (el.querySelector && el.querySelector('img[src*="profile_images"]') && /@/.test(el.textContent || '')) {
// 自分のステータスへの単なるリンクは除外気味に、別人の @ を含む場合のみ
const m = (el.textContent || '').match(/@([A-Za-z0-9_]{1,15})/);
if (m && m[1].toLowerCase()!== handle.toLowerCase()) isQuote = true;
}
});

counts.total++;
if (isReply) counts.reply++;
else if (isQuote) counts.quote++;
else counts.normal++;
});
return counts;
}

function buildTags(data) {
const tags = []; // {label, color}
const { followers, following, created, postCounts} = data;
let ff = null;
if (followers!== null && following!== null) {
ff = following === 0? followers: followers / following;
}
// 号齢タグ
let ageDays = null;
if (created) ageDays = Math.floor((Date.now() - created.getTime()) / 86400000);
if (ageDays!== null) {
if (ageDays >= 3650) tags.push({ label: '超级老号', color: '#a16207'});
else if (ageDays >= 1825) tags.push({ label: '老号', color: '#a16207'});
else if (ageDays < 365) tags.push({ label: '新号', color: '#0369a1'});
}
// フォロー系タグ
if (following!== null && ff!== null) {
if (following >= 2000 && ff < 0.5) tags.push({ label: '大量关注', color: '#be123c'});
else if (following >= 1000 && ff < 0.5) tags.push({ label: '关注过多', color: '#be123c'});
if (ff >= 10) tags.push({ label: '人气型·FF高', color: '#15803d'});
}
// スタイルタグ（サンプル十分な時だけ）
if (postCounts && postCounts.total >= 5) {
const q = postCounts.quote / postCounts.total;
const r = postCounts.reply / postCounts.total;
const rt = postCounts.repost / postCounts.total;
const n = postCounts.normal / postCounts.total;
if (q >= 0.30) tags.push({ label: `引用为主 ${Math.round(q * 100)}%`, color: '#be185d'});
else if (r >= 0.40) tags.push({ label: `回复为主 ${Math.round(r * 100)}%`, color: '#7c3aed'});
else if (rt >= 0.40) tags.push({ label: `转推为主 ${Math.round(rt * 100)}%`, color: '#475569'});
else if (n >= 0.70 && r < 0.10) tags.push({ label: '发帖型', color: '#0f766e'});
}
return { ff, ageDays, tags};
}

// ---------- パネル描画 ----------
function render() {
const handle = getProfileHandle();
const old = document.getElementById(PANEL_ID);
if (!handle) { if (old) old.remove(); return;}

const intercepted = cache[handle.toLowerCase()] || {};
const dom = parseDomCounts(handle);
const followers = (intercepted.followers_count!== undefined? intercepted.followers_count: dom.followers);
const following = (intercepted.friends_count!== undefined? intercepted.friends_count: dom.following);

let created = null, createdExact = false;
if (intercepted.created_at) { created = new Date(intercepted.created_at); createdExact = true;}
else created = parseDomJoined();

const postCounts = countVisiblePosts(handle);
const { ff, ageDays, tags} = buildTags({ followers, following, created, postCounts});

// 挿入先: フォロー数行の近く。無ければ UserName の後。
let anchor = null;
const links = document.querySelectorAll('a[href]');
links.forEach((a) => {
const href = a.getAttribute('href') || '';
if (new RegExp('^/' + handle + '/(following|followers|verified_followers)$', 'i').test(href)) {
if (!anchor) anchor = a.closest('div');
}
});
const userNameEl = document.querySelector('[data-testid="UserName"]');
const insertParent = (anchor && anchor.parentElement) || (userNameEl && userNameEl.parentElement);
if (!insertParent) return;

const ffText = ff === null? '-': (ff >= 100? ff.toFixed(0): ff.toFixed(2));
const createdText = created
? `${created.getFullYear()}/${String(created.getMonth() + 1).padStart(2, '0')}${createdExact? '/' + String(created.getDate()).padStart(2, '0'): ' (仅年月)'}`
: '不明';
const ageText = ageDays!== null
? `约 ${(ageDays / 365.25).toFixed(1)} 年 · ${fmt(ageDays)} 天前`
: '-';
const postText = postCounts.total >= 5
? `原创 ${postCounts.normal} / 引用 ${postCounts.quote} / 回复 ${postCounts.reply} / 转推 ${postCounts.repost} · 共 ${postCounts.total} 条（仅当前已加载）`
: postCounts.total > 0
? `共 ${postCounts.total} 条（仅当前已加载 · 样本不足，不判风格）`
: '当前没有已加载的帖子（在帖子页往下滚就会统计）';

const relText = (intercepted.followed_by === true)? '对方已回关你'
: (intercepted.followed_by === false)? '对方没有回关你'
: '回关关系：不明（不靠猜显示）';

const chips = tags.map(t =>
`<span style="display:inline-block;padding:1px 8px;margin:0 4px 4px 0;border-radius:999px;background:${t.color};color:#fff;font-size:12px;line-height:18px;">${t.label}</span>`
).join('');

const html = `
<div style="font-size:13px;line-height:1.6;color:inherit;">
<div style="margin-bottom:4px;">
<span style="display:inline-block;padding:1px 8px;margin:0 4px 4px 0;border-radius:999px;background:#15803d;color:#fff;font-size:12px;line-height:18px;">FF ${ffText}</span>
${chips}
</div>
<div style="border:1px solid rgba(128,128,128,.35);border-radius:12px;padding:10px 12px;background:rgba(128,128,128,.06);">
<div>@${handle}  · X账号体检（干净版）</div>
<div>◯ ${relText}</div>
<div>📊 FF比：${ffText}（粉丝 ${fmt(followers)} / 关注 ${fmt(following)}）</div>
<div>📝 发帖构成：${postText}</div>
<div>📅 创建日期：${createdText}（${ageText}）</div>
<div style="opacity:.65;font-size:11px;">数据来源：仅本页已加载的 DOM / 响应，无外部发送。</div>
</div>
</div>
`;

if (old) {
if (old.dataset.hash!== html) { old.innerHTML = html; old.dataset.hash = html;}
// 場所がずれたら付け直す
if (old.parentElement!== insertParent) insertParent.appendChild(old);
return;
}
const panel = document.createElement('div');
panel.id = PANEL_ID;
panel.dataset.hash = html;
panel.innerHTML = html;
panel.style.marginTop = '8px';
insertParent.appendChild(panel);
}

let timer = null;
function scheduleRender() {
if (timer) return;
timer = setTimeout(() => { timer = null; try { render();} catch (e) { console.warn('[XAC]', e);}}, 350);
}

// SPA遷移 + DOM変化を監視（軽量にスロットル）
let lastUrl = location.href;
setInterval(() => {
if (location.href!== lastUrl) { lastUrl = location.href; scheduleRender();}
}, 800);
const mo = new MutationObserver(() => scheduleRender());
function startObserver() {
if (document.body) mo.observe(document.body, { childList: true, subtree: true});
else setTimeout(startObserver, 300);
}
startObserver();
scheduleRender();
})();
