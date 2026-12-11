# 五线谱跟弹 · 音乐课考试复习

10 首考曲的视唱、识谱与跟弹练习。用浏览器打开本地静态服务即可使用。

## 复习操作

- 默认「乐谱」每行四小节，窄于 640 px 时每行两小节。点音符试听并定位，点空白只定位。播放时朱砂游标逐行跟随。「滚动」固定演奏线，左右拖动可回看或前进。
- 选择钢琴、人声或钢琴+人声。人声使用 Jennifer 唱名采样，包含逐样本响度补偿、辅音前置与连音包络。小钢琴可收起；电脑键盘 A S D F G H J K L 对应 C4 至 D5 的九个白键。
- 「预备拍」默认开启。按播放后先听一小节节拍，第一拍同时给出当前调的 do。空格播放或暂停，方向键 ← / → 或方括号前后一拍。「节拍器」控制正曲节拍，「音画校准」可微调游标偏移。
- 点「循环」，再依次点两个小节。同一小节点两次即可单小节循环；再点循环按钮清除。先调低 BPM，勾选「渐进 +5」，每完整练完一遍提高 5 BPM，直至原速。
- 固定唱名和首调唱名均可配合三档遮罩。「全显」用于学谱，「走到再现」跟随游标，也可悬停音符看答案，「纯谱模考」隐藏全部谱下唱名和八度点。
- 点曲名切曲，点曲名旁的标记在未练、练习中、已掌握之间轮换。标题统计已掌握曲数。进度、视图、遮罩、预备拍和琴键折叠状态均保存在当前浏览器。

## 快速开始

浏览器不允许 `file://` 页面读取本地 JSON 与音频，必须用本地服务器打开：

```bash
python3 serve.py 8000
# 然后访问 http://127.0.0.1:8000/
```

`serve.py` 只依赖标准库，补了 HTTP Range（Safari 拖动音频需要）与常见 MIME。

## 浏览器要求

- 需要支持 Web Audio、可选链与 `fetch` 的现代浏览器（Chrome / Edge / Safari 15 以上）。
- 发声依赖用户点击后才能启动音频（浏览器自动播放策略），第一次点播放即可。
- iOS 上未做专门适配；如需手机使用，建议先做真机验证。

## 目录结构

```
index.html          页面与全部样式
player.js           播放引擎：数据载入、谱面生成、排程、交互
audio.js            采样分析、延音与短混响
keyboard.js         小钢琴
bravura-subset.otf  五线谱字形子集（SIL OFL 1.1）
samples/piano.json    钢琴采样包（11 音，MP3）
samples/jennifer.json 唱名人声采样包（女声，GPL-3.0，C3–B5，36 音，96 kbps 单声道 MP3）
data/               曲目元数据、音符表、调号推断
docs/               截图
scripts/            采样获取与打包脚本（pack-samples.py）
serve.py            本地服务器
```

## 唱名人声（真人原声）

小钢琴与谱面播放可选三种音色：钢琴音、唱名人声、钢琴 + 唱名。人声是真人按 **Sotorrio 十二音唱名**每半音录一个音节，白键 `do re mi fa sol la ti`，黑键 `ga nu jur ki pe`——不是“升 do”，界面上标的就是唱出来的那个字。

| 音色 | 演唱者 | 音域 | 样本数 |
|---|---|---|---|
| jennifer（女声） | Jennifer，源仓库作者 Chengu Wang 的夫人，业余歌手 | C3–B5 | 36 |

采样源仓库：<https://github.com/wcgbg/solfege-samples>，GPL-3.0。本仓库将其切成单音 WAV（每音约 2 秒）并以 MIDI 音高编号，例如 `samples/jennifer.json` 的 61 号条目是女声在 C#4 唱的 `ga`。逐音实测基频偏差在 ±8 音分以内，详见 [docs/solfege.md](docs/solfege.md)。

因包含 GPL-3.0 采样，本仓库整体按 GPL-3.0 发布。独立使用自研代码时，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 数据格式

`data/pieces.json`

```json
{"pieces": [{"id": 3, "no": "03", "title": "箫", "source": "汉族童谣",
             "meter": "2/4", "bpb": 2, "bpm": 72, "beats": 56.0,
             "dur": 46.667, "bars": 28, "noteCount": 67, "lastBeat": 56.0}]}
```

