# X查成分（Userscript）

> 给 X 账号查成分：FF 比、发帖形式、内容倾向、号龄，还有可选的 AI 印象摘要。

在 X（原 Twitter）的时间线和个人主页上，给每个账号贴一排小标签：一眼看出这个号的 FF 比、发帖形式、内容倾向和号龄。

![version](https://img.shields.io/badge/version-3.5.0-blue)

## 功能

- **FF 比徽章**：粉丝/关注比。0.2–5.0 灰色，<0.2 红色警戒，≥10 绿色强调
- **形式标签**：自发为主 / 转推为主 / 回复为主 / 引用为主（按服务器返回的帖子类型字段判定，样本 ≥10 条带百分比）
- **内容标签**（最多 1 个，本地关键词估算）：抽奖/福利、外链/引流、VRChat 子角色（模型作者 / 世界作者 / 机关·插件 / Booth创作者 / 资讯·介绍 / 活动主催 / DJ·VJ / 摄影）、技术/开发、ACG/游戏、宠物/萌宠、摄影/影像、财经/投资、体育/运动。VRChat 系先过圈层判定再按角色打分（bio 权重高、消费动词不给创作者加分，防「买过=作者」式误判），主角色贴 chip、副角色可并排第二个 chip（Booth 作副职时只进悬停）。v2.4 起词表分强词/弱词（AI 圈词汇补全），并引入 bio 信号：简介命中同领域时投稿侧门槛放宽（bio 只存命中标记、不存原文，且不单独定标签）
- **号龄标签**：新号（≤30 天，带天数）、老号（≥10 年，带年数）
- **关注过多**：关注 ≥2000 且 FF<0.5
- **回关提示**：对方回关你时头像亮绿环；悬停任意标签看详情
- **低质调暗**：FF 过低的账号在时间线里自动调暗（帖子详情页不调暗）
- **自动攒样本**：个人主页板一键自动向下滚动，快速攒够分类样本（页面自己加载，脚本仍零主动请求）
- **AI 印象摘要**（可选，默认关）：在主页点按钮，让你自己配置的 AI（DeepSeek / Gemini / OpenAI）根据对方简介和近期帖子给出一句画像，如「VRDJ・活动主办・平面设计」，本地词表做不到的复合身份靠它补。详情在主页板内独立成段展示；本地规则没命中的账号，会借用摘要的推测领域作虚线标签展示（注明源自推测），已有本地标签的账号不再额外挂标记

## AI 印象摘要设置教程（可选功能）

点任意用户主页板上的「⚙ AI 设置」，在面板里：

1. **选服务商**：硅基流动 / 智谱GLM / Groq / OpenRouter / DeepSeek / Gemini / OpenAI 任选其一。国内网络优先选前两家（直连、不用梯子）。
2. **填 API Key**：点面板里「去哪拿 Key」的链接去对应平台创建——
   - **硅基流动（国内直连）**：打开 [cloud.siliconflow.cn/account/ak](https://cloud.siliconflow.cn/account/ak)，注册 → API 密钥 → 新建；新用户送额度，也有免费模型。
   - **智谱 GLM（国内直连）**：打开 [open.bigmodel.cn/usercenter/apikeys](https://open.bigmodel.cn/usercenter/apikeys)，注册 → API 密钥 → 新建；默认的 glm-4-flash 是免费模型。
   - **Groq（真免费，首推）**：打开 [console.groq.com/keys](https://console.groq.com/keys)，注册 → API Keys → 新建，不用绑卡。
   - **OpenRouter（一个 Key 很多模型）**：打开 [openrouter.ai/keys](https://openrouter.ai/keys)，注册 → Keys → 新建；模型选带 `:free` 后缀的免费用。
   - **Gemini（新手推荐，有免费额度）**：打开 [aistudio.google.com/apikey](https://aistudio.google.com/apikey)，用 Google 账号登录 → Get API key → 复制。
   - **DeepSeek（便宜）**：打开 [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys)，注册 → API keys → 新建；需充值少量余额（几块钱能用很久）。
   - **OpenAI**：打开 [platform.openai.com/api-keys](https://platform.openai.com/api-keys)，登录 → 新建；需绑卡或充值后才能调用。
3. **模型**：默认已填好推荐模型，一般不用改；报错说模型不存在时，换成该平台当前可用的模型名。
4. **保存** → 回到目标用户主页，先滚动或点「自动攒样本」攒几条帖子（帖子摘录只在内存里，刷新就没了），再点「生成 AI 摘要」。

## 隐私与安全（设计原则）

- **零额外请求**：脚本不向 X 或任何第三方发起任何新请求，只被动读取页面自己已经加载回来的 API 响应
- **默认零外传**：本地分类不向任何服务器发送数据，数据只存你浏览器本地的 localStorage
- **AI 画像是唯一的例外，且默认关**：只有你自己填入 API Key 并在某人主页手动点「生成 AI 摘要」时，脚本才会把该账号的显示名、简介和公开帖子摘录发往**你自己选择**的 AI 服务商（不经过作者或任何中间服务器）。密钥保存在 Tampermonkey 的隔离存储中，不暴露给 X 页面；帖子摘录只存内存、刷新即清，落盘的只有 AI 返回的分类结论
- **不碰登录态**：不读、不导出 cookie / token
- **不靠猜下结论**：拿不到确切数据的显示「不明」；内容分类是本地关键词/结构启发式，只作倾向提示，样本不足宁可不显示

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（Edge / Chrome 均可），并在扩展详情里打开「允许用户脚本」
2. 点开仓库里的 `x-account-check.user.js`，选 Raw 视图，Tampermonkey 会弹出安装确认
3. 打开或刷新 x.com，正常浏览即可——标签会随你浏览到的数据逐渐出现（数据是边刷边攒的，刚装时少是正常现象）

## 说明

- 标签体系：形式轴按单一占比判定；内容轴宁可漏判不误判。时政/引战/水军/营销号这类标签刻意不做——关键词分不清讨论与带节奏，贴错就是给路人扣帽子。
- 灵感来源：[x-ff-badge](https://x.com/Mllkwalkee)（by @Mllkwalkee）的「被动收割页面已加载响应」数据层思路。本脚本为独立重写，未使用其代码。
- 本脚本仅供个人学习与浏览辅助，使用风险自负（自己責任）。与 X Corp. 无关。

## License

MIT
