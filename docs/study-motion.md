# 学习中的微动效

本次只改善两个已有、反复使用的学习控件和一个真实的状态提示。不改变豁然的纸墨主题、字体、课程逻辑、学习证据和页面跳转方式。

| 参考 | 采用的方式 |
| --- | --- |
| [Motion](https://github.com/motiondivision/motion)（项目已依赖，MIT，[layout animation](https://motion.dev/docs/react-layout-animations)） | 课程知识点的「全部 / 待处理 / 已掌握」和复习时长，使用 160ms 的选中底板移动。即时更新实际选择和筛选结果；只移动底板，不移动文字。各段控独立 layout ID，不跨组件串动。 |
| [Animate UI](https://github.com/imskyleen/animate-ui)、[Bézier Easing](https://github.com/gre/bezier-easing) | 参考内聚分段控件的反馈及缓动方式，采用豁然已有的 `cubic-bezier(.2,.8,.2,1)`，不增加新包。 |
| [NumberFlow](https://github.com/barvian/number-flow) | 数字滚动适合展示变化量，但学习进度要直读、不能延迟，因此保留准确计数，只对复习队列已经确认完成的条目提供短促的进度线。进度不代表答对率或掌握程度；答错同样是完成本题。进入新复习轮，从新轮实际进度直接起步，不借用上一轮的动效。 |
| [dnd-kit](https://github.com/clauderic/dnd-kit) | 只有真实重排工作流才使用拖拽。复习队列受学习计划控制，不因视觉需要擅自定义重排。 |
| [Liquid Glass React](https://github.com/rdev/liquid-glass-react)、[React Bits](https://github.com/DavidHDev/react-bits)、[Magic UI](https://github.com/magicuidesign/magicui) | 只观察组件思路，不引入折射、持续背景动画、发光、滚动数字等与阅读无关的效果。 |
| [Impeccable](https://github.com/pbakaus/impeccable)、[Bleed](https://github.com/anomalyco/bleed) | 参考“先批评真实页面、再精修”的方法。保持现有设计规范和实际浏览器证据，不安装额外全局 Skill，也不把项目代码或真实学习资料传到设计服务。 |

以上仅参考公开项目和官方使用说明，未复制外部组件源码。唯一直接使用的第三方接口是现有 MIT Motion 依赖，没有新增网络或模型请求。减弱动效按系统 `prefers-reduced-motion` 即时切换，SSR 或不可读取设置时保持静态；[Motion accessibility](https://motion.dev/docs/react-accessibility) 是实现参考。键盘焦点、`aria-pressed`、真实 `progressbar` 均不依赖动画完成。

## 实际验证

`node scripts/smoke-study-motion.mjs --out /tmp/huoran-study-motion` 运行生产构建、使用一次性独立学习档案，通过本地真实学习接口导入三知识点课程、登记错题、真实提交作答，全程无密钥无模型调用。双主题、1280×800 / 1440×900 / 1920×1080 / 860×800 均检查段控标签/命中区稳定和真实变换帧，采集课程列表和复习截图；再验证键盘选择、实时切换系统减弱动效、真实完成数、重做新轮静态清零、空筛选。CI Linux 平台运行此检查并上传截图和逐帧几何数据。若已有前一生产构建，可用 `HUORAN_MOTION_BASELINE_ROOT=/path/to/baseline node scripts/smoke-study-motion.mjs --out /tmp/huoran-study-motion-before` 对照。

此变更没有加入背景任务、实时搜索、耗时任务分步状态，也不改变白板、设置或首页。
