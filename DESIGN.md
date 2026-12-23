# DESIGN.md — 豁然 Huoran · Architectural Matte × Swiss Editorial Dual-Mode Design System

> **核心理念**：借鉴 **Linear 的建筑级精密度**、**Claude / Craft 的人文编辑排版温度** 以及 **Brilliant.org / 3Blue1Brown 的交互式数学可视化**。彻底摒弃“过度透明/浮夸毛玻璃”的视觉干扰，采用**全实底哑光材质 + 1px 极细架构描边 + 衬线标题与几何无衬线正文混排**，为长时间深度学习提供晴空暖白（Alabaster Light）**与**徕卡黑曜石（Leica Matte Obsidian）双模式旗舰体验。

## 1. 核心设计原则（面向重度学习者）

1. **零廉价透明，实底哑光架构**：学习工作台是每天使用数小时的生产力工具，不是 3 秒钟的壁纸展示。取消透出桌面壁纸的半透明毛玻璃，用**外框微灰（Shell）+ 内嵌实底画布（Inset Canvas）+ 1px 精密分割线**建立沉稳、高级的空间层次。

2. **人文衬线 × 几何无衬线混排（Editorial Typography）**：

   * 知识概念主标题（如「为什么导数表示瞬时速度」「第 2 章 · 导数与瞬时变化率」）使用现代中文衬线体（`Source Han Serif / Noto Serif SC`），赋予教材与专著般的智识质感；

   * 导航、按钮、参数与辅助标签使用高锐度无衬线体 + 等宽数字，保证工具栏冷静克制。

3. **可交互式图解优先（Explorable Explanations）**：数学/物理图解不再是死板的静态配图，而是自带微交互滑块（如 `拖动 Δt → 0.05`）与实时数值反馈的现代教学组件。

4. **双模式护眼与专注**：

   * **浅色模式（Alabaster Light）**：暖石灰壳体（`#F3F2EE`）包裹纯白内容画布（`#FFFFFF`），类似高克重无酸纸的温和对比，白天阅读零刺眼。

   * **深色模式（Leica Matte Obsidian）**：深石墨壳体（`#0C0D10`）包裹哑光黑曜石画布（`#13151A`），拒绝纯黑（`#000000`），用极细顶部高光线（`rgba(255,255,255,0.08)`）勾勒卡片边界。

## 2. 双模式 Design Tokens（CSS Variables）

```
:root[data-theme="light"] {
  /* 架构实底层次 */
  --bg-shell: #F3F2EE;            /* 外壳 / 侧边栏 / 右侧追问栏 */
  --bg-canvas: #FFFFFF;           /* 核心讲解画布 / 讲义正文 */
  --bg-elevated: #FAF9F6;         /* 核心直觉块 / 内部次级卡片 */
  --bg-hover: rgba(20, 20, 19, 0.04);

  /* 1px 建筑级描边 */
  --border-hairline: #E5E4DF;
  --border-strong: #D2D0C8;

  /* 文本体系 */
  --text-primary: #141413;
  --text-secondary: #575652;
  --text-muted: #8C8A84;

  /* 语义强调色（低噪、高辨识） */
  --accent-primary: #2554FF;      /* 钴蓝：切线 / 激活点 / 交互滑块 */
  --accent-ink: #141413;          /* 主按钮实心墨黑 */
  --semantic-stuck: #C85A32;      /* 赤陶橙：割线 / 学习卡点 / 易错 */
  --semantic-stuck-bg: #FCF4F0;
  --semantic-mastered: #15803D;   /* 森林绿：已掌握 / 正确反馈 */
  --semantic-mastered-bg: #F0F9F4;
}

:root[data-theme="dark"] {
  /* 徕卡哑光黑曜石层次 */
  --bg-shell: #0C0D10;            /* 外壳 / 侧边栏 / 右侧追问栏 */
  --bg-canvas: #13151A;           /* 核心讲解画布 / 刷题区 / 图谱底 */
  --bg-elevated: #191C23;         /* 卡片 / 公式容器 / 底部悬浮坞 */
  --bg-hover: rgba(255, 255, 255, 0.05);

  /* 1px 精密微光线 */
  --border-hairline: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.16);

  /* 文本体系（暖骨白防眩光） */
  --text-primary: #F3F2EE;
  --text-secondary: #9CA3AF;
  --text-muted: #646A78;

  /* 语义强调色（暗底精准提亮） */
  --accent-primary: #4F8BFF;      /* 电光钴蓝：切线 / 选中节点 / 滑块 */
  --accent-ink: #F3F2EE;
  --semantic-stuck: #E58C4E;      /* 暖琥珀：割线 / 学习卡点 */
  --semantic-stuck-bg: rgba(229, 140, 78, 0.10);
  --semantic-mastered: #34D399;   /* 翡翠绿：已掌握 / 正确反馈 */
  --semantic-mastered-bg: rgba(52, 211, 153, 0.10);
}

```

## 3. 排版、间距与阴影规范

* **字体栈**：

  * 概念大标题（H1/H2）：`"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif`（字重 `600–700`，字距 `-0.02em`）

  * 界面与正文：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", "Noto Sans SC", sans-serif`

  * 数学公式与数值：`KaTeX_Main` + `"JetBrains Mono", ui-monospace, monospace`（启用 `font-variant-numeric: tabular-nums`）

* **圆角克制阶梯**：

  * 主内嵌画布：`12px`（不再使用过度膨胀的 28px 泡泡圆角）

  * 功能卡片 / 输入框：`10px`

  * 导航激活项 / 标签：`8px`

  * 底部悬浮工具条 / 置信度胶囊：`9999px`

* **阴影纪律**：

  * 常规卡片**零重阴影**，完全靠 `1px solid var(--border-hairline)` 与背景色差区分层次；

  * 仅底部悬浮操作条（追问 / 记入卡点 / 出题检验）允许极轻投影：`0 8px 24px -8px rgba(0, 0, 0, 0.12)`（暗色模式下配合顶部 1px 高光线）。

## 4. 映射至 `tigerroarm/huoran` 的关键重构点

1. **`components/sidebar.tsx`**：收紧侧边栏为 `224px` 哑光实底，顶部放极简印章/棱镜 Logo + `⌘K` 全局检索，中部为 6 大主模块 + 最近学习空间列表，底部放一体化「浅色 / 深色」物理切换槽。

2. **`components/huoran/home.tsx`**：首页居中大留白 + 衬线体 Slogan + 实底微描边 AI 输入框（顶部分段切换「学新知识 / 刷题巩固」），下方三列 1px 架构看板（最近画布、待攻克卡点、本周学习节奏）。

3. **`components/chat.tsx` & 讲解画布**：改用纯白/黑曜石实底内嵌画布，主标题切衬线体；核心直觉块采用左竖线强调；几何图解区内置交互参数滑块；底部悬浮紧凑实底操作胶囊。

4. **`components/practice-dock.tsx` & `confidence-rail.tsx`**：题干与小型矢量图并排，作答反馈克制聚焦，底部停靠「置信度标尺」三段切换（完全掌握 / 有点模糊 / 需要重讲）。

5. **`components/graph-view.tsx`（知识地图）**：用实底圆角矩形节点 + 1px 语义色边 + 细曲线连线替代浮夸发光气泡，右侧实底抽屉直接挂载已导入 PDF 与关联卡点。

6. **`app/handbooks/` & `app/memory/`**：三栏极细分割线布局，中栏达到独立出版物级别的公式阅读体验，右栏平铺学习记忆卡点卡片。