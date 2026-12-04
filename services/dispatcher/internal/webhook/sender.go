package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"
)

type DeliveryResult struct {
	Success    bool
	StatusCode int
	ErrorMsg   string
	DurationMs int64
}

type Sender struct {
	client *http.Client
}

func NewSender(timeout time.Duration) *Sender {
	return &Sender{
		client: &http.Client{
			Timeout: timeout,
		},
	}
}

func SignPayload(secret string, timestamp int64, payload []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(timestamp, 10)))
	mac.Write([]byte("."))
	mac.Write(payload)
	sig := hex.EncodeToString(mac.Sum(nil))
	return fmt.Sprintf("t=%d,v1=%s", timestamp, sig)
}

func (s *Sender) Dispatch(ctx context.Context, url string, secret string, eventID string, payload []byte) DeliveryResult {
	start := time.Now()
	ts := start.Unix()
	signature := SignPayload(secret, ts, payload)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return DeliveryResult{Success: false, ErrorMsg: err.Error(), DurationMs: time.Since(start).Milliseconds()}
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "PulsePay-Webhook-Dispatcher/1.0")
	req.Header.Set("X-PulsePay-Event-Id", eventID)
	req.Header.Set("X-PulsePay-Signature", signature)

	resp, err := s.client.Do(req)
	duration := time.Since(start).Milliseconds()
	if err != nil {
		return DeliveryResult{Success: false, ErrorMsg: err.Error(), DurationMs: duration}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return DeliveryResult{Success: true, StatusCode: resp.StatusCode, DurationMs: duration}
	}

	return DeliveryResult{
		Success:    false,
		StatusCode: resp.StatusCode,
		ErrorMsg:   fmt.Sprintf("HTTP %d", resp.StatusCode),
		DurationMs: duration,
	}
}
