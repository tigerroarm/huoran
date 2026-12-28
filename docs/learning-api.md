# 学习 API

接口服务于单个学习空间。浏览器里的应用走同源请求，本机脚本也可连接回环地址。公开示范站拒绝个人接口。请在可信环境运行客户端，把访问控制放在部署入口。桌面版的内置服务还需要桌面端授权，不能拿普通请求直接访问。

## 读今天的计划

在仓库根目录启动个人网页版，再运行下面的只读示例。把端口改为本机服务实际使用的端口。

```bash
node --import tsx --input-type=module -e '
import { createLearningClient } from "./src/sdk/learning.ts";
const app = createLearningClient({ baseUrl: "http://127.0.0.1:3000" });
const today = await app.getHomeSnapshot({ minutes: 10, timeZone: "Asia/Shanghai" });
console.table(today.plan.map(({ title, kind, minutes }) => ({ title, kind, minutes })));
console.log(today.stats);
'
```

`GET /api/huoran/learning?view=home` 返回课程、知识点、计划和统计，不含完整题面或学生原始作答。不传 `view` 返回题目和错题历史。`minutes` 取 1 到 480，`timeZone` 使用 IANA 时区，`courseId` 限定课程。`scope` 默认只看在学课程，`archived` 只读归档，`all` 全部读取。归档课程不进日计划。

复习时用 `await app.getReviewSnapshot({ courseId, minutes: 15 })`，对应 `GET /api/huoran/learning?view=review`。`questions` 只含当前范围内的题面，`courseOptions` 列出全部在学课程的编号和名称，方便直接切课。响应不含答案、解题思路或错题历史。需要回看错题时再用 `getSnapshot`。

学生指定知识点时，调用 `await app.getReviewSnapshot({ courseId, focusTopicId, minutes: 5 })`。服务会先检查今日计划里有没有该知识点的题。即使五分钟内排不到它，也可以按同一套选题规则单独推荐一道。返回的 `focusTask` 可选，只有推荐题属于这个知识点、在当前课程范围内且可以练习时才会出现。专练不会改变 `plan` 或课程的每日时间预算。

## 核对近七天的新增掌握

用同一时区读取首页的 `stats.masteredWeek` 和 `GET /api/huoran/learning/mastery`。下面的示例沿用上文的客户端，按首次掌握时间从新到旧读取。

```ts
let offset: number | null = 0;
while (offset !== null) {
    const page = await app.getWeeklyMastery({ timeZone: "Asia/Shanghai", offset, limit: 10 });
    console.table(page.items.map(({ topicTitle, independentAt, variantAt, firstMasteredAt, stage }) =>
        ({ topicTitle, independentAt, variantAt, firstMasteredAt, stage })));
    offset = page.nextOffset;
}
```

`from` 和 `date` 是所选时区下的起止日期，含今天和前六个自然日。`total` 是窗口内首次达到稳定掌握的知识点总数，含已归档课程。传入 `courseId` 时只看这一门在学课程，课程不存在或已归档会返回 404。`offset` 默认 0，`limit` 默认 10，范围 1 到 50。`nextOffset` 为 `null` 时已经读完。收到进度更新或跨过午夜后，从第一页重读。

`independentAt`、`variantAt` 和 `firstMasteredAt` 以毫秒记录首次掌握所依据的独立答对、变式通过和延迟复习通过时间。旧档缺少可靠依据时，前两项可能省略。`stage`、`activeErrors` 和可选的 `dueAt` 描述当前状态。后来答错或重新掌握，都不会让同一个知识点重复计数。接口只读，不返回题号、选项、答案或学生思路。

### 订正和解决

学生独立订正一道错题后，知识点和师生报告里的 `activeErrors` 会减少。它只统计最近一次做错后还没有独立做对的原题。借助提示、查看答案和 24 小时内重复作答都不能算独立订正。

首页和复习页的 `stats.openErrors` 还包括已订正、等待巩固的题。对应知识点通过变式和延迟复习、达到稳定掌握时，错题记录才带有 `resolvedAt`。这时这道题算已解决。暂停题不参与这两项统计。

