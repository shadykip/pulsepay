# Stage 1: Compile Static Go Binary
FROM golang:alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /dispatcher ./cmd/dispatcher

# Stage 2: Distroless Non-Root Runtime (~2MB base)
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /dispatcher /dispatcher
USER nonroot:nonroot
ENTRYPOINT ["/dispatcher"]
