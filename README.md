# dsh-plugin-feed-image-url

DeepSeek Harness 插件包（bundle）：把聊天里的内联图片按 SHA-256 去重上传到 FeedBox 的 `/feed/upload` 接口，之后发给模型的是公开 URL，而不是几 MB 的 base64 data URL。

## 安装

包发布在 npm 上：`@lityouyou/dsh-plugin-feed-image-url`（公开）。

在 DSH 的插件管理（Plugin Manager）里按包名安装该 bundle；安装会一次完成包安装与 bundle 选择，并自动插入 `feed-image-url` 插件行（默认启用）。安装后插件页应显示“FeedBox 图片外链”标题、对应描述与图标。

确认生效：

1. 调用 `feed_image_url`，`action=status` 返回 endpoint、TTL 与缓存文件路径；
2. 发一张图片后再看 `status`：`stats.imagesRewritten` 增长，`recent` 里出现 `rewrite` 事件。

开发调试时也可以直接安装本仓库目录（本地目录安装链接的是工作区，不走 npm）。

## 为什么需要它

Harness 每次构造模型请求时都会重新序列化整段对话，所以同一张截图会在一轮又一轮的请求里以 base64 反复出现。本插件挂接宿主进程的出站 `fetch`，找出请求体里的图片分片，让每张不同的图片只上传一次（磁盘上的 SHA-256 缓存），然后把公开 URL 替换进去：

```
data:image/png;base64,iVBORw0…   ->   https://filebox.transmission2.eu.org/2026/12/01/<hash>.png
```

第一轮之后图片几乎不再产生额外开销：缓存命中时不会发生任何网络请求；临近过期的链接会被重新上传，而不是继续复用。

## 接口约定（实现见 `lib/upload.js`）

`POST /feed/upload`，`Content-Type: multipart/form-data`

| 字段 | 取值 |
| --- | --- |
| `file` | JPG / PNG / WebP / GIF / AVIF，不超过 20 MB |
| `ttl` | `3`、`12`、`24` 或 `68`（小时） |

成功返回：`{ ok: true, url, key, hash, format, size, width, height, ttlHours, createdAt, expiresAt, deduped }`。
失败返回：`{ ok: false, error }`，状态码 400（参数错误或图片损坏）、413（超过 20 MB）或 415（格式不支持）。同一天重复上传同一张图片会直接返回先前的 URL，并带上 `deduped: true`。

## 配置

安装后打开侧边栏的 **插件（Plugins）** 页，进入 **FeedBox 图片外链**，页面中间的配置区即可修改全部选项：总开关、改写策略、上传接口与有效期、代理、缓存上限、agent 工具开关。保存后立即生效，不需要重启，也不需要手动编辑 `cordis.patch.yml`；写入的是配置覆盖层，具体值会自动落到当前 profile 的补丁文件中。

插件包自带的 `cordis.patch.yml` 只负责插入 `feed-image-url` 这一行并给出默认值。所有键都是可选的，上层补丁仍可只覆盖其中一个值，而不必重写整段配置；`cache.file` 属于启动期配置，改它会让插件行重启一次，因此不在设置页展示。

```yaml
- id: feed-image-url
  config:
    enabled: true
    rewrite:
      enabled: true            # 设为 false 时保留工具，但不再改写模型请求
      maxImageBytes: 20971520  # 与接口一致的 20 MB 上限
      maxImagesPerBody: 32
      timeoutMs: 90000
      anthropicSource: true    # 同时改写 Anthropic source.type=base64 图片块
    upload:
      endpoint: https://page1.jerryyang.eu.org/feed/upload
      ttlHours: 24             # 3 | 12 | 24 | 68
      direct: true
      proxy: ""                # 例如 http://127.0.0.1:7890
      timeoutMs: 60000
    cache:
      file: ""                 # 默认 <DSH_HOME>/feed-image-url/cache.json
      failureTtlMs: 600000
      maxEntries: 5000
    tool:
      enabled: true
```

## 工具

`feed_image_url`（供 agent 调用）：

- `action=status` — 返回 endpoint、ttl、改写计数、缓存数量以及最近 24 条事件。
- `action=upload` 配合 `path` — 上传一张本地图片，返回 `{ ok, url, hash, expiresAt, deduped }`。
- `action=clear_failures` — 清除已记住的上传失败记录。

## 失败行为

每一步改写都是 fail-open（失败即放行）：接口不可达、上传被拒、图片过大或超时，都会保留原始内联图片，因此上传服务故障不会中断模型请求。一次失败会在 `cache.failureTtlMs` 内被记住，下一轮不会再次等待超时。

## 文件结构

- `index.js` — 插件注册（Config、工具 + fetch 改写）。
- `client.js` — 插件页配置界面（`plugins.bundle.config`，经 `configForms` 写入）。
- `lib/rewrite.js` — 纯函数式的请求体扫描/改写，覆盖 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 的图片分片。
- `lib/fetch-patch.js` — 全局 `fetch` 包装。
- `lib/egress.js` — 缓存查询、并发去重、直连/代理传输回退。
- `lib/upload.js` — multipart 编码、magic bytes 嗅探、响应解析。
- `lib/http.js` — `node:https` 直连与 CONNECT 隧道请求。
- `lib/cache.js` — 持久化的 SHA-256 → URL 缓存，遵守 `expiresAt`。
- `lib/config.js` — 配置默认值与归一化。
- `lib/errors.js` — 统一的错误信息格式化。
- `test/` — 单元测试，以及三个手动联调诊断脚本：`live-upload.mjs`、`probe-model-url.mjs`、`probe-raw.mjs`。
- `.github/workflows/publish.yml` — tag 触发的 npm 发布工作流（Trusted Publishing + provenance）。

## 开发

```bash
npm test                            # node --test，25 个单元测试
node test/live-upload.mjs <image> 24
node test/probe-raw.mjs <public-url>
```

## 发布（维护者）

`.github/workflows/publish.yml` 通过 npm Trusted Publishing（GitHub OIDC）发布，仓库里不需要存放 npm token，也不需要手动输入 2FA 验证码。

常规发布流程：

```bash
npm version patch                   # 或 minor / major，改动 package.json 的 version
git push --follow-tags              # 推送提交与 v0.1.1 之类的 tag，触发发布工作流
```

工作流会先校验 tag 与 `package.json` 版本一致、跑单元测试，再带 `--provenance` 发布到 npm。也可以在 Actions 页面手动 Run workflow 补发。

没有配置受信任发布者时，可以手动发布（需要 npm 登录且有 `@lityouyou` scope 权限，2FA 账号会要求一次性验证码）：

```bash
npm publish --access public
```

`prepublishOnly` 会先跑一遍单元测试，`files` 白名单只打包运行时文件、补丁、语言包、图标与 README。

## 许可

MIT
