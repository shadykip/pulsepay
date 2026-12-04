package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/shadykip/pulsepay/services/dispatcher/internal/consumer"
)

func main() {
	brokersEnv := os.Getenv("KAFKA_BROKERS")
	if brokersEnv == "" {
		brokersEnv = "localhost:9092"
	}
	brokers := strings.Split(brokersEnv, ",")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	paymentConsumer := consumer.NewPaymentConsumer(brokers, "payments.settled", "pulsepay-webhook-dispatcher")
	defer func() {
		log.Println("[Dispatcher] Closing Kafka reader...")
		_ = paymentConsumer.Close()
	}()

	if err := paymentConsumer.Start(ctx); err != nil {
		log.Fatalf("[Dispatcher] Fatal error: %v", err)
	}
	log.Println("[Dispatcher] Shutdown complete.")
}
