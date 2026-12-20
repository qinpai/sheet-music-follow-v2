# 五线谱跟弹 V3.6.2｜从 qinpai 仓库部署排行榜

从 V3.6.1 升级时，第 03、32 首的谱库有变更。请同步更新服务端和网页的两份 JSON 数据文件，保留原有成绩库和签名密钥。第 03 首的起音次数由 67 改为 65。

**给服务器负责人或 Agent**　请从 [qinpai/sheet-music-follow-v2](https://github.com/qinpai/sheet-music-follow-v2) 的 `main` 分支部署五线谱跟弹及视唱排行榜。沿用当前五线谱网站的 HTTPS 域名和访问路径。代码和安装脚本均在仓库里。直接从仓库更新，保留站点原路径、数据卷和签名密钥。完成后按第 4 节回报。

**升级影响**　V3.6.2 沿用评分版本 `sight-36`（旋律 70、节奏 20、完整性 10，DP 顺序对齐与整曲单调定调，主界面直达排行榜，原速模考结束后自愿提交上榜）。旧版 V3.4/V3.5 成绩缺少重算所需的逐音证据，无法换算或导入新榜。新服务自动在原 SQLite 库创建独立的 `sight36_best` 和 `sight36_tickets` 表，首次升级后新榜为空属于正常情况。旧分不再展示，保留撤回与原 30 天到期清理，旧票据 15 分钟过期。不要为清榜删除数据库。

## 1. 先确认现场

- 从现有反向代理或面板确认五线谱页面最终访问地址。若页面为 `https://example.org/music/?p=08`，应用目录为 `https://example.org/music/`。只有独占域名的应用才使用根路径。若无法确定，请向站点负责人确认完整网址。
- 需要能读取仓库，能在 Linux 上运行 Git、curl、Docker 和支持 `up --wait` 的 Docker Compose，能取得 `node:24-bookworm-slim` 镜像，并有本站的反向代理管理权限。仅能上传静态文件时无法启用共享榜。
- 检查端口、Compose 项目 `smf-practice` 和卷 `smf-practice-scores` 的归属。备份原站配置与原程序。已有榜单时先一致性备份数据库和签名密钥。若已有同名服务，安装可能直接替换现有容器，先确认升级和回滚方案。不要覆盖其他项目。

## 2. 从仓库更新并启动

在 Web 根目录外操作。以下两种方式任选一种，在同一个终端逐段执行，遇到失败先停下排查。

**首次部署或旧站没有 Git 工作区**　保留旧目录，克隆到新的私有目录。

```sh
git clone --branch main --single-branch https://github.com/qinpai/sheet-music-follow-v2.git smf-practice-v36 && cd smf-practice-v36
```

**已有仓库升级**　进入原仓库根目录，先检查当前分支、远端和工作区。

```sh
git branch --show-current
git remote -v
git status --short
git log -1 --format='%H %s'
```

记录原提交号用于回滚。确认当前分支为 `main`、工作区干净且 `origin` 指向 `qinpai/sheet-music-follow-v2` 后执行下列命令。若实际远端名称不同，替换为对应名称。有未提交改动、分支分叉或远端不符时，改用新目录克隆并核对现场差异，避免覆盖原站文件。

```sh
git pull --ff-only origin main
```

**核对新版本**　应看到本次实际提交号和 V3.6.2 版本标记。运行时文件、前端与服务端须来自同一次检出。

```sh
(
  set -eu
  git log -1 --format='%H %s'
  for f in .dockerignore index.html ranking.js intonation.js scoring.js server/ranking.cjs deploy/Dockerfile deploy/compose.yaml deploy/install.sh deploy/check.sh; do
    test -s "$f" || { echo "缺少 $f"; exit 1; }
  done
  grep -Fq 'scoring.js?v=20261220v362' index.html
  grep -Fq 'sight-36' scoring.js
  echo 'V3.6.2 前端标记和关键文件检查通过'
)
```

将示例网址替换成跳转后的实际 HTTPS 应用目录，保留子路径和尾斜杠，去掉文件名、曲号参数与锚点。只有整个网站都用于五线谱时才填根路径。升级时沿用原端口。先预览代理片段，确认域名、路径和端口无误。

```sh
SITE='https://example.org/music/'
PORT=8787
SMF_CHECK_ONLY=1 sh deploy/install.sh "$SITE" "$PORT"
```

执行安装并检查本机。即使外网使用子目录，本机检查也从根路径开始。

```sh
sh deploy/install.sh "$SITE" "$PORT" && sh deploy/check.sh "http://127.0.0.1:$PORT/"
```

## 3. 接入现有站点

安装脚本会生成 `deploy/site.inc` 和 `deploy/.env`，不会自动改动正在使用的网站。运行 `cat deploy/site.inc` 查看针对当前路径生成的 Nginx 配置。若原代理指向同一服务且路径、端口和规则均一致，直接验收即可。

1. 宿主机使用 Nginx 时，把生成的代理规则合并到对应 HTTPS 站点中，仅替换五线谱应用原有路由，保留原有鉴权、证书续期和其他业务。避免重复 location。子目录要保留尾斜杠，使外部 `/music/api/rank/board` 转发为内部 `/api/rank/board`。
2. 若使用宝塔、1Panel、Caddy 或容器网关，在实际管理入口做等价配置。另一容器的 127.0.0.1 指向它自身，需按现场网络配置可达的受控内网地址。不要公开后端端口、源码目录、.env、密钥或数据库。
3. 用可信的客户端地址覆盖 X-Real-IP，保留 Origin、X-Practice、Cookie 与 Set-Cookie。榜单接口禁用缓存和请求体日志。校验配置后平滑重载。仅在宿主机使用 systemd 管理 Nginx 时可执行 `sudo nginx -t && sudo systemctl reload nginx`。
4. 如果必须保留现有静态站，先同步同版前端资源，包含新增的 `scoring.js` 和新版 `sw.js`，仅代理应用下的 `api/rank/` 到后端 `/api/rank/`。详见仓库内 `deploy/HANDOFF.md`。无需修改 DNS 或证书。

## 4. 验收并回报

```sh
docker compose -f deploy/compose.yaml ps
sh deploy/check.sh "$SITE"
```

- 预期服务 `music` 为 healthy，本机与公网检查均输出 `OK: V3.6.2 page, scoring.js, ranking.js and sight-36 board. No scores posted.`。检查应用目录下的 `api/rank/board?piece=08`，响应应含 `"scheme":"sight-36"` 和 `rows` 数组。关闭旧标签页，核对资源版本 `20261220v362`。再用外网手机直接点击主界面顶栏的「🏆 排行榜」，确认可读榜，空榜也正常。复查同站其他业务。
- 上述检查只能证明页面、脚本和读榜可用。写入与撤回应由自愿参与者操作。在主界面点「模拟考试」选择「模考 → 原速（可上榜）→ 开始模考」，无伴奏唱完整曲，确认完成音符覆盖至少 80% 后，在报告页由本人填写昵称并勾选同意后提交。可用专门测试身份验证刷新和撤回。请勿代用户同意或自动向正式榜提交测试分。
- 遇到 502 检查网关到容器的连通性。读榜成功但开局 403 时核对真实 Origin 和 Cookie。日志可用 `docker compose -f deploy/compose.yaml logs --tail 80 music` 查看。
- 切换失败时恢复旧路由及原程序，校验后重载并复测。如果覆盖了旧容器，进入留存的旧版目录，或在原仓库用 `git worktree add --detach ../smf-rollback 原提交号` 检出升级前的提交并进入该目录。按原网址与端口重新执行安装及旧版验收脚本。回滚可能重新展示尚未过期的旧版音准成绩。保留 `smf-practice-scores` 卷及其中的 `best.sqlite`、`best.sqlite.key`，不要执行 `down -v`。
- **请回报** 实际上线网址、qinpai 提交号、容器状态、本机和公网检查结果、写入与撤回是否实测、其他页面是否正常、备份位置和回滚办法。未验证项请明确标注，不要发送用户数据、Cookie 或密钥。
