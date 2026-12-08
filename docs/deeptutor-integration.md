# 从 DeepTutor 借了什么，没借什么

DeepTutor 是一个完整但偏重的 Python 教学系统。豁然保留 LearnHarness 的 TypeScript/Next.js/Electron 外壳，只迁移对学生真正有用的能力。

## 借了

| 能力 | DeepTutor 的做法 | 豁然的轻量实现 |
| --- | --- | --- |
| 学习记忆 | L1 事件 → L2 摘要 → L3 槽位，带来源 | `src/core/learner-memory.ts`：六类条目 + 画像；`remember_learner` 工具写入，`memory.json` 持久化 |
| 讲义流水线 | 提案 → 骨架 → 页面 → 块，逐块落盘 | `src/core/handbook.ts` + `src/server/huoran-handbooks.ts`：目录一次，章节逐次生成，每章落盘，可中断恢复 |
| 受控可视化 | 分析 → 生成 → 校验 → 修复 | `study_ui` 白名单 block；服务端 `normalizeStudyUi()` 修补字段；客户端不执行模型给的 HTML |
| 弱模型降级 | 分档策略 | 字段全可选、最多 12 个 block、失败落模板画布；讲义失败落骨架，不循环重试 |
| 资料检索 | Retriever + ContextEnvelope | `src/server/huoran-knowledge.ts`：知识图谱命题 + 资料文件名的中文二元组检索；`search_knowledge` 工具 |

## 没借

- 不启动 Python 服务，不引入 DeepTutor 的依赖树。
- 不默认生成 Manim 动画。重路径对弱模型不友好，失败率高，收益低。
- 不做每轮自动记忆整理。记忆写入由模型在明确事实出现时调用工具，学生在 `/memory` 可查、可改、可删。
- 不渲染模型生成的任意 HTML、React 或 iframe。界面只呈现白名单组件组成的“讲解画布”；学生看到的是“边讲边画”，不是一套需要自己搭的 UI 框架。

## 为什么不直接嵌入 DeepTutor

1. 两套运行时、两套鉴权、两套数据目录，部署和排错成本翻倍。
2. DeepTutor 的强项是完整课程生产流水线；豁然要的是课堂里的即时讲解。
3. 学生真正感知到的是“这次有没有讲懂我”，不是后台用了几个 agent。

## 上游归属

- LearnHarness：AGPL-3.0-only，本仓库的直接上游。
- DeepTutor：仅作能力与交互研究参考，未复制源代码。
