# TokenHub API Key 停用与删除说明（尾号 `Y63H`）

| 项 | 内容 |
|---|---|
| 文档日期 | 2027-01-02 |
| 适用对象 | 那把 `sk-tAb1…Y63H`（len=51，已用于 2 轮 Q5 真冒烟；**2027-01-02 出现在对话正文里**） |
| 目的 | 把「停用 → 删除」的分步操作与每一步的验证方式写成一份可照做的说明；删完/停完后的替代方案与善后 |
| 依据 | `docs/Q4Q6实现方案_20270102_v1.md` §五；TokenHub 官方「API Key 管理」文档（`cloud.tencent.cn/document/api/1552/111006`） |
| 结论 | 有效 key 泄露 → **先停用（立即生效、可回滚）→ 验 401 → 创建新 key → 验 200 → 删除旧 key（不可恢复）**；每一步都有一个「怎么验」的判定 |
| 三件套状态 | md / docx / pdf 三件套齐全（eol --strict 全绿） |

---

## 一、先看清这把 key 的定位

| 问题 | 回答 |
|---|---|
| 这把 key 是什么 | TokenHub（腾讯云大模型服务平台）**广州地域**的 API Key，`sk-tAb1…Y63H`，len=51；调用 `hy4-flash` 用的就是它 |
| 为什么必须处理 | 官方说明：API Key **长期有效**、在请求头 Bearer 携带、请妥善保管、**定期更新**；出现在对话/日志里等于可能被看到 → 视为已泄露，轮换掉 |
| 在哪管 | `https://console.cloud.tencent.com/tokenhub/apikey`（TokenHub 控制台 → **API Key 管理**），页面**上方选「广州」**（新加坡 key 不互通，别在错的站点找） |
| 确认是你那把 | 列表「Key」列是脱敏显示（前 5 位 + `***` + 后 4 位），找 `sk-tA…Y63H`；也可按你创建时的名称定位 |
| 多久生效 | **禁用**：开关一拨即生效（该 key 所有请求立刻被拒）；**删除**：二次确认 + 账号身份验证，删除不可恢复、所有请求立刻失败 |

> ⚠️ 先别急着删：走「**先停用 → 验 → 换新 key → 再删**」的顺序。停用可逆（开关拨回去就恢复），删除不可逆。

---

## 二、四步操作（每步都带「怎么验」）

### 第 1 步 · 停用（立即生效，可回滚）

1. 打开 `https://console.cloud.tencent.com/tokenhub/apikey` → 上方选「**广州**」；
2. 在列表定位 `sk-tA…Y63H`；
3. 把该行「**状态**」开关拨到 **禁用**。

**怎么验**：

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://tokenhub.tencentmaas.com/v1/models \
  -H "Authorization: Bearer <这把key>"
```

- 期望：**`401`**（可能是 401002，含义「Key 无效」）——**不再 `200`**；
- 若仍是 `200`：说明地域选错/点错了别的 key，回到控制台核对。

### 第 2 步 · 创建新 key（不要把旧 key 恢复）

1. 同一页面 → **创建 API Key**；
2. 配置：
   - 名称：`t5-hunyuan-q5`（或你习惯的名字）；
   - 说明：`T5 真实 fetch 适配器`；
   - 访问范围：**限定范围** → 勾 `hy4` / `hy4-flash`（最小权限，只给用到的模型）；或「全部」；
   - （可选）IP 白名单：填本机出口 IP；
3. 确定后**立刻复制完整 key**（创建后只能复制这一次；名称与值不可修改）。

**怎么验**：

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://tokenhub.tencentmaas.com/v1/models \
  -H "Authorization: Bearer <新key>"
```

- 期望：**`200`**（返回模型列表，含 `hy4` / `hy4-flash`）；
- 若 `401`：key 抄错/地域不对；若 `402xxx`：模型未开通或额度不足（去 TokenHub 控制台看模型广场/额度）。

### 第 3 步 · 把新 key 写进本地并验链路

1. 写进 `%TEMP%\hun.env` 的 `HUNYUAN_API_KEY=` 一行（**不写 `q5_env.txt`、不写仓库**）；
2. 只读校验（不打印 key，只回显 `SET(len=N) …末4`）：

```bash
node scripts/fill_hun_env_20270102.mjs --check-only
```

   - 期望：`OK SET(len=51) …末4`（len 与新 key 一致）；✗ 时退出码 3；
3. 体检 + 真冒烟（不打印 key）：

```bash
node scripts/t5_p0_run_20270102.mjs --env-file %TEMP%\hun.env --no-call
node scripts/t5_p0_run_20270102.mjs --env-file %TEMP%\hun.env
```

   - 期望：P0-4 `verdict=OK`；P0-5 `created=3 / source:'ai' / 审计 BUDGET_ITEM_GENERATED=1`。

