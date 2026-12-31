# 离线语音学习

安装路径：豁然完整客户端或个人实例 → 设置 → 服务商 → 语音输入 → 离线语音。按需下载中文或英文听写包，点「使用」切换引擎；中文朗读包下载后用于中文板书。无需语音 API Key。不支持的环境继续沿用原有输入选项。

- 语音识别：TinyASR 单线程 WebAssembly、16 kHz 单声道、中文简体和英文两种模式；录音最长一分钟，停下后走完整语境识别。文字只进入当前草稿，检查需要后手动提交；没有自动发送。
- 板书：Mili-TTS 苏晴声线，24 kHz 本机合成。按页朗读、暂停、继续、停止；只读取当前可见板书，不念隐藏答案。英文或未安装 Mili 时保留系统本机语音（不使用联网声音）。
- 模型在个人实例的数据目录 `local-voice-v1`，不写 app 安装目录，不随安装包捆绑。首次下载从固定官方资源地址读取；校验完整 SHA-256 和文件长度，不接受第三方 URL、任意命令或未验证文件。更新上游模型要有新的哈希与回归。下载失败或模型损坏不会自动走网络听写；选择「切换回原语音输入」才重新启用原设置。
- 模型资源通过当前个人实例的受保护同源 API 读取，计算在浏览器 Web Worker 内完成。音频、识别内容、朗读内容不会上传到下载站、ASR/TTS 云服务或模型端点。提交给导师仍按现有模型配置发送学生明确确认的文字。
- 公开轻量演示站无法读写个人模型包。麦克风权限仍由操作系统和浏览器管理，取消/导航停止录音和识别。

## 参考与许可证

| 项目 | 决策 |
| --- | --- |
| [StudyPal](https://github.com/zjmdong/studypal/tree/f79d28a805375fe49b964867749d3df701f0ffd2) (Apache-2.0) | 借鉴“对准卡点→说出问题→短反馈”、分层语音设计，不引入摄像头、常开唤醒、视觉调用或其云语音链。 |
| [any-tts](https://github.com/Rheosoph/any-tts/tree/39154d2174185665c7b7e8e47eec7063e5a09b7e) (MIT/Apache-2.0) | 通用多模型 Rust/Candle 方案有价值，但各模型许可不同（例如 Voxtral 非商用），需要更大模型/额外原生构建。此次不内置。 |
| [mili-tts](https://github.com/kevinzhow/mili-tts/tree/282c72b7036ad3311f74d39c0bf25f82ee751164) (Apache-2.0) | 官方公开演示版 WebAssembly，苏晴 Q8_0 与 yomi Q4_1。采用单线程 SIMD 版、官方生成的 JS glue；独立实现 App 适配。代码、模型、声音开放许可，见 [NOTICE](licenses/mili-tts-NOTICE.txt) 及 [Apache-2.0](licenses/local-voice-Apache-2.0.txt)。 |
| [TinyASR](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) (Apache-2.0，包含模型) | 官方 WebAssembly + 简体中文/英文模型 + Silero VAD (MIT)。参照公开接口独立适配，保留原项目和模型归属。训练数据主要来自 YODAS v3 (CC BY 3.0)，上游有各来源说明。 |

官方运行时资产由 `src/server/local-voice.ts` 固定版本、大小和 SHA-256。TinyASR 使用经过实际逐文件校验的不可变 Git commit 地址；Mili 官方演示资源为内容哈希命名，若上游移除旧文件，安装会明确失败而不是静默换模型。初次下载约中文 ASR 39 MiB、英文 ASR 35 MiB（共用 VAD/运行时），中文 TTS 11 MiB。实测使用预训练合成声音，不等于真实学生语音准确率测评。显式点击朗读或录音才开始执行。

## 测试

`node --import tsx --test tests/local-voice.test.ts` 测试模型包安全边界、拒绝未经确认的资源和录音内存上限。真实运行验证（需要网络下载官方固定资产和 Chromium）：

```sh
npm run build
CHROME_PATH=/path/to/chromium node scripts/smoke-local-voice.mjs --wav /path/to/mandarin-fixture.wav --out /tmp/huoran-voice
```

脚本运行隔离的私人工作区，实际安装模型、在真实浏览器触发录音和本机音频播放，检验主输入、圈选答疑、复述草稿、取消和零模型请求；可用 `--cache` 指向已通过校验的模型目录测试离线重启。使用录制好的测试语音，不读取用户文件或系统麦克风。常规 CI 保留原构建和原白板浏览器测试；语音相关变更时 Linux 额外运行固定模型下载、真实合成后识别的自检与生产浏览器语音验收。非语音改动不会重复下载模型。