`resolvedAt` 取这道题最近一次答错之后，所在知识点第一次通过稳定掌握检查的时间。同一知识点的另一道题后来做错，只会让知识点回到练习阶段，旧题保留原来的解决时间。再次做错原题才会重新打开它。暂停或恢复题目时，系统按仍然有效的作答重新计算。

## 备考日历

给在学课程设置目标日期后，调用 `await app.getExamAgenda(courseId, { minutes: 15, timeZone: "Asia/Shanghai" })`。对应的只读接口是 `GET /api/huoran/learning/agenda?courseId=…&minutes=15&timeZone=Asia%2FShanghai`。

今天的安排和同一课程、同一预算的首页计划一致。明天起按课程日常时长预排，最多展示含今天在内的 31 个自然日。每个知识点只列下一步。`conditionalOn` 列出要先通过检查的知识点，`unplaced` 说明哪些任务暂时排不下。学生作答后再查询，就能看到调整后的安排。目标日期已过时，`status` 为 `past`。课程已归档或未设置目标日期时，接口返回 409。

## 排课策略

`GET /api/huoran/learning/policy` 读取当前设置。`POST` 到同一地址会替换整份设置，传 `{}` 恢复默认。下面的调用会写入当前学习空间，使用前可先用 `getPolicy()` 保留原设置。

```ts
await app.setPolicy({
  maxTasks: 3,
  examSprintDays: 10,
  taskMinutes: { repair: 3, review: 4, learn: 12 },
  prerequisiteStages: ["independent", "transfer", "mastered"],
});
```

最多安排 1 到 100 项任务，考前冲刺窗口为 0 到 180 天。每种任务可设为 1 到 120 分钟，可选类型有 `review`、`repair`、`variant`、`learn`、`check`。前置阶段是允许进入新课的阶段清单。时长还会受今日总预算和课程预算限制。策略不能调整答题得分和延迟复习的七天门槛。

## 课程与题目

`POST /api/huoran/learning` 接收带 `action` 的 JSON。字段与返回类型见[学习契约](../src/core/learning.ts)，[本地客户端](../src/sdk/learning.ts)提供相同的操作。时间戳由服务端记录，选项下标从 0 开始。

| 操作 | 请求要点 |
| --- | --- |
| 创建、更新和归档 | `create` 提交课程与知识点。`update` 提交目标、考试日期和分钟数。`archive` 提交课程 ID 和 `archived` 布尔值 |
| 导入课程包 | `import` 的 `pack` 可以是导数 `"calculus"`、欧姆定律 `"ohms-law"`、二分查找 `"binary-search"`，或[版本 1 课程包对象](../src/core/course-pack.ts)。每次导入会创建新副本。知识点按前置顺序排列，最多 200 个，整包最多 2000 题 |
| 继续内置课 | `await app.send({ action: "continue-course", pack: "ohms-law" })` 返回 `courseId` 和 `courseState`。三门内置课都支持。首次添加为 `created`，继续在学课为 `active`，仅剩归档课为 `archived`。不会自动恢复归档或导入试玩结果 |
| 请求新题 | `generate` 提交 `topicId`，可选同一知识点的 `variantOf`。仅在确认按自查建议练习时额外传 `selfCheckAttemptId` |
| 暂停和恢复 | `pause-question` 提交 `questionId` 和布尔值 `paused`。SDK 使用 `await app.setQuestionPaused(questionId, true)` 暂停，传 `false` 恢复 |
| 练习 | `start` 提交 `questionId`，返回 `sessionId`。`hint`、`reference`、`solution` 和 `answer` 使用该会话。提交时附 `choice` 和可选的 `reasoning` |
| 模拟考 | `exam-start` 按课程创建或恢复未交卷试卷。`exam-save` 逐题锁定。`exam-submit` 交卷。`exam-get` 读取指定试卷。`exam-refresh` 仅刷新未交卷且尚未锁定答案的试卷 |