### 第 4 步 · 删除旧 key（不可恢复）

1. 回到「API Key 管理」（广州）→ 定位 `sk-tA…Y63H`（此时仍是「禁用」状态）；
2. 「操作 → **删除**」→ 按提示做**二次确认**（会触发账号身份验证）；
3. 删除后该 key 的所有请求立即失败，**不可恢复**。

**怎么验**：重复第 1 步的 curl，期望仍是 `401`（删除后与禁用一样拒）；
再核对：控制台列表里「Key」列已不再出现 `sk-tA…Y63H`。

---

## 三、验证清单（一表看完）

| # | 验什么 | 怎么验 | 期望 | 不通过怎么办 |
|---|---|---|---|---|
| 1 | 旧 key 已停用 | `curl …/v1/models -H "Authorization: Bearer <旧key>"` | **401** | 检查地域/是否点错行；仍 200 → 回控制台重禁 |
| 2 | 新 key 可用 | 同上换新 key | **200**（含 hy4 / hy4-flash） | 401 抄错；402xxx 模型未开通 |
| 3 | 本地配置对 | `node scripts/fill_hun_env_20270102.mjs --check-only` | OK SET(len=N) | ✗ 退出码 3 → 重写 `%TEMP%\hun.env` |
| 4 | 链路仍通 | `node scripts/t5_p0_run_20270102.mjs --env-file %TEMP%\hun.env` | P0-4 OK、P0-5 created=3 | 见 P0 输出里的 reason |
| 5 | 旧 key 已不存在 | 控制台列表 | 无 `sk-tA…Y63H` | 再点一次删除 |
| 6 | 仓库里没有 key | `node scripts/find_hunyuan_env_20270102.mjs` | 除文档示例外 0 命中 | 别 sed 掉，先看是不是 `.gitignore` 没盖住 |
| 7 | 服务仍是干净态 | `node scripts/start_service.mjs --status`（或看 `logs/service.pid`） | PID 与 `startedAt` 对应、健康 UP | 重看 service 日志 |

> 提示：第 3 步的 `--check-only` 是**只读校验**；不要用 `--key <当前值>` 去「验」，那会把 key 打到命令行。

---

## 四、几个别踩的坑

| 坑 | 说明 | 正确做法 |
|---|---|---|
| 拿 `<旧key>` 直接跑 curl，把整串写进 shell 历史/聊天 | 历史记录、复制粘贴、终端截图都会再泄露一次 | 用变量：`OLD=$(...)` 或输入时带引号不回显；验完 `history -c`，别把整串贴回聊天 |
| 在「新加坡」地域找这把 key | 广州/新加坡 Key **不互通**，找错站点会以为「删了」其实没删 | 页面**上方选「广州」** |
| 直接点删除（跳过禁用） | 删除不可恢复；万一还有调用方在用（定时任务/CI），会瞬间 401 且无缓冲 | 按「禁用 → 验 401 → 换新 → 删除」顺序 |
| 以为删完就完事 | 旧 key 在对话/日志里出现过，可能已被别处记录 | 删完确认 `%TEMP%\hun.env` 只剩新 key；仓库 grep 无 `sk-` |
| 新 key 开着「全部模型」权限 | 权限过大，出问题影响面大 | 用「限定范围」只勾 `hy4` / `hy4-flash` |
| 删完还用旧 `q5_env.txt` | `q5_env.txt` 若还留着旧 key，也会被 P0 脚本读到 | 用 `--env-file %TEMP%\hun.env`（脚本读进程 env/`--env-file`/`q5_env.txt`，按优先级） |

---

## 五、替代方案：不想建新 key 的话

| 方案 | 做法 | 影响 |
|---|---|---|
| 只停用、不删（过渡） | 第 1 步做完就停，先观察一周 | 旧 key 还在列表里（禁用态），不会生效；后续可随时删 |
| 停用 + 换新（推荐） | 第 1→2→3→4 步走完 | 链路不断，旧 key 彻底消失 |
| 只删旧、不建新 | 第 1→4 步 | 之后 `llm:true` 会因无凭据被拒（NO_API_KEY / NOT_CONFIGURED），属「默认关」的预期行为 |

---

## 六、善后与例行

1. `%TEMP%\hun.env` 只留新 key；之前为真冒烟写入的旧值已换回占位串；
2. 仓库内确认无 key：`node scripts/find_hunyuan_env_20270102.mjs`（只读、掩码输出）；
3. 长期建议：**每季度**在 TokenHub 控制台做一次「创建新 key → 禁用旧 key → 观察一周 → 删除旧 key」；
4. 记录：本文档作为执行记录留档；真正执行后可在 Q5 记录里补一行「key 轮换完成（旧 key 已删）」。
