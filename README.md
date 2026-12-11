# 五线谱跟弹 · 线性滚动画布（v2）

把五线谱排成一行，演奏线固定在屏幕左侧，谱面从右往左匀速滚过；每个音符在穿过演奏线的瞬间发声并高亮，谱面下方同步显示唱名。用于跟弹练习与视唱。

这个仓库是 [sheet-music-follow](https://github.com/qinpai/sheet-music-follow)（1.0 版，逐小节换页）的 2.0 版：版式、发声、控制三部分重写，音频从预渲染的 mp3 换成逐音触发的采样合成。

![桌面](docs/preview-desktop.png)

## 功能

- **线性谱面**：整首排成一行，固定速度滚动，不再按小节换页；谱面横坐标与音符时值严格成正比。
- **逐音触发**：每个音符独立发声，时长来自乐谱时值，不再依赖预渲染音频；因此 BPM 可以随时改，0.5–2 倍速任意调。
- **唱名歌词**：每个音符下方标唱名（do re mi fa sol la ti），支持固定唱名与首调唱名两种模式，带上下八度点。
- **音画校准**：一条滑杆手动对齐声音与演奏线，值存在本机。
- **节拍器**：可开关，重拍音高不同，跟随当前 BPM 与拍号。
- **小钢琴**：C3–B5 键盘，点击与滑奏发声，随乐曲播放同步亮键，白键与黑键均标唱名，用于对音与找音。
- **演奏线拖动**：向左拖回到前一小节，向右拖快进，点一下直接定位；空格播放/暂停，`←`/`→` 或 `[`/`]` 前后一拍。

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
keyboard.js         小钢琴
bravura.otf         谱号字形（SIL OFL 1.1）
samples/piano/      钢琴采样，MIDI 音高命名（45.mp3 … 75.mp3）
samples/jennifer/   唱名人声（女声，GPL-3.0，C3–B5）
samples/chengu/     唱名人声（男声，GPL-3.0，C2–A5）
data/               曲目元数据、音符表、调号推断
docs/               截图
scripts/            采样获取等辅助脚本
serve.py            本地服务器
```

## 唱名人声（真人原声）

小钢琴与谱面播放可选三种音色：钢琴音、唱名人声、钢琴 + 唱名。人声是真人按 **Sotorrio 十二音唱名**每半音录一个音节，白键 `do re mi fa sol la ti`，黑键 `ga nu jur ki pe`——不是“升 do”，界面上标的就是唱出来的那个字。

| 音色 | 演唱者 | 音域 | 样本数 |
|---|---|---|---|
| jennifer（女声） | Jennifer，源仓库作者 Chengu Wang 的夫人，业余歌手 | C3–B5 | 36 |
| chengu（男声） | Chengu Wang，源仓库作者，程序员，非职业歌手 | C2–A5 | 46 |

采样源仓库：<https://github.com/wcgbg/solfege-samples>，GPL-3.0。本仓库将其切成单音 WAV（每音约 2 秒）并以 MIDI 音高命名，例如 `samples/jennifer/61.wav` 为女声在 C#4 唱的 `ga`。逐音实测基频偏差在 ±8 音分以内，详见 [docs/solfege.md](docs/solfege.md)。

因包含 GPL-3.0 采样，本仓库整体按 GPL-3.0 发布；若需 MIT 版本，删除 `samples/jennifer/` 与 `samples/chengu/` 即可。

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

钢琴采样直接放在 `samples/piano/`，命名规则是 MIDI 音高数字，采样点从 45 到 75、每三个半音一个，播放时按音高就近取样本并变速。

唱名人声（do re mi …）已随本仓库切分并打包在 `samples/jennifer/` 与 `samples/chengu/`，也可通过 `scripts/fetch-solfege-samples.ps1` 重新从上游获取。若删除这两个目录，页面仍可正常播放钢琴音色，人声按钮会自动兜底退回钢琴。

## 第三方许可

- 钢琴采样：Salamander Grand Piano，Alexander Holm 制作，CC BY 3.0。
- 谱号字形：Bravura，Steinberg Media Technologies，SIL Open Font License 1.1。
- 唱名采样：solfege-samples，GPL-3.0（随仓库分发；本仓库整体按 GPL-3.0 发布）。

详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 曲目版权

`data/` 中收录 10 首练习曲，其中《箫》《乃呦乃》《丰收之歌》《草原上》《采草莓》《风笛舞曲》为传统民歌或公有领域作品；《风中有朵雨做的云》《踏浪》《青年友谊圆舞曲》为现当代作品，版权归原作者及出版方所有，此处仅作为个人练习与教学演示的曲目数据，不构成再分发授权。若要商用或公开发行，请替换为公有领域曲目。

## 已知限制

- 谱面按单声部、单行排版；不处理跨行、多声部、反复记号的跳转。
- 符杠按「同一小节、同一拍、时值 ≤ 半拍且连续」自动生成；人为断开的连符（如四十六分音符的自由连法）不会保留。
- 休止符按缺拍补齐，画成简单折线，不区分四分/八分休止的形状。
- 手机适配未完成。

## 开发校验

```bash
node --check player.js
```

页面提供两个调试开关：`?debug=1` 在控制台输出谱面几何，`?auto=1` 自动跑一段播放并打印排程统计。

## 致谢

谱面引擎与动画思路来自 1.0 版；唱名采样来自 [solfege-samples](https://github.com/wcgbg/solfege-samples)。
