# 问书 · Ask the Book

读 EPUB 时长按选中一段文字，点选区菜单里的「问 AI」。在「问 AI」抽屉中预览将发出的段落，填写问题，再点「发送」或键盘上的完成键。答案会随服务响应逐步显示，点「停止」或关闭抽屉可以结束请求。回答结束后可以复制回答，或点「重新提问」针对同一段落再问一次。

首次使用时配置支持 Chat Completions 流式协议的服务。默认 API 基础地址为 `https://api.openai.com/v1`，模型可在插件设置中更改。Lunar 保管密钥，并向你配置的 HTTPS 地址添加授权头。

发送会把选中的文字和问题交给抽屉里显示的服务域名。打开抽屉和编辑问题时，内容保留在设备内存中。插件在关闭抽屉或书籍时清除这次问答。

```powershell
pnpm --filter @lunar/plugin-ask-book check
pnpm --filter @lunar/plugin-ask-book run pack
```
