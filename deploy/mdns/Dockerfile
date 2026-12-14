# Tiny mDNS announcer for Dilion IT (docker compose --profile mdns)
FROM python:3.12-alpine
RUN pip install --no-cache-dir zeroconf==0.154.1
COPY mdns.py /mdns.py
ENV PYTHONUNBUFFERED=1
CMD ["python", "/mdns.py"]