`data/notes.json`：键是曲目 id 的字符串，值是音符数组，按起始拍升序。

```json
{"3": [{"p": 72, "s": 0, "d": 1.5, "bar": 0}]}
```

| 字段 | 含义 |
|---|---|
| `p` | MIDI 音高，60 为 C4，69 为 A4 |
| `s` | 起始拍，四分音符为 1 拍，从 0 起算 |
| `d` | 时值，单位拍 |
| `bar` | 小节号，从 0 起算 |

`data/keys.json` 给出每首的调（`tonic`、`mode`、`doPc`），用于首调唱名。缺省按 C 大调处理。

## 采样

钢琴采样包 `samples/piano.json` 覆盖 MIDI 45–75，每三个半音取一个采样，播放时就近取样并变速。女声采样包 `samples/jennifer.json` 覆盖 MIDI 48–83，使用 96 kbps 单声道 MP3。两种采样包均以 `application/json` 提供，避开 IDM 默认监听的二进制和音频下载类型。播放器按 MIDI 音高取出 Base64 字符串，还原包内音频字节后交给 Web Audio 解码。

可用 `scripts/fetch-solfege-samples.ps1 -Voice jennifer` 从上游重新获取按 MIDI 编号的 WAV 源文件。重建女声包需要 NumPy 和 lameenc。若无法安装 lameenc，可安装 SciPy 并改用 `--encode wav`，输出 22.05 kHz 单声道采样。

```bash
python scripts/pack-samples.py samples/piano mp3
python scripts/pack-samples.py samples/jennifer wav --encode mp3
```

采样包是纯 ASCII JSON，`format` 为 `mp3` 或 `wav`，`entries` 将 MIDI 音高映射到对应音频的 Base64 字符串。女声包的 `meta` 按 MIDI 音高记录起音时间、元音时间和归一化增益。MP3 包在 `peaks` 中记录源 WAV 的振幅峰值，用于解码后的起音校准。旧版二进制包可用 `python scripts/pack-samples.py --migrate samples/piano.bin` 转换为同级 JSON，脚本会保留源文件。

播放器通过 JSON 请求加载采样包。女声无可用采样时回退至钢琴。替换采样包或页面资源时，同步更新 `index.html`、`player.js` 和 `sw.js` 中的资源版本。

网页使用精简的 `bravura-subset.otf`。重建时，从 Bravura 上游获取完整源字体，安装 fontTools，然后运行 `python scripts/subset-bravura.py <源字体路径>`。

## 第三方许可

- 钢琴采样：Salamander Grand Piano，Alexander Holm 制作，CC BY 3.0。
- 谱号字形：Bravura，Steinberg Media Technologies，SIL Open Font License 1.1。
- 唱名采样：solfege-samples，GPL-3.0（随仓库分发；本仓库整体按 GPL-3.0 发布）。

详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 曲目版权

`data/` 中收录 10 首练习曲，其中《箫》《乃呦乃》《丰收之歌》《草原上》《采草莓》《风笛舞曲》为传统民歌或公有领域作品；《风中有朵雨做的云》《踏浪》《青年友谊圆舞曲》为现当代作品，版权归原作者及出版方所有，此处仅作为个人练习与教学演示的曲目数据，不构成再分发授权。若要商用或公开发行，请替换为公有领域曲目。

## 已知限制

- 谱面按单声部旋律排版，不处理多声部、反复记号的跳转。
- 符杠按「同一小节、同一拍、时值 ≤ 半拍且连续」自动生成；人为断开的连符（如四十六分音符的自由连法）不会保留。
- 休止符从旋律时间间隙推导，按小节分割。

## 开发校验

```bash
node --check audio.js
node --check player.js
node --check keyboard.js
```

调试参数可组合使用。`?debug=1` 输出谱面几何，`?auto=1` 验证播放排程，`?kittest=1` 检查换曲后的采样覆盖，`?ktest=1` 检查小钢琴音源，`?sync=1` 打开校准面板，`?at=8` 定位到第 8 拍（从 0 起算）。

## 致谢

谱面引擎与动画思路来自 1.0 版；唱名采样来自 [solfege-samples](https://github.com/wcgbg/solfege-samples)。
