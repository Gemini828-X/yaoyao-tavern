#!/bin/sh
# 瑶瑶酒馆启动脚本（需要 Node 20+）
exec node "$(dirname "$0")/src/server.js"
