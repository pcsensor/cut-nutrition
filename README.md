# 个人减脂饮食计算器

本地 Web 程序，使用 Python 3.11+、Flask 和 SQLite。首次安装 Python 依赖需要联网，安装后可以离线运行。

## 本地启动

在 macOS 或 Linux 的终端进入解压后的项目目录，运行：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py create-user justin
.venv/bin/python server.py serve
```

运行创建账号的命令时，按提示输入两次至少 12 个字符的密码。用户名 `justin` 可以换成你自己的用户名。程序没有预置账号，只有登录后才能读写数据。

打开 [http://127.0.0.1:8080](http://127.0.0.1:8080/)，用刚创建的账号登录。再次启动只需执行最后一条命令。端口占用时，可追加 `--port 8081`。

Windows 可在 PowerShell 中用 `py -m venv .venv` 创建虚拟环境，并将后续命令的 `.venv/bin/python` 替换为 `.\.venv\Scripts\python.exe`。

## 功能

- **计算器**估算每日减脂热量、基础代谢、维持热量和三大营养素。填写个人资料并点击「计算每日目标」后，对照目标会保存到当前账号。
- **每日热量记录**按日期手动填写早餐、午餐、晚餐和加餐的热量、蛋白质、碳水、脂肪。每餐点「追加」可分多次填写。每笔可选填名称（例如「鸡胸肉沙拉」），留空时显示「第几笔」。每笔可以独立编辑和删除，页面自动汇总各餐小计、全天摄入和距目标的差值，并按蛋白质、碳水各 4 kcal/g、脂肪 9 kcal/g 折算当天三大营养素的供能占比。页面顶部的「当日目标」包含热量和三大营养素，默认填入计算器算出的每日目标，可按当天情况逐个修改，保存后作为这一天的目标。
- **饮食日历**按月查看每天的实际热量、当天记录的热量目标和实际百分比，超出目标的日期会突出显示。没有饮食记录的日期不显示目标。点击日期可跳到当天的饮食记录；勾选一天或多天后可以批量删除这些日期的饮食记录。
- **日历导出**点击「导出整月 CSV」下载当前查看月份的每日汇总（当月截至今天），也可勾选有记录的日期后点击「导出所选 CSV」。点击「按日期导出」可指定起止日期，支持跨月、跨年，包含首尾两天及期间未记录的日期。每行列出当天的记录笔数、餐次与名称、热量和三大营养素的实际值、目标值、差值（实际减目标）、达成率，以及各营养素的实际和目标供能、供能比。目标取当天保存的值，缺失数据和无法计算的比例留空，已记录的零值保留。
- **趋势图与对比明细**可切换热量或任一营养素，查看截至所选日期的最近 7、14 或 30 天。各指标均与当天保存的目标比较；对比明细还会列出每天的三大营养素供能占比。未记录的日期会单独标记，录入数值 0 则保留为 0。
- **餐次分配**按设置的比例拆分每日目标。
- **主题**登录后在右上角点击主题按钮，可在经典绿色和 Apple 风格之间切换。选择按账号存到 SQLite，重新登录会恢复。
- **体重记录**支持趋势图、导出全部 CSV 和按日期导出 CSV（含首尾两天，仅导出有体重记录的日期），并可导入旧版导出的体重 CSV。同日期已有记录时保留现有数据。旧版的计算参数和餐次比例可在新版重新填写。

本地数据库默认位于 `data/nutrition.sqlite3`。账号、会话、主题、计算参数、餐次比例、每日目标、饮食和体重记录均存于 SQLite。需要重设密码时，执行 `.venv/bin/python server.py reset-password justin`，旧会话会失效。

## 从旧版 SQLite 升级

先停止旧服务并备份整个数据目录或 Docker 数据卷。用新版文件更新旧项目中的程序，保留原有的数据库。重新启动后会自动升级表结构，旧版每餐的总量会被保留为一笔记录。

本地运行时继续使用原有的数据库路径。已有 Docker 部署时，在原 Compose 项目下重新构建，沿用同一个项目名和数据卷。

## 云服务器部署

上传整个项目，使用 Docker Compose。下列命令启用 HTTPS 专用登录 Cookie，并把应用端口绑定到服务器的回环地址：

```sh
NUTRITION_SECURE_COOKIE=1 docker compose up -d --build
docker compose exec calculator python server.py create-user justin
```

在运行于服务器主机的 Caddy 中添加站点，替换为你的域名，并让域名的 DNS 指向服务器：

```caddyfile
nutrition.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

之后从 HTTPS 域名登录。如果 Caddy 本身也容器化，把两项服务放入同一个 Docker 网络，再将反向代理地址改为 `calculator:8080`。

SQLite 文件保存在 Compose 的 `nutrition-data` 命名卷中。重新构建容器时继续使用同一项目和数据卷即可保留数据库。备份时先停止应用，再备份整个数据目录或数据卷。

[Caddy 反向代理文档](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [Docker Compose 数据卷文档](https://docs.docker.com/reference/compose-file/volumes/)
