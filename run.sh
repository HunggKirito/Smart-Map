#!/bin/bash
cd /home/ubuntu/smart_map

exec /usr/local/bin/watchmedo auto-restart \
  --directory=/home/ubuntu/smart_map \
  --recursive \
  --pattern="*.py;*.html;*.css;*.js" \
  -- /usr/bin/python3 -m gunicorn \
    -k gthread \
    --workers 2 \
    --threads 5 \
    --timeout 600 \
    -b 127.0.0.1:5000 \
    app:app
