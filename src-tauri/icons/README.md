# Windows 图标资源

本项目当前构建 Windows 桌面程序并使用 NSIS 安装包。`tauri.conf.json` 引用 `32x32.png`、`128x128.png`、`128x128@2x.png` 和 `icon.ico`；`build.rs` 使用同一 ICO。其余当前 PNG 保留作为同一图标族的导出资源。

托盘直接使用 `tray-*-32x32.rgba`；`tray-fold-*-32x32.rgba` 是开关和双击动效所需的帧序列。对应 PNG 用于导出和图案核对。

源素材在 `assets/brand/folded-ribbon/`，使用现有 `tools/render-brand.cjs` 再生成。该工具只输出当前 Windows 图标及托盘资源，执行时需要已有环境中的 sharp，不增加项目依赖。

2026-10-09 删除了未被当前 Windows 配置、代码或生成工具引用的 Android、iOS、ICNS 和 Store 图标模板。可编辑源素材及当前品牌资源保留。
