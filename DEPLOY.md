# 部署说明

这是一个纯静态站点，把这个目录整体放到服务器上，用任意静态服务器指到 `index.html` 即可。

## 本地或服务器上起服务

```bash
cd sheet-music-follow-v2
python3 serve.py 8000
# 浏览器打开 http://<服务器地址>:8000/
```

`serve.py` 只依赖 Python 标准库，支持 Range 请求（Safari 拖动音频需要）。

部署时随站点发布 `samples/piano.json` 和 `samples/jennifer.json`，设置 `Content-Type: application/json`，避开 IDM 默认监听的二进制和音频下载类型。更新采样时，可用 `scripts/pack-samples.py` 将 MIDI 音高命名的原始文件重新打包，命令见 [README.md](README.md#采样)。

## Nginx

```nginx
server {
    listen 80;
    server_name 你的域名;
    root /var/www/sheet-music-follow-v2;
    index index.html;

    # JSON 采样包的类型和缓存
    location ~* ^/samples/.*\.json$ {
        types { application/json json; }
        expires 30d;
        add_header Cache-Control "public";
    }

    # 散装音频、字体和图片的缓存
    location ~* \.(wav|mp3|otf|png)$ {
        default_type application/octet-stream;
        expires 30d;
        add_header Cache-Control "public";
    }
}
```

必须用 `http://` 或 `https://` 打开。直接双击 `index.html`（`file://`）时，浏览器不允许 `fetch` 读取同目录的 JSON 与音频，页面会空白。

## 体积

- 钢琴 JSON 包约 1.1 MB，女声 JSON 包约 7.4 MB（未启用 HTTP 压缩）
- 首次需要对应音色时加载钢琴包（11 音）或女声包（36 音）

## 许可（务必保留）

- 人声采样 jennifer：GPL-3.0，演唱者 Jennifer，来源 <https://github.com/wcgbg/solfege-samples>
- 本项目整体按 GPL-3.0 发布，`LICENSE` 必须随站点保留
- 钢琴采样：Salamander，CC BY 3.0；字形：Bravura，SIL OFL 1.1；详见 `THIRD-PARTY-NOTICES.md`

## 数据来源

曲目为公开出版物中的简谱旋律（儿歌、民歌、经典曲目），只按单声部旋律转录，用于跟弹练习。若权利人认为不妥，在 `data/pieces.json` 与 `data/notes.json` 中按 `no` 删除对应曲目即可。
