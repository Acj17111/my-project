# TokenHub API Key 停用与删除 · 单页操作步骤

**适用**：尾号 `Y63H` 的这把 key（`sk-tAb1…Y63H`，len=51，已用于 2 轮真冒烟、且出现在对话正文里 → 视为已泄露）。
**入口**：`https://console.cloud.tencent.com/tokenhub/apikey` → 页面**上方选「广州」**（新加坡 key 不互通）→ 在列表按 Key 列找 `sk-tA…Y63H`。
**原则**：先停用（可回滚）→ 验 401 → 建新 key → 验 200 → 再删除（不可恢复）。

---

## 四步

| 步 | 做什么 | 怎么验（期望） |
|---|---|---|
| 1 停用 | 该行「状态」开关拨到 **禁用** | `curl -s -o /dev/null -w '%{http_code}' https://tokenhub.tencentmaas.com/v1/models -H "Authorization: Bearer <旧key>"` → **401**（不再 200） |
| 2 建新 key | 「创建 API Key」：名称 `t5-hunyuan-q5`；访问范围**限定**勾 `hy4` / `hy4-flash`；确认后**立刻复制**；额度限制**默认不开启**（要控成本就开，单位 tokens、日/月/总额度三选一） | 同上换新 key → **200**（模型列表含 hy4 / hy4-flash） |
| — | **有效期**：Key **长期有效、无过期时间**（不会自己失效；只有手动禁用/删除才失效）；名称与 Key 值创建后不可改；**用量看该行「用量监控」** | 想「到期自动失效」做不到，只能季度轮换（见 `…说明…` §六） |
| 3 写入并跑通 | 新 key 写 `%TEMP%\hun.env` 的 `HUNYUAN_API_KEY=` 一行 → `node scripts/fill_hun_env_20270102.mjs --check-only` → `node scripts/t5_p0_run_20270102.mjs --env-file %TEMP%\hun.env` | check-only：`OK SET(len=51) …末4`；P0-4 `verdict=OK`、P0-5 `created=3 / source:'ai' / 审计 1` |
| 4 删除旧 key | 回控制台定位 `sk-tA…Y63H` → 「操作 → 删除」→ **二次确认 + 身份验证**（不可恢复） | 再 curl 旧 key 仍 **401**；列表里已无 `sk-tA…Y63H` |

---

## 三条纪律

1. **别把整串 key 写进 shell 历史/聊天**：用变量或输入不回显；验完别贴回聊天。
2. **别跳过第 1 步直接删**：删除不可恢复，先禁用能给你缓冲。
3. **`%TEMP%\hun.env` 只留新 key**，不写 `q5_env.txt`、不写仓库；跑完 `node scripts/find_hunyuan_env_20270102.mjs` 复核仓库 0 命中。

> 过渡方案：只做第 1 步（停用不动、观察一周），确认无调用方后再做第 4 步删除。
> 执行记录可回填到 `docs/Q5冒烟记录_20270102_v1.md` 一行「key 轮换完成（旧 key 已停用）」。
