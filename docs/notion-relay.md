# 用小豆的 Notion 连接器接力开图

小豆能直接读写开图资料文件夹时，在开图打开该文件夹，把回复保存到 `inbox/agents/<唯一名称>.note.md` 即可。[资料文件夹接力指南](cloud-relay.md)

小豆通过 Notion 的数据源读写时，可用本指南发布所选项目的快照，并把回复收回开图。下面的 `kaitu` 是本分支编译出的 CLI，在仓库根目录执行 `pnpm install --frozen-lockfile`、`pnpm build` 后，可用 `node packages/cli/dist/main.js` 调用。在下面的终端示例中，将 DIR 设为工作区路径、PROJECT 设为项目目录名、CODE 设为刚核对的预览码。

## 配置专用数据源

1. 新建两个私有整页数据库「开图资料库」和「开图收件箱」，各保留默认标题列。在各库的管理数据源菜单复制原始数据源 ID。
2. 给资料库单独添加有读取和插入权限的内部连接，给收件箱单独添加只读的内部连接。小豆用自己的连接器读取资料库、在收件箱新建页面。父页面授权会继承给子页面。如果小豆只支持整空间授权，使用仅含测试资料的独立空间。[Notion 权限](https://developers.notion.com/reference/capabilities)
3. 在终端配置资料库 ID `KAITU_NOTION_LIBRARY` 和收件箱 ID `KAITU_NOTION_INBOX`，开图在每次联网前核对两库不同。离线预览只需资料库 ID。发布另需 `KAITU_NOTION_LIBRARY_TOKEN`，收取另需 `KAITU_NOTION_INBOX_TOKEN`，只在相应进程提供该枚密钥，结束后关闭终端。

## 发布与收回

```sh
kaitu --dir "$DIR" project list
kaitu --dir "$DIR" notion preview "$PROJECT"
kaitu --dir "$DIR" notion publish "$PROJECT" "$CODE"
```

先核对目标库、标题和全部正文。发布会逐段读回，返回 `verified: true` 和页面 ID。每份快照包含项目名、阶段、下一步、最近一条结果、来源文件和更新日期。变更项目或目标后重新预览。同一台电脑、同一工作区重跑会核对原页。创建响应丢失时，按完整标题在资料库查找，只有确认此前请求结束且未建页才移走错误信息里的标记。

请小豆打开快照，读出结果和下一步并返回原页链接，再在收件箱新建普通文字页写下回复。可用正文独有的合成词验证读到了原文，亲自打开两个链接确认读写。如果账号只支持读取，手动把回复粘贴为收件箱新页。

```sh
kaitu --dir "$DIR" notion pull
kaitu --dir "$DIR" inbox process
kaitu --dir "$DIR" inbox notes
```

开图运行时也会处理收件箱。笔记保留正文、来源、创建时间和原页链接。再次收取会跳过已收页面，归档后仍能识别。更正在新页追加。空白页、附件、嵌套块和其他不支持的内容列在 `deferred`，改成顶层普通段落、标题、引用或文字列表后可再收取。[Notion 正文块](https://developers.notion.com/reference/get-block-children)
