# 第三方许可

本仓库中不属于 MIT 许可的部分列在下面。代码（`index.html`、`player.js`、`keyboard.js`、`serve.py`）按根目录 `LICENSE` 的 MIT 条款授权。

## 钢琴采样 · `samples/piano/`

- 作品：Salamander Grand Piano
- 作者：Alexander Holm
- 许可：Creative Commons Attribution 3.0（CC BY 3.0）
- 来源：<https://archive.org/details/SalamanderGrandPianoV3>
- 改动：从原始采样中挑出 45–75 之间的 11 个音，转成 mp3；页面播放时按音高变速播放。未改动音色本身。

## 谱号字形 · `bravura.otf`

- 作品：Bravura
- 作者：Steinberg Media Technologies GmbH
- 许可：SIL Open Font License 1.1
- 来源：<https://github.com/steinbergmedia/bravura>
- 说明：本仓库只把该字体用于渲染高音谱号，字体名未改动。OFL 全文见 <https://scripts.sil.org/OFL>。

## 唱名人声采样 · `samples/jennifer/`、`samples/chengu/`

- 作品：solfege-samples
- 作者：wcgbg
- 许可：GNU General Public License v3.0
- 来源：<https://github.com/wcgbg/solfege-samples>
- 说明：**不随本仓库分发**。GPL-3.0 与 MIT 不兼容，仓库只提供 `scripts/fetch-solfege-samples.ps1` 供使用者从上游自行获取。获取后该目录中的音频受 GPL-3.0 约束，与本仓库的 MIT 代码分别授权。

## 曲目数据 · `data/`

曲目为练习用的简谱旋律，来源见 `data/pieces.json` 的 `source` 字段。其中传统民歌与公有领域作品可自由使用；现当代作品（《风中有朵雨做的云》《踏浪》《青年友谊圆舞曲》）版权归原作者及出版方所有，仅作个人练习与教学演示之用，随仓库分发不构成对这些作品的授权。

## 依赖

页面不加载任何第三方 JavaScript 库或 CDN，音频与数据全部来自本仓库文件。

## 唱名人声采样 jennifer / chengu

- 来源：<https://github.com/wcgbg/solfege-samples>（Sotorrio 十二音唱名）
- 演唱者：Jennifer（女声，C3–B5）、Chengu Wang（男声，C2–A5）
- 原许可：GPL-3.0
- 本仓库处理：从上游音阶录音按每音约 2 秒切分为单音 WAV，以 MIDI 音高编号命名，未改变音高与内容
- 因该采样为 GPL-3.0，本仓库整体以 GPL-3.0 发布（见 LICENSE）
