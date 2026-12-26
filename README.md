# 大话骰 · 酒吧色盅联机版 (Liar's Dice)

支持 **2–6 人** 实时联机的手机端大话骰小游戏，基于 **Node.js + Express + Socket.IO** 构建，开箱即用，可直接部署到 **Render**。

## 核心特性

- **双模式支持（建房时可选，房主在大厅可随时切换）**
  - **完整回合叫点模式**：轮流叫点、开盅质疑、自动高亮算牌与输赢/罚酒统计。
  - **面对面纯电子色盅模式**：线下口头叫点，手机负责摇骰子、按住偷看、一键全员同步开盅，并自带开盅点算条（点选 1–6 及飞/斋立即统计全桌数量）。
- **经典酒吧大话骰规则**
  - 每人 **5 颗骰子**，默认 **1 点万能（飞）**。
  - 叫 **斋** 或直接叫 **1 点** 后，1 点失去万能效果（从飞转斋同数量起即可叫）。
  - **斋变回飞（+2 规则）**：叫斋后，数量 **至少 +2** 可变回非斋（飞）。
  - 不淘汰，记录每名玩家的罚酒次数（🍺）。
- **沉浸式色盅交互与音效**
  - **手机摇一摇**：支持 `DeviceMotionEvent`（兼容 iOS 授权弹窗与 Android 震动反馈），晃动手机实时触发色盅晃动与清脆骰子碰撞声；桌面端或未授权时可直接点击色盅/按钮摇骰。
  - **按住偷看**：按住色盅掀起一角偷看自己的 5 颗骰子，松手自动盖回，防止旁边朋友偷窥。
  - **Web Audio 实时合成音效**：零外部音频文件依赖，弱网秒响，支持一键静音。
  - **4 位房号 + 邀请链接 + 断线自动重连**。

## 本地运行与测试

```bash
npm install
npm test
npm start
```

默认监听 `http://localhost:3000`（可通过环境变量 `PORT` 覆盖）。

## 部署到 Render（通过 GitHub）

项目根目录已包含 [`render.yaml`](./render.yaml)（Render Blueprint 配置）：

1. 将本项目推送到你的 GitHub 仓库。
2. 登录 [Render Dashboard](https://dashboard.render.com/)，点击 **New +** → **Blueprint**（或 **Web Service**）。
3. 选择你的 GitHub 仓库：
   - 若选 **Blueprint**：Render 会自动读取 `render.yaml` 并完成配置，点击 **Apply** 即可。
   - 若手动选 **Web Service**：
     - **Runtime**: `Node`
     - **Build Command**: `npm install`
     - **Start Command**: `npm start`
     - **Health Check Path**: `/health`
4. 部署完成后，Render 会自动提供 **HTTPS** 域名（iOS 手机的「摇一摇」传感器要求 HTTPS，部署到 Render 后即可在 iPhone Safari / Chrome 上直接授权使用）。
