# 唱名与人声采样对照

本页说明界面上的唱名、谱面下方的唱名、以及采样库真人唱的每个音，三者如何一一对应。

## 采样库用的是 Sotorrio 十二音唱名

人声采样库（`wcgbg/solfege-samples`）按 Sotorrio 十二音唱名每个半音录一个音节：

| 相对 do 的半音 | 唱名 | 简谱/音名常见的另一种写法 |
|---|---|---|
| 0 | do | 1（C） |
| 1 | ga | #1（#C，升 do） |
| 2 | re | 2（D） |
| 3 | nu | #2（#D，升 re） |
| 4 | mi | 3（E） |
| 5 | fa | 4（F） |
| 6 | jur | #4（#F，升 fa） |
| 7 | sol | 5（G） |
| 8 | ki | #5（#G，升 sol） |
| 9 | la | 6（A） |
| 10 | pe | #6（A#/Bb，升 la） |
| 11 | ti | 7（B） |

因此黑键按下去唱出来的是 `ga/nu/jur/ki/pe`，不是“升 do”。界面与谱面都按这张表出名字，标出来的字与唱出来的字一致。

## 原音是谁

| 音色 | 演唱者 | 音域 | 样本数 | 说明 |
|---|---|---|---|---|
| `jennifer`（女声） | Jennifer（源仓库作者 Chengu Wang 的夫人，业余歌手） | C3–B5（MIDI 48–83） | 36 | 每个半音一个音节，共三个八度 |

采样源仓库：<https://github.com/wcgbg/solfege-samples>（GPL-3.0）。发布版将单音编码为 96 kbps 单声道 MP3，按 MIDI 音高打包到 `samples/jennifer.json`，其中 61 号条目是 Jennifer 在 C#4 唱的 `ga`。

## 许可

- 人声采样：GPL-3.0，随仓库发布，见 `THIRD-PARTY-NOTICES.md`。
- 本仓库整体按 GPL-3.0 发布。独立使用自研代码时，见 `THIRD-PARTY-NOTICES.md`。

## 音准核对

2026-12-10 用自相关逐文件测基频：`jennifer` 48–83 号样本与十二平均律偏差在 ±8 音分以内；钢琴采样偏差在 ±9 音分以内。发音时按“同音高直接取样本”，只有超出音域才用 `playbackRate` 移调，因此 BPM 变化不会改变音高。
