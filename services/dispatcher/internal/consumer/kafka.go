package consumer

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/segmentio/kafka-go"
)

type PaymentSettledEvent struct {
	EventType  string          `json:"event_type"`
	EventID    string          `json:"event_id"`
	OccurredAt string          `json:"occurred_at"`
	Data       json.RawMessage `json:"data"`
}

type PaymentConsumer struct {
	reader *kafka.Reader
}

func NewPaymentConsumer(brokers []string, topic string, groupID string) *PaymentConsumer {
	r := kafka.NewReader(kafka.ReaderConfig{
		Brokers:        brokers,
		Topic:          topic,
		GroupID:        groupID,
		MinBytes:       1e3,  // 1KB
		MaxBytes:       10e6, // 10MB
		CommitInterval: 0,    // Disable auto-commit; we commit explicitly after processing
		StartOffset:    kafka.FirstOffset,
	})
	return &PaymentConsumer{reader: r}
}

func (c *PaymentConsumer) Start(ctx context.Context) error {
	log.Printf("[Dispatcher] Listening on topic=%s group=%s", c.reader.Config().Topic, c.reader.Config().GroupID)

	for {
		// FetchMessage blocks until a message arrives or ctx is cancelled
		msg, err := c.reader.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil // Graceful shutdown
			}
			log.Printf("[Dispatcher] Fetch error: %v", err)
			time.Sleep(time.Second)
			continue
		}

		var evt PaymentSettledEvent
		if err := json.Unmarshal(msg.Value, &evt); err != nil {
			log.Printf("[Dispatcher] Poison pill message at partition=%d offset=%d: %v (committing to skip)", msg.Partition, msg.Offset, err)
			_ = c.reader.CommitMessages(ctx, msg)
			continue
		}

		log.Printf(
			"[Dispatcher] Consumed event=%s id=%s merchant_key=%s partition=%d offset=%d",
			evt.EventType,
			evt.EventID,
			string(msg.Key),
			msg.Partition,
			msg.Offset,
		)

		// Phase 3 will plug HMAC signing + HTTP dispatch + BullMQ retry handoff right here

		// Explicit commit guarantees at-least-once processing
		if err := c.reader.CommitMessages(ctx, msg); err != nil {
			log.Printf("[Dispatcher] Failed to commit offset=%d: %v", msg.Offset, err)
		}
	}
}

func (c *PaymentConsumer) Close() error {
	return c.reader.Close()
}
