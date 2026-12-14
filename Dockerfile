# One image: the Go server serves both the API and the built frontend.

FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.26-alpine AS api
WORKDIR /api
COPY api/go.mod api/go.sum ./
RUN go mod download
COPY api/ ./
RUN CGO_ENABLED=0 go build -o /out/server ./cmd/server && CGO_ENABLED=0 go build -o /out/seed ./cmd/seed

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=api /out/server /out/seed ./
COPY --from=web /web/dist ./static
ENV STATIC_DIR=/app/static PORT=8080
EXPOSE 8080
CMD ["./server"]
