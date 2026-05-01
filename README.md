# 900071 关卡复刻

这是一个零依赖的静态 Web 原型，基于已导出的关卡数据复刻《羊了个羊》单关。

## 文件结构

- `index.html`: 页面骨架
- `styles.css`: 2.5D 叠层样式
- `app.js`: 浏览器 UI 和调试面板
- `game-core.mjs`: 关卡加载、可点击判定、槽位、三消、道具逻辑
- `difficulty.mjs`: 静态难度指标与轻量 rollout 评估
- `solver.mjs`: beam search 自动求解器
- `data/900071.json`: 主关卡定义
- `data/900071-occlusion.json`: 遮挡关系定义
- `docs/MECHANICS.md`: 关卡、遮挡、道具、洗牌和求解器机制说明
- `scripts/solve-level.mjs`: 命令行自动求解入口
- `tests/level.test.mjs`: Node 校验脚本

## 机制原理

完整机制说明见：

```text
docs/MECHANICS.md
```

## 关卡结构说明

当前关卡结构来自 `900071` 数据文件，代码会按原始层级、坐标和遮挡关系还原：

- `1-11` 层：底盘与外挂机制区
- `12-19` 层：主塔中芯重复叠层区
- `20-21` 层：顶部厚平台主战区
- `22-23` 层：塔尖收束区
- 开局可见块共 `38`
- 初始可见层分布：
  - `2`: 2
  - `3`: 6
  - `11`: 2
  - `21`: 18
  - `22`: 6
  - `23`: 4

## 启动服务

进入项目目录并启动静态服务：

```bash
cd /Users/jianyou/Desktop/code/game
python3 -m http.server 4173
```

然后访问：

```text
http://localhost:4173/
```

## 运行测试

```bash
node tests/level.test.mjs
```

## 运行自动求解器

```bash
node scripts/solve-level.mjs
```
