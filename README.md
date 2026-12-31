# 图片查看器 (`lukit-plugin-image-viewer`)

参考开源经典 **[JPEGView (sylikc)](https://github.com/sylikc/jpegview/releases)** 打造的 [Lukit](https://github.com/taolito/lukit) 高速极简图片查看器插件，基于 **纯 Rust WebAssembly (`image_viewer_core.wasm`) + Pure TypeScript + Fluent 2** 构建，完整对接 Lukit v0.2.58 的 `lukitmedia://` 零拷贝媒体协议、系统文件关联与离线 OCR 底座。

## 核心特性

- **Rust WASM 实时图像引擎（零外部依赖，仅 ~138 KB）**：
  - **ACC 自动对比与色偏校正 (`F5`)**、**LDC 局部明暗平衡 (`F6`，独立提亮暗部 / 压暗高光)**、**风景增强 (`L`)**
  - 实时曝光/亮度、对比度 (`Ctrl +/-`)、Gamma、饱和度、**JPEGView 三轴色彩平衡（C–R / M–G / Y–B）** 与 **USM 锐化 (`Alt +/-`)**
  - 90° 旋转 (`[` / `]`)、水平/垂直翻转 (`H` / `V`)、**自由拉直角度 (`-45°..+45°`) + 水平/垂直透视梯形校正**（带自动裁黑边与对齐网格）
  - 256 级实时 R/G/B/亮度直方图与高光/暗部溢出比例统计、可视化比例裁剪 (`C`)、11×11 取色放大镜 (`K`)、原图分屏对比 (`\`) 与按住 `Space` 瞬时对比
- **广泛格式支持与多容器 EXIF/GPS**：
  - 浏览器硬件原生极速解码：`PNG / JPG / WebP / GIF / BMP / ICO / SVG / AVIF`
  - 宿主 WIC 透明直出：`HEIC / HEIF / TIFF / DNG / CR2 / NEF / ARW / RAF / ORF / RW2`
  - **Rust WASM 内置解码器**：`PSD`（8-bit Grayscale / RGB / RGBA / CMYK / Lab，支持 Raw 与 PackBits RLE）、`TGA`、`QOI`、`PNM/PPM/PGM/PBM`、`HDR (Radiance RGBE)` 及 **GIF87a/89a 多帧逐帧播放控制**（暂停/步进/调速）
  - **Rust WASM 多容器 EXIF / GPS 解析**：提取 JPEG / PNG (`eXIf`/`tEXt`) / WebP (`EXIF`) / TIFF / PSD / HEIC / AVIF / JXL 相机与镜头信息、度分秒 GPS 坐标与含海平面以下负值的海拔高度
- **JPEGView 极简交互与 Lukit 系统集成**：
  - 支持极简无边框悬停模式 (`Shift+F11`)、置顶钉住 (`Shift+F12` / `T`)、全屏 (`Enter` / `F11`)、底部缩略图胶片条 (`B`)、幻灯片 (`S`)
  - 完整系统能力：一键注册系统「打开方式」与默认文件关联、资源管理器自然数字排序、目录实时监听、回收站删除 (`Delete`)、重命名 (`F2`)、设桌面壁纸、离线 OCR 识字 (`O`)、多格式导出（`PNG / JPEG / WebP` + Rust 编码 `BMP / QOI / TGA`）

## 本地开发、测试与打包

```bash
# 1. 安装依赖
npm install

# 2. 运行 Rust 核心单元测试
npm run test:rust

# 3. 编译 Rust WASM 内核与 TypeScript 前端
npm run build:all

# 4. 打包为可安装插件包（输出至 release/lukit-plugin-image-viewer-v0.1.0.zip）
npm run pack

# 5. 同步并注册到本地 ~/.lukit/plugins/image-viewer 供 Lukit 宿主联调
npm run link
```
