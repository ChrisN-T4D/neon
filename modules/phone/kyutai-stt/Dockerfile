# Slim two-stage CUDA 12.2 build of Kyutai moshi-server for a GPU host (RTX 3060, driver 535, non-AVX2 CPU).
FROM nvidia/cuda:12.2.2-devel-ubuntu22.04 AS builder

ENV DEBIAN_FRONTEND=noninteractive
ENV CUDA_COMPUTE_CAP=86
ENV CXXFLAGS="-include cstdint"
ENV CARGO_TERM_COLOR=never

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    cmake \
    curl \
    git \
    libopus-dev \
    libpython3-dev \
    libssl-dev \
    pkg-config \
    python3 \
    && rm -rf /var/lib/apt/lists/*

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
ENV PATH="/root/.cargo/bin:${PATH}"

# Keep default x86-64 target (no -C target-cpu=native) so the binary runs on Ivy Bridge CPUs without AVX2.
RUN cargo install --locked --features cuda moshi-server@0.6.4

FROM nvidia/cuda:12.2.2-runtime-ubuntu22.04 AS runtime

ENV DEBIAN_FRONTEND=noninteractive
ENV RUST_BACKTRACE=1
ENV HF_HOME=/cache/huggingface

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    libopus0 \
    libpython3.10 \
    libssl3 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /root/.cargo/bin/moshi-server /usr/local/bin/moshi-server
RUN ldd /usr/local/bin/moshi-server && ! ldd /usr/local/bin/moshi-server | grep -v "libcuda.so.1" | grep -q "not found"

WORKDIR /app
RUN mkdir -p /app/static /tmp/kyutai-logs /cache/huggingface
COPY config-stt-1b.toml /app/config-stt-1b.toml

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/build_info >/dev/null || exit 1

ENTRYPOINT ["moshi-server"]
CMD ["worker", "--config", "/app/config-stt-1b.toml", "--addr", "0.0.0.0", "--port", "8080"]
