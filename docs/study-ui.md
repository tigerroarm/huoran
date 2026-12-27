# 图文讲解（study_ui）

豁然不把模型生成的 HTML、React 或 iframe 直接塞进页面。模型只输出一份受控的卡片描述，服务端把它修补成固定结构，前端只渲染白名单里的十种块。

这样做换来三件事：

1. 弱模型漏字段时，图文讲解仍然能读，不会整块白屏。
2. 讲解可以按内容变形：对比用双栏，步骤用编号，公式用墨色块，检查题可以点。
3. 安全边界清楚：模型没有执行页面脚本的能力。

## 模型看到的形状

```json
{
  "title": "导数为什么能表示瞬时速度",
  "subtitle": "先把平均速度推到极限",
  "blocks": [
    {
      "type": "explain",
      "body": "平均速度看的是一段时间，瞬时速度看的是某一刻。"
    },
    {
      "type": "steps",
      "title": "把平均速度推到极限",
      "items": ["写出平均速度", "让时间间隔趋近于零", "看比值趋向哪个数"]
    },
    {
      "type": "formula",
      "formula": "v=\\lim_{\\Delta t\\to 0}\\frac{\\Delta s}{\\Delta t}",
      "note": "这个极限就是瞬时速度。"
    },
    {
      "type": "quiz",
      "question": "下面哪个量对应某一时刻？",
      "options": ["平均速度", "瞬时速度", "总路程"],
      "answer": "B",
      "explanation": "瞬时速度对应一个时刻，平均速度对应一段时间。"
    }
  ],
  "actions": [
    { "label": "换个生活里的例子", "prompt": "用骑自行车举例再讲一遍瞬时速度" }
  ]
}
```

## 白名单

| `type` | 用途 | 主要字段 |
| --- | --- | --- |
| `explain` | 一段解释 | `body`、`items`、`note` |
| `steps` | 步骤 | `items`、`body` |
| `compare` | 左右对照 | `leftItems`、`rightItems`、`leftTitle`、`rightTitle` |
| `formula` | 公式锚点 | `formula`、`note` |
| `timeline` | 时间线或推导链 | `items` |
| `flashcards` | 可翻面的记忆卡 | `cards[{front,back}]` |
| `quiz` | 检查题 | `question`、`options`、`answer`、`explanation` |
| `table` | 整理对照 | `columns`、`rows` |
| `keypoints` | 要点 | `items` |
| `note` | 提醒 | `body`、`note` |
| `callout` | 类比、提醒、易错点 | `tone`、`body` |
| `diagram` | 流程图和关系图 | `diagram` 中的 Mermaid 源码 |
| `bars` | 数量比较 | `bars`、`unit` |
| `explorer` | 动手实验 | `preset`、`min`、`max`、`step`、`initial` |

交互组件由本机渲染。模型只提供结构化数据，换模型或重新打开历史讲解时仍可操作。

| 预设 | 可以观察什么 |
| --- | --- |
| `secant-tangent` | 固定位置函数 s(t) = t² 和起点 t = 1 秒，把时间间隔缩短，比较割线和切线的斜率 |
| `flux-induction` | 在单匝闭合回路上观察外磁通量的变化率与感应电动势。时间从 0 到 6.28 秒，每次调节 0.04 秒 |
| `attention-weights` | 将向量维度设为 1 到 512 的整数，比较同一组示例分数在缩放前后的权重。展开另一个实验，预测二维缩放点积恰好为零的概率，对比一维和二维的分布与方差 |
| `quadratic-parabola` | 调整 f(x) = a(x − h)² + k。初值指定系数 a，范围为 −2.5 到 2.5，步长为 0.1。a = 0 时得到常数函数，此时只有 k = 0 才有根，所有实数都满足方程 |
| `binary-search` | 选择 56 或 30，预测保留哪一侧。从第一步开始，逐步观察左右边界、中点和对应伪代码 |
| `ohms-law` | 调节电源电压，更换定值电阻，比较电流和伏安曲线的斜率 |

电路实验采用理想直流电源和定值电阻。电压从 0 到 12 V，每次调节 1 V。模型可以用 `initial` 指定初始电压，默认 6 V。电阻初始为 10 Ω，可以更换为 5、20、30 或 60 Ω 的电阻。电流按 I = U / R 计算。这条直线只描述实验中的线性元件。实际元件会受温度和工作范围影响。

只有割线实验接受自定义范围和步长。时间间隔限于 0.05 到 1.50 秒，精度为 0.01 秒。步长从下限起算，上限取范围内最后一个可达刻度，初值取最近的可达刻度。其余实验按各自控件的固定刻度处理初值。二分查找不接受初始步号。

服务端会做这些修补：

- 未知 `type` 退成 `explain`，中文别名（`步骤`、`对比`、`公式`）会被识别。
- 字符串里的换行、分号会被拆成数组。
- 只有 `title` 的块会把标题移到正文，至少留下信息。
- 超过 12 个块、12 个条目、12 行表格的内容会被截断。
- 没有正文时，给出一句明确的兜底说明，不返回空白内容。

## 代码位置

- 契约与修补：`src/core/study-ui.ts`
- Agent 工具：`src/agent/tools/study-ui.ts`
- 前端渲染：`components/artifacts/study-ui-card.tsx`
- 提示词：`src/agent/prompts/shared/18-huoran-cn.md`
