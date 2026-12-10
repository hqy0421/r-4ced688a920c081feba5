# MapAtlas

MapAtlas 是一个运行在本机回环地址的自有源码映射交接台。它将演练脚本的登记源段拼入可直接阅读的浏览器脚本，同步写出标准 Source Map v3。浏览器在执行脚本时采集演练现场。交接服务将栈坐标映射回源码，再逐段核实手选范围的来源及所需现场证据。

## Windows 本机运行

需要 Node.js 22.14 或更新版本。仓库没有 npm 第三方依赖。用 PowerShell 在本目录运行。

```powershell
npm.cmd ci --offline --no-audit --no-fund
npm.cmd run build
npm.cmd test
npm.cmd start
```

打开 http://127.0.0.1:4177 。默认读取 `dist/current.json` 选中的构建。用 `npm.cmd start -- --port 4188` 更改端口。按 Ctrl+C 停止。

1. 保持默认「东西连测」，先点「检查选区」。两段源文在生成文件同一行相接，但还缺少现场。
2. 点「采集现场」。真实浏览器运行演练并记录三个 Error 栈。东西两个责任区可以签发。点「签发交接包」并下载 JSON。
3. 选择「跨站边界」后再次签发。夹在西区和收尾源码之间的拼装注释没有源位置，页面列出缺口并搁置交接。
4. 选「东区读数」查看两份副本，点击其中一个生成范围。也可在脚本文字框选中内容后采用该选区。
5. 从编辑器复制的字节范围不必手算行列：把 UTF-8 字节偏移填入「起始字节 / 结束字节」（相对当前构建的生成脚本，从 0 起算、左闭右开），点「检查字节选区」，页面即逐段签出对应原始源码。边界切进半个多字节字符、或选区跨过没有出处的拼装正文时，检查会明确停下，且不能签发。
6. 接班人在另一席打开下载的交接 JSON（「打开交接票 · 另一席换发」区选择文件或粘贴 JSON）：票与本机是同一构建时，可「在本席定位原选区」；「重新采集现场并换发」会先在本席真实采集一次现场，再签发链接旧票的新票。两席的现场编号都从 `r1` 起算，靠页头「本席 <8 位>」徽章与票内完整席标识区分。

## 命令行入口

```powershell
npm.cmd run atlas -- preflight
npm.cmd run atlas -- locate --at 2:1
npm.cmd run atlas -- trace --window transect
npm.cmd run atlas -- trace --from 2:1 --to 2:11 --json
npm.cmd run atlas -- trace --bytes 14-356
npm.cmd run atlas -- occurrences --region east
npm.cmd run atlas -- check-receipt --receipt PATH_TO_DOWNLOADED_JSON
npm.cmd run atlas -- help build
```

不同的本地交付用 `build --workspace <目录> --out <目录>`，然后用 `serve --out <目录>` 读取。演练目录由 `workspace.json` 和 `originals/` 组成，结构见 `sample/`。本地配方里的自有演练脚本会在浏览器里执行。仅使用自己编写或确认可执行的本仓合成脚本，正文和拼装段使用 LF。浏览器入口为 `globalThis.mapAtlasRun`，现场以 `globalThis.atlasObserve(label, error.stack)` 记录。

行和列在界面与命令行从 1 起算，在 JSON 和 v3 映射里从 0 起算。行列范围为左闭右开，列按 UTF-16 码元计算（CJK 等 BMP 字符占 1 列， emoji 等星平面字符占 2 列）。字节输入则按**生成文件的 UTF-8 字节**从 0 起算、左闭右开：3 字节的汉字、4 字节的 emoji 都必须落在字符起点上，切进半个字符会以 `byte-half-character` 停下并指出所在字符与字节区间，不会自动吸附。字节边界先严格换算成 UTF-16 点，再走同一条 Source Map 追溯与逐段核实管线；票内同时保存原始字节范围和行列范围，旧票缺少字节字段时仍可按行列复核。

## 字节选区与跨席换发

字节范围必须取自**同一构建**的生成文件（即页面加载的那份 `survey.js`，构建 id 是规范清单的 sha256，可复现）。编辑器里的选区、浏览器脚本框的 `selectionStart/End`（「脚本选区转字节」按钮）与手填字节框是三种等价入口；检查结果会展示「签出对应源码」分段，每段给出原始文件、责任区/负责人、原文及其在**源文件**中的字节范围与摘要。选区若包含没有 Source Map 出处的拼装正文（例如 `/* station separation */` 之类的胶水注释），追溯会列出 `unmapped` 缺口，签发被搁置。

交接票是自包含 JSON：票号为票内容的 sha256，`check-receipt` 可脱离服务进程复核。票内带有签发席的随机 UUID（`seat`）与现场编号 `scene: { number: "r1", seat }`；每个浏览器会话（每一席）都有独立席标识，且各自的采集编号都从 `r1` 开始，因此两席同号时仍可凭席徽章和票内席 UUID 分辨。

接班人在另一席打开票后：

- 票构建与本机当前构建一致、票据复核通过、原选区可定位时，才出现「在本席定位原选区」和「重新采集现场并换发」。定位会把票内字节/行列范围回填到本席编辑器并高亮。
- 换发不是转发旧票：接口只承认**本席会话**里新采集的现场（本席的第一条现场同样编号 `r1`，但属于本席）。点击换发会先在本席真实采集，再用新现场签发新票；新票带 `reissuedFrom` 指向旧票 id，票内席标识与现场均为新席，旧票保持独立可验证。
- 只拿着旧票而本席没有新现场，换发会被服务端拒绝（`capture does not exist in this session`）；打开的外来票登记在只读导入区，不能当作本席票包领取。
- 本机打开的是另一构建时，票只供查看：构建徽章标红，定位与换发按钮不出现，`check-receipt` 给出 `receipt-build`。要换发须先切到票对应的可复现构建（`serve --out <目录>`）。

## Chromium 验证

```powershell
npm.cmd run build
npm.cmd run test:browser
npm.cmd run test:browser:tickets
```

`test:browser` 探针自动寻找本机 Chrome 或 Edge，可用 `$env:MAP_ATLAS_CHROMIUM` 指定绝对路径。它用临时配置运行 headless Chromium，打开回环页面，读取页面报告、脚本与映射的 Resource Timing，实际点击签发和下载并复核票据。可把 JSON 证据写到指定文件，例如先设置 `$env:MAP_ATLAS_EVIDENCE = '..\author\browser-evidence.json'`。

`test:browser:tickets` 启动**两个独立 Chromium 进程与独立配置目录**模拟两席：A 席用字节范围检查、采集、签发并下载；B 席粘贴打开 A 的票、同构建定位（核对字节框 14–356 与行列 2:1）、触发本席重新采集并换发、下载新票，最后断言两席席标识不同而现场号都是 `r1`、新票 `reissuedFrom` 链接旧票、两张票均通过 `checkReceipt`，并用 CLI `check-receipt --json` 离线复核新票。
