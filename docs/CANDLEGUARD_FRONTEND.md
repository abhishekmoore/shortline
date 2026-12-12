# CANDLEGUARD frontend delivery

The isolated deploy builds the frontend into `/opt/candleguard/app/frontend`.

It does not replace `/opt/shortline-new/frontend/dist` and does not restart Shortline.

Safe additive route, after review:

```
location /candleguard-ui/ {
  alias /opt/candleguard/app/frontend/;
  try_files $uri $uri/ /candleguard-ui/index.html;
}
```

The existing Shortline dashboard navigation will show CANDLEGUARD only after a separately approved Shortline frontend release. That release must not restart the trading worker until its own health check passes.
