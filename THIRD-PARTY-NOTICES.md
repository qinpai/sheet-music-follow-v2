# 第三方许可

因包含 GPL-3.0 唱名人声采样，本仓库整体按根目录 `LICENSE` 的 GPL-3.0 条款发布。独立使用自研代码（`index.html`、`player.js`、`keyboard.js`、`serve.py`）时，可按 MIT 协议使用，须剔除 `samples/jennifer.json` 及重新获取的散装女声采样。第三方素材许可列在下面。

## 钢琴采样 · `samples/piano.json`

- 作品：Salamander Grand Piano
- 作者：Alexander Holm
- 许可：Creative Commons Attribution 3.0（CC BY 3.0）
- 来源：<https://archive.org/details/SalamanderGrandPianoV3>
- 改动：从原始采样中挑出 45–75 之间的 11 个音，转成 mp3；页面播放时按音高变速播放。未改动音色本身。

## 五线谱字形 · `bravura-subset.otf`

- 作品：Bravura
- 作者：Steinberg Media Technologies GmbH
- 许可：SIL Open Font License 1.1
- 来源：<https://github.com/steinbergmedia/bravura>
- 说明：精简子集使用独立字体名 StudyScore，保留原作者和许可信息。子集包含页面使用的谱号、拍号、全音符符头、符尾、变音记号和休止符。OFL 全文见 <https://scripts.sil.org/OFL>。

## 唱名人声采样 · `samples/jennifer.json`

- 作品：solfege-samples（Sotorrio 十二音唱名）
- 作者与演唱者：wcgbg；Jennifer（女声，C3–B5，36 音）
- 许可：GNU General Public License v3.0（GPL-3.0）
- 来源：<https://github.com/wcgbg/solfege-samples>
- 处理与分发：将上游音阶录音切成按 MIDI 编号的单音，再编码为 96 kbps 单声道 MP3 并打包成 JSON。仓库整体以 GPL-3.0 发布（见 `LICENSE`）。另提供 `scripts/fetch-solfege-samples.ps1` 供重新获取源录音。

## 曲目数据 · `data/`

曲目为练习用的简谱旋律，来源见 `data/pieces.json` 的 `source` 字段。第 32 首《未署名乐曲》出处不详，传统曲目的具体谱本也应单独核对。现当代作品（《风中有朵雨做的云》《踏浪》《青年友谊圆舞曲》）版权归原作者及出版方所有，仅作个人练习与教学演示之用，随仓库分发不构成对这些作品的授权。

## 依赖

页面不加载任何第三方 JavaScript 库或 CDN，音频与数据全部来自本仓库文件。

`scripts/pack-samples.py` 将钢琴 MP3 和从女声 WAV 转码得到的 MP3 编码为 Base64，分别写入静态 `.json` 采样包。采样包以 `application/json` 提供，包内采样沿用上述许可。
