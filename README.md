# 瑶瑶酒馆 Yaoyao Tavern

开源酒馆雏形：别人下载也能玩，直调 OpenAI 兼容模型，兼容 SillyTavern 的预设 / 世界书 / 角色卡格式。先雏形，后追平真酒馆。

## 快速开始

需要 Node 20+，零依赖、零构建。

```bash
git clone <仓库地址>
cd yaoyao-tavern
npm start
# 打开 http://localhost:8765
```

也可以用 Docker：

```bash
docker build -t yaoyao-tavern .
docker run -p 8765:8765 yaoyao-tavern
```

## 配置模型

打开页面右上角「设置」，填三样，保存在本地 `config.json`（已被 .gitignore 排除，不进仓库）：

- `base_url`：OpenAI 兼容接口地址，如 `https://api.example.com/v1`
- `api_key`：你自己的 key，只存后端，页面不回显
- `model`：模型名

没填配置时自动走 mock 模式，能完整演示界面、导入、拼装，不花钱。关掉 mock 开关后，后端代理请求 `POST {base_url}/chat/completions`。

也可以手动复制 `config.example.json` 为 `config.json` 再改。

## 第一期功能

- 聊天界面，手机可用；历史保存在浏览器 localStorage
- 内置三张示例卡：极致S妈妈、极致M妈妈、酒馆老板娘（`examples/cards/`）
- 导入预设 JSON：解析 `prompts` / `prompt_order` / 条目开关 / 参数，界面可逐条勾选
- 导入世界书 JSON：主键 / 次级键（selective）/ 常驻 / order / token 预算雏形，关键词触发
- 导入角色卡 JSON 与 PNG：PNG 解析 `chara`（V2）/ `ccv3`（V3）文本块，卡内嵌世界书自动启用
- 提示词拼装：系统层预设 → 角色卡 → 世界书命中 → 示例对话 → 最近历史 → 后置指令，带拼装预览
- 内心话开关（斜体）、旁白开关、字数档、骚档三档、重新开场
- 宏与变量雏形：`{{char}}` `{{user}}` `{{setvar::名::值}}` `{{getvar::名}}` `{{random::a,b}}`

## 测试

```bash
npm test
```

覆盖预设解析、世界书触发与预算、PNG 卡解析、宏、拼装顺序、mock 聊天一轮。
想用自己的大预设样本测解析（文件不进仓库）：

```bash
PRESET_SAMPLE=/path/to/your-preset.json npm test
```

## 文档

- [测试清单](docs/testing-checklist.md)：自动测试与手动冒烟步骤

## 目录

```
src/server.js      后端：静态文件 + 模型代理（零依赖）
public/            前端：index.html / style.css / app.js / core.js（解析与拼装核心）
examples/          示例卡、示例世界书、示例预设
tests/             node:test 测试
```

## 路线图

- 第二期：角色卡 PNG/JSON 导出、世界书编辑器、变量状态系统、历史分支与重roll、上下文截断与摘要、长回复模式
- 第三期：多模型切换、生图与语音接入、插件口子、正则脚本兼容

## 许可

MIT。仓库不含任何 API key 和私人文件，配置请填自己的。
