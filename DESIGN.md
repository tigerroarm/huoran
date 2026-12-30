# 豁然 Huoran · UI 设计规范

**定位**：桌面优先的学习工作台。用户在同一个工作区连续阅读、推导、练题、看图、整理讲义与回顾卡点，设计服务于学习任务。

**设计语言：纸墨编辑排版 + 哑光精密工作台。** 浅色像暖白书页，深色像石墨工作台；现代无衬线产品界面与中文阅读、可选衬线讲义标题、等宽代码与数值；实底、细边线、少量有意义的状态色。保持现有主题和用户的外观设置。学习内容永远比应用 chrome 更重要。

## 1. 参考体系与取舍

| 官方规范 | 豁然采用什么 | 不采用什么 |
| --- | --- | --- |
| [Apple HIG：Mac](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)、[Layout](https://developer.apple.com/design/human-interface-guidelines/layout)、[Split views](https://developer.apple.com/design/human-interface-guidelines/split-views) | 可调整的桌面分栏、内容优先、键盘和焦点、渐进披露 | Liquid Glass 外观与系统控件像素级照抄 |
| [Microsoft Fluent 2 Layout](https://fluent2.microsoft.design/layout) | **主结构规范**：4px 布局刻度，明确对齐线、组件节奏与响应式重排 | Fluent 组件外观及品牌色 |
| [Atlassian Spacing](https://atlassian.design/foundations/spacing/)、[Tokens](https://atlassian.design/foundations/tokens/design-tokens/) | 按关系分组，语义 token，稳定的 8/16/24/32px 层级 | 另建一套 8px 基础体系或产品色板 |
| [IBM Carbon Spacing](https://carbondesignsystem.com/building-blocks/foundations/spacing/overview)、[2x Grid](https://carbondesignsystem.com/building-blocks/foundations/2x-grid/overview) | 密集列表、数值与信息边界的对齐 | 全局企业后台密度 |
| [Material 3 Grids & spacing](https://m3.material.io/m3/pages/grids-spacing)、[Desktop](https://m3.material.io/foundations/desktop) | 窗口缩窄时重排面板、保留任务及状态 | 手机优先、Material 动态色板 |
| [Ant Design Layout](https://ant.design/docs/spec/layout/) | 看板的弹性列、固定 gutter、明确区域起止 | 全产品 24 栏栅格与后台表单观感 |

这些是参考，不是六套组件库。以下豁然自己的规则优先；只需要重新阅读与本次改动有关的官方章节。

### 补充评审

- 先按本项目的设计契约落地，再用 [Apple Design Skill](https://github.com/dickwu/apple-design-skill) 的评审方式走完整任务。关注首要操作、信息披露顺序、按钮触控区域、键盘焦点和错误恢复。安装了 `apple-design` 时，可结合真实截图和对应的 HIG 章节复核。项目不依赖第三方样式表，未安装时仍可按上表直接核对 Apple HIG。
- [Cuvii 的字体排版笔记](https://cuvii.dev/notes/zh/typography/) 用于中文排版复核。让标题靠近所属正文，同组信息之间的距离小于组与组之间的距离。长讲解、题干、解析、资料正文可使用 `.lh-prose.lh-reading`，按中文约 40 字宽（40ic，回退 40em）限制单栏行宽。保持已有行高与阅读字体，图表和工具栏沿用父栏宽度，尊重用户自选的会话宽度。
- 在实际内容中检查中文、英文、行内代码、公式以及数字单位。固定的时间、文件大小和单位作为整体换行，正文用 CSS 自动排间距，保留复制出来的原文。长文件名和校验值允许折行，公式和表格可以在局部滚动。

## 2. 单一 Token 来源

执行以 `src/core/themes.ts`（调色板与用户覆盖）、`app/globals.css`（Tailwind 与语义别名）、`components/ui/`（组件尺寸、状态）为准。不要在 TSX 中复制十六进制调色板，也不要建立第二套组件间距体系。

### 色彩与层级

| 职责 | 现有语义 Token |
| --- | --- |
| 窗口外壳 / 主内容区 / 次级表面 / hover | `--bg-shell` / `--bg-canvas` / `--bg-elevated` / `--bg-hover` |
| 主文案 / 次级 / 辅助 | `--text-primary` / `--text-secondary` / `--text-muted` |
| 分界线 / 突出边框 | `--border-hairline` / `--border-strong` |
| 交互焦点 / 主操作 | `--accent-primary` / `--accent-ink`；标准 Button 使用现有 primary/foreground |
| 正确/已掌握 / 卡点/警告 / 错误 | `--semantic-mastered` / `--semantic-stuck` / `--lh-error`（文字或图标同时传达状态） |
| 浮层阴影 | `--shadow-card`（普通弱层次）、`--shadow-composer`（输入区）、`--shadow-capsule`（浮层） |

现有纸墨主题 `ivory` 与 Default 深色定义在 theme catalog，不在本文复制色值。Tailwind 的 `bg-card`、`text-foreground` 等现有组件别名可以继续使用，不混出第三套颜色。厂商官方标志、数据可视化有意义的分类色以及用户自定义主题是有限例外；使用局部资产或明确的图表映射，不用品牌色给同级入口染背景。

### 4px 基础刻度

用 Tailwind 已有 `--spacing`（0.25rem）刻度与 gap/padding 工具类；在新代码中不要随意输入 px 值。下表给出本项目常用等级（px 是默认根字体下的显示值）。

| 场景 | 等级 |
| --- | --- |
| 光学微调与小图标 | 2、4、6px（仅半刻度，不作大区块间距） |
| 图标与文字、紧凑列表 | 8、12px |
| 组件内部、同组条目 | 12、16px |
| 卡片内边距、组间、对话框内容 | 20、24、28px |
| 页区与较大内容模块 | 32、40、48、64px |
| 大留白 | 80px，仅有明确层级需要时 |

父容器负责兄弟元素之间的 gap，子组件负责内部 padding。同级列表的间距相等；同组内部 8/12，组间 24/32。不要叠加多层 padding/margin 凑距离。像素小数用于测量与动态图形几何，不用于随手造通用 UI 规格。

### 排版、圆角和控件

| 职责 | 使用现有 Token / 组件 |
| --- | --- |
| 次要说明、状态 | `text-xs` 12px |
| 常规按钮、导航、表单 | `text-sm` 13.5px |
| 普通内容 | `text-base` 14.5px |
| 阅读正文 | `text-lg` 16px 或 `.lh-prose`（遵守用户字号/字体，默认行高 1.72） |
| 标题 | `text-xl/2xl/3xl` 20/24/32px，界面标题用 `font-ui` + 600，学习标题 `font-title` 默认跟随阅读、可选衬线，正文 `font-prose` |
| 代码、额度、数值 | `font-mono`/等宽数字，仅用于技术信息、不做全部 chrome 字体 |
| 圆角 | `rounded-sm/md/lg/xl`（4/8/12/16px）；胶囊仅用于真正分段/徽标 |
| 普通按钮/图标按钮 | 复用 `Button` 尺寸 xs/sm/default/lg（24/32/36/40px）；新表单主输入 40–44px，服务商选择行 52px（`min-h-13`） |
| 图标 | 导航 16/20px、工具 16px、品牌 20px 同一 32px 容器；Lucide 为交互图标，厂商 Logo 用真实本地资产 |

既有共享 Button 的旧圆角 7/9/10px、少数旧版组件的 10/18px 外观属于迁移边界，以一次独立的双主题回归逐步归并，勿在无关功能中批量改变。必要的新结构尺寸（面板宽度、阅读行宽、模态框宽度、SVG 坐标、百分比、clamp）可用有名称/注释的约束，不属于随意的组件 spacing/font/radius。

### 实际字体配方（真实页面对比后选定）

- 默认 **Geist Sans（Latin） + Noto Sans SC（中文）**。Geist 是 Vercel 官方 OFL 可变字体（仓库本地 WOFF2，100–900），详见 [Geist](https://vercel.com/font) 与 `public/fonts/Geist-SOURCE.md`；Noto Sans SC 已随应用加载，不依赖用户安装字体。先用 Geist 排拉丁文字，再由 Noto Sans SC 明确承担汉字。正常正文 400、控制项 500、标题和 Markdown 默认 600，不用 900 黑体堆出层级。
- 首页标题 32px（较窄时 24px），模态标题 24px、阶段小标题 20px，实际界面用无衬线，不默认强制中宋/西文 CMU 混排。保留学习标题的衬线开关、Source Sans 3 作为已捆绑阅读字体、所有用户明确配置的字体/字重/阅读字号。代码仍是 JetBrains Mono，等宽技术文字遇到汉字明确回退至捆绑 Noto Sans SC，避免无系统中文字体时出现方框。中文状态文案用正常界面字体，数字对齐用 tabular-nums，不把整段文案误设为等宽。字体调整不改阅读行高、图表语义或用户输入。
- 用真实渲染的中文与 Latin 混排检查，不仅看 CSS。生产 smoke 通过 Chromium 实际使用字体的 glyph 信息断言 DeepSeek 使用 Geist，中文入口与首页状态/概览说明使用 Noto Sans SC；记录实际像素与字重。默认选现代无衬线，纸墨感由留白、色彩、内容层次传达，而不是 everywhere 宋体。

### 公开官网与示范课的阅读层级（SIP 参考）

用户提供的 [SIP 细品](https://sip.qiaomu.ai/en/)（[官网源](https://github.com/joeseesun/sip-website/blob/e5e5b696a54cbe99c4aa7038448f91bba5d04ae6/src/journey.css)、[桌面端字体策略](https://github.com/joeseesun/sip/blob/9787d43fb8deceb2ab0f810b44197b943cf57bd3/src/utils/uiTypography.ts)、[阅读器](https://github.com/joeseesun/sip/blob/9787d43fb8deceb2ab0f810b44197b943cf57bd3/src/components/ArticleReader.tsx)）实渲染采用现代系统无衬线、大标题与紧凑标题行高、宽松正文、稳定的版心与留白。借鉴这种层级而非复刻吉祥物、品牌色、渐变或官网布局。豁然官网标题采用实际随应用加载的 Geist / Noto Sans SC，700 字重、1.16/1.28 标题行高；纸墨配色和标志保留，中文强调不使用模拟斜体。标题与正文有明确的尺寸差、正文约 40ic（英文依现有版心），同一阅读段落自动处理混排。

公开与私人复用的示范课采用项目既有 32/24/16 字阶；说明正文使用 `.lh-prose.lh-reading`、默认 1.72 行高、约 40ic，交互控件和图表保持现有可用区域。题目选项保留清楚的主次文字，内容分组采用 12/24px 节奏，不通过颜色和卡片装饰制造层级。用户已有阅读字体、字号与浅深主题均继续生效。 SIP 桌面端把操作界面、阅读正文、AI 对话排版分开，主题独立于字体；其安静阅读模式随字号调整版心。豁然保留既有用户选择，不直接引入对方的原生组件、字体资产、主题配置或 API。以后需要调整长讲解密度时，应在共享阅读层提供可选的排版配置，并对公式、图表、长文滚动与断点恢复作真实验收。

### 中文阅读排版补充

参考用户提供的 [Cuvii：字体排版](https://cuvii.dev/notes/zh/typography/) 与 [W3C 中文排版需求](https://www.w3.org/TR/clreq/)。以版心和阅读节奏建立层级，不靠每段分割线：

- 标题与其正文相邻（4–8px），与前一节留 24–32px；设置名称与说明相距 4px、相邻设置组 24px。完整面板/区块之间才需要边线。
- 新阅读视图的中文正文优先试用 36–42 个汉字的行宽（16px 约 576–672px；可用 `40ic` 作为起点而非强制宽度），英文约 45–65ch。图表、公式和代码可局部超出版心。沿用既有用户可调整的阅读宽度，不突然固定全站正文。
- 正文行高使用相对字号的 1.6–1.8（默认 1.72）；短标题采用现有 1.24–1.4 的字阶，按钮行高不复用正文行高。字号不同不等于视觉大小不同：CJK/拉丁字形按实际截图核对视觉重量，必要的调整落在字体配置而非每个组件。
- 正文左对齐，标题 `text-wrap: balance`、多行段落 `text-wrap: pretty`（已有规则），保留有语义的断行；不能把最后一个汉字、数字与单位、公式变量硬切开。中文不人为加统一负字距或全局放大字间距。
- 混排采用自然的中英文/数字间距（正文支持浏览器 text-autospace，代码/公式隔离），如“已掌握 3 个知识点”“Python 列表与元组”；数字和单位保持同组。技术术语使用原名称，数字列用 tabular-nums，行内代码按实际视觉重量匹配正文，不改变公式、源文献或用户输入的内容。

## 3. 桌面布局契约

**对齐线**：页面级标题、主要工具条、正文和底部操作使用同一内容容器的左右边缘。数值右对齐；行内图标按中心、文字按共同基线。弹性列使用 `minmax(0,1fr)` / `min-w-0`；不得靠固定 px 宽度造成整体横滚。

| 页面 | 结构与已存在的实现入口 |
| --- | --- |
| 浏览器学习首页 | `components/huoran/web/workspace.tsx`。学习输入优先，首次连接按服务选择、密钥验证两步展示，取消保留问题。无课程时展示互动示范课预览和免密钥练习，有课程时显示今日安排。 |
| 下载页 | `components/huoran/desktop-downloads.tsx`。公开工作区保留网页版入口。按可识别的系统排列安装包，始终展示架构、大小与首次打开的放行指引，校验值和复制操作放在文件校验详情中。 |
| 工作台：首页 | `components/huoran/home.tsx`。学习提问为第一目标，中心阅读/输入列现有上限 740px；下方最近学习、卡点、节奏是三等权卡片，窄窗口按内容重排。 |
| 学习会话 | `components/chat.tsx`、`components/artifacts/`。主要学习内容为最大可用区；探查题、图解、反馈和追问按学习流程排列，不重复同一道题；图表/公式不得被裁切，允许局部滚动而非整页横滚。 |
| 知识地图 | `components/graph-view.tsx`。节点和边是主角；辅助检查器可收起；图节点位置属于动态几何，不能用 UI 网格强制布点。 |
| 讲义与记忆 | `components/huoran/handbook-reader.tsx`、`memory-board.tsx`。章节/筛选、阅读、辅助信息分栏，以正文优先；阅读上限约 70ch（中文实际换行另验），不要求所有宽度都显示右栏。打印只隐藏界面 chrome，保留教学提示、公式、警告和来源。 |
| 设置与首次连接 | `components/setup-dialog.tsx`、`components/settings/`。选择服务 → 连接 → 模型槽位；同级选项一致高度/圆角/字号/图标容器，优先级只靠自然顺序。首批按国内常用服务排列（DeepSeek、通义千问、Kimi、MiniMax、智谱、小米等），其他服务同权并可在完整菜单搜索，自定义接口也在完整菜单中；无推荐徽标或专属底色。密钥掩码，错误只在关联阶段。已有订阅连接放在设置中，不占首次连接流程。 |

采用已有 Tailwind 断点（sm 640、md 768、lg 1024、xl 1280、2xl 1536 CSS px），不是额外引入 Material/Ant 断点。窗口宽度小于 **864px** 时现有 Sidebar 自动收起/浏览器覆盖，与 Electron 同步；不要另造一套断点。主要验证 1280×800 / 1440×900 / 1920×1080；额外检查较窄桌面窗口在 864px 附近可以导航、滚动和退出浮层，不主动将产品重做为移动端。新功能若明确涉及手机，再加实际手机行为和 44px 触控目标。

## 4. 操作与信息层级

- 每个任务视图有一个清晰主行动；次级操作使用 outline/ghost。状态不是装饰：空态有一个下一步；加载保留布局；错误不抢占无关阶段；确认可撤销的草稿保留或清空必须符合现有交互约定。
- 一般正文对比度至少 4.5:1，大字 3:1，关键控件/图标边界与状态不能仅依靠颜色；键盘焦点清晰，Tab/Shift+Tab 合理，Esc 只关闭顶层并归还焦点；图标按钮需要可访问名称。标准参照 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)。
- 使用短促、目的明确的 120–200ms 过渡，尊重 prefers-reduced-motion。加载/反馈不能依赖动画完成。
- 无新建的渐变、发光、营销文案、成排无意义的卡片、装饰 badge。必须让每个可视元素有信息功能。同级入口只通过排序表达优先级，不通过不同样式暗示推荐。
- 不把“截图好看”当作完整 UX：真实操作、长中文/英文、空/满/失败、低宽度、用户外观设置、模型/数据错误的分支均要走过。

## 5. 前端改动的交付门禁

执行 [.agents/skills/huoran-ui-design/SKILL.md](.agents/skills/huoran-ui-design/SKILL.md)，不是任选。每次 UI 改动先读取当前文件与本规范，检索复用组件、Token、现有测试；改动后的截图必须来自实际运行应用，不是生成图或孤立 HTML。

1. 以真实入口和合成数据复现，保存影响视图的 baseline（纯文档变更可说明无需 before）。
2. 采用现有组件/Token；用 `npm run ui:check -- --base <base-commit>` 检查新增的非 token 尺寸/颜色（含新增文件请先 stage/intent-to-add）。脚本是窄静态检查，不代替视觉判断。
3. 运行 TypeScript、相关测试及 lint；构建正常生产版后跑 `npm run ui:smoke -- --out <目录>`，验证实际首页与连接向导双主题、多桌面宽度、布局几何、键盘、均等卡片和 Logo。其他受影响页面也必须单独实测，不能用首页 smoke 代替。
4. 人工看实际 before/after 截图：对齐、留白、首要任务、密度、字体与溢出、焦点状态、双主题。发现问题就修、再渲染。截图及日志保存在外部临时目录，不提交敏感资料。
5. 记录精确 SHA、视口、主题、实际测试动作、检查通过与未通过项；当前 PR 所有原 CI、构建、生产预览均绿后再合并，合并后核实正式部署。开发字体 fixture、模拟与真实生产/真模型分别报告；绝不删除、跳过或调松旧断言换绿灯。

此规范随真实用户反馈迭代；任何改变 token ladder 或产品定位的决策必须在 DESIGN.md 与代码来源同一次修改，并有双主题截图证据。
