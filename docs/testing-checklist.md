# 测试清单

## 自动测试

```bash
npm test
# 没有 npm 时可用同一套：
node --test tests/core.test.js
```

预期：全部通过；`PRESET_SAMPLE` 未设置时，本地样本用例跳过。

## 手动冒烟（mock 模式）

1. `npm start` 后打开页面，确认示例角色卡能切换、开场白显示。
2. 不填模型配置直接发一句，确认 mock 回复能流式出现。
3. 打开设置，导入 `examples/preset.json`、`examples/worldbook.json` 和任意示例卡，确认无报错。
4. 打开拼装预览，确认顺序为预设、角色卡、世界书、示例、历史、后置指令。
5. 手机窄屏检查：输入框和发送按钮不溢出，Enter 发送、Shift+Enter 换行，输入法组字时 Enter 不误发。
6. 导出角色卡和世界书，再导入回来，确认名称与条目不丢。

## 提交前

- 不提交 `config.json`、API key 或私人文件。
- 一批文件攒齐一次推，分支名写清用途。
