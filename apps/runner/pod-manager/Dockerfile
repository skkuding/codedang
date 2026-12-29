FROM golang:1.27.5-alpine AS build

WORKDIR /app

COPY go.mod go.sum /app/
RUN go mod download

COPY *.go /app
RUN go build -o pod-manager

FROM alpine:3.25.1

RUN apk add --no-cache ca-certificates

WORKDIR /app
COPY --from=build /app/pod-manager /app/pod-manager

EXPOSE 8080

CMD ["/app/pod-manager"]
