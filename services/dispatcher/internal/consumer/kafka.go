package consumer

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/segmentio/kafka-go"
	"github.com/shadykip/pulsepay/services/dispatcher/internal/store"
	"github.com/shadykip/pulsepay/services/dispatcher/internal/webhook"
)

type PaymentSettledEvent struct {
	EventType  string          `json:"event_type"`
	EventID    string          `json:"event_id"`
	OccurredAt string          `json:"occurred_at"`
	Data       json.RawMessage `json:"data"`
}

type PaymentData struct {
	ID         string `json:"id"`
	MerchantID string `json:"merchant_id"`
}

type PaymentConsumer struct {
	reader *kafka.Reader
	store  *store.Store
	sender *webhook.Sender
}

func NewPaymentConsumer(brokers []string, topic string, groupID string, st *store.Store, snd *webhook.Sender) *PaymentConsumer {
	r := kafka.NewReader(kafka.ReaderConfig{
		Brokers:        brokers,
		Topic:          topic,
		GroupID:        groupID,
		MinBytes:       1e3,
		MaxBytes:       10e6,
		CommitInterval: 0,
		StartOffset:    kafka.FirstOffset,
	})
	return &PaymentConsumer{reader: r, store: st, sender: snd}
}

func (c *PaymentConsumer) Start(ctx context.Context) error {
	log.Printf("[Dispatcher] Listening on topic=%s group=%s", c.reader.Config().Topic, c.reader.Config().GroupID)

	for {
		msg, err := c.reader.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			log.Printf("[Dispatcher] Fetch error: %v", err)
			time.Sleep(time.Second)
			continue
		}

		var evt PaymentSettledEvent
		var pData PaymentData
		if err := json.Unmarshal(msg.Value, &evt); err != nil || json.Unmarshal(evt.Data, &pData) != nil {
			log.Printf("[Dispatcher] Malformed event at partition=%d offset=%d: skipping", msg.Partition, msg.Offset)
			_ = c.reader.CommitMessages(ctx, msg)
			continue
		}

		merchantCfg, err := c.store.GetMerchantConfig(ctx, pData.MerchantID)
		if err != nil {
			log.Printf("[Dispatcher] Merchant lookup failed for %s: %v", pData.MerchantID, err)
			_ = c.reader.CommitMessages(ctx, msg)
			continue
		}

		res := c.sender.Dispatch(ctx, merchantCfg.WebhookURL, merchantCfg.WebhookSecret, evt.EventID, msg.Value)

		_ = c.store.RecordDeliveryAttempt(
			ctx,
			evt.EventID,
			pData.ID,
			pData.MerchantID,
			merchantCfg.WebhookURL,
			msg.Value,
			res.Success,
			res.StatusCode,
			res.ErrorMsg,
		)

		if res.Success {
			log.Printf("[Dispatcher] DELIVERED event=%s to=%s status=%d (%dms)", evt.EventID, merchantCfg.WebhookURL, res.StatusCode, res.DurationMs)
		} else {
			log.Printf("[Dispatcher] FAILED event=%s err=%s -> handing off to BullMQ retry queue", evt.EventID, res.ErrorMsg)
			if err := c.store.EnqueueBullMQRetry(ctx, store.RetryJobPayload{
				EventID:         evt.EventID,
				PaymentIntentID: pData.ID,
				MerchantID:      pData.MerchantID,
				WebhookURL:      merchantCfg.WebhookURL,
				WebhookSecret:   merchantCfg.WebhookSecret,
				Payload:         msg.Value,
			}); err != nil {
				log.Printf("[Dispatcher] CRITICAL: Failed to enqueue BullMQ retry for %s: %v", evt.EventID, err)
				continue
			}
		}

		if err := c.reader.CommitMessages(ctx, msg); err != nil {
			log.Printf("[Dispatcher] Failed to commit offset=%d: %v", msg.Offset, err)
		}
	}
}

func (c *PaymentConsumer) Close() error {
	return c.reader.Close()
}
