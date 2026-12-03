FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# whisper.cpp (local speech-to-text, no AI API). Static build, no OpenMP, portable CPU flags.
FROM debian:bookworm-slim AS whisper
ARG WHISPER_REF=master
ARG WHISPER_MODEL=base
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "$WHISPER_REF" https://github.com/ggml-org/whisper.cpp /src \
  && cmake -S /src -B /src/build -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
       -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DCMAKE_BUILD_TYPE=Release \
  && cmake --build /src/build -j"$(nproc)" --target whisper-cli \
  && install -m 0755 /src/build/bin/whisper-cli /usr/local/bin/whisper-cli \
  && mkdir -p /models \
  && curl -fsSL -o "/models/ggml-${WHISPER_MODEL}.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_MODEL}.bin"

FROM node:22-slim
ARG WHISPER_MODEL=base
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 ffmpeg tesseract-ocr tesseract-ocr-eng tesseract-ocr-por ca-certificates curl \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY --from=whisper /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=whisper /models /models
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8790 \
    WHISPER_MODEL=/models/ggml-${WHISPER_MODEL}.bin \
    TESSERACT_LANG=eng+por
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