重新打开练习时，`start` 可额外返回 `priorAssistance`。它只描述此刻已有的帮助记录，取值为 `hint`、`solution` 或 `repeat`，没有时省略。开始练习不会返回答案、解法或以前的选择。提交时仍由服务端按最新证据判定。前端仅在同一题号、同一未交会话内恢复标签页里的草稿，不自动提交。

课程包可为单选题提供 `errorPatterns`，与 `options` 逐项对应。正确项和无法判断错因的选项填空字符串，其他项用不超过 60 个字符的中文短语，如“漏乘内层导数”。只有答错后，作答记录才会返回所选项的 `errorPattern`。这个标签描述选项可能对应的误区，不能证明学生一定这样想过。

模型生成的题目缺少标签时，练习和模拟考会在交卷后尝试使用该错项的完整中文短评。超过 60 个字符的解释、没有具体原因的常见提示不参与归类。题库原文、导入题包与已有答题记录保持原样。

主动指定 `variantOf` 时，出题器会把原题最近一次尚未独立订正的错误标签随题干发给所选模型，不附带作答历史或私人思路。新错项没有标签时不沿用旧标签。借提示答对后仍可针对上次的错因练习。

还没锁定任何答案时，可用 `exam-refresh`（SDK 为 `refreshExam(examId)`）更新试卷。服务端将新题追加在末尾，保留原来的 `examId`、题号、顺序和开始时间。题库没有变化时原样返回。已有锁定答案或已交卷时，刷新请求返回 HTTP 409 和 `code: "exam_changed"`。

`answer`、`exam-save` 以及讲义和对话随堂题的作答都支持可选布尔字段 `guessed`。例如 `await app.answer(sessionId, 0, { guessed: true })`。这个标记由学生在提交前选择，锁题之后不能修改。仅查看解析时不传入。服务端依然按选项计算正误。猜测会保留 `guessed: true`，没有其他帮助时返回 `assistance: "guess"`，同时用过提示、解法或近期重做时保留对应的帮助类型。只有 `assistance: "none"` 才是独立作答。

`exam-save` 和 `exam-submit` 可带上当前窗口看到的题数 `expectedQuestionCount`。SDK 分别通过 `saveExamAnswer` 的输入字段和 `submitExam` 的选项传入。题数变化时返回 HTTP 409 和 `code: "exam_changed"`。保留本地草稿，用 `exam-get` 重取试卷，核对后再提交。刷新不产生作答证据或分数，交卷前也不会显示批改结果。

同一会话重复提交相同选择不会产生第二条记录。重做从新会话开始，24 小时内的同题重做不会计为独立答对。考试按锁定时刻记录证据，交卷前不返回该卷分数。`GET /api/huoran/learning/exams?courseId=…&offset=0&limit=10` 仅返回该课程已交卷的摘要。

展开解法前调用 `await app.viewMistake(questionId, "solution")`，展开历史时用 `"history"`。对应的请求为 `{ action: "view-mistake", questionId, section }`。收到 `{ viewed: true }` 后再展示内容。服务端只接受学生实际答错过的题，按历史里能看到的内容区分提示和答案。明确打开成绩单时调用 `await app.getExam(examId, { openReport: true })`。同步进度时省略该选项。未交卷、只读成绩列表或读取错题列表都不会记为看过答案。

查看时间由服务端记录，24 小时内重练同题不计独立作答。锁定之后再看不会改写之前的答案。查看本身不产生作答、分数或活跃天数，也不改变间隔复习日期。首页、复习和备考日历会优先选择可以独立练习的题目。模拟考锁定答案、交卷揭晓已作答的题目后，各有 24 小时的重做窗口。未交练习里用过帮助的原题，隔天重开仍带有帮助记录，需要先提交这次练习，再间隔至少 24 小时独立重做。

学习档案版本 7 增加了题目内容索引。同一知识点内，题干和选项内容相同的题共用一份练习依据。选项换序、常见排版变化、换了提示或参考答案都不会产生新的变式。系统保留每道题原来的选项顺序和判分。未提交的练习始终记得自己用过的帮助，其他等价题和模拟考按查看时刻继承 24 小时。首次用新版打开个人课程时，服务会在同一事务内建立索引，重算存在重复题的知识点。旧版程序无法写入升级后的档案，升级前可用备份工具保留副本。

