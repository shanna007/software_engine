# 会话签发与撤销模板

- `createSessionStore({secret, ttlMs})`；
- `issue(userId)` 生成带签名的令牌；
- `verify(token)` 校验签名、过期与撤销名单；
- `revoke(token)` 让令牌立即失效。
