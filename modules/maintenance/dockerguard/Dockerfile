# The maintenance channel's Docker guard (guard.py): list, inspect, logs and restart of this install's containers, nothing else.
FROM python:3.13-alpine
COPY guard.py /opt/guard/guard.py
EXPOSE 2375
# root, because the Docker socket is root's; the guard itself is the only thing in here
ENTRYPOINT ["python3", "-u", "/opt/guard/guard.py"]
