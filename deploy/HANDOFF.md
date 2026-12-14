# 给服务器维护者及其 Agent · 五线谱跟弹 V3.4.1

## 最短路径

已有域名和 HTTPS 时，无需申请新域名、独立数据库、登录系统或第三方接口。先从现有站点配置确认应用的**实际 HTTPS 地址和路径**。全站都用于本应用才能使用根路径。若是共享域名，保留已有应用路径和其他业务。以下命令在解压目录执行。

```sh
# 1. 可选。核对部署包的文件完整性
sha256sum -c SHA256SUMS
# 2. 把示例替换为实际应用地址，子路径也包含在内
sh deploy/install.sh https://music.example.org/
# 3. 先检查本机服务
sh deploy/check.sh http://127.0.0.1:8787/
```

启动脚本需要 Linux、Docker、支持 `up --wait` 的 Compose v2、可用的 Node 24 基础镜像或相应镜像源。它会构建单容器、挂载持久卷、等待健康检查，通过后生成 `deploy/site.inc` 和 `deploy/.env`。容器同时提供页面与 API。默认只把 8787 映射到宿主机回环地址，冲突时传第二个参数，例如 `sh deploy/install.sh https://example.org/music/ 18877`。单机单站点使用固定项目名 smf-practice 和卷 smf-practice-scores。多站点应各用独立项目、卷和端口。

**最后一步由现场 Agent 按实际代理完成。** 先备份现有站点路由，检查 `deploy/site.inc`，在对应 HTTPS server 中替换本应用原 location 或仅替换已有 location 内的代理指令。不要追加重复 location，不改证书、DNS、其他站点和已有访问限制。不要把 .env、数据库或整个解压目录暴露到 Web 根目录。若原应用用 /music/，应保留尾斜杠，/music 重定向到 /music/。证书续期和其他特例 location 不应被应用规则拦截。Nginx 通过 `nginx -t` 后再按本机方式平滑重载。宝塔、Caddy、1Panel 或容器网关可在原有配置中实现等价代理，宿主机回环地址对其他容器不可见，应按现场受控内网配置。

```sh
sh deploy/check.sh https://music.example.org/
```

公开检查只读，不会提交成绩。确认首页、ranking.js、榜单读取都返回正确内容。首个用户提交应由本人操作。发现异常恢复原路由和旧版页面，不删除数据卷。若只有静态托管，无后端进程或反向代理权限，请如实说明未启用排行榜，保留本地功能。不要将预览模式当成生产服务。

## 代理约定和可选方案

- 浏览器按页面相对路径请求 `api/rank/`，无需修改 JavaScript。代理应剥离应用前缀，给 Node 的路径为 `/api/rank/...`。若现有部署必须保留静态站，可仅代理该子路径，前端同步更新根目录的 index.html、全部运行 JS、字体、data 和 samples JSON 及许可文件，尤其是 ranking.js、intonation.js 和 sw.js。
- 反代必须**覆盖** `X-Real-IP`，使用可信的客户端地址，切勿原样透传浏览器提供的 IP 请求头。若前面有 CDN，只信任实际代理出口。保持同源 HTTPS，保留 Origin、Cookie、Set-Cookie、X-Practice。接口不可缓存或写请求体日志。不要让公网绕开代理直达 Node。
- 如果没有 Docker，使用支持 node:sqlite 的 Node.js，已在 22.14 测试，无 npm 运行依赖。创建仅服务用户可写的私有持久目录，在应用目录外设置 `SMF_DB=/var/lib/smf/best.sqlite`，设置 `SMF_ORIGIN=https://music.example.org`（仅协议和主机，非默认端口保留，不含子路径或尾斜杠），由进程管理器常驻运行 `node server/ranking.cjs`，可用 `PORT` 改默认 8787。不要设置 SMF_CONTAINER。首次启动在库旁生成 .key 文件，备份和升级须保留。
- 发布前可执行 `SMF_CHECK_ONLY=1 sh deploy/install.sh https://music.example.org/` 只校验 Compose 并输出代理片段。安装脚本将主机名转小写、移除默认端口 443，保留其他合法端口和原始路径大小写。测试环境可用 `node server/ranking.cjs --preview`，仅本机、内存库，访问 http://127.0.0.1:8787/。
- 旧缓存处理：对首页和 sw.js 使用重新验证，避免 CDN 忽略资源版本参数，不缓存 /api/rank/。更新后关闭所有旧页面再打开，检查版本 20261213v23。客户端临时强制手机布局可追加 ?ui=mobile。
- 旧版站点兼容与业务确认：保留原曲目，现当代及出处不详曲目的公开授权仍需站点负责人核实。上线前确认公开昵称规则、用户撤回渠道和日志/备份保留周期。

## 接口已经内置

| 相对接口 | 输入及效果 |
|---|---|
| GET api/rank/board?piece=08 | 返回 rows、count、mine。各曲独立，只展示前 20 条，同分并列 |
| POST api/rank/start | 仅传 piece。服务端返回 ticket 和有效期 ttlMs（毫秒），发起 15 分钟有效的一次性挑战，签发 HttpOnly、Secure、SameSite=Strict 的浏览器凭据。同浏览器新挑战替换旧挑战 |
| POST api/rank/submit | 仅允许 piece、ticket、name、consent=true、cents。cents 是按整曲音符顺序排列的整数音分偏差或 null。服务器重算，不接收客户端总分或录音 |
| POST api/rank/remove | 仅传 piece。撤回本浏览器在该曲的公开记录，同时取消本曲待提交的挑战，其他曲目不受影响 |

写入使用同源 JSON、X-Practice: 1 和有效 Cookie（初次 start 除外）。服务端校验曲号、数量、时长、覆盖率、昵称和票据。数据库写入与票据消费在同一事务完成，重复使用或并发重复提交只有第一次能成功。成绩表按浏览器和曲目唯一，分数更高才能覆盖并续期。同曲昵称先做 NFKC 归一化，英文字母不区分大小写。没有身份认证，换设备、清 Cookie、多人共用浏览器均会影响身份。生产库只存匿名标识、昵称、曲号、分数、时间及短期票据，不保存逐音数组或音频。30 天后的成绩从公开查询排除，每分钟清理过期项。

## 限制与运维

单进程按固定时间窗计数。每个 IP 每分钟最多 180 次接口访问，60 次开局、40 次提交。同浏览器每分钟最多 6 次开局、4 次提交。24 小时内同浏览器限 20 次、同 IP 限 300 次，同曲同昵称限 12 次有效提交计数。超过限制返回 429 与 Retry-After。请求体 4 KiB，待用凭证总数最多 5000，每曲最多 2000 个在榜身份。实际课堂可能共用公网 IP，请根据 429 监控调节。若遭到持续滥用，可在现有网关追加分路径限频和人机验证。参考 [OWASP API4](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/) 与 [Nginx 请求限频](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)。

限制计数在内存中，重启清空。单实例 SQLite 和这些配额适用于小型练习榜。多实例需共享限流状态和事务存储。服务端无法证明客户端音高数据来自真人，正式赛事需另加可信身份、审核与反作弊流程。

运维可用 `docker compose -f deploy/compose.yaml ps` 和 `docker compose -f deploy/compose.yaml logs --tail 80`。备份使用 SQLite 在线备份或停服后复制持久卷内数据库、WAL 文件和签名密钥，避免裸拷运行中的主库。更新时保留同一数据卷与签名密钥，避免带 -v 删除卷。浏览器清除 Cookie 后，撤回请求需由站点管理员单独核实处理。
