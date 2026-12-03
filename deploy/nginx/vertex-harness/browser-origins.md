# 成员 HTTPS 入口与原有 HTTP 登录

成员在现有浏览器中打开部署的 HTTPS 地址，使用本人的邮箱或账号名登录。启用新账号名注册后，首次输入可用的新用户名就会创建账号并登录。请保存首次登录时显示的随机初始密码。登录后可以在个人设置中修改密码和绑定本人的 Poisson 凭据。已有账号使用原邮箱或用户名及其密码登录。两个地址访问同一应用和数据库。原 HTTP 地址仍可访问普通工作区和该成员有权查看的聊天记录。选择 HTTPS 入口可以保护这次传输；成员应始终使用 HTTPS 输入个人密码和 Poisson 凭据，在 HTTP 上使用过的 Multica 密码可在 HTTPS 下更换。

## 配置同一实例

将示例中的域名和 IP 替换为部署的 HTTPS 域名和原有 HTTP 入口。两个来源都按完整协议、主机和端口匹配。两个主机名必须不同，因为浏览器在同一主机的端口之间共享 cookie。

```dotenv
FRONTEND_ORIGIN=https://members.example.org
MULTICA_PUBLIC_URL=https://members.example.org
MULTICA_APP_URL=https://members.example.org
MULTICA_AUTH_MODE=password
MULTICA_ALLOW_HTTP_PASSWORD_LOGIN=true
MULTICA_HTTP_PASSWORD_ORIGIN=http://192.0.2.10:3000
CORS_ALLOWED_ORIGINS=https://members.example.org,http://192.0.2.10:3000
```

保留部署原有的生产认证、账户加密和查询配置，`COOKIE_DOMAIN` 留空。浏览器使用同源相对 API 和 WebSocket 地址，`NEXT_PUBLIC_API_URL`、`NEXT_PUBLIC_WS_URL` 留空。Next 服务端继续使用已有的 `REMOTE_API_URL` 转发。仅启用 HTTPS 时，移除 HTTP 来源并关闭 HTTP 登录开关。

公网 nginx 在每次请求上覆写 `Host`、`X-Forwarded-Host` 和 `X-Forwarded-Proto`。常规 HTTP 请求以及 `/auth`、`/api` 通过 Next 转发给后端。`/ws`、`/collab` 和 `/api/daemon/ws` 由 nginx 直接转发。后端的 `MULTICA_TRUSTED_PROXIES` 必须精确匹配实际转发请求的受信任地址（当前浏览器 API 路径为 Next 容器的 `/32`）。保留 nginx 的来源网络白名单、回环发布的上游端口，并限制其他工作负载直接访问 Next 和后端。受信任地址发生变化时须同步配置。

`/api/config` 在指定的 HTTP 地址报告可用的普通登录。HTTPS 登录下发带 Secure 的仅主机 cookie，HTTP 登录只在指定的普通入口使用非 Secure cookie。两者均使用 SameSite=Strict，认证 cookie 使用 HttpOnly。只有从可信 HTTPS 入口登录的浏览器会话可绑定本人凭据并在聊天中启用个人查询。
