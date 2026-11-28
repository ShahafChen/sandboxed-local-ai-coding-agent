FROM ollama/ollama:0.40.15

# Which model to bake in. Defaults per family/profile live in config/models; OLLAMA_MODEL overrides with any tag.
#   MODEL_FAMILY:  qwen | gemma | devstral
#   MODEL_PROFILE: 8gb | 16gb   (container RAM; devstral exists for 16gb only)
#   OLLAMA_MODEL:  any tag, e.g. qwen2.5-coder:14b; ./up.sh derives MEM_LIMIT from it
ARG MODEL_FAMILY=qwen
ARG MODEL_PROFILE=8gb
ARG OLLAMA_MODEL=

RUN apt-get update && apt-get install -y --no-install-recommends \
        openssh-server iptables git python3 python3-venv python3-pip zip curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# The model is baked in at build time: at runtime the firewall blocks the Ollama registry.
COPY config/models /etc/agent-models
RUN MODEL="${OLLAMA_MODEL:-$(tr -d '\r' < /etc/agent-models | awk -v k="$MODEL_FAMILY $MODEL_PROFILE" '$2" "$3==k{print $1}')}" \
    && { [ -n "$MODEL" ] || { echo "no model for MODEL_FAMILY=$MODEL_FAMILY MODEL_PROFILE=$MODEL_PROFILE; see config/models" >&2; exit 1; }; } \
    && echo "$MODEL" > /etc/agent-model \
    && (OLLAMA_HOST=127.0.0.1:11434 ollama serve >/dev/null 2>&1 &) \
    && for i in $(seq 30); do ollama list >/dev/null 2>&1 && break; sleep 1; done \
    && OLLAMA_HOST=127.0.0.1:11434 ollama pull "$MODEL"

ENV OLLAMA_HOST=127.0.0.1:11434 \
    OLLAMA_CONTEXT_LENGTH=8192

# safe.directory: on Linux/Windows hosts /workspace is owned by the host user, not dev; git would refuse
# the repo and review.py would silently fall back to the default rules. Single-user container, so allow all.
RUN useradd -m -s /bin/bash dev && usermod -p '*' dev \
    && git config --system --add safe.directory '*' \
    && ssh-keygen -A && mkdir -p /run/sshd

COPY config/sshd.conf /etc/ssh/sshd_config.d/agent.conf
COPY config/pip.conf /etc/pip.conf
COPY scripts/firewall.sh scripts/entrypoint.sh scripts/test-firewall.sh /usr/local/bin/
COPY agent/ /opt/agent/
COPY extension/ /opt/agent/extension/
COPY scripts/build-vsix.sh /opt/agent/scripts/build-vsix.sh
# Strip CR: a Windows checkout can still hold CRLF files (e.g. an old clone that was only pulled), and CRLF
# breaks shebangs ("exec ... no such file or directory") and sshd's config.
RUN sed -i 's/\r$//' /usr/local/bin/*.sh /opt/agent/scripts/build-vsix.sh /opt/agent/review.py \
        /etc/ssh/sshd_config.d/agent.conf /etc/pip.conf \
    && ln -s /opt/agent/review.py /usr/local/bin/agent-review \
    && /opt/agent/scripts/build-vsix.sh /opt/agent/local-agent-chat.vsix

EXPOSE 22
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
