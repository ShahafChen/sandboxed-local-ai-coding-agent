#!/bin/bash
set -euo pipefail
: "${SSH_PUBKEY:?SSH_PUBKEY must be set to your public key}"

# Firewall first: if it fails, set -e stops the container before anything can talk.
/usr/local/bin/firewall.sh

# Key login. Strip CR and surrounding whitespace (Windows-made values), then print the fingerprint so it
# can be compared with `ssh-keygen -lf <your key>.pub` on the host. A bad key leaves password login working.
install -d -m 700 -o dev -g dev /home/dev/.ssh
printf '%s\n' "$SSH_PUBKEY" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' > /home/dev/.ssh/authorized_keys
chown dev:dev /home/dev/.ssh/authorized_keys
chmod 600 /home/dev/.ssh/authorized_keys
if fp=$(ssh-keygen -l -f /home/dev/.ssh/authorized_keys 2>/dev/null); then
  echo "ssh: authorized key $fp"
else
  echo "ssh: ERROR: SSH_PUBKEY is not a valid public key (starts with: $(head -c 30 /home/dev/.ssh/authorized_keys)); key login will fail, password login still works" >&2
fi

# Password login (fallback). SSH is published on 127.0.0.1 only, and dev has no sudo.
echo "dev:${SSH_PASSWORD:-dev}" | chpasswd

ollama serve >/var/log/ollama.log 2>&1 &

exec /usr/sbin/sshd -D -e
