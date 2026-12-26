FROM python:3.13-alpine
WORKDIR /app
COPY server.py cnemc.py forecasts.py ./
COPY public ./public
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/', timeout=2)" || exit 1
CMD ["python", "-u", "server.py"]
