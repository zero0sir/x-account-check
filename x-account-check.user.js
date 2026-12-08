// ==UserScript==
// @name X查成分 - FF比・风格标签・内容标签
// @namespace https://iki-homepage.ylf1022.workers.dev/
// @version 3.10.1
// @description 在 X 时间线和个人主页给账号贴 FF比与风格/内容标签。默认零额外请求、不碰 cookie，只收割页面自己已加载的响应数据；AI 一句话画像为手动开启的可选功能，仅在点击时把目标账号的公开资料发往你自己配置的 AI API。
// @author Rikka (for iki)
// @match https://x.com/*
// @match https://twitter.com/*
// @icon https://abs.twimg.com/favicons/twitter.3.ico
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_xmlhttpRequest
// @grant unsafeWindow
// @connect api.deepseek.com
// @connect generativelanguage.googleapis.com
// @connect api.openai.com
// @connect api.groq.com
// @connect openrouter.ai
// @connect api.siliconflow.cn
// @connect open.bigmodel.cn
// @grant GM_addValueChangeListener
// @run-at document-start
// @noframes
// @updateURL https://github.com/zero0sir/x-account-check/releases/latest/download/x-account-check.user.js
// @downloadURL https://github.com/zero0sir/x-account-check/releases/latest/download/x-account-check.user.js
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
* 最多贴 1 个，优先级：抽奖/福利 → 外链/引流 → VRChat/DJ（特化） → 技术/开发 → ACG/游戏
* （v2.5：「图频为主」降级为悬停里的形式备注，不再冒充内容标签；VRChat/DJ 为特化类别优先于泛化类别）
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

// v2.5 起脚本运行在 Tampermonkey 沙箱里 (为了把 AI 密钥隔离在 GM 存储中),
// 页面本体一律经 unsafeWindow 访问; 收割钩子挂在页面自己的 fetch/XHR 上。
const PW = (typeof unsafeWindow !== 'undefined')? unsafeWindow: window;

// ---------- 常量 / 阈值 ----------
const STORAGE_KEY = 'xac_v2_stats_v1';
const FEATURE_VER = 5; // tweetFeatures/角色规则变更时 +1, 触发旧样本特征作废重攒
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
const TECH_STRONG = ['claude', 'chatgpt', 'openai', 'anthropic', 'gemini', 'codex', 'cursor', 'copilot', 'antigravity', 'ollama', 'vllm', 'huggingface', 'mcp', 'rag', 'llm', '生成ai', '生成式ai', 'プログラミング', 'aiエージェント', 'ai agent', '智能体', '大模型', '微调', 'fine-tuning', 'github', 'gitlab', 'docker', 'kubernetes', 'k8s', 'cloudflare', 'vercel', 'supabase', 'typescript', 'golang', 'rust', 'python', 'nextjs', 'pytorch', 'terraform', 'linux', 'vscode', 'zenn', 'qiita', 'pull request', 'ci/cd', 'graphql', 'postgresql', 'redis', 'sqlite', 'tampermonkey', '油猴', 'デプロイ', 'リファクタリング', 'オープンソース', '开源', '架构', '编译器', '容器化'];
const TECH_WEAK = ['ai', 'api', 'sdk', 'cli', 'bug', 'debug', 'commit', 'deploy', 'server', 'cloud', 'database', 'sql', 'prompt', 'token', 'agent', 'bot', 'workflow', 'model', 'code', 'script', 'plugin', 'react', 'git', '実装', '開発', 'コード', 'バグ', '検証', '環境構築', '自動化', 'プロンプト', 'エージェント', 'モデル', 'スクリプト', 'プラグイン', 'サーバー', 'エンジニア', 'データベース', '编程', '代码', '数据库', '部署', '调试', '接口', '框架', '模型', '插件', '脚本', '提示词'];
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
const PET_STRONG = ['柴犬', '秋田犬', '柯基', '金毛寻回', '拉布拉多', '哈士奇', '博美犬', '猫奴', '铲屎官', '犬のいる暮らし', '猫のいる生活', 'わんこ', 'にゃんこ', '宠物博主', '萌宠博主', 'うちの子', '保護猫', '保護犬', 'shiba inu', 'corgi'];
const PET_WEAK = ['狗狗', '猫猫', '小猫', '小狗', '宠物', '猫咪', '毛孩子', 'dog', 'cat', 'pet', 'puppy', 'kitten', '遛狗', '猫粮', '狗粮', '撸猫', '吸猫', '猫派', '犬派'];
const PHOTO_STRONG = ['摄影师', 'カメラマン', '写真家', 'photographer', '撮影会', 'ポートレート撮影', '胶片摄影', 'フィルムカメラ', '写真好き', '摄影博主', '街拍摄影', '人像摄影', '風景写真'];
const PHOTO_WEAK = ['sony a7', 'canon eos', 'nikon z', 'fujifilm', 'leica', 'ライカ', '単焦点', 'raw現像', 'lightroom', '絞り', 'シャッター', '露出', '构图', '胶片', 'フィルム', '相机', '镜头', '单反', '微单', '撮影', '写真'];
const FIN_STRONG = ['股票', '股市', 'a股', '港股', '美股', '基金定投', '仮想通貨', '暗号資産', 'ビットコイン', '株取引', '投資家', '炒股', 'btc', 'eth', '先物取引', 'オプション取引', '配当金', '株主優待', 'fx取引'];
const FIN_WEAK = ['投资', '理财', '基金', '行情', '涨停', '跌停', '仓位', '收益', '牛市', '熊市', 'k线', '日経平均', '株価', '円安', '円高', 'ドル円', '金利', '利上げ', '決算', '銘柄', '指数'];
const SPORT_STRONG = ['jリーグ', 'プロ野球', '大リーグ', 'nba', 'プレミアリーグ', 'ワールドカップ', '世界杯', '英超', '西甲', '德甲', '意甲', '欧冠', '箱根駅伝', 'サッカー日本代表', '野球観戦'];
const SPORT_WEAK = ['比赛', '进球', '球迷', '联赛', '冠军', '决赛', '主场', '客场', '選手', '試合', '優勝', 'リーグ', '応援', '観戦', 'スタジアム', '马拉松', '全场比赛', '比分'];
const MOVIE_STRONG = ['影评人', '映画レビュー', '映画感想', '追剧博主', 'netflix', 'hulu', 'disney+', '纪录片博主', '票房', '試写会', 'ドラマ感想', 'ネトフリ', '看电影', '电影博主', '韩剧', '美剧', '日剧', '台剧'];
const MOVIE_WEAK = ['电影', '电视剧', '剧集', '演员', '导演', '剧情', '续集', '映画', 'ドラマ', '俳優', '監督', '最終回', 'シーズン', '观影', '影院', '电影院', '剧透', '番剧电影'];
const FOOD_STRONG = ['美食博主', '探店', 'グルメ垢', '料理垢', '做饭博主', '烘焙博主', 'お菓子作り', '食記', '吃货', 'レシピ公開', '料理研究', '饭拍', '飯テロ'];
const FOOD_WEAK = ['好吃', '美味しい', '餐厅', '拉面', 'ラーメン', '寿司', '火锅', '烧烤', '焼肉', '蛋糕', 'ケーキ', '咖啡', 'コーヒー', '奶茶', '料理', '做饭', '自炊', 'レシピ', '美食', 'グルメ', 'ランチ', '甜点', 'デザート', 'スイーツ', '小吃'];
const TRAVEL_STRONG = ['旅行博主', '旅游博主', '旅行垢', '旅垢', '旅行記', '旅游攻略', '旅行攻略', '背包客', '旅ブロガー', '环游世界', '一人旅', 'ワーケーション'];
const TRAVEL_WEAK = ['旅行', '旅游', '出游', '景点', '酒店', '民宿', 'ホテル', '旅館', '温泉', '飛行機', '新幹線', '観光', '絶景', '机场', '航班', '机票', 'ドライブ', '電車旅', '打卡地'];
const MOVIE_STRONG_C = compileWords(MOVIE_STRONG);
const MOVIE_WEAK_C = compileWords(MOVIE_WEAK);
const FOOD_STRONG_C = compileWords(FOOD_STRONG);
const FOOD_WEAK_C = compileWords(FOOD_WEAK);
const TRAVEL_STRONG_C = compileWords(TRAVEL_STRONG);
const TRAVEL_WEAK_C = compileWords(TRAVEL_WEAK);
const PET_STRONG_C = compileWords(PET_STRONG);
const PET_WEAK_C = compileWords(PET_WEAK);
const PHOTO_STRONG_C = compileWords(PHOTO_STRONG);
const PHOTO_WEAK_C = compileWords(PHOTO_WEAK);
const FIN_STRONG_C = compileWords(FIN_STRONG);
const FIN_WEAK_C = compileWords(FIN_WEAK);
const SPORT_STRONG_C = compileWords(SPORT_STRONG);
const SPORT_WEAK_C = compileWords(SPORT_WEAK);
const TECH_STRONG_C = compileWords(TECH_STRONG);
const TECH_WEAK_C = compileWords(TECH_WEAK);
const ACG_STRONG_C = compileWords(ACG_STRONG);
const ACG_WEAK_C = compileWords(ACG_WEAK);

// VRChat / DJ 词表 (v2.5): 特化类别, 优先于泛化的技术/ACG
const VRC_STRONG = ['vrchat', 'vrc.group', '#vrchat', '#vrc_', 'vrchatワールド', 'quest対応', 'vrcイベント', 'vr睡眠', 'vrc写真', 'vrchatアバター', 'vrdj'];
const VRC_WEAK = ['アバター', 'ワールド', '改変', 'unity', 'blender', 'shader', '3dモデル', 'バーチャル', 'メタバース', 'booth'];
const VRC_CORE_WEAK = ['アバター', 'ワールド', '改変', 'バーチャル']; // 弱词凑对时至少含 1 个 VRC 本味词, 防 Unity/Blender 误报
const DJ_STRONG = ['vrdj', '#vrdj', 'djイベント', 'dj告知', 'タイムテーブル', 'cdj', 'ddj', 'rekordbox', 'traktor', 'serato', 'b2b', 'アニクラ', 'クラブイベント', 'mixcloud', 'soundcloud', '主催イベント', 'イベント主催', 'さぶかるすたーらいと'];
const DJ_WEAK = ['dj', 'a-pop', 'フライヤー', 'セトリ', 'setlist', 'bpm', 'remix', '出演', 'アニソン', 'ボカロ', 'house', 'techno', 'dnb', 'デザイン担当', '告知', 'ゲストdj', 'オープンdj'];
const VRC_STRONG_C = compileWords(VRC_STRONG);
const VRC_WEAK_C = compileWords(VRC_WEAK);
const VRC_CORE_C = compileWords(VRC_CORE_WEAK);
const DJ_STRONG_C = compileWords(DJ_STRONG);
const DJ_WEAK_C = compileWords(DJ_WEAK);

