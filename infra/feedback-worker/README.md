# Lyrae 用户反馈接收 Worker（`feedback.lyrae.top`）

配合客户端「设置 › 通用 › 帮助 › 反馈问题」使用：用户填写问题描述并可选勾选附带脱敏环境摘要和近期 `main.log` 后，由客户端提交到 `https://feedback.lyrae.top`，Worker 经 Cloudflare Email Sending（`env.EMAIL.send`）把正文和 `lyrae-main.log` 附件直接投递到仓库管理员已验证的收件邮箱。

## 为什么目标邮箱放 Secret

本仓库公开，管理员个人 Gmail 不进入 git 与代码；收件地址通过 Wrangler Secret `FEEDBACK_TO_EMAIL` 保存在 Cloudflare 服务端，且需提前在 Cloudflare **Email Routing** 中完成目标地址验证（Workers 免费版仅允许投递至账号内已验证的目标地址）。

## 部署步骤（管理员操作）

前提：已在 Cloudflare 账号为 `lyrae.top` 开启 **Email Routing**（并验证目标 Gmail）和 **Email Sending**（Status = Active）。

1. 进入本目录并登录 Cloudflare：
   ```bash
   cd infra/feedback-worker
   npx wrangler login
   ```
2. 写入收件 Gmail（必须已通过 Email Routing 目标验证）：
   ```bash
   npx wrangler secret put FEEDBACK_TO_EMAIL
   ```
3. 部署 Worker（`wrangler.toml` 已配置自定义域 `feedback.lyrae.top`）：
   ```bash
   npx wrangler deploy
   ```
4. 验证健康检查：
   ```bash
   curl -i https://feedback.lyrae.top/health
   ```
   应返回 `200` 与 `{"ok":true,"service":"lyrae-feedback-worker"}`。

## 本地单测

```bash
node --test infra/feedback-worker/test.mjs
```
