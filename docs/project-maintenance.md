# 项目结构与本地产物维护

Translay 当前只构建 Windows 桌面程序，正式打包目标为 NSIS。`src/main.tsx` 按窗口参数加载浮层、配置页、划词图标、托盘菜单和模式反馈，`src/startup/main.ts` 为启动提示的独立入口。两个入口的静态与动态导入覆盖全部 30 个前端模块；不能根据最近未编辑就删除模块。

## 各目录的用途

| 目录 | 用途与保留规则 |
| --- | --- |
| `src/` | 前端界面、局部状态、IPC 和单元测试；保留三种本地字体及 OFL 许可证 |
| `src-tauri/src/` | Windows 能力、请求与窗口协调、翻译和模型配置；Debug 探针仍由现有验收工具使用 |
| `src-tauri/capabilities/`、`gen/schemas/` | 窗口权限和对应的本地编辑器 schema；capabilities 的 `$schema` 直接引用生成目录，不按重复 JSON 删除 |
| `src-tauri/icons/` | 当前 Windows 应用、安装包和托盘所需的图标族；源图和再生成方式见目录内 README |
| `assets/` | 可编辑的品牌源图、已确认图案及历史设计素材；不是运行缓存 |
| `tests/`、`tools/` | 单元、浏览器和原生验收源码；报告、必要截图和已知失败保存在忽略的 `tests/artifacts/` |
| `docs/`、`docs/archive/` | 当前规则、设计依据和历史验证；历史路径不等于仍有旧程序需要运行 |
| `.git/`、锁文件 | 源码历史和可重现依赖；不是清理目标 |
| `node_modules/` | 已安装开发依赖；保留依赖本体，可以清理 `.vite`、`.vite-temp` 等生成缓存 |

2026-10-09 清理移除了 46 个没有被代码、构建配置或导出工具引用的旧图标文件：Android、iOS、macOS ICNS 和 Windows Store 图标。保留当前 PNG／ICO、托盘 RGBA、动画帧和所有可编辑源素材。以后增加其他平台时，按对应平台需求重新导出图标，不恢复无关的整套模板资源。

## 构建产物与空间

当前已构建程序包含前端资源，运行不依赖 `dist/`、Rust 编译缓存或 Vite 缓存。以下三项是本地实际运行和交付入口，清理时保留：

- `src-tauri/target/release/translay.exe`
- `src-tauri/target/release/bundle/nsis/Translay_0.5.0_x64-setup.exe`
- `src-tauri/target/debug/translay.exe`

两份 `translay.pdb` 保留用于诊断，可以使用 Windows 的文件透明压缩减少实际占用；压缩前后字节内容和路径必须一致。不压缩或改写正式 EXE 和安装包。

`dist/`、`node_modules/.vite*`、Rust 的 `.fingerprint`／`build`／`deps`／`incremental`／`examples`、生成库和 NSIS 打包输入可以在构建或验收结束后清理。这会增加下次构建耗时；浏览器生产预览需要先重新运行 `npm.cmd run build`。运行现有 Release 或 Debug 不需要重新构建。

清理前先检查 Git 工作区、运行中进程和引用，确认目标的绝对路径留在指定目录内，不跟随目录链接。只删除已确认可再生成、没有正在使用的内容，保留正式产物、用户配置、凭据和必要证据。不能把 `.cache`、`.dotnet`、`release` 等目录名本身作为无用的依据：它们也可能包含工具运行环境、实际启动依赖或正式发布版本。

本轮实际删除列表、空间记录和产物哈希见本地 [清理报告](../tests/artifacts/storage-cleanup-report-20261009.md)。这些机器信息不提交 Git。