// VRChat 子角色 (v2.6, Neon 设计): 过了 VRC 大门后按角色打分。顺序即命中掩码位序。
const VRC_ROLES = [
{ id: 'model', name: '模型作者',
strong: ['アバター制作', '衣装制作', '3dモデラー', '3dモデル制作', '自作アバター', '建模师', '模型作者', '服装制作', 'avatar creator', 'アバター作者', '衣装作者', 'モデラー', 'アバター制作者'],
weak: ['blender', 'substance', 'zbrush', 'marvelous', 'fbx', 'シェイプキー', 'ポリゴン', 'リグ', '素体', 'wip', '3d模型', 'モデリング', 'テクスチャ'] },
{ id: 'world', name: '世界作者',
strong: ['ワールド制作', 'ワールド作者', 'ワールド公開', 'world creator', '世界作者', '自作ワールド', 'ワールド作った', 'ワールドを公開', 'ワールド制作者'],
weak: ['unity', 'bakery', 'lightmap', 'ライティング', 'occlusion', 'community labs', 'ワールド制作中', 'udon', '烘焙', '场景搭建', '地图制作', '场景制作', 'ライトベイク'] },
{ id: 'gimmick', name: '机关/插件',
strong: ['ギミック制作', 'udon制作', 'u#開発', 'シェーダー制作', '机关制作', 'gimmick creator', 'ギミック作りました', 'ギミック公開', 'udonsharp', 'ギミック作者'],
weak: ['udon', 'u#', 'hlsl', 'shader', 'osc', 'vrcfury', 'unitypackage', 'github', '脚本', '插件', 'シェーダー', 'ギミック', 'アセット', 'ツール制作', '工具开发', '插件作者'] },
{ id: 'booth', name: 'Booth创作者',
strong: ['boothショップ', 'booth運営', 'booth出店', 'booth店主', 'booth作者', 'booth创作者', '上架booth', 'boothにて販売', 'boothで販売', 'booth販売中'],
weak: ['booth', '販売中', 'セール', '販売開始', '新作リリース', '出品', 'ショップ', 'store', '配布', '贩卖', '商店', 'テクスチャ販売', '小物販売', '販売'] },
{ id: 'explorer', name: '资讯/介绍',
strong: ['ワールド紹介', 'vrcワールド紹介', 'ワールド巡り', '世界介绍', '地图推荐', 'world explorer', 'world reviewer', 'ワールドレビュー', 'おすすめワールド紹介', 'ワールド紹介アカウント', 'イベントまとめ', '情報まとめ', 'まとめアカウント', 'vrchatニュース', 'vrcニュース', 'ニュースまとめ', '活动汇总', '情报站', '新作紹介', 'アップデート情報', '版本更新', '更新情報', '资讯站', 'イベント情報'],
weak: ['おすすめワールド', 'ワールドまとめ', '風景紹介', '每日世界', '探图', 'world hopping', '絶景', '景色が綺麗', 'ワールド巡り', 'ニュース', 'まとめ', '新作', 'セール情報', 'アップデート', '情报', '资讯', '速報'] },
{ id: 'host', name: '活动主催',
strong: ['イベント主催', '主催イベント', '集会主催', 'クラブ運営', 'バー主催', '活动主催', '活动主办', 'event organizer', '主催者', '主催してます', '主催しています', 'イベントを主催'],
weak: ['運営', 'スタッフ', 'キャスト', '活动策划', 'タイムテーブル', '開催', '企画', 'インスタンス主', '接待', '场控', 'staff', 'host', '主催'] },
{ id: 'djvj', name: 'DJ/VJ',
strong: ['vrdj', 'vrchat dj', 'vrc dj', 'vrvj', '仮想dj', 'dj出演', '出演します'],
weak: ['dj', 'vj', 'b2b', 'タイムテーブル', '出演', 'セットリスト', 'rekordbox', 'traktor', 'mix', '演出', 'live'] },
{ id: 'photo', name: '摄影',
strong: ['vrc摄影', 'vrchat写真', '仮想カメラマン', 'vrcカメラマン', 'virtual photographer', 'vrc photography'],
weak: ['ポートレート', '撮影依頼', '被写体', '写真垢', '构图', '调色', 'lightroom', 'レンズ', 'シャッター', 'photo', '撮影', '写真'] },
];
for (const r of VRC_ROLES) { r.strongC = compileWords(r.strong); r.weakC = compileWords(r.weak); }
const CREATOR_ROLE_IDS = new Set(['model', 'world', 'gimmick', 'booth']);
const CONSUME_WORDS = ['買った', '購入', 'お迎え', '着てみた', '欲しい', '買いました', 'bought', '入手', '买了', '行ってきた', '遊びに行った', '綺麗だった', '撮影してきた', 'visited', 'went to', '去玩了', '参加してきた', '楽しかった', '見学', '行きたい', 'attended', '着せ替え', '改変記録'];
const PRODUCE_WORDS = ['制作', '作った', '公開', '販売', 'リリース', '出品', '開発', '作りました', '公開しました', '制作中', 'wip', '自作', 'created', 'built', '做了', '上架'];
const CONSUME_C = compileWords(CONSUME_WORDS);
const PRODUCE_C = compileWords(PRODUCE_WORDS);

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
bt: val?.bt === true, ba: val?.ba === true, bv: val?.bv === true, bd: val?.bd === true,
bn: val?.bn === true, bmv: val?.bmv === true, bfd: val?.bfd === true, btv: val?.btv === true, bpe: val?.bpe === true, bph: val?.bph === true, bfi: val?.bfi === true, bsp: val?.bsp === true, rb: (val?.rb && typeof val.rb === 'object')? Object.fromEntries(Object.entries(val.rb).filter(([k, v]) => VRC_ROLES.some((r) => r.id === k) && (v === 1 || v === 2))): {},
s: [], p: [], q: [], r: [], o: [],
};
const seen = new Set();
const push = (id, k, bits, len, sm, wm) => {
if (!VALID_KINDS.has(k) || typeof id!== 'string' ||!id || seen.has(id)) return;
seen.add(id); rec[k].push(id);
rec.o.push({ id, k, bits: (typeof bits === 'number' && bits > 0)? bits: 0, len: (typeof len === 'number' && len > 0)? len: 0, sm: (typeof sm === 'number' && sm > 0)? sm: 0, wm: (typeof wm === 'number' && wm > 0)? wm: 0});
};
// v2.2 格式: o 是 "k+id:bits:len"; v2.1 格式: "k+id"; v2.0 格式: {id,k} 对象
if (Array.isArray(val?.o)) {
for (const it of val.o.slice(-MAX_TWEETS_PER_USER)) {
if (typeof it === 'string') {
const [head, b, l, smx, wmx] = it.split(':');
push(head.slice(1), head[0], parseInt(b, 10) || 0, parseInt(l, 10) || 0, parseInt(smx, 10) || 0, parseInt(wmx, 10) || 0);
} else if (it && typeof it === 'object') push(it.id, it.k, 0, 0, 0, 0);
}
}
if (rec.o.length === 0) { // 更旧格式兜底: 从 s/p/q/r 重建
for (const k of ['s', 'p', 'q', 'r']) if (Array.isArray(val?.[k])) for (const id of val[k]) push(id, k, 0, 0);
}
return rec;
}

const GM_STORE_KEY = 'xac_store_v2';
function readStoreRaw() {
try { const g = GM_getValue(GM_STORE_KEY, ''); if (g) return g; } catch (_) {} // 主存储: Tampermonkey 隔离区 (不占 x.com 配额)
try { return localStorage.getItem(STORAGE_KEY) || ''; } catch (_) { return ''; } // 旧版/降级镜像
}
function writeStoreRaw(json) {
let ok = false;
try { GM_setValue(GM_STORE_KEY, json); ok = true; } catch (_) {}
try { localStorage.setItem(STORAGE_KEY, json); ok = true; } catch (_) {}
return ok;
}
function loadStoreFromRaw(raw) {
userStore.clear();
if (!raw) return;
try {
const parsed = JSON.parse(raw);
if (Array.isArray(parsed)) for (const [k, v] of parsed) {
if (typeof k === 'string' && v && typeof v === 'object') userStore.set(k.toLowerCase(), normalizeRecord(v));
}
} catch (_) {}
}
loadStoreFromRaw(readStoreRaw());
try { GM_addValueChangeListener(GM_STORE_KEY, (_k, _old, newVal, remote) => { if (remote) { loadStoreFromRaw(newVal || ''); dirtyUsers.clear(); scheduleRender(); } }); } catch (_) {} // 别的标签页存了新数据 → 本页同步

// 规则升级时作废旧样本特征: 样本特征是收割当场按当时规则算的, 不作废就永远用旧口径 (用户资料保留, 样本重新攒)
try {
if (parseInt(localStorage.getItem('xac_feat_ver') || '0', 10) !== FEATURE_VER) {
for (const rec of userStore.values()) { rec.s = []; rec.p = []; rec.q = []; rec.r = []; rec.o = []; rec.bt = false; rec.ba = false; rec.bv = false; rec.bd = false; rec.bn = false; rec.bpe = false; rec.bph = false; rec.bfi = false; rec.bsp = false; rec.bmv = false; rec.bfd = false; rec.btv = false; rec.rb = {}; }
for (const k of userStore.keys()) markDirty(k);
if (saveNow()) localStorage.setItem('xac_feat_ver', String(FEATURE_VER)); // 数据落盘成功后才写版本号, 防写失败后旧样本永久残留
}
} catch (_) {}

function serializeRecordValue(v) {
return {
f: v.f, fr: v.fr, fb: v.fb, fg: v.fg, ca: v.ca, sc: v.sc, bt: v.bt || undefined, ba: v.ba || undefined, bv: v.bv || undefined, bd: v.bd || undefined, bn: v.bn || undefined, bmv: v.bmv || undefined, bfd: v.bfd || undefined, btv: v.btv || undefined, bpe: v.bpe || undefined, bph: v.bph || undefined, bfi: v.bfi || undefined, bsp: v.bsp || undefined, rb: (v.rb && Object.keys(v.rb).length)? v.rb: undefined,
o: v.o.map((it) => it.k + it.id + ((it.bits || it.len || it.sm || it.wm)? `:${it.bits || 0}:${it.len || 0}:${it.sm || 0}:${it.wm || 0}`: '')),
};
}
function serializeStore(limit) {
return Array.from(userStore.entries()).slice(-limit).map(([k, v]) => [k, serializeRecordValue(v)]);
}
// 跨标签页合并落盘: 只改本页动过的用户, 其余用户保留存储里的最新版 (含别的标签页刚攒的); 动过的用户与存储版按推文 ID 合并样本
const dirtyUsers = new Set();
function markDirty(key) { dirtyUsers.add(key); }
function mergeRecord(mine, theirsRaw) {
const theirs = normalizeRecord(theirsRaw);
const byId = new Map();
for (const it of theirs.o) byId.set(it.id, it);
for (const it of mine.o) byId.set(it.id, it);
let merged = Array.from(byId.values()).sort((a, b) => cmpTweetId(a.id, b.id));
if (merged.length > MAX_TWEETS_PER_USER) merged = merged.slice(-MAX_TWEETS_PER_USER);
const out = { ...theirs, ...mine, o: merged, s: [], p: [], q: [], r: [] };
for (const kk of ['f', 'fr', 'fb', 'fg', 'ca', 'sc']) if (out[kk] == null && theirs[kk] != null) out[kk] = theirs[kk];
for (const it of merged) out[it.k].push(it.id);
return out;
}
function saveNow() {
if (!dirtyUsers.size) return true;
let storedArr = [];
try { const raw = readStoreRaw(); if (raw) { const pp = JSON.parse(raw); if (Array.isArray(pp)) storedArr = pp; } } catch (_) {}
const byKey = new Map(storedArr.filter((e) => Array.isArray(e) && typeof e[0] === 'string'));
for (const key of dirtyUsers) {
const rec = userStore.get(key);
if (!rec) { byKey.delete(key); continue; }
const existing = byKey.get(key);
const finalRec = existing? mergeRecord(rec, existing[1]): rec;
byKey.delete(key);
byKey.set(key, serializeRecordValue(finalRec));
}
dirtyUsers.clear();
let arr = Array.from(byKey.entries());
if (arr.length > MAX_USERS) arr = arr.slice(-MAX_USERS);
for (let lim = arr.length; lim >= 200; lim = Math.floor(lim / 2)) {
if (writeStoreRaw(JSON.stringify(arr.slice(-lim)))) return true;
}
return writeStoreRaw(JSON.stringify(arr.slice(-50)));
}
let saveTimer = null;
function scheduleSave() {
if (saveTimer) return;
saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 2000);
}
try { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); }); } catch (_) {}
try { window.addEventListener('pagehide', () => saveNow()); } catch (_) {}

