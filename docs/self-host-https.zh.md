# 内网部署与 HTTPS

适用于部署在公司服务器上、只给内部使用的情况，服务器通常同时有公网 IP 和内网 IP，没有域名。
`docker-compose.proxy.yml` 在整套服务前放一个 nginx，用内网 IP 提供 HTTPS：

| 端口 | 内容 |
| --- | --- |
| 443 | Multica。浏览器的 `/ws`、`/collab`（文档实时协作）和守护进程的 `/api/daemon/ws` 这三个 WebSocket 由 nginx 直接转给后端 |
| 80 | 跳转到 443 |

## 只监听内网地址

Docker 映射端口时会绕过宿主机防火墙（ufw、firewalld 都拦不住），所以端口绑在哪个地址上，决定了它是否暴露到公网：

- nginx 的端口默认绑在 `PROXY_HOST`，也就是内网 IP，公网 IP 上什么都不监听。
- 前端、后端的端口只绑 `127.0.0.1`，只有 nginx 能访问。
- 不要把任何端口改成 `0.0.0.0`。云安全组再额外拦掉公网入站，作为第二道防线。

## 1. 配置

在 `.env` 里写上（以内网 IP `10.0.0.5` 为例）：

```sh
MULTICA_ADDONS=proxy                    # 本页的 nginx
PROXY_HOST=10.0.0.5                     # 内网 IP（或内网主机名，此时另设 PROXY_BIND=10.0.0.5）
FRONTEND_ORIGIN=https://10.0.0.5
MULTICA_PUBLIC_URL=https://10.0.0.5
```

```sh
make selfhost-build
```

不用 `make` 时：`docker compose -f docker-compose.selfhost.yml -f docker-compose.proxy.yml up -d`。

宿主机端口可以用 `PROXY_HTTP_PORT`、`PROXY_HTTPS_PORT` 改；改了 HTTPS 端口，上面的地址里要带上端口。

运行时主机改用新地址：`multica setup self-host --server-url https://10.0.0.5 --app-url https://10.0.0.5`，然后重启守护进程。
运行时主机要能访问服务器的内网 IP；不在同一内网的机器先接入 VPN。

文档实时协作（可选）的开法和上游一样，在 `.env` 里再加两行，然后重新执行 `make selfhost-build`：

```sh
COLLAB_SECRET=<openssl rand -hex 32 的输出>
COMPOSE_PROFILES=collab
```

两行要一起设。`collab` 不是附加件，不要写进 `MULTICA_ADDONS`。浏览器连的是 `/collab`，nginx 把它和 `/ws` 一样直接转给后端，
再由后端转给 collab 服务，本页不需要别的配置。用 `make selfhost-build-mirror` 构建时，collab 镜像同样走国内镜像源。

两个默认值，一般不用改：

- 其他电脑上的命令行用浏览器登录时，回调地址是那台电脑自己的内网 IP。上游从 v0.14.0 起默认拒绝这种地址，
  二开默认放开（`ALLOW_PRIVATE_CLI_CALLBACK=true`，见 [`fork-deployment.zh.md`](./fork-deployment.zh.md)）。
  想恢复上游的默认就在 `.env` 里设成 `false`，其他电脑改用 `multica login --token`。
- 后端按客户端地址限流（登录验证码每个地址每分钟 5 次）。请求经 nginx 和前端容器转发后，后端看到的都是容器地址，
  所以本附加件默认信任 Docker 的网段：`RATE_LIMIT_TRUSTED_PROXIES=172.16.0.0/12`，让后端改读 nginx 记下的客户端地址。
  compose 网络不在这个网段（`docker network inspect` 可查），或办公网与它重叠时，在 `.env` 里改成实际的容器网段；
  否则所有人会共用同一份限额。

## 2. 证书

证书文件在 `PROXY_CERT_DIR`（默认 `data/proxy-certs/`，不进仓库），`PROXY_TLS` 二选一：

- **`selfsigned`（默认）**：首次启动生成一个私有 CA（`ca.pem`，十年有效），再用它给 `PROXY_HOST` 签发服务器证书。
  客户端信任一次 `ca.pem` 即可；以后换地址只重签服务器证书，不用重新分发。`ca-key.pem` 是 CA 私钥，不要外传。
- **`provided`**：用公司内部 CA 签发的证书。把 `fullchain.pem`（服务器证书在前、中间证书在后）和 `privkey.pem`
  放进证书目录，证书要包含 `PROXY_HOST`（IP 地址写在 SAN 的 IP 项里）。换证书后执行 `docker compose ... restart proxy`。

## 3. 让客户端信任自签 CA

只有 `selfsigned` 需要。把服务器上的 `data/proxy-certs/ca.pem` 拷到客户端：

| 客户端 | 做法 |
| --- | --- |
| Linux（含 WSL）运行时 | `sudo cp ca.pem /usr/local/share/ca-certificates/multica.crt && sudo update-ca-certificates`；守护进程、`git`、`curl` 都认 |
| Windows 运行时 | 管理员 PowerShell：`Import-Certificate -FilePath ca.pem -CertStoreLocation Cert:\LocalMachine\Root`；Git for Windows 还要 `git config --global http.sslBackend schannel` |
| macOS | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ca.pem` |
| 浏览器 | 一般跟随系统；Firefox 在 设置 → 隐私与安全 → 证书 → 导入 |

WSL 和 Windows 的证书库是分开的，两边都要装。改完重启守护进程。

## 4. 检查

```sh
curl --cacert data/proxy-certs/ca.pem https://10.0.0.5/health          # Multica 后端
curl -m 5 https://<公网 IP>/health                                    # 应连不上
```

浏览器里打开 Multica 后，开发者工具 → 网络 → WS 里 `/ws` 应为 `101`；开了实时协作时，打开一篇文档，`/collab` 也应为 `101`。