学习进度发生变化时，个人服务通过已有的 `GET /api/events` 连接发送 `learning-changed`。数据只含空对象。收到通知或重新连接时，按当前课程和时间重新读取计划，保留正在作答的题目与草稿。

同一会话已在另一窗口提交时，修改选择、提交不同思路或请求帮助会返回 HTTP 409 和 `code: "session_closed"`。保留学生的草稿，等本人确认后重新 `start`。原文版本过期也会返回 409，但不会携带这个错误码。

### 数值题的本地验算

模型给精确求值题附上 `calculation` 时，服务端会按有理数精确计算这个算式和每个选项。选项不能重值，算式必须唯一匹配模型标出的答案。可用整数、有限小数、科学计数法、分数、括号、四则运算和绝对值不超过 32 的整数次幂。单位要统一写进题干。出现不支持的表达式、范围超限、重值或答案不一致时，接口返回 HTTP 422，这道题不会入库。

这项检查只能确认算式与答案相符。模型可能列错算式，或没有提供算式。涉及近似值、单位换算、函数和不同写法的辨析题沿用普通题目检查。验算式只在出题时使用，不出现在课程包和学生的练习数据里。

## 暂停有疑问的题

学生确认后发送命令，响应为 `{ questionId, paused }`。重复暂停保留第一次暂停的时间。完整快照和复习快照里，题目的 `pausedAt` 为服务端记录的毫秒时间戳，字段不存在表示可用。读取错题历史、检查已提交的思路和查看旧卷都不改变暂停状态。

暂停时，练习开题、请求帮助、提交新的练习答案或以该题为原题生成变式会返回 HTTP 409。新试卷和导出的课程包跳过暂停题。已创建的试卷保留原题、题号和评分规则，包括未交卷的试卷。刷新空白卷只会追加可用的新题。

已暂停的题不参与错题统计、掌握判断和复习安排。某个知识点的题全部暂停时，日计划会留出时间给其他内容，备考日历在 `unplaced` 里说明原因。恢复后按原始作答时间重新计算进度，不增加作答记录，也不清除已经看过解法的记录。

## 检查已提交的思路

学生明确同意后，调用 `await app.reviewReasoning(attemptId)`，或向 `POST /api/huoran/learning/reasoning` 发送 `{ "attemptId": "…" }`。只接受已批改且留有思路的作答编号。首次检查时会将本题、选项、学生的选择、思路、参考答案和解析发给当前文字模型。课程目标、其他作答和学习档案不参与这次请求。

返回值的 `review` 包含 `judgment`、`feedback` 和 `nextStep`。判定值 `sound`、`concept` 和 `calculation` 分别表示思路成立、概念或方法有误、计算或执行时出现疏漏。`insufficient` 表示还需要学生补充理由。`reference` 表示题目或参考解法需要核对。题库判分保持原样，评语不会替代作答证据。

已有评语保存在该次作答的 `reasoningReview` 字段。再次请求会返回 `cached: true`，不重复调用模型。没有可用模型且无缓存时返回 503。不要在预取或后台刷新时调用检查接口。

学生确认使用眼前的自查建议出题后，调用 `app.send({ action: "generate", topicId, variantOf: questionId, selfCheckAttemptId: attemptId })`。该作答须属于指定原题和知识点，已选对且批阅判定为 `concept`。只提交编号，服务端从当前学习空间读取 `nextStep`。发给模型的数据包含这条建议、原题题干、课程名、目标、知识点和相关教材摘录，不附带作答编号、学生作答、评语正文或历史错因标签。普通变式不读取这条建议。

新题必须有一个与正确答案不同的干扰项及对应的错因。模型给出精确数值算式时，本机同时核对正确和易混方法的计算结果与选项。核对用的下标和算式不会写入题库。检查不保证自然语言题意和解法正确。模型无法区分两种方法或算式与选项矛盾时返回 422，保留原作答和评语。

