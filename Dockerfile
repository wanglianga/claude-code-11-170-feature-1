# 多站失物招领 · 修订版发布（公众公告 + 工作人员柜台）
FROM python:3.12-slim

WORKDIR /app
COPY dist/ ./dist/
COPY serve.py ./

EXPOSE 8000
# 容器内监听 0.0.0.0:8000；lab.json 的延迟与 no-store 语义保持不变
CMD ["python", "serve.py", "dist", "--host", "0.0.0.0", "--port", "8000"]
