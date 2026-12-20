# 部署说明

## 含综合视唱榜的部署

V3.6.2 修订了第 03、32 首的谱面。《箫》改为 65 次起音。先更新排行榜服务的 `data/pieces.json`、`data/notes.json` 并重启服务，再同步相同版本的网页和离线缓存。评分协议沿用 `sight-36`，保留 V3.6.1 的榜单和签名密钥。升级前备份原卷和签名密钥。

请直接从仓库部署，按[从 qinpai 仓库部署综合视唱榜](deploy/QINPAI.md)选择首次克隆或已有仓库更新。接口细节见[服务器交接与部署](deploy/HANDOFF.md)。拉取代码后仍需运行安装脚本重建服务，并分别检查本机与公网。应用已内置同域接口和 SQLite 数据层。单机可用 `sh deploy/install.sh https://你的实际域名/` 启动完整应用，再将现有 HTTPS 站点的应用路径代理至该服务。脚本不会自动改动正在使用的反向代理、证书、DNS 或备案信息。

仅发布静态资源时，曲谱、唱名、麦克风和本地分数可用，无法共享排行榜。公开目录只放页面与运行资源、LICENSE、THIRD-PARTY-NOTICES.md，避免暴露代码仓库、服务端源码和任何数据库文件。

## 仅本机静态预览

```bash
cd sheet-music-follow-v2
python3 serve.py 8000
# 仅本机访问 http://127.0.0.1:8000/
```

`serve.py` 只监听本机回环地址，支持 Range 请求。手机或其他电脑访问时请用配置了 HTTPS 的静态站点。下方示例只展示文件和缓存配置，公网使用时还要配置 TLS 或放在 HTTPS 反向代理之后。

部署时随站点发布 `samples/piano.json` 和 `samples/jennifer.json`，设置 `Content-Type: application/json`，避开 IDM 默认监听的二进制和音频下载类型。更新采样时，可用 `scripts/pack-samples.py` 将 MIDI 音高命名的原始文件重新打包，命令见 [README.md](README.md#采样)。

## 仅静态部署的 Nginx 示例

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

- 未压缩的钢琴 JSON 包为 1,066,252 字节（11 音），女声包为 1,024,984 字节（36 音）。
- 页面预取部分音色并优先解码本曲需要的采样。设备报告节流或内存不超过 4 GB 时，减少后台解码。离线服务会分别尝试缓存两包，任一包失败仍可安装核心资源。首次使用需联网，只有已缓存的资源能离线使用。
- 更新前同步检查 `index.html` 和 `sw.js` 的资源版本，采样另需同步 `player.js` 的版本号。关闭所有旧页面后重新打开，核对新版本并断网复测。

## 许可（务必保留）

- 人声采样 jennifer：GPL-3.0，演唱者 Jennifer，来源 <https://github.com/wcgbg/solfege-samples>
- 本项目整体按 GPL-3.0 发布，`LICENSE` 必须随站点保留
- 钢琴采样：Salamander，CC BY 3.0；字形：Bravura，SIL OFL 1.1；详见 `THIRD-PARTY-NOTICES.md`

## 数据来源

公开发布前逐曲核对来源和授权。移除曲目时同时更新 `data/pieces.json`、`data/keys.json` 和 `data/notes.json`。音符表用数字 id 的字符串作键，例如曲号 03 对应键 `"3"`。同步调整默认曲目、缓存版本和测试样例。
