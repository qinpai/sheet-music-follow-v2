# 五线谱跟弹 V3.4.1｜从 qinpai 仓库部署排行榜

**给服务器负责人或 Agent**　请从 [qinpai/sheet-music-follow-v2](https://github.com/qinpai/sheet-music-follow-v2) 的 `main` 分支部署五线谱跟弹及共享音准排行榜。沿用当前五线谱网站的 HTTPS 域名和访问路径。代码和安装脚本均在仓库里，只需这份文档，无需另行接收安装包或开发接口。

## 1. 先确认现场

- 从现有反向代理或面板确认五线谱页面最终访问地址。若页面为 `https://example.org/music/?p=08`，应用目录为 `https://example.org/music/`。只有独占域名的应用才使用根路径。若无法确定，请向站点负责人确认完整网址。
- 需要能读取仓库，能在 Linux 上运行 Git、curl、Docker 和支持 `up --wait` 的 Docker Compose，能取得 `node:24-bookworm-slim` 镜像，并有本站的反向代理管理权限。仅能上传静态文件时无法启用共享榜。
- 检查端口、Compose 项目 `smf-practice` 和卷 `smf-practice-scores` 的归属。备份原站配置与原程序。已有榜单时先一致性备份数据库和签名密钥。若已有同名服务，安装可能直接替换现有容器，先确认升级和回滚方案。不要覆盖其他项目。

## 2. 获取源码并启动

在 Web 根目录外的私有发布目录执行。首次使用新的空目录，保留旧站目录。若服务器已同步本次发布，可直接进入对应仓库根目录，从 `git log` 开始。以下命令在同一终端内逐段执行，任一步失败都先停止排查。

```sh
git clone --branch main --single-branch --depth 1 https://github.com/qinpai/sheet-music-follow-v2.git smf-v3.4.1 && cd smf-v3.4.1
```

```sh
git log -1 --format='%H %s'
git status --short
cat deploy/HANDOFF.md
```

核实提交确实包含 V3.4.1，工作区没有待覆盖的本地改动。若仍是旧版或缺少下列文件，请等待代码同步。以 qinpai 的实际提交号为准。

```sh
(
  set -eu
  for f in .dockerignore index.html ranking.js intonation.js server/ranking.cjs deploy/Dockerfile deploy/compose.yaml deploy/install.sh deploy/check.sh; do
    test -s "$f" || { echo "缺少 $f"; exit 1; }
  done
  grep -Fq 'ranking.js?v=20261213v23' index.html || { echo '请核对前端版本'; exit 1; }
  echo 'V3.4.1 前端标记和关键文件检查通过'
)
```

替换下面的示例网址。保留子目录和尾斜杠，端口被其他服务占用时换成可用端口。第一段只校验 Compose 并预览代理配置。

```sh
SITE='https://example.org/music/'
PORT=8787
SMF_CHECK_ONLY=1 sh deploy/install.sh "$SITE" "$PORT"
```

核对预览中的路径后，用一条命令构建、启动并检查本机服务。容器同时提供前端、API 和 SQLite 存储。

```sh
sh deploy/install.sh "$SITE" "$PORT" && sh deploy/check.sh "http://127.0.0.1:$PORT/"
```

## 3. 接入现有站点

安装脚本会生成 `deploy/site.inc` 和 `deploy/.env`，不会自动改动正在使用的网站。运行 `cat deploy/site.inc` 查看针对当前路径生成的 Nginx 配置。

1. 宿主机使用 Nginx 时，把生成的代理规则合并到对应 HTTPS 站点中，仅替换五线谱应用原有路由，保留原有鉴权、证书续期和其他业务。避免重复 location。子目录要保留尾斜杠，使外部 `/music/api/rank/board` 转发为内部 `/api/rank/board`。
2. 若使用宝塔、1Panel、Caddy 或容器网关，在实际管理入口做等价配置。另一容器的 127.0.0.1 指向它自身，需按现场网络配置可达的受控内网地址。不要公开后端端口、源码目录、.env、密钥或数据库。
3. 用可信的客户端地址覆盖 X-Real-IP，保留 Origin、X-Practice、Cookie 与 Set-Cookie。榜单接口禁用缓存和请求体日志。校验配置后平滑重载。仅在宿主机使用 systemd 管理 Nginx 时可执行 `sudo nginx -t && sudo systemctl reload nginx`。
4. 如果必须保留现有静态站，先同步同版前端资源，仅代理应用下的 `api/rank/` 到后端 `/api/rank/`。详见仓库内 `deploy/HANDOFF.md`。无需修改 DNS 或证书。

## 4. 验收并回报

```sh
docker compose -f deploy/compose.yaml ps
sh deploy/check.sh "$SITE"
```

- 预期服务 `music` 为 healthy，本机与公网检查均输出 `OK: V3.4.1 page, ranking.js and public read API. No scores posted.`。再用外网手机打开「功能 → 排行榜与挑战」，确认可读榜，空榜也正常。复查同站其他业务。
- 上述检查只能证明页面、脚本和读榜可用。写入与撤回应由自愿参与者操作。点击「开麦挑战本曲」，完整唱完且有效覆盖至少 80%，本人填写昵称并勾选同意后提交。可用专门测试身份验证刷新和撤回。请勿代用户同意或自动向正式榜提交测试分。
- 遇到 502 检查网关到容器的连通性。读榜成功但开局 403 时核对真实 Origin 和 Cookie。日志可用 `docker compose -f deploy/compose.yaml logs --tail 80 music` 查看。
- 切换失败时恢复旧路由及原程序，校验后重载并复测。如果覆盖了旧容器，按旧版代码与原端口恢复服务。保留 `smf-practice-scores` 卷及其中的 `best.sqlite`、`best.sqlite.key`，不要执行 `down -v`。
- **请回报** 实际上线网址、qinpai 提交号、容器状态、本机和公网检查结果、写入与撤回是否实测、其他页面是否正常、备份位置和回滚办法。未验证项请明确标注，不要发送用户数据、Cookie 或密钥。