## 教材定位

从 `GET /api/huoran/materials?id=…` 的响应顶层读取 `sourceRevision`。用 `POST /api/huoran/materials/outline` 取得大纲后，创建课程时可提交 `course.sourceId`、该次大纲返回的 `course.sourceRevision` 和 `course.topicAnchors`。每项包含标题 `title` 和从 1 开始的原文行号 `line`。版本已变化时返回 409，重新取得大纲后再提交。

知识点和练习的 `materialRef` 包含 `id`、`line`、`revision` 和可选的 `page`、`focus`。长行的 `focus` 指向当前版本原文里实际命中的词，采用从零开始的 UTF-16 区间 `[start, end)`，最多 160 个码元。显示原文时先核对版本，旧记录没有区间时仍可按行查看。作答期间点开原文要先调用 `app.reference(sessionId)`，成功后按使用提示计。请求只接收会话编号，返回服务端记录的定位，不含题解。交卷后可直接查阅。导出课程包会移除这些本地定位。

## 在本机统计学习结果

在项目根目录运行 `node scripts/learning-outcomes.mjs --time-zone Asia/Shanghai`。默认读取当前学习空间，用 `--data` 可以指定备份恢复后的目录。脚本只读本地文件，输出的 JSON 只有汇总和计算口径。没有可靠记录的指标会带上原因。

最近七天新增掌握按知识点首次通过计算。延迟复习正确率统计相隔至少七天的独立复习。第七天回访只看首次学习日期加七天的那个本地自然日。例如，周一开始学习，下周一又做题或提问，就算回访。这个指标要等下周一结束后才有结果。单个学习空间的记录无法说明全体学生的留存率。

学习档案从版本 6 起支持暂停。`sources.learning` 的 `pausedQuestions` 和 `pausedExcludedAttempts` 分别给出暂停题数和暂时排除的作答数。掌握和延迟复习指标只依据当前可用的题目。学生当日确实做过的题即使后来暂停，仍计入回访。已发生的模型费用也保留。

最近七天的模型费用按本地价格表估算，以美元显示。除聊天和聊天提取外，脚本也读取 `huoran/model-usage.jsonl`，计入出题、检查思路、从资料提取大纲、生成讲义目录和章节的调用。模型已经返回用量时，即使题目未通过校验，这次调用仍会计入。旧版本缺失的日志无法补算。

先看 `sources.modelUsage` 和 `metrics.weeklyModelCost` 的覆盖情况。订阅调用单独计数，缺少报价或用量时会标出原因。每个新掌握知识点的费用用当周可计价的金额除以首次掌握数，分母为零时留空。这个数只能用来观察变化，实际扣费以服务商的账单为准。

个人版示范课摘要里的「本机首课记录」可以导出 `huoran-first-lesson.json`。运行 `node scripts/learning-outcomes.mjs --first-lesson ./huoran-first-lesson.json` 可核对这个浏览器从首次打开到提交三题的耗时。文件仅含格式版本和打开、开始、完成三个时刻。没有导入文件时，脚本不会从聊天日期推算首课耗时。`completionRate` 是当前样本是否提交完三题的 0 或 1，无法代表所有学生的完成率。

## 分享和备份

`GET /api/huoran/learning/pack?courseId=…` 导出课程内容，包括题目、答案和解析，不含作答历史。分享前请核对课程目标和来源引用。课程包是数据文件，不会执行脚本。

`GET /api/huoran/learning/coaching?courseId=…` 返回课程报告与本地教师建议。交换时仅发送单独的 `report` 文件。教师反馈由学生预览后用 `POST` 提交 `action`（`save` 或 `remove`）、`courseId` 和 `feedback`。报告和建议的结构见[交换契约](../src/core/course-coaching.ts)。文件不验证作者身份，分享前请确认收件人。

完整迁移请用[备份工具](huoran-backup.md)。学习库保留 SQLite 事务记录，旧数据库首次打开时自动升级。
