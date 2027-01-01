FROM debian:trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends tang-common socat curl \
  && rm -rf /var/lib/apt/lists/*