function getOrCreateRecord(screenName) {
const key = screenName.toLowerCase();
let rec = userStore.get(key);
if (rec) userStore.delete(key); // LRU：摸过的挪到最后
else rec = { f: null, fr: null, fb: null, fg: null, ca: null, sc: null, bt: false, ba: false, bv: false, bd: false, bn: false, bpe: false, bph: false, bfi: false, bsp: false, bmv: false, bfd: false, btv: false, rb: {}, s: [], p: [], q: [], r: [], o: []};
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
if (typeof meta.bioVrc === 'boolean') rec.bv = meta.bioVrc;
if (typeof meta.bioDj === 'boolean') rec.bd = meta.bioDj;
if (meta.bioRoles && typeof meta.bioRoles === 'object') rec.rb = meta.bioRoles;
if (typeof meta.bioNotice === 'boolean') rec.bn = meta.bioNotice;
if (typeof meta.bioPet === 'boolean') rec.bpe = meta.bioPet;
if (typeof meta.bioPhoto === 'boolean') rec.bph = meta.bioPhoto;
if (typeof meta.bioFin === 'boolean') rec.bfi = meta.bioFin;
if (typeof meta.bioSport === 'boolean') rec.bsp = meta.bioSport;
if (typeof meta.bioMovie === 'boolean') rec.bmv = meta.bioMovie;
if (typeof meta.bioFood === 'boolean') rec.bfd = meta.bioFood;
if (typeof meta.bioTravel === 'boolean') rec.btv = meta.bioTravel;
rec.rev = (rec.rev || 0) + 1;
markDirty(screenName.toLowerCase());
scheduleSave();
}

function cmpTweetId(a, b) { // Snowflake ID: 先比长度再字典序即时间序
if (a.length !== b.length) return a.length - b.length;
return a < b? -1: a > b? 1: 0;
}
function recordTweetSample(screenName, rawTweetId, kind, feats) {
const id = String(rawTweetId);
if (!id) return;
const rec = getOrCreateRecord(screenName);
if (rec.s.includes(id) || rec.p.includes(id) || rec.q.includes(id) || rec.r.includes(id)) return;
if (rec.o.length >= MAX_TWEETS_PER_USER) { // 窗口满且新帖比窗口最旧还旧: 收了只会挤掉更新的, 跳过
let minId = rec.o[0].id;
for (const it of rec.o) if (cmpTweetId(it.id, minId) < 0) minId = it.id;
if (cmpTweetId(id, minId) < 0) return;
}
rec[kind].push(id);
rec.o.push({ id, k: kind, bits: feats?.bits || 0, len: feats?.len || 0, sm: feats?.sm || 0, wm: feats?.wm || 0});
rec.rev = (rec.rev || 0) + 1;
markDirty(screenName.toLowerCase());
while (rec.o.length > MAX_TWEETS_PER_USER) { // 淘汰 ID 最小 (最早) 的, 保住最新帖
let minIdx = 0;
for (let i = 1; i < rec.o.length; i++) if (cmpTweetId(rec.o[i].id, rec.o[minIdx].id) < 0) minIdx = i;
const [oldest] = rec.o.splice(minIdx, 1);
const arrRef = oldest && rec[oldest.k];
if (Array.isArray(arrRef)) {
const idx = arrRef.indexOf(oldest.id);
if (idx!== -1) arrRef.splice(idx, 1);
}
}
scheduleSave();
}

