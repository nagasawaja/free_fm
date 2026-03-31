# free_fm

一个基于 Go + 原生前端的轻量 FM 电台播放器。

## 功能

- 左侧电台列表与地区快捷筛选
- 点击电台后自动切换并播放
- 键盘快捷键支持
- 本地记住上次选择的电台
- 支持拖动排序，并保存回 `data/stations.json`
- 播放失败时显示更具体的错误提示

## 项目结构

- `main.go`：Go 服务端，提供 API 与静态文件
- `data/stations.json`：电台数据源
- `web/`：前端页面、样式和交互逻辑

## 本地运行

```bash
go build -o free_fm ./...
./free_fm
```

默认监听地址：

```text
http://localhost:8080
```

也可以通过环境变量修改：

```bash
FREE_FM_ADDR=:9090 ./free_fm
```

## 数据说明

电台顺序默认来自 `data/stations.json`。

前端支持在编辑模式下拖动排序，排序后会直接写回这个 JSON 文件。

## 部署说明

当前项目的音频流由浏览器直接请求各电台源地址，不经过本服务端转发。

因此在正常部署下，服务端主要承担的是：

- 静态文件分发
- 电台 JSON 数据接口
- 少量封面 SVG 生成

## License

For personal use.
