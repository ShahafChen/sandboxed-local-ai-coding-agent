# The only container with a route to the internet. It forwards SSH to the agent and proxies HTTPS
# CONNECT to the hostnames in `allowlist` (default: pypi) and nothing else.
FROM alpine:3.22
RUN apk add --no-cache tinyproxy socat
COPY tinyproxy.conf allowlist traffic.awk /etc/tinyproxy/
# Strip CR: a CRLF file from a Windows checkout makes tinyproxy stop with "Syntax error on line 1".
RUN sed -i 's/\r$//' /etc/tinyproxy/tinyproxy.conf /etc/tinyproxy/allowlist /etc/tinyproxy/traffic.awk
# tinyproxy's log goes through traffic.awk: one PASS/BLOCK line per request (`docker compose logs proxy`).
CMD ["sh", "-c", "set -o pipefail; socat TCP-LISTEN:2222,fork,reuseaddr TCP:agent:22 & tinyproxy -d 2>&1 | awk -f /etc/tinyproxy/traffic.awk"]
