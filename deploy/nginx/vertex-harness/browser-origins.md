# 成员登录与 HTTPS 入口

成员可以从任意 IP 打开 Multica 登录页。注册和验证码登录接受 `poissonsoft.com`、`hustcad.com` 两个邮箱域。首次登录时输入完整邮箱和验证码。已有密码的账号完成邮箱验证后，也可以用完整邮箱和原密码登录。单独获准的测试账号只能用原密码登录。

打开域名的 HTTP 地址或原来的 `:3000` 链接时，浏览器会转到同一页面的 HTTPS 地址，并保留查询参数。成员在 HTTPS 页面登录、访问自己的工作区和聊天记录，也可以在个人设置中修改密码或绑定 Poisson 凭据。

## 部署配置

将示例中的域名替换为部署的 HTTPS 域名。站点的 [Compose 配置](../../../docker-compose.vertex-harness.yml) 设置注册、验证码和账号访问的邮箱范围。部署方可在私有 `.env` 的 `MULTICA_PASSWORD_EXCEPTIONS` 中填写已有测试账号的完整邮箱，多个地址用逗号分隔。这些账号需要已经开通密码登录。

```dotenv
FRONTEND_ORIGIN=https://members.example.org
MULTICA_PUBLIC_URL=https://members.example.org
MULTICA_APP_URL=https://members.example.org
MULTICA_AUTH_MODE=password-email
MULTICA_ALLOW_HTTP_PASSWORD_LOGIN=false
MULTICA_HTTP_PASSWORD_ORIGIN=
CORS_ALLOWED_ORIGINS=https://members.example.org
```

保留部署原有的生产认证、账户加密和查询配置，`COOKIE_DOMAIN` 留空。浏览器使用同源相对 API 和 WebSocket 地址，`NEXT_PUBLIC_API_URL`、`NEXT_PUBLIC_WS_URL` 留空。Next 服务端继续使用已有的 `REMOTE_API_URL` 转发。

公网 nginx 在每次请求上覆写 `Host`、`X-Forwarded-Host` 和 `X-Forwarded-Proto`。常规 HTTP 请求以及 `/auth`、`/api` 通过 Next 转发给后端。`/ws`、`/collab` 和 `/api/daemon/ws` 由 nginx 直接转发。后端的 `MULTICA_TRUSTED_PROXIES` 只应包含实际转发请求的可信代理地址或网段。上游端口只在宿主机回环地址发布，并限制其他工作负载直接访问 Next 和后端。受信任地址发生变化时须同步配置。

HTTPS 登录下发带有 `Secure`、`HttpOnly` 和 `SameSite=Strict` 属性的认证 cookie，作用域为当前主机。只有从可信 HTTPS 入口登录的浏览器会话可绑定本人凭据并在聊天中启用个人查询。
