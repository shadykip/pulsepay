package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"github.com/shadykip/pulsepay/services/dispatcher/internal/consumer"
	"github.com/shadykip/pulsepay/services/dispatcher/internal/store"
	"github.com/shadykip/pulsepay/services/dispatcher/internal/webhook"
)

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	brokers := strings.Split(getEnv("KAFKA_BROKERS", "localhost:9092"), ",")
	pgURL := getEnv("DATABASE_URL", "postgresql://pulsepay:pulsepay_secret@localhost:5435/pulsepay_ledger")
	redisURL := getEnv("REDIS_URL", "redis://localhost:6389")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dbPool, err := pgxpool.New(ctx, pgURL)
	if err != nil {
		log.Fatalf("[Dispatcher] Postgres connection failed: %v", err)
	}
	defer dbPool.Close()

	redisOpts, err := redis.ParseURL(redisURL)
	if err != nil {
		log.Fatalf("[Dispatcher] Invalid REDIS_URL: %v", err)
	}
	rdb := redis.NewClient(redisOpts)
	defer rdb.Close()

	st := store.NewStore(dbPool, rdb)
	snd := webhook.NewSender(3 * time.Second)

	paymentConsumer := consumer.NewPaymentConsumer(brokers, "payments.settled", "pulsepay-webhook-dispatcher", st, snd)
	defer func() {
		log.Println("[Dispatcher] Closing Kafka reader...")
		_ = paymentConsumer.Close()
	}()

	if err := paymentConsumer.Start(ctx); err != nil {
		log.Fatalf("[Dispatcher] Fatal error: %v", err)
	}
	log.Println("[Dispatcher] Shutdown complete.")
}