// ---------- 内容特征提取（收割当场算，不存原文） ----------
// 类目注册表: 加新类目只需在这里加一行 + 词表 + bio 字段管道; pack=true 的是兴趣包 (默认关, 设置里启用)
const CATEGORIES = [
{ id: 'tech', name: '技术/开发', bit: 32, strongC: TECH_STRONG_C, weakC: TECH_WEAK_C, bioKey: 'bt' },
{ id: 'acg', name: 'ACG/游戏', bit: 64, strongC: ACG_STRONG_C, weakC: ACG_WEAK_C, bioKey: 'ba' },
{ id: 'vrc', name: 'VRChat', bit: 128, strongC: VRC_STRONG_C, weakC: VRC_WEAK_C, coreC: VRC_CORE_C, bioKey: 'bv' },
{ id: 'dj', name: 'DJ/音乐', bit: 256, strongC: DJ_STRONG_C, weakC: DJ_WEAK_C, bioKey: 'bd' },
{ id: 'pet', name: '宠物/萌宠', bit: 512, strongC: PET_STRONG_C, weakC: PET_WEAK_C, bioKey: 'bpe' },
{ id: 'photo', name: '摄影/影像', bit: 1024, strongC: PHOTO_STRONG_C, weakC: PHOTO_WEAK_C, bioKey: 'bph' },
{ id: 'fin', name: '财经/投资', bit: 2048, strongC: FIN_STRONG_C, weakC: FIN_WEAK_C, bioKey: 'bfi' },
{ id: 'sport', name: '体育/运动', bit: 4096, strongC: SPORT_STRONG_C, weakC: SPORT_WEAK_C, bioKey: 'bsp', strictBadge: true },
{ id: 'movie', name: '影视/娱乐', bit: 8192, strongC: MOVIE_STRONG_C, weakC: MOVIE_WEAK_C, bioKey: 'bmv', pack: true },
{ id: 'food', name: '美食/料理', bit: 16384, strongC: FOOD_STRONG_C, weakC: FOOD_WEAK_C, bioKey: 'bfd', pack: true },
{ id: 'travel', name: '旅行/出行', bit: 32768, strongC: TRAVEL_STRONG_C, weakC: TRAVEL_WEAK_C, bioKey: 'btv', pack: true },
];
function catBits(lower, text, techDomain, acgDomain, vrcDomain, djDomain) {
let bits = 0;
const dom = { tech: techDomain, acg: acgDomain, vrc: vrcDomain, dj: djDomain };
for (const c of CATEGORIES) {
let hit = Boolean(dom[c.id]) || wordIn(c.strongC, lower) || countDistinctWords(c.weakC, lower) >= 2;
if (c.coreC) hit = Boolean(dom[c.id]) || wordIn(c.strongC, lower) || (countDistinctWords(c.weakC, lower) >= 2 && wordIn(c.coreC, lower));
if (c.id === 'tech' && /`[^`\n]{2,60}`/.test(text)) hit = true; // 反引号要成对 (代码片段), 单个是日文颜文字的一部分
if (hit) bits |= c.bit;
}
return bits;
}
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
// VRChat 位 128 / DJ 位 256: 域名强信号在 urls 循环里单独记
let vrcDomain = false, djDomain = false;
for (const u of urls) {
const host = (u?.expanded_url || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
if (host === 'vrc.group' || host === 'vrchat.com' || host.endsWith('.vrchat.com')) vrcDomain = true;
if (host === 'mixcloud.com' || host === 'soundcloud.com' || host.endsWith('.mixcloud.com') || host.endsWith('.soundcloud.com')) djDomain = true;
}
bits |= catBits(lower, text, techDomain, acgDomain, vrcDomain, djDomain);
// hashtags 是作者亲手贴的标签, 同规则再算一遍 (无域名加成)
const tagLower = Array.isArray(legacy.entities?.hashtags)? legacy.entities.hashtags.map((h) => h?.text || '').join(' ').toLowerCase(): '';
if (tagLower) bits |= catBits(tagLower, tagLower, false, false, false, false);
const len = text.replace(/https?:\/\/\S+/g, '').replace(/@\w+/g, '').trim().length;
// 子角色命中掩码: 强命中 sm / 弱凑对 wm; 只有消费动词没有创作动词时, 创作者角色的弱命中作废
let sm = 0, wm = 0;
const consumeOnly = wordIn(CONSUME_C, lower) && !wordIn(PRODUCE_C, lower);
VRC_ROLES.forEach((role, i) => {
if (wordIn(role.strongC, lower)) sm |= (1 << i);
else if (countDistinctWords(role.weakC, lower) >= 2 && !(consumeOnly && CREATOR_ROLE_IDS.has(role.id))) wm |= (1 << i);
});
// 发布型组合: 创作文案里带販売先/素材名, 本身就是作者出货信号
if (!consumeOnly && wordIn(PRODUCE_C, lower)) {
if (lower.includes('booth')) sm |= (1 << 3);
if (lower.includes('アセット')) sm |= (1 << 2);
if (lower.includes('アバター') || lower.includes('衣装')) sm |= (1 << 0);
}
return { bits, len, sm, wm};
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
// bio 信号: 只存「命中技术/ACG/VRChat/DJ」标记, 不存简介原文。bio 只当助推器, 不单独定标签。
let bioTech, bioAcg, bioVrc, bioDj, bioRoles, bioNotice, bioPet, bioPhoto, bioFin, bioSport, bioMovie, bioFood, bioTravel;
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
bioVrc = wordIn(VRC_STRONG_C, dl) || (countDistinctWords(VRC_WEAK_C, dl) >= 2 && wordIn(VRC_CORE_C, dl)) || dl.includes('vrc.group');
bioDj = wordIn(DJ_STRONG_C, dl) || countDistinctWords(DJ_WEAK_C, dl) >= 2;
// 子角色 bio 等级: 强命中=2, 弱凑对=1; bio 里的 *.booth.pm 商店链接直接给 Booth 强命中
bioRoles = {};
for (const role of VRC_ROLES) {
if (wordIn(role.strongC, dl)) bioRoles[role.id] = 2;
else if (countDistinctWords(role.weakC, dl) >= 2) bioRoles[role.id] = 1;
}
let boothHost = false;
const allLinkUrls = [...dUrls, ...((node.legacy?.entities?.url?.urls) || [])];
for (const u of allLinkUrls) {
const host = (u?.expanded_url || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
if (host.endsWith('.booth.pm')) boothHost = true;
}
if (boothHost) bioRoles.booth = 2;
bioNotice = /告知用|告知アカウント|お知らせ用|告知垢/.test(desc);
bioPet = wordIn(PET_STRONG_C, dl) || countDistinctWords(PET_WEAK_C, dl) >= 2;
bioPhoto = wordIn(PHOTO_STRONG_C, dl) || countDistinctWords(PHOTO_WEAK_C, dl) >= 2;
bioFin = wordIn(FIN_STRONG_C, dl) || countDistinctWords(FIN_WEAK_C, dl) >= 2;
bioSport = wordIn(SPORT_STRONG_C, dl) || countDistinctWords(SPORT_WEAK_C, dl) >= 2;
bioMovie = wordIn(MOVIE_STRONG_C, dl) || countDistinctWords(MOVIE_WEAK_C, dl) >= 2;
bioFood = wordIn(FOOD_STRONG_C, dl) || countDistinctWords(FOOD_WEAK_C, dl) >= 2;
bioTravel = wordIn(TRAVEL_STRONG_C, dl) || countDistinctWords(TRAVEL_WEAK_C, dl) >= 2;
const isAggregator = /まとめ|汇总|情报|资讯|カレンダー|日历/.test(dl);
const hostSelf = /主催して|主催し|主催者です|主办人|我是主催/.test(dl);
if (isAggregator && !hostSelf && bioRoles.host === 2) bioRoles.host = 1;
if (isAggregator && !bioRoles.explorer) bioRoles.explorer = 1;
}
if (hasCounts || followedBy!== null || followingThem!== null ||!Number.isNaN(createdMs) || statuses!== undefined || bioTech!== undefined) {
upsertUserMeta(userScreenName, {
followers: hasCounts? followers: undefined,
following: hasCounts? following: undefined,
followedBy, followingThem,
createdAtMs: createdMs,
statuses,
bioTech, bioAcg, bioVrc, bioDj, bioRoles, bioNotice, bioPet, bioPhoto, bioFin, bioSport, bioMovie, bioFood, bioTravel,
});
}
cacheProfile(userScreenName, node.core?.name ?? node.legacy?.name, typeof desc === 'string'? desc: undefined);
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
const kind = isRT? 'r': isQuote? 'q': isReply? 'p': 's';
const ntText = tweetNode.note_tweet?.note_tweet_results?.result?.text; // 长推文全文在 note_tweet 里, legacy.full_text 是截断版
const fullLegacy = typeof ntText === 'string' && ntText.length > legacy.full_text.length? { ...legacy, full_text: ntText }: legacy;
recordTweetSample(authorName, tweetId, kind, tweetFeatures(fullLegacy));
if (kind !== 'r') cacheTweetText(authorName, fullLegacy.full_text);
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
const origOpen = PW.XMLHttpRequest.prototype.open;
const origSend = PW.XMLHttpRequest.prototype.send;
PW.XMLHttpRequest.prototype.open = function (method, url,...rest) {
try { xhrUrls.set(this, typeof url === 'string'? url: (url? String(url): ''));} catch (_) {}
return origOpen.call(this, method, url,...rest);
};
PW.XMLHttpRequest.prototype.send = function (...args) {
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

const origFetch = PW.fetch;
if (typeof origFetch === 'function') {
PW.fetch = async function (...args) {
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

function cachedCompute(kind, rec, fn) {
const rev = rec.rev || 0;
const slot = kind === 's'? '_memoS': '_memoC';
if (rec[slot] && rec[slot].rev === rev) return rec[slot].val;
const val = fn(rec);
rec[slot] = { rev, val };
return val;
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
let m = 0, lot = 0, ext = 0, lure = 0, msg = 0, tech = 0, acg = 0, med = 0, lenSum = 0, vrc = 0, dj = 0, pet = 0, pho = 0, fin = 0, spo = 0, mv = 0, fd = 0, tv = 0;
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
if (it.bits & 128) vrc++;
if (it.bits & 256) dj++;
if (it.bits & 512) pet++;
if (it.bits & 1024) pho++;
if (it.bits & 2048) fin++;
if (it.bits & 4096) spo++;
if (it.bits & 8192) mv++;
if (it.bits & 16384) fd++;
if (it.bits & 32768) tv++;
lenSum += it.len || 0;
}
}
const colors = { '抽奖/福利': '#dc2626', '外链/引流': '#ea580c', '技术/开发': '#0369a1', 'ACG/游戏': '#db2777', 'VRChat/DJ': '#6d28d9', 'VRChat': '#7c3aed', 'DJ/音乐': '#c026d3'};
let badge = null, tendency = null, badge2 = null, roles = [];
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
const vrcT = tier(vrc, rec.bv), djT = tier(dj, rec.bd);
// 第二层子角色打分: bio 强=4 / 弱=1.5, 帖子强命中=2 / 弱凑对=0.5 (帖子贡献封顶 6); >=4 贴标签 (bio 强命中单独即可), >=3 给倾向
const gateOpen = Boolean(vrcT || djT || rec.bv || rec.bd || rec.o.some((it) => (it.k === 's' || it.k === 'q') && (it.bits & 384))); // v3.6: 角色门必须有真实 VRC/DJ 内容信号, 只靠角色词 (写真垢/插件作者等通用词) 不开门
if (gateOpen) {
roles = VRC_ROLES.map((role, i) => {
let sc = rec.rb?.[role.id] === 2? 4: rec.rb?.[role.id] === 1? 1.5: 0;
let tweetScore = 0;
for (const it of rec.o) {
if (it.k !== 's' && it.k !== 'q') continue;
if (it.sm & (1 << i)) tweetScore += 2;
else if (it.wm & (1 << i)) tweetScore += 0.5;
}
if (rec.bn && tweetScore >= 2) sc += 1; // 告知号: 品牌公告号有一条出货帖就基本坐实作者身份
return { id: role.id, name: role.name, score: sc + Math.min(6, tweetScore) };
}).filter((r) => r.score >= 2.5).sort((a, b) => b.score - a.score);
}
let specName = null, specTier = null;
const roleBadges = roles.filter((r) => r.score >= 4);
if (roleBadges.length) {
specName = 'VRChat·' + roleBadges[0].name; specTier = 'badge';
if (roleBadges[1] && roleBadges[1].id !== 'booth') badge2 = roleBadges[1].name; // Booth 当副职只进悬停, 不占 chip
} else if (roles.length) {
specName = 'VRChat·' + roles[0].name; specTier = 'tendency';
} else if (vrcT && djT) { specName = 'VRChat/DJ'; specTier = (vrcT === 'badge' || djT === 'badge')? 'badge': 'tendency'; }
else if (vrcT) { specName = 'VRChat'; specTier = vrcT; }
else if (djT) { specName = 'DJ/音乐'; specTier = djT; }
let spoTier = tier(spo, rec.bsp);
if (spoTier === 'badge' && !(spo >= 4 && m > 0 && spo / m >= 0.30)) spoTier = 'tendency'; // 体育防新闻转发误爆: badge 门槛更高
const cands = [
[specName, specTier],
['技术/开发', tier(tech, rec.bt)],
['ACG/游戏', tier(acg, rec.ba)],
['宠物/萌宠', tier(pet, rec.bpe)],
['摄影/影像', tier(pho, rec.bph)],
['财经/投资', tier(fin, rec.bfi)],
['体育/运动', spoTier],
].filter((c) => c[0]);
const prefsC = xacPrefs(); // 兴趣包默认关, 启用后才进候选 (样本一直在收, 开启立即生效)
if (prefsC.packs.movie) cands.push(['影视/娱乐', tier(mv, rec.bmv)]);
if (prefsC.packs.food) cands.push(['美食/料理', tier(fd, rec.bfd)]);
if (prefsC.packs.travel) cands.push(['旅行/出行', tier(tv, rec.btv)]);
// 泛类目之间按命中率竞争 (不再是固定优先级先到先得); 特化类 (VRChat/DJ) 保持优先
const genStats = { '技术/开发': tech, 'ACG/游戏': acg, '宠物/萌宠': pet, '摄影/影像': pho, '财经/投资': fin, '体育/运动': spo, '影视/娱乐': mv, '美食/料理': fd, '旅行/出行': tv };
const pickBest = (want) => {
let best = null;
for (const [name, t] of cands) {
if (!name || name === specName || t !== want) continue;
const h = genStats[name] || 0;
const rate = m > 0? h / m: 0;
if (!best || rate > best.rate || (rate === best.rate && h > best.h)) best = { name, rate, h };
}
return best;
};
if (specTier === 'badge' && specName) badge = specName;
else { const b = pickBest('badge'); if (b) badge = b.name; }
if (!badge) {
if (specTier === 'tendency' && specName) tendency = specName;
else { const t2 = pickBest('tendency'); if (t2) tendency = t2.name; }
}
if (!badge || badge !== specName) badge2 = null;
}
if (!badge &&!tendency && m >= 25 && n > 0 && rec.s.length / n >= 0.6 && ext / m <= 0.1) tendency = '日常/随记';
return { badge, badge2, tendency, roles, color: badge? (colors[badge] || '#6d28d9'): '#64748b', m, n, mediaRate: m > 0? med / m: 0, avgLen: m > 0? lenSum / m: 0};
}

function ageInfo(rec) {
if (typeof rec.ca!== 'number') return null;
const ageDays = Math.max(0, Math.floor((Date.now() - rec.ca) / 86400000));
return { ageDays, ageYears: ageDays / 365.25};
}

function buildTooltip(handle, rec, style, content) {
const lines = ['@' + handle];
if (typeof rec.fb === 'boolean') {
let t = rec.fb? '对方已回关你（头像亮环）': '对方没有回关你';
if (rec.fb && rec.fg) t += ' · 互关';
else if (!rec.fb && rec.fg) t += ' · 你单向关注';
lines.push(t);
}
if (typeof rec.f === 'number' && typeof rec.fr === 'number') {
lines.push(`FF 比: ${formatFF(rec.f, rec.fr)}（粉丝 ${rec.f.toLocaleString()} / 关注 ${rec.fr.toLocaleString()}）`);
}
const n = style? style.allTotal: 0;
if (style &&!style.insufficient) {
const pct = (x) => Math.round(x * 100) + '%';
lines.push(`发推形式: ${style.typeName}${style.tentative? '（暂定）': ''}（样本${n}条: 自发${pct(style.sR)} / 回复${pct(style.pR)} / 引用${pct(style.qR)} / 转推${pct(style.rR)}）`);
} else if (n > 0) {
lines.push(`发推形式: 样本不足（${n}/5，多刷一会儿他的帖子）`);
}
if (content && content.badge) lines.push(`内容倾向: ${content.badge}${content.badge2? ' + ' + content.badge2: ''}（样本${content.m}条自发/引用帖估算）`);
else if (content && content.tendency) lines.push(`内容倾向: ${content.tendency}（样本偏少或仅作参考，估算）`);
if (content && content.roles && content.roles.length) {
lines.push('VRC 角色: ' + content.roles.map((r) => `${r.name}(${r.score.toFixed(1)})`).join(' · '));
}
if (content && content.m >= 10 && content.mediaRate >= 0.65 && content.avgLen <= 40) {
lines.push(`发帖形式: 图多字少（带图/视频 ${Math.round(content.mediaRate * 100)}% · 平均 ${Math.round(content.avgLen)} 字）`);
}
const aiRes = aiResults.get(handle.toLowerCase());
if (aiRes) lines.push(`——\n✦ AI 推测: ${aiRes.primary}｜${aiRes.summary}\n（由 AI 基于近期公开内容推测, ${aiRes.model}）`);
const ai = ageInfo(rec);
if (ai && typeof rec.sc === 'number' && ai.ageDays > 0 && n >= 10) {
const freq = rec.sc / ai.ageDays;
const rRatio = n > 0? rec.r.length / n: 0;
if (freq >= 30 && rRatio >= 0.7) lines.push(`注意: 高频转发（日均发帖约 ${freq.toFixed(0)} 条, 转推占 ${Math.round(rRatio * 100)}%）`);
}
if (ai && typeof rec.ca === 'number') {
const d = new Date(rec.ca);
const ymd = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
const ageTxt = ai.ageYears >= 1? `约${Math.floor(ai.ageYears)}年 · ${ai.ageDays.toLocaleString()}天前`: `${ai.ageDays}天前`;
lines.push(`注册时间: ${ymd}（${ageTxt}）`);
}
return lines.join('\n');
}

// ---------- 2.5 AI 一句话画像（可选功能, 默认关, 手动点击才发送） ----------
// 规矩: 样本原文只存内存 (最近 60 人 × 每人 12 条, 刷新即没), 永不落盘;
// 落盘的只有 AI 返回的分类结论。密钥只存 Tampermonkey 隔离存储 (GM_setValue),
// 不进页面世界、不进 localStorage。发送范围: 仅目标账号的显示名/简介/公开帖子摘录,
// 只发往用户自己配置的服务商, 不经过任何中间服务器。
const textCache = new Map();
function touchCache(key) {
let c = textCache.get(key);
if (c) textCache.delete(key);
else c = { name: '', bio: '', texts: [] };
textCache.set(key, c);
while (textCache.size > 60) textCache.delete(textCache.keys().next().value);
return c;
}
function cacheProfile(screenName, name, bio) {
if (!screenName) return;
const c = touchCache(screenName.toLowerCase());
if (name) c.name = String(name).slice(0, 60);
if (typeof bio === 'string' && bio) c.bio = bio.slice(0, 300);
}
function cacheTweetText(screenName, text) {
if (!screenName || !text) return;
const c = touchCache(screenName.toLowerCase());
const t = String(text).replace(/\s+/g, ' ').trim().slice(0, 140);
if (t && !c.texts.includes(t)) {
c.texts.push(t);
if (c.texts.length > 12) c.texts.shift();
}
}

const aiResults = new Map();
try {
const savedAi = GM_getValue('xac_ai_results', '');
if (savedAi) { const obj = JSON.parse(savedAi); for (const k in obj) aiResults.set(k, obj[k]); }
} catch (_) {}
function escapeHtml(t) { return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function aiFallbackLabel(key) {
const res = aiResults.get(key);
if (!res) return null;
if (res.confidence === 'low') return null; // 低置信只留在面板里, 不借作时间线标签 (防弱模型硬凑)
const sec = res.secondary && res.secondary.length? (res.secondary.find((x) => x && /[一-鿿぀-ヿ]/.test(x) && !/[_＿]/.test(x)) || ''): '';
const label = sec || res.primary || '';
if (!label || label === '其他/信息不足') return null;
return label;
}
function saveAiResult(key, res) {
aiResults.set(key, res);
if (aiResults.size > 300) { // 结果池上限, 淘汰最旧的
const sorted = Array.from(aiResults.entries()).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
for (let i = 0; i < sorted.length - 300; i++) aiResults.delete(sorted[i][0]);
}
try {
const obj = {};
for (const [k, v] of aiResults) obj[k] = v;
GM_setValue('xac_ai_results', JSON.stringify(obj));
} catch (_) {}
}

const AI_PROVIDERS = {
deepseek: { label: 'DeepSeek', defModel: 'deepseek-chat' },
gemini: { label: 'Gemini', defModel: 'gemini-3.5-flash-lite' }, // 2.5-flash 已对新用户关闭 (API 原文提示改用 3.5-flash-lite)
openai: { label: 'OpenAI', defModel: 'gpt-4o-mini' },
groq: { label: 'Groq（免费）', defModel: 'llama-3.3-70b-versatile' },
openrouter: { label: 'OpenRouter（有免费模型）', defModel: 'meta-llama/llama-3.3-70b-instruct:free' },
siliconflow: { label: '硅基流动（国内）', defModel: 'deepseek-ai/DeepSeek-V3' },
zhipu: { label: '智谱GLM（国内·免费模型）', defModel: 'glm-4-flash' },
};
let _prefsCache = null;
function xacPrefs() {
if (_prefsCache) return _prefsCache;
let p = { dim: true, packs: {}, autoAi: false };
try { const raw = JSON.parse(GM_getValue('xac_prefs', 'null')); if (raw && typeof raw === 'object') p = { dim: raw.dim !== false, packs: raw.packs || {}, autoAi: raw.autoAi === true }; } catch (_) {}
_prefsCache = p;
return p;
}
function savePrefs(p) { _prefsCache = p; try { GM_setValue('xac_prefs', JSON.stringify(p)); } catch (_) {} }
function aiLoadAll() {
// 配置 v2: 每个服务商各存自己的 Key 和模型, 切换服务商不串。旧版单槽配置自动迁移
let raw = null;
try { raw = JSON.parse(GM_getValue('xac_ai_cfg', 'null')); } catch (_) {}
if (!raw || typeof raw !== 'object') return { provider: 'deepseek', per: {} };
if (raw.v === 2 && raw.per) return { provider: raw.provider in AI_PROVIDERS? raw.provider: 'deepseek', per: raw.per };
if (raw.provider && raw.provider in AI_PROVIDERS && raw.apiKey) { const per = {}; per[raw.provider] = { apiKey: raw.apiKey, model: raw.model || '' }; return { provider: raw.provider, per }; }
return { provider: 'deepseek', per: {} };
}
function aiConfig() {
const all = aiLoadAll();
const entry = all.per[all.provider];
if (!entry || !entry.apiKey) return null;
return { provider: all.provider, apiKey: entry.apiKey, model: entry.model || AI_PROVIDERS[all.provider].defModel };
}
function openAiSettings() {
if (document.getElementById('xac-ai-modal')) return;
const allCfg = aiLoadAll(); const draftPer = JSON.parse(JSON.stringify(allCfg.per || {}));
const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
const cardBg = dark? '#1e293b': '#ffffff';
const fg = dark? '#e2e8f0': '#0f172a';
const sub = dark? '#94a3b8': '#64748b';
const inputBg = dark? '#0f172a': '#f8fafc';
const border = dark? '#334155': '#cbd5e1';
const overlay = document.createElement('div');
overlay.id = 'xac-ai-modal';
overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:999999;display:flex;align-items:flex-start;justify-content:center;';
const card = document.createElement('div');
card.style.cssText = `margin-top:8vh;width:420px;max-width:92vw;max-height:84vh;overflow:auto;background:${cardBg};color:${fg};border-radius:14px;padding:18px 20px;font-size:13px;line-height:1.55;box-shadow:0 12px 40px rgba(0,0,0,.45);`;
const label = 'display:block;margin:10px 0 4px;font-weight:600;';
const input = `width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;border:1px solid ${border};background:${inputBg};color:${fg};font-size:13px;`;
card.innerHTML = '<div style="font-size:15px;font-weight:700;">✦ AI 印象摘要 · 设置</div>'
+ `<div style="margin-top:8px;color:${sub};font-size:12px;">发送内容只有目标账号的显示名、简介和公开帖子摘录, 不含你的 cookie / 令牌 / 私信。只直发你选的服务商, 不经任何中间服务器。费用走你的 API 账户; 密钥只存 Tampermonkey 隔离存储, 不暴露给 X 页面。</div>`
+ `<label style="${label}">服务商</label><select id="xac-set-provider" style="${input}">`
+ Object.entries(AI_PROVIDERS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('') + '</select>'
+ `<label style="${label}">API Key</label><input id="xac-set-key" type="password" autocomplete="off" placeholder="粘贴你的 API Key" style="${input}">`
+ `<div id="xac-set-keyhelp" style="margin-top:4px;color:${sub};font-size:12px;"></div>`
+ `<label style="${label}">模型</label><select id="xac-set-model" style="${input}"></select><input id="xac-set-model-custom" placeholder="输入自定义模型名" style="${input};margin-top:6px;display:none;">`
 + `<div id="xac-set-hint" style="margin-top:4px;color:${sub};font-size:12px;"></div>`
+ `<div style="margin-top:14px;border-top:1px solid ${border};padding-top:10px;"><div style="font-weight:600;">本地偏好</div>`
 + `<label style="display:flex;gap:6px;align-items:center;margin-top:6px;cursor:pointer;"><input type="checkbox" id="xac-pref-dim"> 调暗低质账号（低 FF / 转推为主）</label>`
+ `<label style="display:flex;gap:6px;align-items:flex-start;margin-top:6px;cursor:pointer;"><input type="checkbox" id="xac-pref-autoai" style="margin-top:2px;"><span>配了 API 后，打开主页自动生成 AI 摘要<span style="display:block;color:${sub};font-size:12px;">每个新账号首次打开时调用一次你配置的服务商（免费额度一般够用；付费服务商会产生少量费用）</span></span></label>`
+ `<div style="margin-top:8px;color:${sub};font-size:12px;">兴趣包（默认关；样本一直在收，开启立即生效，改动即存）</div>`
+ `<div style="display:flex;gap:14px;margin-top:4px;flex-wrap:wrap;"><label style="display:flex;gap:6px;align-items:center;cursor:pointer;"><input type="checkbox" id="xac-pack-movie"> 影视/娱乐</label><label style="display:flex;gap:6px;align-items:center;cursor:pointer;"><input type="checkbox" id="xac-pack-food"> 美食/料理</label><label style="display:flex;gap:6px;align-items:center;cursor:pointer;"><input type="checkbox" id="xac-pack-travel"> 旅行/出行</label></div>`
+ `<div style="margin-top:12px;display:flex;gap:8px;"><button id="xac-export" style="padding:6px 12px;border-radius:999px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;">导出数据</button><button id="xac-import" style="padding:6px 12px;border-radius:999px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;">导入数据</button><input type="file" id="xac-import-file" accept="application/json" style="display:none;"></div>`
+ `<div style="color:${sub};font-size:12px;margin-top:4px;">导出含本地样本库与 AI 摘要（不含 API Key），可换设备导入。</div></div>`
+ '<div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end;">'
 + '<button id="xac-set-clear" style="padding:6px 12px;border-radius:999px;border:1px solid ' + border + ';background:transparent;color:' + sub + ';cursor:pointer;">清除配置</button>'
+ '<button id="xac-set-test" style="padding:6px 12px;border-radius:999px;border:1px solid ' + border + ';background:transparent;color:' + fg + ';cursor:pointer;">测试连接</button>'
+ '<button id="xac-set-cancel" style="padding:6px 14px;border-radius:999px;border:1px solid ' + border + ';background:transparent;color:' + fg + ';cursor:pointer;">取消</button>'
+ '<button id="xac-set-save" style="padding:6px 16px;border-radius:999px;border:none;background:#2563eb;color:#fff;cursor:pointer;font-weight:600;">保存</button></div>';
overlay.appendChild(card);
document.body.appendChild(overlay);
const sel = card.querySelector('#xac-set-provider');
const keyIn = card.querySelector('#xac-set-key');
const modelSel = card.querySelector('#xac-set-model');
const modelCustom = card.querySelector('#xac-set-model-custom');
const hint = card.querySelector('#xac-set-hint');
const keyHelp = card.querySelector('#xac-set-keyhelp');
const KEY_HELP = {
deepseek: { url: 'https://platform.deepseek.com/api_keys', text: 'DeepSeek 开放平台 → API keys → 新建。需充值少量余额 (几块钱能用很久)。' },
gemini: { url: 'https://aistudio.google.com/apikey', text: 'Google AI Studio → Get API key, 用 Google 账号登录即可, 有免费额度, 新手最推荐。' },
openai: { url: 'https://platform.openai.com/api-keys', text: 'OpenAI Platform → API keys → 新建。需绑卡或充值后才能调用。' },
groq: { url: 'https://console.groq.com/keys', text: 'Groq 控制台 → API Keys → 新建。真免费、不用绑卡, 速度还快, 首推。' },
openrouter: { url: 'https://openrouter.ai/keys', text: 'OpenRouter → Keys → 新建。一个 Key 通用很多模型, 选带 :free 后缀的模型免费用。' },
siliconflow: { url: 'https://cloud.siliconflow.cn/account/ak', text: '硅基流动 → 账户 → API 密钥 → 新建。国内直连不用梯子, 新用户送额度, 也有免费模型。' },
zhipu: { url: 'https://open.bigmodel.cn/usercenter/apikeys', text: '智谱开放平台 → API 密钥 → 新建。glm-4-flash 本身就是免费模型, 国内直连。' },
};
const MODEL_SUGGESTIONS = { deepseek: ['deepseek-chat', 'deepseek-reasoner'], gemini: ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-pro'], openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'], groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen-qwq-32b'], openrouter: ['meta-llama/llama-3.3-70b-instruct:free', 'deepseek/deepseek-r1:free', 'deepseek/deepseek-chat-v3-0324:free'], siliconflow: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct', 'THUDM/GLM-4-32B-0414'], zhipu: ['glm-4-flash', 'glm-4-flashx', 'glm-4-plus'] };
function syncProvider(keepModel) {
const pv = AI_PROVIDERS[sel.value];
const presets = MODEL_SUGGESTIONS[sel.value];
modelSel.innerHTML = presets.map((m) => `<option value="${m}">${m}</option>`).join('') + '<option value="__custom">自定义…</option>';
const entryModel = (draftPer[sel.value] || {}).model || '';
if (!keepModel) { modelSel.value = pv.defModel; modelCustom.style.display = 'none'; modelCustom.value = ''; }
else if (entryModel && !presets.includes(entryModel)) { modelSel.value = '__custom'; modelCustom.style.display = ''; modelCustom.value = entryModel; }
else if (entryModel) { modelSel.value = entryModel; modelCustom.style.display = 'none'; modelCustom.value = ''; }
else { modelSel.value = pv.defModel; modelCustom.style.display = 'none'; modelCustom.value = ''; }
hint.style.color = '';
hint.textContent = '默认模型: ' + pv.defModel + ' (可改成你账号可用的其他模型)';
const kh = KEY_HELP[sel.value];
keyHelp.innerHTML = '去哪拿 Key: <a href="' + kh.url + '" target="_blank" rel="noopener" style="color:#2563eb;">' + kh.url.replace('https://', '') + '</a><br>' + kh.text;
}
sel.value = allCfg.provider in AI_PROVIDERS? allCfg.provider: 'deepseek';
keyIn.value = (draftPer[sel.value] || {}).apiKey || '';
syncProvider(true);
let prevProv = sel.value;
function chosenModelNow() { return modelSel.value === '__custom'? (modelCustom.value.trim() || AI_PROVIDERS[prevProv].defModel): modelSel.value; }
function stash() { const k = keyIn.value.trim(); if (!k) { delete draftPer[prevProv]; return; } draftPer[prevProv] = { apiKey: k, model: chosenModelNow() }; }
sel.onchange = () => { stash(); prevProv = sel.value; keyIn.value = (draftPer[sel.value] || {}).apiKey || ''; syncProvider(true); };
modelSel.onchange = () => { modelCustom.style.display = modelSel.value === '__custom'? '': 'none'; };
function close() { overlay.remove(); }
overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
card.querySelector('#xac-set-cancel').onclick = close;
card.querySelector('#xac-set-clear').onclick = () => { try { GM_setValue('xac_ai_cfg', 'null'); } catch (_) {} close(); scheduleRender(); };
const prefDimEl = card.querySelector('#xac-pref-dim');
prefDimEl.checked = xacPrefs().dim !== false;
const prefAutoAiEl = card.querySelector('#xac-pref-autoai');
prefAutoAiEl.checked = xacPrefs().autoAi === true;
const packEls = { movie: card.querySelector('#xac-pack-movie'), food: card.querySelector('#xac-pack-food'), travel: card.querySelector('#xac-pack-travel') };
for (const [pid, el] of Object.entries(packEls)) el.checked = Boolean(xacPrefs().packs[pid]);
const pushPrefs = () => { savePrefs({ dim: prefDimEl.checked, autoAi: prefAutoAiEl.checked, packs: { movie: packEls.movie.checked, food: packEls.food.checked, travel: packEls.travel.checked } }); scheduleRender(); };
prefDimEl.onchange = pushPrefs;
prefAutoAiEl.onchange = pushPrefs;
for (const el of Object.values(packEls)) el.onchange = pushPrefs;
card.querySelector('#xac-export').onclick = () => {
try {
const payload = { app: 'xac-backup', v: 1, exportedAt: new Date().toISOString(), store: JSON.parse(readStoreRaw() || '[]'), aiResults: JSON.parse(GM_getValue('xac_ai_results', '{}')) };
const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
const a = document.createElement('a');
a.href = URL.createObjectURL(blob);
a.download = 'xac-backup.json';
a.click();
setTimeout(() => URL.revokeObjectURL(a.href), 4000);
hint.textContent = '✓ 已导出 (不含 API Key)';
hint.style.color = '#16a34a';
} catch (e) { hint.textContent = '导出失败: ' + e.message; hint.style.color = '#dc2626'; }
};
const fileIn = card.querySelector('#xac-import-file');
card.querySelector('#xac-import').onclick = () => fileIn.click();
fileIn.onchange = () => {
const f = fileIn.files && fileIn.files[0];
if (!f) return;
const rd = new FileReader();
rd.onload = () => {
try {
const obj = JSON.parse(String(rd.result || ''));
if (!obj || !Array.isArray(obj.store)) throw new Error('文件格式不对');
writeStoreRaw(JSON.stringify(obj.store));
if (obj.aiResults && typeof obj.aiResults === 'object') { try { GM_setValue('xac_ai_results', JSON.stringify(obj.aiResults)); } catch (_) {} aiResults.clear(); for (const [k, v] of Object.entries(obj.aiResults)) aiResults.set(k, v); }
loadStoreFromRaw(readStoreRaw());
for (const k of userStore.keys()) markDirty(k);
hint.textContent = '✓ 导入成功 (' + obj.store.length + ' 个账号)';
hint.style.color = '#16a34a';
scheduleRender();
} catch (e) { hint.textContent = '导入失败: ' + e.message; hint.style.color = '#dc2626'; }
};
rd.readAsText(f);
};
card.querySelector('#xac-set-test').onclick = async () => {
const key = keyIn.value.trim();
if (!key) { hint.textContent = '⚠ 先填 API Key 才能测试'; hint.style.color = '#dc2626'; return; }
hint.style.color = '';
hint.textContent = '测试中… (用当前服务商/Key/模型发一条小请求)';
try {
const out = await callAi({ provider: sel.value, apiKey: key, model: chosenModelNow() }, { name: '连接测试', bio: '', texts: ['今天天气不错, 出门散步了', '新しいプラグインを公開しました', 'our cat is so cute'] }, 'test');
const parsed = parseAiJson(out);
hint.textContent = parsed? '✓ 连接成功, 模型返回正常' + (parsed.primary? ' (示例判定: ' + parsed.primary + ')': ''): '△ 连通了, 但模型返回内容不合格式, 换个模型试试';
hint.style.color = parsed? '#16a34a': '#d97706';
} catch (e) {
hint.textContent = '✗ 测试失败: ' + e.message + (e.status? ' (HTTP ' + e.status + ')': '');
hint.style.color = '#dc2626';
}
};
card.querySelector('#xac-set-save').onclick = () => {
stash();
const entry = draftPer[sel.value] || {};
if (!entry.apiKey) { hint.textContent = '⚠ 当前服务商还没填 API Key'; hint.style.color = '#dc2626'; return; }
try {
const per = {};
for (const [k, v] of Object.entries(draftPer)) if (v && (v.apiKey || v.model)) per[k] = v;
GM_setValue('xac_ai_cfg', JSON.stringify({ v: 2, provider: sel.value, per }));
} catch (e) { hint.textContent = '保存失败: ' + e.message; return; }
close();
scheduleRender();
};
}
const AI_CATEGORIES = ['VRChat/虚拟社交', 'DJ/音乐活动', '视觉/设计创作', '技术/开发', 'ACG/二次元', '生活/日常', '资讯/商业', '其他/信息不足'];
function buildAiMessages(cache, handle) {
let system = '你是一个 X (推特) 账号画像分析师。根据账号的显示名、简介和最近帖子, 判断这个账号主要在做什么。'
+ '只输出 JSON, 不要任何其他文字: {"primary":"主类别","secondary":["副类别",...],"summary":"一句话画像","confidence":"high|medium|low","reason":"一句判定依据"}\n'
+ '主类别必须从这些里选一个: ' + AI_CATEGORIES.join(' / ') + '。副类别 0-2 个, 可同表选择也可自由短词。\n'
+ 'summary 是 8-18 个汉字的一句话画像, 用・分隔复合身份 (例: "VRDJ・活动主办・平面设计"、"VRC世界制作・着色器开发"), 要具体, 不要空话。';
system += '\nsecondary 只填简短的普通名词短语 (如 摄影、游戏、开源分享), 不要生造词、不要用下划线拼接、不要填作品名/角色名/人名。';
system += '\n若主类别是 VRChat/虚拟社交 或 DJ/音乐活动, summary 里要带具体子角色, 从这些标准词里选: 模型作者、世界作者、机关/插件、Booth创作者、资讯/介绍、活动主催、DJ/VJ、摄影、一般住民。不要自创近义词。';
system += '\n【重要】创作者类角色 (模型作者/世界作者/机关/插件/Booth创作者) 必须有本人制作/发布/销售的明确证据才能判。只是使用、购买、入手了某个模型/世界, 穿着它拍照、游玩、参加活动、转发介绍的, 是消费者/住民, 不是作者。VRChat 账号证据不足时默认判「一般住民」, 不要往作者类角色上靠。summary 里也不得出现证据不支持的「创作/制作」表述。';
const user = '账号: @' + handle + '\n显示名: ' + (cache.name || '(未知)') + '\n简介: ' + (cache.bio || '(无)')
+ (cache.hint? '\n本地规则参考 (仅供参考, 你可推翻): ' + cache.hint: '')
+ '\n最近帖子样本:\n' + cache.texts.slice(-10).map((t, i) => (i + 1) + '. ' + t).join('\n');
return { system, user };
}
function parseAiJson(text) {
if (!text) return null;
const cleaned = String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```json|```/g, '').trim(); // 推理模型先剥思考段, 防里面的 { } 干扰截取
try {
const obj = JSON.parse(cleaned.slice(cleaned.indexOf('{'), cleaned.lastIndexOf('}') + 1));
if (!obj || typeof obj.summary !== 'string' || !obj.summary) return null;
return {
primary: AI_CATEGORIES.includes(obj.primary)? obj.primary: '其他/信息不足',
secondary: Array.isArray(obj.secondary)? obj.secondary.filter((x) => typeof x === 'string').map((x) => x.slice(0, 16)).filter((x) => x && !/[_＿]/.test(x) && !/(.)\1{2,}/.test(x)).slice(0, 2): [],
summary: obj.summary.slice(0, 26),
confidence: ['high', 'medium', 'low'].includes(obj.confidence)? obj.confidence: 'low',
reason: typeof obj.reason === 'string'? obj.reason.slice(0, 80): '',
};
} catch (_) { return null; }
}
function gmPost(url, headers, dataObj) {
return new Promise((resolve, reject) => {
GM_xmlhttpRequest({
method: 'POST', url, headers, data: JSON.stringify(dataObj), timeout: 60000,
onload: (r) => {
try { resolve({ status: r.status, data: JSON.parse(r.responseText) }); }
catch (e) { const err = new Error('服务商返回了非 JSON 内容 (HTTP ' + r.status + ')'); err.status = r.status; reject(err); }
},
onabort: () => reject(new Error('请求被中断 (可能是权限弹窗被拒绝)')),
onerror: () => reject(new Error('网络请求失败')),
ontimeout: () => reject(new Error('请求超时')),
});
});
}
async function callAi(cfg, cache, handle) {
const { system, user } = buildAiMessages(cache, handle);
let rawText = '';
if (cfg.provider === 'gemini') {
const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cfg.model) + ':generateContent?key=' + encodeURIComponent(cfg.apiKey);
const { status, data: resp } = await gmPost(url, { 'Content-Type': 'application/json' }, {
contents: [{ parts: [{ text: system + '\n\n' + user }] }],
generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
});
if (status >= 400 || resp?.error) { const e = new Error(resp?.error?.message || ('HTTP ' + status)); e.status = status; throw e; }
rawText = resp?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
} else {
const URLS = { openai: 'https://api.openai.com/v1/chat/completions', deepseek: 'https://api.deepseek.com/chat/completions', groq: 'https://api.groq.com/openai/v1/chat/completions', openrouter: 'https://openrouter.ai/api/v1/chat/completions', siliconflow: 'https://api.siliconflow.cn/v1/chat/completions', zhipu: 'https://open.bigmodel.cn/api/paas/v4/chat/completions' };
const url = URLS[cfg.provider] || URLS.deepseek;
const { status, data: resp } = await gmPost(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey }, {
model: cfg.model, temperature: 0.2,
messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
});
if (status >= 400 || resp?.error || (resp && resp.code != null && !resp.choices)) { const e = new Error(resp?.error?.message || resp?.message || ('HTTP ' + status)); e.status = status; throw e; } // 兼容智谱/硅基的 {code,message} 错误格式
rawText = resp?.choices?.[0]?.message?.content || '';
}
const parsed = parseAiJson(rawText);
if (!parsed) throw new Error('AI 返回内容解析失败, 原文: ' + String(rawText).slice(0, 120));
return parsed;
}
let aiBusy = false;
const autoAiTried = new Set();
async function runAiAnalysis(handle, opts) {
const silent = Boolean(opts && opts.silent);
if (aiBusy) return;
let cfg = aiConfig();
if (!cfg) { if (!silent) openAiSettings(); return; }
const key = handle.toLowerCase();
const cache = textCache.get(key);
const recForHint = userStore.get(key);
if (cache && recForHint) {
const cc = cachedCompute('c', recForHint, computeContent);
const parts = [];
if (cc.roles && cc.roles.length) parts.push('候选子角色 ' + cc.roles.map((r) => r.name).join('、'));
else if (cc.badge) parts.push('本地分类 ' + cc.badge);
const o = recForHint.o || [];
const sq = o.filter((it) => it.k === 's' || it.k === 'q');
if (sq.length >= 5) {
const catNames = [[128, 'VRChat'], [256, 'DJ'], [32, '技术'], [64, 'ACG'], [512, '宠物'], [1024, '摄影'], [2048, '财经'], [4096, '体育']];
const rates = catNames.map(([bit, nm]) => [nm, sq.filter((it) => it.bits & bit).length / sq.length]).filter(([, r]) => r >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 3);
if (rates.length) parts.push('本地统计类目命中率 ' + rates.map(([nm, r]) => nm + ' ' + Math.round(r * 100) + '%').join(' / '));
}
if (parts.length) cache.hint = parts.join('; ');
}
if (!cache || cache.texts.length < 3) {
if (!silent) alert('这个人内存里的帖子样本只有 ' + (cache? cache.texts.length: 0) + ' 条 (需要至少 3 条)。\n先点「自动攒样本」或在本页多滚动一会儿, 再回来点 AI 画像。\n(样本只存内存, 刷新页面会清空)');
return;
}
aiBusy = true;
scheduleRender();
try {
let res = null, lastErr = null;
for (let attempt = 0; attempt < 3; attempt++) {
try { res = await callAi(cfg, cache, handle); break; }
catch (e) {
lastErr = e;
const busy = e.status === 429 || e.status === 503 || /high demand|overloaded|temporarily|rate limit|并发|频繁/i.test(e.message);
if (!busy || attempt === 2) throw e;
await new Promise((r) => setTimeout(r, attempt === 0? 2500: 6000)); // 服务商繁忙/限流: 自动退避重试
}
}
res.model = AI_PROVIDERS[cfg.provider].label + '/' + cfg.model;
res.ts = Date.now();
res.sampleN = sampleTotal(key);
saveAiResult(key, res);
} catch (e) {
let extra = '';
if (e.status === 404 || /no longer available|not available|not found|NOT_FOUND/i.test(e.message)) extra = '\n\n这个模型对你的账号不可用, 点面板右上角齿轮换个模型再试。';
else if (e.status === 429 || e.status === 503 || /high demand|overloaded|temporarily|并发/i.test(e.message)) extra = '\n\n已经自动重试了 3 次还是忙: 这是服务商那边挤/限流, 免费模型常见。等几分钟再试, 或换个模型/服务商。';
else if (e.status === 401 || e.status === 403 || /authentication|api key|invalid.*key/i.test(e.message)) extra = '\n\n像是 Key 不对或没权限: 点面板右上角齿轮检查 API Key。';
if (!silent) alert('AI 分析失败: ' + e.message + extra);
} finally {
aiBusy = false;
scheduleRender();
}
}

// ---------- 2.9 UI 主题 (v3.0: 按 X 本体三主题取色, 让组件像原生功能) ----------
const XAC_THEMES = {
light: { surface: '#F7F9F9', card: '#FFFFFF', border: '#EFF3F4', text: '#0F1419', sub: '#536471', chipBg: '#EFF3F4', chipTx: '#536471', alertBg: 'rgba(244,33,46,.10)', alertTx: '#B4232A', posBg: 'rgba(0,186,124,.10)', posTx: '#008A5C', aiTx: '#7856FF', aiBg: 'rgba(120,86,255,.10)', btnBg: '#0F1419', btnTx: '#FFFFFF', btn2Border: '#CFD9DE', shadow: '0 0 15px rgba(101,119,134,.2), 0 0 3px 1px rgba(101,119,134,.15)' },
dim: { surface: '#1E2732', card: '#15202B', border: '#38444D', text: '#F7F9F9', sub: '#8B98A5', chipBg: '#273340', chipTx: '#8B98A5', alertBg: 'rgba(244,33,46,.18)', alertTx: '#F4212E', posBg: 'rgba(0,186,124,.18)', posTx: '#00BA7C', aiTx: '#9B82FF', aiBg: 'rgba(120,86,255,.18)', btnBg: '#EFF3F4', btnTx: '#0F1419', btn2Border: '#536471', shadow: '0 0 15px rgba(255,255,255,.2), 0 0 3px 1px rgba(255,255,255,.15)' },
dark: { surface: '#16181C', card: '#000000', border: '#2F3336', text: '#E7E9EA', sub: '#71767B', chipBg: '#202327', chipTx: '#71767B', alertBg: 'rgba(244,33,46,.18)', alertTx: '#F4212E', posBg: 'rgba(0,186,124,.18)', posTx: '#00BA7C', aiTx: '#9B82FF', aiBg: 'rgba(120,86,255,.18)', btnBg: '#EFF3F4', btnTx: '#0F1419', btn2Border: '#536471', shadow: '0 0 15px rgba(255,255,255,.2), 0 0 3px 1px rgba(255,255,255,.15)' },
};
function xacTokens() {
let name = 'light';
try {
const bg = getComputedStyle(document.body).backgroundColor || '';
const m = bg.match(/\d+(?:\.\d+)?/g);
if (m && m.length >= 3) {
const r = Number(m[0]), g = Number(m[1]), b = Number(m[2]);
if (0.299 * r + 0.587 * g + 0.114 * b <= 160) name = b > r + 8? 'dim': 'dark';
}
} catch (_) {}
return XAC_THEMES[name];
}
const SPARKLE_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="flex:none;"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z"/></svg>';
let XAC_T = null;
function tagSpan(text, kind) {
const T = XAC_T || xacTokens();
const pal = kind === 'alert'? [T.alertBg, T.alertTx]: kind === 'pos'? [T.posBg, T.posTx]: kind === 'ai'? [T.aiBg, T.aiTx]: [T.chipBg, T.chipTx];
const s = document.createElement('span');
s.style.cssText = 'display:inline-flex;align-items:center;gap:4px;height:20px;box-sizing:border-box;border:1px solid transparent;padding:0 7px;margin:0 4px 2px 0;border-radius:6px;font-variant-numeric:tabular-nums;'
+ `background:${pal[0]};color:${pal[1]};font-size:12px;line-height:20px;font-weight:600;white-space:nowrap;max-width:170px;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;`;
if (kind === 'ai') s.innerHTML = SPARKLE_SVG + '<span>摘要</span>';
else if (kind === 'aifb') { s.style.borderStyle = 'dashed'; s.style.borderColor = T.aiTx; s.innerHTML = SPARKLE_SVG; s.appendChild(document.createTextNode(text)); }
else s.textContent = text;
return s;
}

// ---------- 3. 悬浮提示 ----------
let tooltipEl = null;
function ensureTooltip() {
if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
if (!document.body) return null;
tooltipEl = document.createElement('div');
tooltipEl.className = 'xac-tooltip';
tooltipEl.style.cssText = 'position:fixed;z-index:9999;display:none;max-width:300px;white-space:pre-line;'
+ 'border-radius:16px;padding:12px;font-size:12px;line-height:1.6;pointer-events:none;';
document.body.appendChild(tooltipEl);
PW.addEventListener('scroll', hideTooltip, { passive: true});
return tooltipEl;
}
function showTooltip(e, text) {
const el = ensureTooltip();
if (!el ||!text) return;
el.textContent = text;
const T = xacTokens();
el.style.background = T.card;
el.style.color = T.text;
el.style.border = '1px solid ' + T.border;
el.style.boxShadow = T.shadow;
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
av.dataset.tooltip = buildTooltip(handle, rec, cachedCompute('s', rec, computeStyle), cachedCompute('c', rec, computeContent));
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
XAC_T = xacTokens(); // 一次渲染只取一次主题色, tagSpan 复用 (原来每个标签都重算一次)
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
const style = cachedCompute('s', rec, computeStyle);
const content = cachedCompute('c', rec, computeContent);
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
setDim(t.dimCard, dim && xacPrefs().dim !== false);
}

const styleVisible = style &&!style.hidden;
if (!hasFF &&!styleVisible &&!content.badge &&!aiResults.has(key) &&!isMass &&!isNew &&!isVeteran &&!isOneway) { removeContainer(t.host); setDim(t.dimCard, false); continue;}

const ffLabel = hasFF? 'FF' + formatFF(rec.f, rec.fr): '';
const aiSig = aiResults.get(key);
const sig = [key, ffLabel, styleVisible? style.label: '', content.badge || '', content.badge2 || '', aiSig? 'ai:' + aiSig.summary: '', isMass? 'm': '', isNew? 'n' + ai.ageDays: '', isVeteran? 'v' + Math.floor(ai.ageYears): '', isOneway? 'o': '', rec.fb].join('|');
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
if (hasFF) container.appendChild(tagSpan(ffLabel, ffRatio < 0.2? 'alert': ffRatio >= 10? 'pos': 'neutral'));
if (content.badge) container.appendChild(tagSpan(content.badge, 'neutral'));
if (content.badge2) container.appendChild(tagSpan(content.badge2, 'neutral'));
const extras = [];
if (styleVisible && style.typeName === '转推为主') extras.push([style.label, 'alert']);
if (isMass) extras.push(['关注过多', 'alert']);
else if (isNew) extras.push([ai.ageDays < 1? '新号·<1天': `新号·${ai.ageDays}天`, 'alert']);
else if (isVeteran) extras.push([`老号·${Math.floor(ai.ageYears)}年`, 'neutral']);
if (isOneway) extras.push(['单向关注', 'neutral']);
for (const [txt, kind] of extras.slice(0, content.badge? 1: 2)) container.appendChild(tagSpan(txt, kind));
const fbLabel = !content.badge? aiFallbackLabel(key): null;
if (fbLabel) container.appendChild(tagSpan(fbLabel, 'aifb')); // 只有本地没标签时才借 AI 标签; 有本地标签时不再挂 ✦ 摘要标记
}
XAC_T = null;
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
if (backToTop) PW.scrollTo(0, 0);
scheduleRender();
}
function startAutoHarvest(handle, collectOnly) {
stopAutoHarvest(false);
const key = handle.toLowerCase();
autoHarvest = { handle: key, rounds: 0, stale: 0, last: sampleTotal(key), timer: null, collectOnly: Boolean(collectOnly) };
autoHarvest.timer = setInterval(() => {
if (!autoHarvest) return;
const cur = getProfileHandle();
if (!cur || cur.toLowerCase() !== autoHarvest.handle) { stopAutoHarvest(false); return; }
PW.scrollBy(0, Math.floor(PW.innerHeight * 0.9));
autoHarvest.rounds++;
const now = sampleTotal(autoHarvest.handle);
const docH = document.documentElement?.scrollHeight || 0;
const nearBottom = PW.scrollY + PW.innerHeight >= docH - 800;
if (now === autoHarvest.last) { if (nearBottom) autoHarvest.stale++; } else { autoHarvest.stale = 0; autoHarvest.last = now; } // 没到底就不算停滞: 图文号首屏高/加载慢, 原来 3.6 秒就被误杀
const fullStop = !autoHarvest.collectOnly && now >= MAX_TWEETS_PER_USER;
const textStop = autoHarvest.collectOnly && (textCache.get(autoHarvest.handle)?.texts.length || 0) >= 10;
if (fullStop || textStop || autoHarvest.stale >= 4 || autoHarvest.rounds >= 60) stopAutoHarvest(true);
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
const style = cachedCompute('s', rec, computeStyle);
const content = cachedCompute('c', rec, computeContent);
const ai = ageInfo(rec);
const hasFF = typeof rec.f === 'number' && typeof rec.fr === 'number';
const ffTxt = hasFF? formatFF(rec.f, rec.fr): '-';
const countsTxt = hasFF? `粉丝 ${rec.f.toLocaleString()} / 关注 ${rec.fr.toLocaleString()}`: '粉丝/关注数还没收割到（在本页停留或刷新一下）';
const relTxt = typeof rec.fb === 'boolean'? (rec.fb? '对方已回关你' + (rec.fg? ' · 互关': ''): '对方没有回关你' + (rec.fg? ' · 你单向关注': '')): '回关关系：不明（不靠猜显示）';
const styleTxt = style? (style.insufficient? `样本不足（${style.allTotal}/5）`: `${style.label}（样本${style.allTotal}条: 自发${rec.s.length} / 回复${rec.p.length} / 引用${rec.q.length} / 转推${rec.r.length}）`): '暂无样本（多刷一会儿这个人的帖子就会有）';
const fbPanel = (!content.badge && !content.tendency)? aiFallbackLabel(handle.toLowerCase()): null;
const contentTxt = content.badge? `${content.badge}${content.badge2? ' + ' + content.badge2: ''}（估算，样本${content.m}条）`: content.tendency? `倾向 ${content.tendency}（估算，仅供参考）`: fbPanel? `${fbPanel}（源自 AI 印象摘要推测）`: '暂无明显倾向';
let createdTxt = '不明';
if (typeof rec.ca === 'number' && ai) {
const d = new Date(rec.ca);
createdTxt = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}（约 ${(ai.ageDays / 365.25).toFixed(1)} 年 · ${ai.ageDays.toLocaleString()} 天前）`;
}
const sampleN = style? style.allTotal: 0;
if (xacPrefs().autoAi && !aiBusy && !aiResults.has(handle.toLowerCase()) && !autoAiTried.has(handle.toLowerCase())) {
const tc = textCache.get(handle.toLowerCase());
if (aiConfig() && tc && tc.texts.length >= 3) { autoAiTried.add(handle.toLowerCase()); runAiAnalysis(handle, { silent: true }); }
}
const harvesting = autoHarvest && autoHarvest.handle === handle.toLowerCase();
const aiResP = aiResults.get(handle.toLowerCase());
const T = xacTokens();
const kvRow = (label, value) => `<div style="display:flex;gap:12px;margin-top:5px;"><span style="width:60px;flex:none;color:${T.sub};font-size:12px;line-height:19px;">${label}</span><span style="font-size:13px;line-height:19px;">${value}</span></div>`;
const btnBase = 'display:inline-block;padding:0 14px;height:32px;line-height:30px;border-radius:999px;font-size:13px;font-weight:600;cursor:pointer;';
const cachedTexts = textCache.get(handle.toLowerCase())?.texts.length || 0;
const harvestBtn = harvesting
? `<button id="xac-harvest-btn" style="${btnBase}border:none;background:#1D9BF0;color:#fff;">${autoHarvest.collectOnly? '停止补采': '停止攒样本'} (${sampleN}/70)</button>`
: sampleN >= MAX_TWEETS_PER_USER && cachedTexts < 3
? `<button id="xac-harvest-btn" data-collect="1" style="${btnBase}border:1px solid ${T.btn2Border};background:transparent;color:${T.text};">补采近期帖文</button>` // 样本满但刷新后内存帖文已清: 给 AI 补采原文, 不然 AI 按钮会死锁
: sampleN >= MAX_TWEETS_PER_USER
? `<span style="color:${T.sub};font-size:12px;">样本已满 (70 条)</span>`
: `<button id="xac-harvest-btn" style="${btnBase}border:1px solid ${T.btn2Border};background:transparent;color:${T.text};">自动攒样本</button>`;
const aiBtn = `<button id="xac-ai-btn" style="${btnBase}border:1px solid ${T.btn2Border};background:transparent;color:${T.text};">${aiBusy? '分析中…': aiResP? '重新生成': '生成 AI 摘要'}</button>`;
const GEAR_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const gearBtn = `<button id="xac-ai-cfg" title="AI 设置" style="width:32px;height:32px;border-radius:50%;border:none;background:transparent;color:${T.sub};cursor:pointer;padding:0;margin:-6px -6px -6px 0;display:inline-flex;align-items:center;justify-content:center;">${GEAR_SVG}</button>`;
const aiSection = `<div style="border-top:1px solid ${T.border};margin-top:14px;padding-top:14px;">`
+ `<div style="display:flex;justify-content:space-between;align-items:baseline;"><span style="color:${T.aiTx};font-weight:700;font-size:12px;display:inline-flex;align-items:center;gap:5px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z"/></svg>AI 印象摘要</span>${aiResP && aiResP.model? `<span style="color:${T.sub};font-size:11px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(aiResP.model)}</span>`: ''}</div>`
+ (aiResP
? `<div style="font-size:14px;font-weight:700;line-height:1.45;margin-top:8px;">${escapeHtml(aiResP.summary)}</div>`
+ `<div style="font-size:13px;color:${T.sub};margin-top:8px;">推测领域: ${escapeHtml(aiResP.primary)}${aiResP.secondary && aiResP.secondary.length? ' · ' + escapeHtml(aiResP.secondary.join('、')): ''}</div>`
+ (aiResP.reason? `<div style="border-left:2px solid ${T.border};padding-left:10px;color:${T.sub};font-size:13px;line-height:1.5;margin-top:10px;">依据: ${escapeHtml(aiResP.reason)}</div>`: '')
 + (() => { const ageD = aiResP.ts? Math.floor((Date.now() - aiResP.ts) / 86400000): 0; const grew = sampleN - (aiResP.sampleN || 0); return (ageD >= 14 || grew >= 20)? `<div style="font-size:12px;color:${T.aiTx};margin-top:6px;">这份摘要${ageD >= 14? `已生成 ${ageD} 天`: ''}${grew >= 20? `, 期间新增样本 ${grew} 条`: ''}, 建议点「重新生成」刷新</div>`: ''; })()
+ `<div style="font-size:12px;color:${T.sub};margin-top:10px;">由 AI 基于近期公开内容推测, 仅供参考</div>`
: `<div style="font-size:12px;color:${T.sub};margin-top:4px;">尚未生成 AI 摘要</div>`)
+ `</div>`;
const html = `<div style="background:${T.surface};border:1px solid ${T.border};border-radius:16px;padding:16px;color:${T.text};font-size:13px;line-height:1.5;font-variant-numeric:tabular-nums;">`
+ `<div style="display:flex;justify-content:space-between;align-items:center;"><span style="display:flex;align-items:baseline;gap:6px;"><span style="font-weight:700;font-size:15px;">查成分</span><span style="color:${T.sub};font-size:13px;">· 样本 ${sampleN} 条</span></span>${gearBtn}</div>`
+ `<div style="margin-top:12px;">`
+ kvRow('互动关系', relTxt)
+ kvRow('FF 比', `${ffTxt}（${countsTxt}）`)
+ kvRow('发推形式', styleTxt)
+ kvRow('内容倾向', contentTxt)
+ kvRow('注册时间', createdTxt)
+ `</div>`
+ aiSection
+ `<div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;"><span>${harvestBtn}</span><span>${aiBtn}</span></div>`
+ `<div style="font-size:12px;line-height:1.45;color:${T.sub};margin-top:12px;">数据来自本页加载过程中 X 返回的响应, 仅本地存储, 无外部发送。内容倾向为本地关键词估算。</div></div>`;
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
wirePanelButtons(handle);
return;
}
const panel = document.createElement('div');
panel.id = PANEL_ID;
panel.style.marginTop = '8px';
panel.innerHTML = html;
after.insertAdjacentElement('afterend', panel);
wirePanelButtons(handle);
}

// innerHTML 重建后按钮监听会丢失, 新建和更新两条路径都要重新绑
function wirePanelButtons(handle) {
const hvBtn = document.getElementById('xac-harvest-btn');
if (hvBtn) hvBtn.onclick = () => { if (autoHarvest) stopAutoHarvest(false); else startAutoHarvest(handle, hvBtn.dataset.collect === '1'); };
const aiBtn = document.getElementById('xac-ai-btn');
if (aiBtn) aiBtn.onclick = () => runAiAnalysis(handle);
const aiCfgBtn = document.getElementById('xac-ai-cfg');
if (aiCfgBtn) aiCfgBtn.onclick = () => openAiSettings();
}

// ---------- 6. 调度与观察 ----------
let renderTimer = null;
function scheduleRender() {
if (renderTimer!== null) return;
renderTimer = setTimeout(() => { renderTimer = null; try { renderBadges();} catch (e) { console.warn('[XAC]', e);}}, 150);
}

function init() {
try { if (PW.__INITIAL_STATE__) scanPayload(PW.__INITIAL_STATE__);} catch (_) {}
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
