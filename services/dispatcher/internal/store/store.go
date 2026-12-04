package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type MerchantConfig struct {
	ID            string `json:"id"`
	WebhookURL    string `json:"webhook_url"`
	WebhookSecret string `json:"webhook_secret"`
}

type RetryJobPayload struct {
	EventID         string          `json:"event_id"`
	PaymentIntentID string          `json:"payment_intent_id"`
	MerchantID      string          `json:"merchant_id"`
	WebhookURL      string          `json:"webhook_url"`
	WebhookSecret   string          `json:"webhook_secret"`
	Payload         json.RawMessage `json:"payload"`
}

type Store struct {
	db  *pgxpool.Pool
	rdb *redis.Client
}

func NewStore(db *pgxpool.Pool, rdb *redis.Client) *Store {
	return &Store{db: db, rdb: rdb}
}

func (s *Store) GetMerchantConfig(ctx context.Context, merchantID string) (*MerchantConfig, error) {
	cacheKey := fmt.Sprintf("merchant:webhook:%s", merchantID)
	if cached, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var cfg MerchantConfig
		if json.Unmarshal(cached, &cfg) == nil {
			return &cfg, nil
		}
	}

	var cfg MerchantConfig
	err := s.db.QueryRow(ctx,
		`SELECT id, webhook_url, webhook_secret FROM merchants WHERE id = $1 AND is_active = TRUE`,
		merchantID,
	).Scan(&cfg.ID, &cfg.WebhookURL, &cfg.WebhookSecret)
	if err != nil {
		return nil, err
	}

	if encoded, err := json.Marshal(cfg); err == nil {
		_ = s.rdb.Set(ctx, cacheKey, encoded, 60*time.Second).Err()
	}
	return &cfg, nil
}

func (s *Store) RecordDeliveryAttempt(
	ctx context.Context,
	eventID string,
	paymentIntentID string,
	merchantID string,
	webhookURL string,
	payload []byte,
	success bool,
	statusCode int,
	errMsg string,
) error {
	status := "RETRYING"
	if success {
		status = "DELIVERED"
	}

	_, err := s.db.Exec(ctx, `
		INSERT INTO webhook_deliveries (
			event_id, payment_intent_id, merchant_id, webhook_url, payload,
			status, attempt_count, last_http_status, last_error, delivered_at
		)
		VALUES ($1, $2, $3, $4, $5::jsonb, $6, 1, NULLIF($7, 0), NULLIF($8, ''), CASE WHEN $6 = 'DELIVERED' THEN NOW() ELSE NULL END)
		ON CONFLICT (event_id) DO NOTHING
	`, eventID, paymentIntentID, merchantID, webhookURL, string(payload), status, statusCode, errMsg)
	return err
}

func (s *Store) EnqueueBullMQRetry(ctx context.Context, job RetryJobPayload) error {
	dataBytes, err := json.Marshal(job)
	if err != nil {
		return err
	}

	optsBytes, err := json.Marshal(map[string]any{
		"attempts": 4,
		"backoff": map[string]any{
			"type":   "exponential",
			"delay":  2000,
			"jitter": 0.25,
		},
		"removeOnComplete": 500,
		"removeOnFail":     1000,
	})
	if err != nil {
		return err
	}

	nowMs := time.Now().UnixMilli()
	delayMs := int64(2000)

	jobKey := fmt.Sprintf("bull:webhook-retries:%s", job.EventID)
	pipe := s.rdb.TxPipeline()
	pipe.HSet(ctx, jobKey, map[string]any{
		"name":      "deliver-webhook",
		"data":      string(dataBytes),
		"opts":      string(optsBytes),
		"timestamp": nowMs,
		"delay":     delayMs,
		"priority":  0,
	})
	score := float64((nowMs+delayMs)*4096 + 1)
	pipe.ZAdd(ctx, "bull:webhook-retries:delayed", redis.Z{
		Score:  score,
		Member: job.EventID,
	})
	pipe.XAdd(ctx, &redis.XAddArgs{
		Stream: "bull:webhook-retries:events",
		Values: map[string]any{
			"event": "delayed",
			"jobId": job.EventID,
			"delay": nowMs + delayMs,
		},
	})
	_, err = pipe.Exec(ctx)
	return err
}
